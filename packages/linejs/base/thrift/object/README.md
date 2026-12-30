# thrift-object (v4)

Getter-generation design (`line-apk-census/THRIFT-CLASS-DESIGN.md` §7)
on branch `v4-thrift-object`. ThriftStruct is the only thrift value
form: the request path, service layer, sync/push events, and the
client cache all carry ThriftStruct instances. The plain-object path
(and the generated `struct.ts` writers) are removed. Types are
generated into `@evex-dev/linejs-types/struct_types`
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
  updates need no code generation.
- `$get` / `$set` / `$has` / `$delete` / `$field` / `$fields` /
  `$ttype` / `$structName` / `$dirty` / `$markClean` / `$clone` /
  `$equals` / `$toPlain` / `$toNestedArray` / `$serialize`.
  Unknown-fid writes require an explicit `ttype` (no JS inference).
- Read: schema-guided decode keeping ttype/order/unknowns.
  Unknown ttype with known length (UUID=16) keeps raw bytes;
  unknowable-length unknown ttypes throw instead of dropping.
- Write: back through NestedArray into the existing writer.
  Read → write is byte-identical in tests (compact + binary,
  unknown fid, UUID ttype, duplicate fids, empty struct).
- `ThriftList` (Array subclass, `$kind` list/set, `$etype`) and
  `ThriftMap` (Map subclass, `$ktype`/`$vtype`); enum values are
  name strings, i64 is always `bigint`, binary is `Uint8Array`.
  Unknown ttype-11 fields keep bytes; `$field(fid).asString()`
  decodes on demand.
- Envelope storage form (`$serialize` / `toJSON` / `fromEnvelope`)
  preserving ttype, unknown fids, order, and duplicates.
- TMoreCompact (talk sync sign-on): the decoder emits the raw field
  tree (wire ttypes from the Huffman header, unknown fids retained,
  pseudo-types 16/17 normalized to string) and `decodeTmcStruct`
  applies the schema, matching the compact/binary direct decode.
  No TMC encoder; re-encoding goes through compact.
- Request opt-in: `RequestOptions.struct`, and `request()` also
  accepts a `ThriftStruct` as the argument value.

## Out of scope for the prototype

- Type generation automation (interface + fid map + registry for
  all structs). Only hand-written minimal `ProfileStruct` /
  `MessageStruct` views exist.
- Making struct mode the default, service-layer migration,
  linejs-app / legy-mock-proxy follow-up, freeze, entry-point
  bundle splitting.
- `Object.entries` / spread / structuredClone compatibility:
  enumeration is `$fields()` / iteration, storage is the envelope.

## Benchmark

`node packages/linejs/base/thrift/object/bench.ts` (Node 24,
Message-shaped 12-field struct x50, best of 5):

- plain DTO read: 0.88 us/op; struct DTO read: 12.11 us/op
  (per 50 messages; ~0.24 us/message absolute)
- plain `Object.entries` traversal: 39.32 us/op;
  struct `$fields()` traversal: 24.98 us/op
- struct decode + 1 field read: 10.88 us/op
