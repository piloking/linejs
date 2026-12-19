import { assert, test } from "vite-plus/test";
import {
	base64ToBytes,
	bigIntToBytes,
	bytesToBase64,
	bytesToBase64Url,
	bytesToBigInt,
	bytesToHex,
	concatBytes,
	hexToBytes,
	isBinary,
	randomBytes,
	timingSafeEqualBytes,
	utf8Decode,
	utf8Encode,
} from "./bytes.ts";

test("utf8 round-trip matches Buffer", () => {
	for (const str of ["", "hello", "héllo", "日本語", "🎉"]) {
		assert.deepEqual(utf8Encode(str), new Uint8Array(Buffer.from(str, "utf8")));
		assert.equal(utf8Decode(utf8Encode(str)), str);
	}
});

test("hex round-trip matches Buffer", () => {
	const bytes = Uint8Array.from([0, 1, 15, 16, 255, 171]);
	assert.equal(bytesToHex(bytes), Buffer.from(bytes).toString("hex"));
	assert.deepEqual(hexToBytes("00010f10ffab"), bytes);
	assert.deepEqual(hexToBytes("abc"), Uint8Array.from([0x0a, 0xbc]));
});

test("base64 round-trip matches Buffer", () => {
	for (const length of [0, 1, 2, 3, 100]) {
		const bytes = randomBytes(length);
		assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString("base64"));
		assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
		assert.equal(bytesToBase64Url(bytes), Buffer.from(bytes).toString("base64url"));
		assert.deepEqual(base64ToBytes(bytesToBase64Url(bytes)), bytes);
	}
});

test("concatBytes and isBinary", () => {
	assert.deepEqual(
		concatBytes([Uint8Array.of(1, 2), new Uint8Array(0), Uint8Array.of(3)]),
		Uint8Array.of(1, 2, 3),
	);
	assert.equal(isBinary(utf8Encode("text")), false);
	assert.equal(isBinary(Uint8Array.from([0xff, 0xfe])), true);
});

test("timingSafeEqualBytes", () => {
	assert.equal(timingSafeEqualBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 2)), true);
	assert.equal(timingSafeEqualBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 3)), false);
	assert.equal(timingSafeEqualBytes(Uint8Array.of(1), Uint8Array.of(1, 2)), false);
});

test("bigint byte conversion", () => {
	assert.equal(bytesToBigInt(Uint8Array.from([0x01, 0x00])), 256n);
	assert.deepEqual(bigIntToBytes(256n, 4), Uint8Array.from([0, 0, 1, 0]));
	assert.equal(bytesToBigInt(bigIntToBytes(618946633287860670n, 8)), 618946633287860670n);
});

test("randomBytes length and chunking", () => {
	assert.equal(randomBytes(0).length, 0);
	assert.equal(randomBytes(70000).length, 70000);
});
