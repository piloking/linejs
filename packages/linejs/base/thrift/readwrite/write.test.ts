import { assert, test } from "vite-plus/test";
import { writeStruct, writeThrift } from "./write.ts";
import { decodeMessage, decodeStruct } from "../object/mod.ts";
import { type NestedArray, Protocols } from "./declares.ts";

// Thrift type id for I64.
const I64 = 10;

const hex = (data: Uint8Array): string =>
	Array.from(data)
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");

const i64Field = (fid: number, value: bigint): NestedArray => [[I64, fid, value]] as NestedArray;

// Regression for #193: bigint I64 fields (e.g. a message ID in talk.react)
// were passed to node-int64 as a decimal string, which the library parses as
// hex, silently corrupting the value and making LINE return MESSAGE_NOT_FOUND.
test("writeThrift round-trips a large bigint I64 without corruption", () => {
	// 618946633287860670 > Number.MAX_SAFE_INTEGER, taken straight from #193.
	const messageId = 618946633287860670n;
	for (const protocol of [Protocols[3], Protocols[4]]) {
		const bytes = writeThrift(i64Field(1, messageId), "react", protocol);
		const parsed = decodeMessage(bytes, undefined, protocol);
		assert.deepEqual(parsed.data.$get(1), messageId);
	}
});

test("writeStruct encodes the exact 64-bit big-endian I64 octets", () => {
	// Binary protocol writes the field header (0a=I64, 0001=fid) followed by
	// the raw 8 bytes and a trailing field stop (00). The corrupt decimal-as-hex
	// path produced different bytes, so this pins the correct wire encoding.
	const bytes = writeStruct(i64Field(1, 618946633287860670n), Protocols[3]);
	assert.deepEqual(hex(bytes), "0a0001" + "0896f0af040c01be" + "00");
});

test("writeStruct encodes negative I64 as two's complement", () => {
	// asUintN(64) keeps negative I64 values correct (full 0xff.. byte fill)
	// rather than zero-extending the low 32 bits.
	const bytes = writeStruct(i64Field(1, -5n), Protocols[3]);
	assert.deepEqual(hex(bytes), "0a0001" + "fffffffffffffffb" + "00");
});

test("writeThrift round-trips a small bigint I64", () => {
	// i64 fields always decode as bigint in ThriftStruct.
	const bytes = writeThrift(i64Field(1, 5n), "x", Protocols[4]);
	const parsed = decodeMessage(bytes, undefined, Protocols[4]);
	assert.deepEqual(parsed.data.$get(1), 5n);
});

// Regression: the reader interpreted raw two's-complement octets as an
// unsigned hex number, so negative I64 values came back as huge positives.
test("writeThrift round-trips a negative I64", () => {
	for (const protocol of [Protocols[3], Protocols[4]]) {
		const bytes = writeThrift(i64Field(1, -5n), "x", protocol);
		const parsed = decodeMessage(bytes, undefined, protocol);
		assert.deepEqual(parsed.data.$get(1), -5n);
	}
});

// Regression: bigint I64 was only accepted for top-level fields; list/set/map
// elements went through writeValue_, which rejected them with a TypeError.
test("writeStruct encodes bigint I64 inside collections", () => {
	const bytes = writeStruct([[15, 1, [10, [618946633287860670n]]]] as NestedArray, Protocols[3]);
	const parsed = decodeStruct(bytes, undefined, Protocols[3]);
	assert.deepEqual([...(parsed.$get(1) as bigint[])], [618946633287860670n]);
});

test("writeStruct encodes BYTE and I16 fields", () => {
	// Binary protocol: field header (03/06 + fid) then value bytes.
	const bytes = writeStruct(
		[
			[3, 1, 255],
			[6, 2, 300],
			[8, 3, 7],
		] as NestedArray,
		Protocols[3],
	);
	assert.deepEqual(hex(bytes), "030001ff" + "060002012c" + "08000300000007" + "00");
	// BYTE is signed on the wire: 255 decodes as -1.
	const parsed = decodeStruct(bytes, undefined, Protocols[3]);
	assert.deepEqual([parsed.$get(1), parsed.$get(2), parsed.$get(3)], [-1, 300, 7]);
});

test("writeStruct round-trips BYTE and I16 collection elements", () => {
	const bytes = writeStruct(
		[
			[15, 1, [3, [1, 2, 3]]],
			[14, 2, [6, [300, -1]]],
		] as NestedArray,
		Protocols[3],
	);
	const parsed = decodeStruct(bytes, undefined, Protocols[3]);
	assert.deepEqual([...(parsed.$get(1) as number[])], [1, 2, 3]);
	assert.deepEqual([...(parsed.$get(2) as number[])], [300, -1]);
});

test("writeStruct accepts numeric BOOL fields and elements", () => {
	const bytes = writeStruct(
		[
			[2, 1, 1],
			[14, 2, [2, [true, 0]]],
		] as NestedArray,
		Protocols[3],
	);
	const parsed = decodeStruct(bytes, undefined, Protocols[3]);
	assert.deepEqual(parsed.$get(1), true);
	assert.deepEqual([...(parsed.$get(2) as boolean[])], [true, false]);
});

// LiffContext union fid 1 (LiffNoneContext, empty struct) must reach
// the wire: omitting it leaves an empty union the server rejects
// with TApplicationException PROTOCOL_ERROR "Unrecognized type 0".
test("writeStruct emits empty-struct union slot with [null] sentinel", () => {
	const bytes = writeStruct([[12, 2, [[12, 1, [null]]]]] as NestedArray, Protocols[4]);
	// fid2 struct header, fid1 struct header (0x1c), inner STOP,
	// union STOP, outer STOP.
	assert.include(hex(bytes), "1c00");
	const parsed = decodeStruct(bytes, undefined, Protocols[4]);
	assert.deepEqual((parsed.$get(2) as { $toPlain(): unknown }).$toPlain(), { 1: {} });
	const empty = writeStruct([[12, 2, [[12, 1, []]]]] as NestedArray, Protocols[4]);
	assert.notInclude(hex(empty), "1c");
});
