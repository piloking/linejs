# Thrift layer

v4: thrift values are `ThriftStruct` instances (see
[`object/README.md`](./object/README.md)). The plain-object read /
rename path and the generated `struct.ts` writers are deleted.

```ts
import {
	createStruct,
	decodeMessage,
	encodeMessage,
	Protocols,
} from "@evex-dev/linejs/thrift";

const req = createStruct("Message", { text: "hi", toType: "USER" });
const bytes = encodeMessage(req, "sendMessage", Protocols[4]);
const res = decodeMessage(responseBytes, "sendMessage_result", Protocols[4]);
res.data.$fields(); // wire order, unknown fids/ttypes retained
```

Layout:

- `object/mod.ts` — `ThriftStruct` / `ThriftList` / `ThriftMap`,
  schema-driven decode (compact/binary/TMoreCompact), envelope
  storage form, plain init conversion.
- `readwrite/protocol.ts` — in-house TBinary/TCompact protocols.
- `readwrite/write.ts` — NestedArray writer (low-level, hand-built
  payloads).
- `readwrite/tmc.ts` — TMoreCompact decoder (decode only).
- `readwrite/declares.ts` — `Protocols`, `NestedArray`, message
  header generation.
