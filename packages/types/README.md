# LINEJS Types

This package holds the various values and types of LINE.

Published on npm as `@evex-dev/linejs-types` and on JSR as
`@evex/linejs-types`.

```sh
npm install @evex-dev/linejs-types
```

## Examples

```ts
import type * as LINETypes from "@evex-dev/linejs-types";

type getContacts = () => Promise<LINETypes.Contact[]>;
```

## Modules

- `@evex-dev/linejs-types` (`line_types.ts`) — plain-object types, the
  v3-compatible surface. Structs are plain interfaces keyed by field
  name; enums are `name | number` unions; i64 is `number | bigint`;
  binary is `string | Uint8Array`.
- `@evex-dev/linejs-types/struct_types` (`struct_types.ts`) — the v4
  ThriftStruct types. One `XStruct` interface per schema struct
  (args/result structs included), extending the structural
  `ThriftStructLike` base (`$get`/`$set`/`$has`/`$delete`/`$field`/
  `$fields`/`$ttype`/`$dirty`/`$clone`/`$equals`/`$toPlain`/
  `$toNestedArray`/`$serialize`, mirroring the runtime class in
  `packages/linejs/base/thrift/object/mod.ts` without importing it).
  Every field is optional and declared under both its field name and
  its fid; child structs are `YStruct`, list/set are
  `ThriftListLike<T>`, map is `ThriftMapLike<K, V>`, enums are
  name-string unions, i64 is `bigint`, binary is `Uint8Array`.
  `ThriftStructRegistry` maps every struct name to its interface, with
  `StructName` / `StructOf<N>` helpers.
- `@evex-dev/linejs-types/thrift` (`thrift.ts`) — the schema metadata
  both type surfaces are generated from.

`line_types.ts` and `struct_types.ts` coexist: the former types the
plain-object request path, the latter the v4 ThriftStruct values.

## Regenerating

`line_types.ts` and `struct_types.ts` are generated from `thrift.ts`;
do not edit them by hand. From the repository root:

```sh
node scripts/thrift/gen_typedef.ts       # -> packages/types/line_types.ts
node scripts/thrift/gen_struct_types.ts  # -> packages/types/struct_types.ts
pnpm exec vp fmt packages/types/line_types.ts packages/types/struct_types.ts --write
```

Regeneration is idempotent, and `scripts/thrift/regen.test.ts`
(`pnpm run test:scripts`) fails if a committed generated file differs
from what its generator produces.
