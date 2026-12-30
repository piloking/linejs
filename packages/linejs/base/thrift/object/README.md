# thrift-object (v4)

Getter-generation design (`line-apk-census/THRIFT-CLASS-DESIGN.md` §7).
ThriftStruct is the only thrift value form: the request path, service
layer, sync/push events, and the client cache all carry ThriftStruct
instances. The plain-object path (and the generated `struct.ts`
writers) are removed. Types are generated into
`@evex-dev/linejs-types/struct_types`
(`scripts/thrift/gen_struct_types.ts`); v3 migration notes are in
`docs/v4-migration.md`.

## Use

```ts
import { createStruct, decodeStruct, encodeStruct } from "@evex-dev/linejs/thrift";

// Result success is a ThriftStruct instance by default.
const profile = await client.base.talk.getProfile();
profile.displayName; // fname accessor (generated at runtime from schema)
profile[20]; // fid accessor, same field
profile.$ttype("displayName"); // 11
profile.$fields(); // [{ fid, name, ttype, value }, ...] wire order

const msg = createStruct("Message", { text: "hi", toType: "USER" });
msg.text = "edited"; // dirty flag set, children propagate
const bytes = encodeStruct(msg);
const back = decodeStruct(bytes, "Message"); // unknown fid/ttype retained
JSON.stringify(back); // lossless envelope { $thrift: 1, struct, fields }
```

## What is implemented

- `ThriftStruct` base class holding a RawField tree (ttype, fid,
  wire order, duplicate fids, unknown fields). Struct subclasses
  with fname/fid accessors are generated lazily at runtime from
  `@evex-dev/linejs-types/thrift` schema metadata — thrift schema
  updates need no code generation. `createStruct`/`fromPlain`
  validate the struct name and init value types; unknown plain
  fields and wrong-typed values throw.
- `$get` / `$set` / `$has` / `$delete` / `$field` / `$fields` /
  `$ttype` / `$structName` / `$dirty` / `$markDirty` / `$markClean` /
  `$clone` / `$equals` / `$freeze` / `$toPlain` / `$toNestedArray` /
  `$serialize`. Unknown-fid writes require an explicit `ttype` (no
  JS inference); container/struct ttypes require a
  ThriftList/ThriftMap/ThriftStruct instance. Assigning
  `null`/`undefined` deletes the field. `$equals` is field-order and
  map-entry-order independent and normalizes enum name/number.
  `$clone` starts clean. `$freeze` freezes the struct and children
  recursively (mutators throw).
- Read: schema-guided decode keeping ttype/order/unknowns, with a
  nesting depth limit; trailing padding after a bare struct is
  tolerated by default (E2EE keychain CBC padding) and rejected
  with `strictTrailing: true`. Unknown ttype with
  known length (UUID=16) keeps raw bytes; VOID is captured as empty
  bytes (binary re-encodes, compact encoding throws — compact has
  no VOID id); unknowable-length unknown ttypes throw instead of
  dropping.
- Write: back through NestedArray into the existing writer.
  Read → write is byte-identical in tests (compact + binary,
  unknown fid, UUID ttype, duplicate fids, empty struct).
- `ThriftList` (Array subclass, `$kind` list/set, `$etype`) and
  `ThriftMap` (Map subclass, `$ktype`/`$vtype`); enum values are
  name strings, i64 is always `bigint`, binary is `Uint8Array`.
  Unknown ttype-11 fields keep bytes; `$field(fid).asString()`
  decodes on demand (lossy). Map keys: enum keys stay numeric (the
  schema carries only the key ttype), and string/binary keys are
  not distinguishable in the schema — valid UTF-8 keys decode to
  string, invalid UTF-8 stays bytes.
- Envelope storage form (`$serialize` / `toJSON` / `fromEnvelope`)
  preserving ttype, unknown fids, order, duplicates, and map key
  types (double NaN/Inf/-0, binary, struct keys). Decoding
  validates the envelope shape. The envelope is spec-dependent:
  enum/binary interpretation is re-derived from the schema.
- TMoreCompact (talk sync sign-on): the decoder emits the raw field
  tree (wire ttypes from the Huffman header, unknown fids retained,
  pseudo-types 16/17 normalized to string) and `decodeTmcStruct`
  applies the schema, matching the compact/binary direct decode.
  No TMC encoder; re-encoding goes through compact.

## Semantics that differ from plain objects

- Accessors are non-enumerable prototype properties: `Object.keys`,
  spread and `Object.entries` see nothing; enumeration is
  `$fields()` / iteration, storage is the envelope.
  `structuredClone` does not preserve a ThriftStruct.
- `"text" in msg` is true for every schema field, present or not.
  `delete msg.text` returns true but does not remove the field —
  use `msg.text = undefined` or `$delete("text")`.
- Dirty tracking: accessor/`$set` writes and container mutators
  (push/pop/shift/unshift/splice/sort/reverse/fill/copyWithin,
  Map set/delete/clear) propagate to all owning parents, including
  a child shared by several parents; removed children stop
  notifying. Direct index assignment (`list[i] = x`),
  `list.length = n`, `delete list[i]`, and in-place `Uint8Array`
  edits cannot be intercepted and do not mark dirty — call
  `$markDirty()` on the list/struct afterwards.
- `ThriftList` derived arrays (`map`/`slice`/`filter`/…) are plain
  Arrays without `$kind`/`$etype` (Symbol.species). Re-setting one
  into a known schema field re-converts it; an unknown fid needs a
  real ThriftList.
- A duplicated fid with two schema names (MentionableBot fid 3)
  reads/writes the same field under both names; `$toPlain` emits
  both, `$field(fid).name` reports the first.

## Out of scope / known residuals

- Unknown-ttype raw-byte capture beyond UUID/VOID (length is
  unknowable for other ttypes; they throw).
- Schema/codec entry-point splitting: importing the thrift layer
  pulls the full schema metadata. No RPC correspondence table
  export.
- `Object.entries` / spread / structuredClone compatibility.

## Benchmark

`node packages/linejs/base/thrift/object/bench.ts` (Node 24.22.1,
Message-shaped 12-field struct x50, best of 5; indicative only,
not CI-run):

- plain DTO read (same 12 fields): 2.16 us/op;
  struct DTO read via accessors: 14.67 us/op
- plain `Object.entries` traversal: 99.44 us/op;
  struct `$fields()` traversal: 68.73 us/op
- struct decode + 1 field read: 29.48 us/op
