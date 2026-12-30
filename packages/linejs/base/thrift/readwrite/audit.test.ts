import { assert, test } from "vite-plus/test";
import { genHeader, type NestedArray, Protocols } from "./declares.ts";
import { TBinaryProtocol, TCompactProtocol } from "./protocol.ts";
import { writeStruct, writeThrift } from "./write.ts";

const hex = (data: Uint8Array): string =>
	Array.from(data)
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");

// Audit A-1: null/undefined container elements desynced the stream.
test("writeStruct throws on null/undefined container elements", () => {
	for (const protocol of [Protocols[3], Protocols[4]]) {
		assert.throws(() =>
			writeStruct([[15, 1, [8, [1, null, 3]]]] as unknown as NestedArray, protocol),
		);
		assert.throws(() =>
			writeStruct([[13, 1, [11, 8, { a: undefined }]]] as unknown as NestedArray, protocol),
		);
		assert.throws(() =>
			writeStruct([[15, 1, [15, [[8, undefined]]]]] as unknown as NestedArray, protocol),
		);
	}
	// Empty struct element emits its STOP instead of nothing.
	const bytes = writeStruct([[15, 1, [12, [[]]]]] as unknown as NestedArray, Protocols[4]);
	assert.equal(hex(bytes), "19" + "1c" + "00" + "00");
});

// Audit A-2: compact header name length >= 128 corrupted the name.
test("genHeader compact round-trips long method names", () => {
	for (const length of [127, 128, 200, 255, 300]) {
		const name = "m".repeat(length);
		const bytes = writeThrift([[8, 1, 1]] as NestedArray, name, Protocols[4]);
		const proto = new TCompactProtocol(bytes);
		assert.equal(proto.readMessageBegin().fname, name);
	}
	assert.equal(hex(genHeader[4]("x")), "8221000178");
});

// Audit A-12/A-11: numeric range checks on write and compact read.
test("protocol writers reject out-of-range values", () => {
	for (const Protocol of [TBinaryProtocol, TCompactProtocol]) {
		const proto = new Protocol();
		assert.throws(() => proto.writeI32(2 ** 40 + 5));
		assert.throws(() => proto.writeI16(40000));
		assert.throws(() => proto.writeByte(300));
		assert.throws(() => proto.writeByte(1.5));
		assert.throws(() => proto.writeI64(2n ** 63n));
		assert.throws(() => proto.writeFieldBegin("", 8, 40000));
		assert.throws(() => proto.writeFieldBegin("", 8, 1.5));
	}
	// Unsigned byte values stay accepted (existing callers).
	const proto = new TBinaryProtocol();
	proto.writeByte(255);
	assert.equal(hex(proto.flush()), "ff");
});

test("compact reader rejects out-of-range i16/i32 and overlong varints", () => {
	// zigzag varint for 2^40
	const big = new TCompactProtocol(Uint8Array.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x40]));
	assert.throws(() => big.readI32());
	const overlong = new TCompactProtocol(new Uint8Array(11).fill(0xff));
	assert.throws(() => overlong.readI64());
});

// Audit A-13: negative size / unknown element nibble.
test("container headers reject negative sizes and unknown types", () => {
	// binary list: etype 8, size -1
	const bin = new TBinaryProtocol(Uint8Array.from([8, 0xff, 0xff, 0xff, 0xff]));
	assert.throws(() => bin.readListBegin());
	// compact list: size 0, etype nibble 15 (undefined)
	const compact = new TCompactProtocol(Uint8Array.from([0x0f]));
	assert.throws(() => compact.readListBegin());
	// compact map: size 1, ktype nibble 15
	const compactMap = new TCompactProtocol(Uint8Array.from([1, 0xf8, 0, 0]));
	assert.throws(() => compactMap.readMapBegin());
	// binary map: unknown ktype with entries
	const binMap = new TBinaryProtocol(Uint8Array.from([99, 8, 0, 0, 0, 1, 0, 0]));
	assert.throws(() => binMap.readMapBegin());
});

// Audit A-15/A-16: skip bool/void, compact writeFieldBegin bool.
test("skip handles compact bool fields and VOID", () => {
	// struct { 1: bool true, 2: i16 5 } compact, then STOP
	const bytes = writeStruct(
		[
			[2, 1, true],
			[6, 2, 5],
		] as NestedArray,
		Protocols[4],
	);
	const proto = new TCompactProtocol(bytes);
	proto.readStructBegin();
	const first = proto.readFieldBegin();
	assert.equal(first.ftype, 2);
	proto.skip(first.ftype);
	const second = proto.readFieldBegin();
	assert.deepEqual([second.fid, second.ftype], [2, 6]);
	assert.equal(proto.readI16(), 5);
	proto.skip(1); // VOID: no bytes
	assert.throws(() => new TCompactProtocol().writeFieldBegin("", 2, 1));
});

// Audit A-18 (writer side): non-numeric map keys are not silently 0.
test("writeStruct throws on non-numeric numeric map keys", () => {
	assert.throws(() =>
		writeStruct([[13, 1, [8, 11, { abc: "x" }]]] as unknown as NestedArray, Protocols[4]),
	);
	assert.throws(() =>
		writeStruct([[13, 1, [10, 11, { "1.5": "x" }]]] as unknown as NestedArray, Protocols[4]),
	);
});

// Audit A-7 (encode side): deep nesting throws instead of overflowing.
test("writeStruct rejects excessive nesting", () => {
	let nested: NestedArray = [[8, 1, 1]] as NestedArray;
	for (let i = 0; i < 300; i++) nested = [[12, 1, nested]] as NestedArray;
	assert.throws(() => writeStruct(nested, Protocols[4]));
});
