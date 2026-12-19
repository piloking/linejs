# linejs をブラウザ標準 API だけで書く研究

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

## 残課題

1. **E2EE 本体の移行**: `base/e2ee/mod.ts` はまだ Buffer /
   node:crypto / crypto-js / curve25519-js / tweetnacl /
   @noble/ciphers 依存。部品（AES/X25519）は揃ったので、SHA-256 /
   HMAC / HKDF を同期内製にするか WebCrypto 非同期化するか決めて
   移行する。AES-GCM-SIV の用途特定と代替判断も必要。
2. **Buffer 残り**: e2ee、login/mod、obs、push/connManager、
   service/auth、service/talk、thrift tmc/struct（型のみ）、call 一式。
   call 以外は bytes.ts で機械的に置換可能。
3. **types パッケージの Buffer 型**: `chunks` 等 4 箇所を
   `Uint8Array` へ寄せるか、生成スクリプト側で対応するか。
4. **IndexedDB Storage**: `base/storage/` にブラウザ実装を追加。
   FileStorage は Node 専用として分離（exports 条件分岐の検討）。
5. **fetch**: undici は Node 専用の任意依存として分離できるか
   （動的 import + Node 判定は既にある）。ブラウザでは CORS 制約が
   本質で、同一オリジン起動（legy エラーページ）かプロキシが前提。
6. **call**: UDP 不可のため対象外と明記するか、ゲートウェイ構成を
   別研究にするか。
7. **pnpm-lock.yaml**: 依存削除（thrift / node-int64 / @types/thrift /
   node-bignumber）に伴う lockfile 更新。root devDependency の
   `thrift` は example 用だったため、example 移行後に削除可否を判断。
8. **公開 API の互換性**: readThrift の binary 戻り値型変更
   （Buffer → Uint8Array）、Protocols のクラス実体変更は破壊的変更に
   なりうる。main へ入れる場合はメジャーバージョン判断が必要。
