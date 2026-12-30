# LINEJS Types

This package holds the various values and types of LINE.

Published on npm as `@evex-dev/linejs-types` and on JSR as
`@evex/linejs-types`.

```sh
npm install @evex-dev/linejs-types
```

## Examples

```ts
import type { ContactStruct } from "@evex-dev/linejs-types";

type getContacts = () => Promise<ContactStruct[]>;
```

## Modules

- `@evex-dev/linejs-types` (`struct_types.ts`, also `./struct_types`) —
  the v4 ThriftStruct types and the main entry. One `XStruct`
  interface per schema struct (args/result structs included),
  extending the structural `ThriftStructLike` base
  (`$structName`/`$dirty`/`$get`/`$set`/`$has`/`$delete`/`$field`/
  `$fields`/`$ttype`/`$clone`/`$equals`/`$toPlain`/`$toNestedArray`/
  `$serialize`/`toJSON`/`$markClean`/`$sortFieldsByFid`/iterator,
  mirroring the runtime class in
  `packages/linejs/base/thrift/object/mod.ts` without importing it).
  Every field is optional and declared under both its field name and
  its fid; child structs are `YStruct`, list/set are
  `ThriftListLike<T>`, map is `ThriftMapLike<K, V>`, enums are
  `name | number` unions (unknown wire values stay numeric), i64 is
  `bigint`, binary is `Uint8Array`. Field types are read types;
  writing accepts wider init forms via `createStruct`/`$set`.
  Unknown schema references degrade to `unknown` (counted in the
  generated header). `ThriftStructRegistry` maps every struct name
  to its interface, with `StructName` / `StructOf<N>` helpers.
  This module is types-only — it has no runtime exports, so import
  it with `import type`.
- `@evex-dev/linejs-types/plain` (`line_types.ts`) — plain-object
  types, the v3-compatible surface. Structs are plain interfaces
  keyed by field name with all fields required; enums are
  `name | number` unions; i64 is `number | bigint`; binary is
  `string | Uint8Array`. Runtime values are ThriftStructs, so these
  types do not describe returned values in v4.
- `@evex-dev/linejs-types/thrift` (`thrift.ts`) — the schema metadata
  both type surfaces are generated from.

`line_types.ts` and `struct_types.ts` coexist: the former is the
legacy plain surface (init/enum types, `enums` values), the latter
types the v4 ThriftStruct values and is the package main entry.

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
