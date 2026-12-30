# linejs をブラウザ標準 API だけで書く研究

> 履歴記録: 本書は作業当時の記録であり、現行手順ではない。現行手順は scripts/apk/README.md 等を参照。

`browser-standard` ブランチでの研究記録。目的は、polyfill ライブラリに
頼らず、ブラウザ標準 API（`Uint8Array` / `TextEncoder` / `TextDecoder` /
WebCrypto / `fetch` / IndexedDB 等）と、標準に無いものの内製実装（純
TypeScript）だけで linejs の各機能を書けるか検証すること。

前提として、linejs-app では Buffer polyfill・`@noble/ciphers` 等への
置換でブラウザ動作の実績がある。本研究はその先、依存そのものを消す
方向の棚卸しと試作である。

## 棚卸し（2026-12-20、研究開始時点）

`packages/linejs`（非テスト、約 36,800 行）の Node 固有 API と外部依存:

| 依存                    | 使用箇所                                                                           | 分類                                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `node:buffer`（Buffer） | 23 ファイル（call 10、e2ee、login、obs、push、request、service、thrift、timeline） | 標準代替可（`Uint8Array` + `TextEncoder`/`atob`/`btoa`）                                                                       |
| `node:crypto`           | 12 ファイル（e2ee、login、obs、request、timeline、call）                           | 一部標準代替可（WebCrypto、ただし非同期のみ）。ECB・MD5・同期 RSA は内製が必要                                                 |
| `node:dgram`（UDP）     | call（andromeda / ice / planet transport）                                         | **原理的に不可**。ブラウザに UDP ソケットは無い。WebRTC は ICE/DTLS 前提で PLANET 独自フレーミングと互換が無い                 |
| `node:fs`               | `base/storage/file.ts` のみ                                                        | 標準代替可（IndexedDB / localStorage）。Storage 抽象は既に非同期なので差し替え容易                                             |
| `thrift`（npm）         | thrift read/write、obs、push connManager                                           | 内製実装で代替可（本ブランチで実施）                                                                                           |
| `node-int64`            | thrift write の I64                                                                | 標準代替可（`bigint` + `DataView.getBigInt64`、本ブランチで実施）                                                              |
| `node-bignumber`        | login の RSA 暗号化                                                                | 内製実装で代替可（BigInt modexp、本ブランチで実施）                                                                            |
| `crypto-js`             | e2ee の AES-CTR                                                                    | 内製 AES / WebCrypto で代替可                                                                                                  |
| `curve25519-js`         | e2ee の X25519 共有鍵                                                              | 内製実装で代替可（本ブランチで試作）。WebCrypto X25519 は対応が新しい                                                          |
| `tweetnacl`             | e2ee の scalarMult / box keyPair                                                   | 内製 X25519 で代替可                                                                                                           |
| `@noble/ciphers`        | e2ee の AES-GCM-SIV                                                                | WebCrypto に GCM-SIV は無い。内製するか、用途を特定して置換判断が必要                                                          |
| `undici`                | `base/core/node_fetch.ts`（動的 import、Node 判定付き）                            | ブラウザでは不要（標準 `fetch`）。Node 側の接続タイムアウト制御用に残す価値あり                                                |
| `opusscript`            | call の Opus コーデック（動的 import）                                             | ブラウザ標準に Opus エンコーダ単体 API は無い（WebCodecs `AudioEncoder` は対応ブラウザ限定）。UDP 不可のため call 自体が対象外 |

機能ごとの結論:

- **Talk / Square / 友だち / プロフィール等の thrift RPC**: 標準化可能。
  thrift 内製化と Buffer 削除が主作業。
- **ログイン（QR / メール）**: 標準化可能。RSA PKCS1-v1_5 は WebCrypto
  に無いため内製が必要（実施済み）。
- **LEGY 暗号化トランスポート**: 標準化可能。`x-lcs` の RSA-OAEP-SHA1
  は同期生成のため内製が必要（実施済み）。AES-128-CBC は WebCrypto
  でも可だが同期内製 AES で統一した。
- **E2EE（Letter Sealing）**: 標準化可能だが部品が多い。AES-256-ECB
  （v1 sign）、X25519、SHA-256、HMAC、HKDF、AES-GCM、AES-CTR、
  AES-GCM-SIV。WebCrypto は ECB と GCM-SIV が無く、全体が非同期化する。
  同期内製（AES / X25519）と WebCrypto の混成が現実的。
- **Push（/PUSH、SYNC）**: `fetch` ストリーミングで標準化可能
  （既に標準 `fetch` ベース）。TMoreCompactProtocol は純 TS 実装が
  既にあるが Buffer 型依存が残る。
- **OBS / タイムライン / note**: `fetch` + Blob で標準化可能。
  MD5 は WebCrypto に無いため内製（実施済み）。
- **ストレージ**: IndexedDB 実装を追加すれば標準化可能。
- **通話（PLANET / Andromeda）**: UDP が必須で**ブラウザでは原理的に
  不可**。やるなら Node ゲートウェイで WebRTC と変換する別構成。

## WebCrypto の制約（実測・仕様）

- 全操作が非同期（Promise）。同期 API のままでは使えない箇所がある
  （LEGY `x-lcs` 生成、primary token の HMAC-SHA1、E2EE の一部）。
- AES-ECB が無い（Letter Sealing v1 sign chunk で必須）。
- MD5 が無い（タイムライン/VOOM 署名で必須）。SHA-1 はある。
- RSA PKCS1-v1_5 暗号化が無い（メールログインで必須）。
  RSA-OAEP はある（SHA-1 指定可）。
- AES-GCM-SIV が無い。
- X25519 は Chrome 133+ / Safari 17+ 等で対応が進んだが、古い
  ブラウザでは使えない。headless Chromium（本 VM）では
  `generateKey({name:"X25519"})` 成功を確認。
- HMAC / HKDF / PBKDF2 / ECDH P-256 / AES-GCM / AES-CBC / AES-CTR は
  標準で揃う。PLANET の P-256 ECDH は WebCrypto 化可能だが UDP が
  無いため通話全体は対象外。
- `crypto.getRandomValues` は 65,536 バイト上限あり（分割が必要）。
- `crypto.randomUUID` は標準（obs の `node:crypto` 依存はこれだけだった）。

## 本ブランチで実装したもの

### Buffer 削除の土台

- `base/core/bytes.ts`: UTF-8 / hex / base64 / base64url 変換、連結、
  定数時間比較、`getRandomValues` 分割、bigint 変換。Buffer との
  一致をテストで固定。
- 型面: `NestedArray` の binary 値を `string | Uint8Array` に変更
  （Buffer は Uint8Array サブクラスなので既存呼び出しは互換）。
  `packages/types` の `chunks: (string | Buffer)[]` 等 4 箇所は未変更
  （生成コード側の扱いと合わせて要検討）。

### thrift TBinary / TCompact 内製化

- `base/thrift/readwrite/protocol.ts`: TBinaryProtocol /
  TCompactProtocol の読み書き（message header、field header、bool の
  compact ヘッダ内包、varint/zigzag、collection header、skip）を
  `Uint8Array` / `DataView` / `TextEncoder` のみで実装。
- `read.ts` / `write.ts` / `declares.ts` を内製プロトコルへ移行し、
  `thrift` / `node-int64` / `@types/thrift` 依存を削除。
  `base/obs/mod.ts`、`base/push/connManager.ts` の直接 import も移行。
  `example/thrift/decoder.ts` も `Protocols[4]` 使用へ変更。
- 互換性: 移行前に thrift@0.25.0 で採取したゴールデンベクタ
  （mixed 型一式・空 struct・bool list・map・負数、両プロトコル）と
  バイト一致することを `protocol.test.ts` で固定。I64 は `bigint`
  直接読み書きになり、node-int64 の hex 解釈事故（#193）の経路自体が
  消えた。
- 副次的改善: collection 要素の map/list/set（入れ子）が書けるように
  なった（従来は黙って何も書かなかった）。
- 注意点: `genHeader` の compact 形式はメソッド名長を 1 バイトで
  書く既存仕様のまま（127 バイト超の名前では varint として壊れる。
  既存挙動を維持し、修正は別途判断）。binary 読み取り結果は
  Buffer ではなく `Uint8Array` を返す（`.toString()` の意味が変わる
  ので、binary を文字列化している呼び出し側は要確認）。

### crypto 内製

- `base/crypto/aes.ts`: 純 TS AES（128/192/256）+ ECB/CBC/CTR、
  PKCS#7。S-box は GF(2^8) 定義から生成。FIPS-197 / SP 800-38A
  ベクタと node:crypto 対照で検証。
- `base/crypto/md5.ts`: 純 TS MD5。RFC 1321 ベクタで検証。
- `base/crypto/sha1.ts`: 純 TS SHA-1 / HMAC-SHA1。FIPS 180-1 /
  node:crypto 対照で検証。
- `base/crypto/rsa.ts`: BigInt modexp による RSA-OAEP-SHA1 と
  RSA PKCS1-v1_5 暗号化、SPKI/PKCS#1 DER パース。node:crypto の
  privateDecrypt で復号できることを検証。
- `base/crypto/x25519.ts`: BigInt Montgomery ladder の X25519。
  RFC 7748 Alice ベクタと node:crypto 対照で検証。BigInt 演算は
  定数時間ではない点を明記。
- 移行済み呼び出し側:
  - `base/request/legy.ts`: Buffer / node:crypto を全廃
    （AES-CBC 内製、x-lcs は内製 RSA-OAEP-SHA1）。
  - `base/request/auth_token.ts`: HMAC-SHA1・base64 を内製/標準へ。
  - `base/timeline/mod.ts`: MD5・base64 を内製/標準へ。
  - `base/login/rsa-verify.ts`: `node-bignumber` を内製 RSA へ置換し
    依存削除。
  - `base/obs/mod.ts`: `crypto.randomUUID` を標準へ。

### ブラウザ実行確認

headless Chromium で、Buffer グローバルが無い状態（`typeof Buffer ===
"undefined"`）で bytes / AES-ECB / MD5 / SHA-1 / X25519 / thrift
write→read 往復が正しい値を返すことを確認した。WebCrypto X25519 も
同環境で利用可能だった。

## 追記（2026-12-20、E2EE 移行と Buffer 残り除去）

linejs-app が使う base 一式（BaseClient + service + storage + types）を
ブラウザ標準 API + 内製実装だけで動く形にする作業。

### 判断

- **SHA-256 / HMAC-SHA256 / HKDF**: 同期内製（`base/crypto/sha256.ts`）。
  WebCrypto は非同期のみで、`getSHA256Sum` 等の同期 API を壊すため。
  HKDF の空 salt は Node `crypto.hkdf` と同じく 32 バイトのゼロとして扱う
  （メディア keyMaterial 導出が依存）。FIPS 180-4 / RFC 4231 / RFC 5869
  ベクタと node:crypto 対照で検証。
- **AES-GCM**: WebCrypto 非同期化ではなく GHASH 含め同期内製
  （`base/crypto/aes_gcm.ts`）。理由は同じく `encryptE2EETextMessage` /
  `decryptE2EEMessageV2` の同期 API 維持。SP 800-38D ベクタと
  node:crypto 対照（nonce 長 8/12/16 含む）で検証。GHASH は BigInt の
  教科書的実装で定数時間ではない（対象は Letter Sealing の小さい
  メッセージ。メディアは AES-CTR + HMAC）。
- **AES-GCM-SIV の用途**: `decryptAESGCMSIV` /
  `decryptEncryptedQrIdentifier` のみ。secure-login / QR identity の
  ワイヤ形式が LINE サーバ側で固定されており代替アルゴリズムは無い。
  WebCrypto にも無いため RFC 8452 を内製（`base/crypto/aes_gcm_siv.ts`、
  POLYVAL 含む、128/256 ビット鍵・12 バイト nonce のみ）。RFC 8452
  Appendix C ベクタで検証し、旧 `@noble/ciphers` と一致を確認してから
  依存を削除した。
- **AES-CTR の 3 実装**（node:crypto / WebCrypto 32 ビットカウンタ /
  crypto-js）は内製 `aesCtrCrypt`（128 ビットカウンタ）へ統一。
  メディア nonce は「導出 12 バイト + ゼロ 4 バイト」で下位 32 ビットが
  0 始まりのため、到達可能なデータ長では WebCrypto 版と同一出力。
  メソッド名（`_encryptAESCTR` 等）と同期/非同期の別は互換のため維持。
- **X25519**: `generateSharedSecret` は内製 `x25519`（低位点でゼロを
  返す curve25519-js の挙動を維持し、throw する `x25519SharedSecret`
  は使わない）。鍵生成（旧 tweetnacl `box.keyPair`）は
  clamp 済み乱数 + `x25519PublicKey` で同じ形。
- **types パッケージの Buffer 型**: `chunks` / `keyData` /
  `encryptedSharedKeys` の 4 箇所を `Uint8Array` へ寄せ、生成
  スクリプト（gen_typedef / gen_struct）も同時に変更して再生成で
  戻らないようにした。Buffer は Uint8Array サブクラスなので入力側の
  既存呼び出しは互換。戻り値側は実体が Uint8Array になるため
  `.toString("base64")` 等 Buffer メソッド前提の呼び出しは壊れる
  （破壊的変更として下記）。

### 実施内容

- `base/e2ee/mod.ts`: Buffer / node:crypto / crypto-js /
  curve25519-js / tweetnacl / @noble/ciphers を全廃。公開 API の型は
  `Uint8Array` へ（入力は Buffer 互換）。
- Buffer / `node:` 残り除去: login/mod、obs/mod、push/connManager、
  service/auth、service/talk（compact 含む）、thrift tmc（
  `readDoubleLE` → DataView、hex 化 → bytes.ts）/ struct。
  call（`client/features/call`、UDP）を除く base 配下に Buffer /
  `node:` import は無い（コメント中の言及のみ）。
- **storage/file.ts の分離**: `storage/mod.ts` から FileStorage の
  re-export を外し、`@evex-dev/linejs/storage/file` サブパス
  （package.json exports / publishConfig / jsr.json / vp pack entry）
  へ移した。**破壊的変更**: `import { FileStorage } from
  "@evex-dev/linejs/storage"` はもう動かない。example は移行済み。
- **core/node_fetch.ts の分離**: undici の動的 import を非リテラル
  specifier + `@vite-ignore` にし、ブラウザ向けバンドルに undici と
  その `node:` import が入らないようにした（Node 実行時のみ解決）。
  undici 自体は Node の接続タイムアウト制御用に依存として残る。
- **依存削除**: `crypto-js`、`@types/crypto-js`、`curve25519-js`、
  `tweetnacl`、`@noble/ciphers` を packages/linejs/package.json から
  削除。jsr.json からも削除し、旧作業で残っていた `thrift` /
  `node-int64` / `node-bignumber` の stale な import も掃除。
  `pnpm install --lockfile-only` で pnpm-lock.yaml 更新済み
  （削除のみ 377 行）。
- テスト追加: SHA-256/HMAC/HKDF、AES-GCM、AES-GCM-SIV の既知ベクタ、
  E2EE v1/v2 テキスト往復と QR identifier 復号の往復テスト
  （`base/e2ee/roundtrip.test.ts`）。既存テスト側の tweetnacl /
  curve25519-js 依存と Buffer 前提の assertion も新 API へ移行。

### 検証

- typecheck: packages/linejs、types、cli、agent すべて通過。
- `vp test`（packages/linejs）: 13 failed / 389 passed。失敗 13 件は
  変更前と同一の call/UDP 系（andromeda / full_call / ice /
  planet transport / stun）で、変更前 383 passed から新規テスト
  6 件分だけ増えた。
- import グラフ: `base/mod.ts` から辿って 86 ファイル、外部依存は
  `@evex-dev/linejs-types`（と `/thrift`）のみ。`client/features/call`
  は含まれない（base/service/call は thrift RPC で UDP 通話ではない）。
  `storage/file.ts` も含まれない。bun で `--target=browser` バンドル
  でき、`node:` specifier は残らない。
- headless Chromium: Buffer グローバルが無い状態で E2EE v2 / v1
  テキスト往復、AES-GCM-SIV の QR identifier 復号、メディア
  keyMaterial 暗号化/復号の往復が正しい値を返すことを確認。

## 残課題

1. **call**: UDP 不可のため対象外。`opusscript` 依存と
   `client/features/call` の Buffer / `node:` はそのまま。
   ゲートウェイ構成は別研究。
2. **undici**: Node 専用の実行時依存として残る。ブラウザグラフには
   入らないが、optionalDependencies 化するかは未判断。ブラウザでは
   CORS 制約が本質で、同一オリジン起動（legy エラーページ）か
   プロキシが前提。
3. **IndexedDB Storage**: 本体への追加は未実施
   （`example/storage/indexedDB.ts` に例はある）。Storage 抽象は
   非同期なので差し替えは容易なはず。
4. **公開 API の互換性**: binary 戻り値の Buffer → Uint8Array 化
   （readThrift、E2EE 一式、types の chunks 等）、FileStorage の
   import パス変更、Protocols のクラス実体変更は破壊的変更。
   main へ入れる場合はメジャーバージョン判断が必要。
5. **定数時間性**: 内製 AES / GHASH / POLYVAL / X25519（BigInt）は
   定数時間ではない。ブラウザ標準のみで済ませる代償として明記する。
6. **root devDependency の `thrift`**: example 用だったもの。
   example 移行済みのため削除可否を判断する（本作業では未着手）。

## 追記（2026-12-21、暗号の非同期化・WebCrypto 化）

同期 API 維持のために内製していた暗号を、全て非同期インターフェースへ
統一した。WebCrypto にあるものは WebCrypto へ移し、無いものは内製の
まま非同期化して、将来 WebCrypto に入ったときに実装だけ差し替えられる
形にした。同期版の併存・フォールバックは作っていない。

### WebCrypto 化したもの（`crypto.subtle`、フォールバック無し）

- AES-CBC / AES-CTR（`length: 128` のフル 128 ビットカウンタ）/
  AES-GCM、SHA-1 / SHA-256、HMAC-SHA1 / HMAC-SHA256、HKDF-SHA256、
  RSA-OAEP-SHA1（modulus/exponent から SPKI DER を組み立てて
  `importKey` するので、hex の `nvalue` / `evalue` しか無い呼び出し側も
  そのまま使える）。
- AES-CBC の `padding: false`: WebCrypto は常に PKCS#7 を付ける/剥がす
  ため、暗号化は padded 暗号文を入力長で切り詰め（CBC の前方一致性）、
  復号は「平文がフル padding ブロックになる最終ブロック」を内製 ECB
  で作って足してから復号する合成で実現。結果は従来の無 padding 版と
  バイト一致（SP 800-38A ベクタで検証）。
- 削除した内製実装: SHA-1 / SHA-256 / HMAC / HKDF の純 TS 実装、
  AES-GCM の GHASH 実装、RSA-OAEP の MGF1 実装、CBC/CTR の純 TS
  モード実装。

### 内製のまま非同期化したもの

- AES-ECB（WebCrypto に無い。Letter Sealing v1 sign で必須）
- AES-GCM-SIV（WebCrypto に無い）
- X25519（WebCrypto 対応がまだ均一でない。`x25519Unclamped` 含む）
- MD5（WebCrypto に無い）
- RSA PKCS1-v1_5 暗号化（WebCrypto に無い。メールログインで必須）

### 破壊的変更

- `base/crypto/*` の全関数が `Promise<Uint8Array>` を返すようになった
  （`parseRsaPublicKeyPem` / `parseRsaPublicKeyDer` のパースのみ同期の
  まま）。`Aes` クラスは `base/crypto/mod.ts` の export から外した
  （ECB / GCM-SIV の内部実装）。
- E2EE の同期メソッドが非同期化: `verifyE2EEKeyPair`、
  `generateSharedSecret`、`generateGroupSharedSecret`、`getSHA256Sum`、
  `encryptAESECB`、`decryptKeyChain`、`encryptDeviceSecret`、
  `encryptE2EETextMessage` / `encryptE2EETextMessageV1` /
  `encryptE2EEMessageByData` / `encryptE2EELocationMessage` /
  `encryptE2EEMessageV2`、`decryptE2EEMessageV1` /
  `decryptE2EEMessageV2`、`createSqrSecret`、AES-CTR 変種
  （`_encryptAESCTR` 等の同期/非同期の別は廃止し全て非同期）、
  `signData`、`decryptAESGCMSIV`、`decryptEncryptedQrIdentifier`、
  および `chunkDigests` / `x25519Unclamped`。
- `resolveLineAccessToken` / `createPrimaryAccessToken`
  （`base/request/auth_token.ts`）、`getRSACrypto`
  （`base/login/rsa-verify.ts`）も非同期化。
- WebCrypto が必須になった。`crypto.subtle` が無い環境（非セキュア
  コンテキスト、古い Node.js）では、該当操作が明示的なエラーで失敗する
  （黙って別経路へは落ちない）。Node.js 19+ とセキュアコンテキストの
  ブラウザは満たす。

### 制約・注意点

- AES-GCM の nonce は WebCrypto 実装依存で短いものが拒否される
  （Node.js では 12 バイト未満が `OperationError`）。Letter Sealing v2
  の nonce は 12 バイトなので実用上問題ないが、8 バイト nonce の
  node:crypto 対照テストは外した。
- HMAC の空鍵は WebCrypto が拒否する（従来の内製は受け付けた）。
  実使用の鍵は非空。
- HKDF の空 salt は従来通り 32 バイトのゼロとして扱う。長さ 0 は
  空を返す。
- 定数時間性: 内製が残る AES-ECB / AES-GCM-SIV の POLYVAL / X25519 /
  RSA PKCS1-v1_5（BigInt）は定数時間ではない。GHASH の内製は消えた。
