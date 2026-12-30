import { assert, test } from "vite-plus/test";
import { bytesToHex, hexToBytes } from "../../core/bytes.ts";
import { type NestedArray, Protocols } from "./declares.ts";
import { decodeMessage, decodeStruct, ThriftStruct } from "../object/mod.ts";
import { writeStruct, writeThrift } from "./write.ts";

// Golden vectors captured from the previous thrift@0.25.0 based
// implementation before the in-house protocol replacement.  The wire
// bytes must not change: LINE servers parse them.
const mixed = [
	[2, 1, true],
	[3, 2, -5],
	[4, 3, 1.5],
	[6, 4, -300],
	[8, 5, -123456],
	[10, 6, 618946633287860670n],
	[11, 7, "héllo"],
	[11, 8, Uint8Array.from([0, 255, 16])],
	[
		12,
		9,
		[
			[11, 1, "nested"],
			[8, 2, 42],
		],
	],
	[13, 10, [11, 8, { a: 1, b: -2 }]],
	[14, 11, [11, ["x", "yy"]]],
	[15, 12, [8, [1, 2, 3]]],
	[2, 20, false],
	[8, 100, 7],
] as NestedArray;

const golden: Record<string, string> = {
	"mixed-3-thrift":
		"800100010000000a6d6574686f644e616d650000000002000101030002fb0400033ff8000000000000060004fed4080005fffe1dc00a00060896f0af040c01be0b00070000000668c3a96c6c6f0b00080000000300ff100c00090b0001000000066e65737465640800020000002a000d000a0b08000000020000000161000000010000000162fffffffe0e000b0b0000000200000001780000000279790f000c080000000300000001000000020000000302001400080064000000070000",
	"mixed-3-struct":
		"02000101030002fb0400033ff8000000000000060004fed4080005fffe1dc00a00060896f0af040c01be0b00070000000668c3a96c6c6f0b00080000000300ff100c00090b0001000000066e65737465640800020000002a000d000a0b08000000020000000161000000010000000162fffffffe0e000b0b0000000200000001780000000279790f000c0800000003000000010000000200000003020014000800640000000700",
	"mixed-4-thrift":
		"8221000a6d6574686f644e616d651113fb17000000000000f83f14d70415ff880f16fc86e0c0e0abf89611180668c3a96c6c6f180300ff101c18066e65737465641554001b02850161020162031a28017802797919350204068205c8010e0000",
	"mixed-4-struct":
		"1113fb17000000000000f83f14d70415ff880f16fc86e0c0e0abf89611180668c3a96c6c6f180300ff101c18066e65737465641554001b02850161020162031a28017802797919350204068205c8010e00",
	"empty-3-thrift": "800100010000000a6d6574686f644e616d650000000000",
	"empty-4-thrift": "8221000a6d6574686f644e616d6500",
};

test("in-house protocols produce byte-identical output to thrift@0.25.0", () => {
	for (const key of [3, 4] as const) {
		assert.equal(
			bytesToHex(writeThrift(mixed, "methodName", Protocols[key])),
			golden[`mixed-${key}-thrift`],
		);
		assert.equal(bytesToHex(writeStruct(mixed, Protocols[key])), golden[`mixed-${key}-struct`]);
		assert.equal(
			bytesToHex(writeThrift([], "methodName", Protocols[key])),
			golden[`empty-${key}-thrift`],
		);
		assert.equal(writeStruct([], Protocols[key]).length, 0);
	}
});

test("in-house protocols read back the golden bytes", () => {
	for (const key of [3, 4] as const) {
		const parsed = decodeMessage(
			hexToBytes(golden[`mixed-${key}-thrift`]),
			undefined,
			Protocols[key],
		);
		assert.equal(parsed._info.fname, "methodName");
		const data = parsed.data;
		assert.equal(data.$get(1), true);
		assert.equal(data.$get(2), -5);
		assert.equal(data.$get(3), 1.5);
		assert.equal(data.$get(4), -300);
		assert.equal(data.$get(5), -123456);
		assert.equal(data.$get(6), 618946633287860670n);
		// Unnamed decode keeps string fields as bytes.
		assert.equal(data.$field(7)?.asString(), "héllo");
		assert.deepEqual([...(data.$get(8) as Uint8Array)], [0, 255, 16]);
		assert.equal((data.$get(9) as ThriftStruct).$field(1)?.asString(), "nested");
		assert.deepEqual(Object.fromEntries(data.$get(10) as Map<string, number>), { a: 1, b: -2 });
		assert.deepEqual(
			[...(data.$get(11) as Uint8Array[])].map((b) => new TextDecoder().decode(b)),
			["x", "yy"],
		);
		assert.deepEqual([...(data.$get(12) as number[])], [1, 2, 3]);
		assert.equal(data.$get(20), false);
		assert.equal(data.$get(100), 7);

		const struct = decodeStruct(
			hexToBytes(golden[`mixed-${key}-struct`]),
			undefined,
			Protocols[key],
		);
		assert.equal(struct.$get(6), 618946633287860670n);
	}
});

test("compact protocol handles collections larger than 14 elements", () => {
	const value = [[15, 1, [8, Array.from({ length: 20 }, (_, i) => i)]]] as NestedArray;
	for (const key of [3, 4] as const) {
		const parsed = decodeStruct(writeStruct(value, Protocols[key]), undefined, Protocols[key]);
		assert.deepEqual(
			[...(parsed.$get(1) as number[])],
			Array.from({ length: 20 }, (_, i) => i),
		);
	}
});
