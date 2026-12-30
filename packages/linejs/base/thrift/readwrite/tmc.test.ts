import { assert, test } from "vite-plus/test";
import { decodeStruct, decodeTmcStruct, encodeStruct } from "../object/mod.ts";
import { TMoreCompactProtocol } from "./tmc.ts";

/**
 * Minimal TMC encoder for tests (the library ships decode only).
 * Field form: [fid, ttype, value]; struct values are field arrays,
 * list/set values are [etype, items], map values are
 * [ktype, vtype, entries]. ttype 16 values are absolute string ids
 * (delta-encoded against the running id), ttype 17 values are
 * string-table indexes. Fields must be in ascending fid order, as
 * the bitmap body format dictates.
 */
type TestField = [number, number, unknown];

const HUFFMAN: Record<number, string> = {
	2: "1011",
	3: "10101001",
	4: "10101000",
	6: "1010111",
	8: "01",
	10: "00",
	11: "10100",
	12: "1101",
	13: "1010110",
	14: "1010101",
	15: "1100",
	16: "111",
	17: "100",
};

const COMPACT_NIBBLE: Record<number, number> = {
	2: 2,
	3: 3,
	6: 4,
	8: 5,
	10: 6,
	4: 7,
	11: 8,
	15: 9,
	14: 10,
	13: 11,
	12: 12,
};

function varint(value: bigint): number[] {
	const out: number[] = [];
	let rest = value;
	do {
		let byte = Number(rest & 0x7fn);
		rest >>= 7n;
		if (rest !== 0n) byte |= 0x80;
		out.push(byte);
	} while (rest !== 0n);
	return out;
}

function zigzag(value: bigint): number[] {
	return varint((value << 1n) ^ (value >> 63n));
}

function collectTypes(fields: TestField[], out: number[]): void {
	for (const [, ttype, value] of fields) {
		out.push(ttype);
		collectValueTypes(ttype, value, out);
	}
}

function collectValueTypes(ttype: number, value: unknown, out: number[]): void {
	if (ttype === 12) {
		collectTypes(value as TestField[], out);
	} else if (ttype === 14 || ttype === 15) {
		const [etype, items] = value as [number, unknown[]];
		for (const item of items) collectValueTypes(etype, item, out);
	} else if (ttype === 13) {
		const [ktype, vtype, entries] = value as [number, number, [unknown, unknown][]];
		for (const [key, entryValue] of entries) {
			collectValueTypes(ktype, key, out);
			collectValueTypes(vtype, entryValue, out);
		}
	}
}

interface EncodeState {
	lastStringId: bigint;
}

function encodeValue(ttype: number, value: unknown, state: EncodeState, out: number[]): void {
	switch (ttype) {
		case 2:
			out.push(...varint(value ? 1n : 0n));
			break;
		case 3:
			out.push((value as number) & 0xff);
			break;
		case 4: {
			const buffer = new ArrayBuffer(8);
			new DataView(buffer).setFloat64(0, value as number, true);
			out.push(...new Uint8Array(buffer));
			break;
		}
		case 6:
		case 8:
		case 10:
			out.push(...zigzag(BigInt(value as number | bigint)));
			break;
		case 11: {
			const bytes =
				typeof value === "string" ? new TextEncoder().encode(value) : (value as Uint8Array);
			out.push(...varint(BigInt(bytes.length)), ...bytes);
			break;
		}
		case 12:
			encodeStructBody(value as TestField[], state, out);
			break;
		case 14:
		case 15: {
			const [etype, items] = value as [number, unknown[]];
			const nibble = COMPACT_NIBBLE[etype] ?? etype;
			if (items.length < 15) {
				out.push((items.length << 4) | nibble);
			} else {
				out.push(0xf0 | nibble, ...varint(BigInt(items.length)));
			}
			for (const item of items) encodeValue(etype, item, state, out);
			break;
		}
		case 13: {
			const [ktype, vtype, entries] = value as [number, number, [unknown, unknown][]];
			out.push(...varint(BigInt(entries.length)));
			if (entries.length > 0) {
				out.push(((COMPACT_NIBBLE[ktype] ?? ktype) << 4) | (COMPACT_NIBBLE[vtype] ?? vtype));
				for (const [key, entryValue] of entries) {
					encodeValue(ktype, key, state, out);
					encodeValue(vtype, entryValue, state, out);
				}
			}
			break;
		}
		case 16: {
			const id = BigInt(value as number | bigint);
			out.push(...zigzag(id - state.lastStringId));
			state.lastStringId = id;
			break;
		}
		case 17:
			out.push(...varint(BigInt(value as number)));
			break;
		default:
			// Raw bytes passthrough, for crafting unknown-nibble cases
			// the decoder must reject before reading the value.
			if (value instanceof Uint8Array) {
				out.push(...value);
				break;
			}
			throw new Error(`test encoder: unhandled ttype ${ttype}`);
	}
}

function encodeStructBody(fields: TestField[], state: EncodeState, out: number[]): void {
	let bitmap = 0n;
	for (const [fid] of fields) bitmap |= 1n << BigInt(fid);
	out.push(...varint(bitmap));
	for (const [, ttype, value] of fields) {
		encodeValue(ttype, value, state, out);
	}
}

function encodeTmc(fields: TestField[], stringTable: string[] = []): Uint8Array {
	const types: number[] = [];
	collectTypes(fields, types);
	const bits = types.map((type) => HUFFMAN[type]).join("");
	const header: number[] = [];
	for (let i = 0; i < bits.length; i += 8) {
		header.push(parseInt(bits.slice(i, i + 8).padEnd(8, "0"), 2));
	}
	const out: number[] = [0, 0, 0, ...varint(BigInt(header.length)), ...header];
	out.push(...varint(BigInt(stringTable.length)));
	for (const entry of stringTable) {
		out.push(entry.charCodeAt(0));
		for (let i = 1; i < entry.length; i += 2) {
			out.push(parseInt(entry.slice(i, i + 2), 16));
		}
	}
	encodeStructBody(fields, { lastStringId: 0n }, out);
	return Uint8Array.from(out);
}

const MID = "u0123456789abcdef0123456789abcdef";

function messageTmc(): Uint8Array {
	return encodeTmc(
		[
			[1, 17, 0], // from: string table reference
			[2, 16, 1234567890123456789n], // to: string id delta
			[3, 8, 2], // toType: MIDType.GROUP
			[5, 10, 9007199254740993n], // createdTime: beyond 2^53
			[10, 11, "hello"],
			[
				11,
				12,
				[
					[1, 11, "title"],
					[3, 4, 35.681236],
				],
			], // location
			[14, 2, true], // hasContent
			[18, 13, [11, 11, [["KEY", "value"]]]], // contentMetadata
			[19, 3, -1], // sessionId: signed byte
			[20, 15, [11, [Uint8Array.of(1, 2, 3), Uint8Array.of(0xff, 0xfe)]]], // chunks
			[40, 11, "unknown-field"], // unknown fid, string
			[41, 10, 42n], // unknown fid, i64
			[42, 6, -1234], // unknown fid, i16
		],
		[MID],
	);
}

test("tmc — raw decoder emits fid/ttype tree in wire order, unknown fids kept", () => {
	const fields = TMoreCompactProtocol.decode(messageTmc());
	assert.deepEqual(
		fields.map((f) => [f.fid, f.ttype]),
		[
			[1, 11], // 17 normalized to string
			[2, 11], // 16 normalized to string
			[3, 8],
			[5, 10],
			[10, 11],
			[11, 12],
			[14, 2],
			[18, 13],
			[19, 3],
			[20, 15],
			[40, 11],
			[41, 10],
			[42, 6],
		],
	);
	assert.strictEqual(fields[0].value, MID);
	assert.strictEqual(fields[1].value, "1234567890123456789");
	assert.strictEqual(fields[3].value, 9007199254740993n);
});

test("tmc — schema-driven decodeTmcStruct matches compact direct decode", () => {
	const msg = decodeTmcStruct(messageTmc(), "Message") as unknown as Record<string, unknown> &
		ReturnType<typeof decodeTmcStruct<"Message">>;
	assert.strictEqual(msg.from, MID);
	assert.strictEqual(msg.to, "1234567890123456789");
	assert.strictEqual(msg.toType, "GROUP"); // enum name
	assert.strictEqual(msg.createdTime, 9007199254740993n); // i64 bigint, exact
	assert.strictEqual(msg.text, "hello");
	assert.strictEqual(msg.hasContent, true);
	assert.strictEqual(msg.sessionId, -1);
	const location = msg.location as { title?: string; latitude?: number };
	assert.strictEqual(location.title, "title");
	assert.strictEqual(location.latitude, 35.681236);
	const metadata = msg.contentMetadata as Map<string, string>;
	assert.strictEqual(metadata.get("KEY"), "value");
	const chunks = msg.chunks as Uint8Array[];
	assert.deepEqual(Array.from(chunks[0]), [1, 2, 3]);
	assert.deepEqual(Array.from(chunks[1]), [0xff, 0xfe]);
	// Unknown fids are retained with their wire ttypes; the string
	// one stays bytes (no schema to call it a string).
	assert.strictEqual(msg.$ttype(40), 11);
	assert.strictEqual(msg.$field(40)?.name, undefined);
	assert.strictEqual(msg.$field(40)?.asString(), "unknown-field");
	assert.strictEqual(msg.$get(41), 42n);
	assert.strictEqual(msg.$ttype(42), 6);
	assert.strictEqual(msg.$get(42), -1234);
	assert.deepEqual(
		msg.$fields().map((f) => f.fid),
		[1, 2, 3, 5, 10, 11, 14, 18, 19, 20, 40, 41, 42],
	);
	// Re-encode to compact and decode directly: same envelope.
	const back = decodeStruct(encodeStruct(msg), "Message");
	assert.deepEqual(back.$serialize(), msg.$serialize());
	assert.isTrue(msg.$equals(back));
});

test("tmc — string id delta accumulates across fields", () => {
	const fields = TMoreCompactProtocol.decode(
		encodeTmc([
			[1, 16, 100n],
			[2, 16, 90n], // negative delta
			[3, 16, 90n],
		]),
	);
	assert.deepEqual(
		fields.map((f) => f.value),
		["100", "90", "90"],
	);
});

test("tmc — empty struct, empty map/list get schema container types", () => {
	const empty = decodeTmcStruct(encodeTmc([]), "Message");
	assert.deepEqual(empty.$fields(), []);
	const msg = decodeTmcStruct(
		encodeTmc([
			[18, 13, [11, 11, []]], // contentMetadata: empty map, no type byte
			[20, 15, [11, []]], // chunks: empty list
		]),
		"Message",
	) as unknown as Record<string, unknown> & {
		$serialize(): unknown;
	};
	const metadata = msg.contentMetadata as Map<string, string> & {
		$ktype: number;
		$vtype: number;
	};
	assert.strictEqual(metadata.size, 0);
	assert.strictEqual(metadata.$ktype, 11);
	assert.strictEqual(metadata.$vtype, 11);
	const back = decodeStruct(encodeStruct(msg as never), "Message");
	assert.deepEqual(back.$serialize(), msg.$serialize());
});

test("tmc — unknown ttype nibble throws instead of dropping", () => {
	// List element nibble 0 and map key nibble 0 have no TMC meaning;
	// their encoded length is unknowable, so capture is impossible.
	assert.throws(() => TMoreCompactProtocol.decode(encodeTmc([[1, 15, [0, []]]])), /unknown ttype/);
	assert.throws(
		() => TMoreCompactProtocol.decode(encodeTmc([[1, 13, [0, 11, [[Uint8Array.of(1), "v"]]]]])),
		/unknown ttype/,
	);
});

test("tmc — corrupt input throws (trailing, truncated, bad table index)", () => {
	const good = messageTmc();
	const trailing = Uint8Array.from([...good, 0]);
	assert.throws(() => TMoreCompactProtocol.decode(trailing), /trailing/);
	assert.throws(
		() => TMoreCompactProtocol.decode(good.subarray(0, good.length - 1)),
		/end of buffer|out of range|exhausted/,
	);
	assert.throws(() => TMoreCompactProtocol.decode(encodeTmc([[1, 17, 0]])), /string table index/);
	// Compact bytes are not TMC: the push fallback relies on this.
	assert.throws(() =>
		TMoreCompactProtocol.decode(Uint8Array.from([0x82, 0x21, 0x00, 0x04, 0x73, 0x79, 0x6e, 0x63])),
	);
});

// Audit A-23: bitmap fid beyond i16 must not decode (it would
// truncate on compact/binary re-encode).
test("tmc rejects fid beyond i16", () => {
	assert.throws(() => TMoreCompactProtocol.decode(encodeTmc([[40000, 8, 1]])), /fid out of range/);
});
