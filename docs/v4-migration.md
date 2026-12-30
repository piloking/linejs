# linejs v3 → v4 移行課題（ThriftStruct完全統合）

対象: v4-thrift-object ブランチ。linejs-app は v4 候補へ移行しない前提
（app互換は考慮しない）。本書は既存 v3（3.6.x）利用者向けの移行課題。

## 何が変わるか

thrift値の流通形が plain object から `ThriftStruct` class instance に
全面置換される。base request経路の既定がThriftStruct化され、plain
object戻りは廃止。client層エンティティの `raw` もThriftStructになる。

## 破壊的変更一覧

### 1. 戻り値が plain object でなくなる

- `Object.entries(x)` / `Object.keys(x)` / spread `{...x}` /
  IndexedDBへの直接put が使えない（accessorはprototype上にあり
  列挙されない）
- `structuredClone(x)` は throw せず **無言で `{}` を返す**（実測）。
  エラーで気付けない分、移行時はclone箇所を目視で潰す必要がある
- 代替: 全走査は `x.$fields()`（fid/name/ttype/value、wire順）、
  plain化は `x.$toPlain()`、保存は envelope（`x.$serialize()` /
  `JSON.stringify(x)`、復元 `fromEnvelope()`）
- `JSON.stringify(x)` の出力が名前キーobjectから envelope形式
  （`{$thrift:1, struct, fields}`）に変わる。ログ・exportの形式が変わる

### 2. 型が全field optional になる

- v3の `LINETypes.Profile` 等は必須field前提の型だったが、wire上は
  欠落し得る。v4の `ProfileStruct`（struct_types）は全field optional
- 利用側で `profile.displayName` が `string | undefined` になり、
  `?.` や絞り込みが要る箇所が型エラーとして表面化する
- client層エンティティのgetterは必須型のまま（optional吸収はclient層）
  なので、client APIだけ使う利用者は影響が小さい。base/service直叩き
  利用者が主な影響範囲

### 3. スカラー表現の統一

- i64: v3は `number | bigint` 混在 → v4は原則 `bigint`。
  数値演算・比較・JSON化（bigintはJSON.stringify不可）の追随が要る
- enum: 名前文字列に統一。数値で比較していた箇所は名前比較へ。
  ただし**未知のenum値は数値のまま残る**（生成型は `名前 | number`）
- binary: `Uint8Array` に固定。文字列として読んでいた箇所は
  `$field(fid).asString()` 等の明示変換へ
- wire ttype が schema と違う field は生の値が残る
  （`$field(key).schemaMismatch` で判定可能）。上記の統一は
  既知fieldの通常経路での話で、`typeof` 分岐を全て消せるわけではない
- list/set: `ThriftList`（Array subclass）、map: `ThriftMap`
  （Map subclass）。mapをplain objectとして `obj[key]` で読んでいた
  箇所は `map.get(key)` へ

### 4. 引数の渡し方

- serviceメソッドの引数は plain init object のまま渡せる
  （内部でschema駆動生成）。ただし型は全optional化され、
  **未知のキーは実行時エラー**になる。型違い（string fieldへの
  number等）は現状素通りする場合があるので、型検査を通すこと
- field型は「読み型」: 直接代入では container/i64/子struct の
  書き込み形（plain配列・object、number）が型エラーになる。
  書き込みは `createStruct` の init か `$set` 経由が正道
- `LINEStruct.X_args(...)` 等の生成writer関数は削除（struct.ts削除）。
  直接使っていた利用者は `createStruct("X_args", {...})` へ。
  enum変換 `LINEStruct.<Enum>(value)` の代替は `thriftEnumValue` /
  `thriftEnumName`（`@evex-dev/linejs/thrift`）
- `RequestOptions.struct` opt-in は削除（既定がstructのため）

### 5. 保存形式

- v3で plain object をそのまま保存していたデータ（IndexedDB/file）は
  v4で直接読めない。envelope形式への移行か、破棄して再bootstrapが要る
- cache層を使う場合は envelope 保存が標準で、アカウント不一致時は
  エラー終了し既存storageを壊さない

### 6. 例外・エラー

- 例外structもThriftStructで返る。field名が `e` の service では
  `error.data.code` 等のfnameアクセスが効くが、`e` でない service では
  `error.data` は `_result` 全体で `data.liffException.code` のような形に
  なる。`InternalError.data` の型は現状 `any`（LooseType）なので、
  利用側で絞り込むこと。spread/entries前提の処理は上記1と同じ

### 7. MessageFetcher の削除

- `chat.messageFetcher()` / `MessageFetcher` 型は削除。カーソルを
  保持する使い捨てオブジェクトは cache/Manager 層と役割が重なるため
- 代替: `chat.fetchOlderMessages(limit)` 単発メソッド。cache有効時は
  cache内の最古message位置から遡り、取得分はManagerへ入るので
  繰り返し呼ぶだけでページングが進む（永続化時は再起動後も継続）。
  cache無効時はmessageBox起点の単発取得で、カーソルは保持しない
- 移行: `const f = await chat.messageFetcher(); await f.fetch(n)` →
  `await chat.fetchOlderMessages(n)`（cache有効化が前提で等価以上）

## 移行手順（推奨）

1. client API経由の利用箇所と base/service直叩き箇所を切り分ける
2. 直叩き箇所の型を `LINETypes.X` から `XStruct` へ置換し、
   optional化で出る型エラーを潰す（欠落時の既定値 or 絞り込み）。
   `XStruct` 型は `@evex-dev/linejs-types` の主入口（= struct_types。
   `./struct_types` subpathも可）から import する。plain型は
   `@evex-dev/linejs-types/plain` へ移った。fidキーアクセス
   （`x[1]`）や `$sortFieldsByFid()` も型に含まれる
3. entries/spread/structuredClone/直接保存を
   `$fields()` / `$toPlain()` / envelope へ置換
4. i64のbigint化、enum名前比較、mapの `.get()` 化を追随
5. 保存データは envelope へ移行するか破棄再bootstrapを決める
6. `LINEStruct.*` 直接利用を `createStruct` へ置換

## codemod可能 / 不可能

可能（機械変換）:

- 型名置換（`LINETypes.X` → `XStruct`、import差し替え）
- `LINEStruct.X_args(obj)` → `createStruct("X_args", obj)`
- enum数値比較 → 名前比較（対応表がある場合）
- `Object.entries(x)` → `x.$fields()`（戻り形が違うため単純置換では
  型が合わず、利用側の整形が要る）

不可能（人手判断）:

- optional化に伴う欠落時の扱い（既定値か、エラーか、表示省略か）
- spreadでの部分更新（`{...x, text: "y"}`）→ setter代入かcloneか
- 保存データの移行可否（envelope化できるか、破棄でよいか）
- i64をnumber前提で計算していた箇所の精度判断

## 互換shimの判断材料

- `$toPlain()` が既にあるため、plain objectが要る境界では利用側で
  明示変換できる。全面shim（plain戻りのopt-out維持）は、未知field・
  ttype保持というv4の目的を半分捨てることになり、二重経路の保守も残る
- 段階移行が要る利用者向けには、v3系を保守ブランチとして残し、
  v4はmajor bumpで切る形が素直。shimは置かない推奨
- ただし `line_types.ts`（plain型）は types パッケージに併存させるため、
  型だけv3形で参照することは可能（runtime値はThriftStruct）。
  主入口は struct_types で、plain は `./plain` subpath
- call系の残存: `PlanetTransport.connect` の route 型と
  `IncomingCallRoute` は plain object のまま（ThriftStructではない）。
  call API利用者はこの境界に注意
