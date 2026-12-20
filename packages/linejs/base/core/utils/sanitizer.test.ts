import { assert, test } from "vite-plus/test";
import { isMalformedCharCodeUnit, sanitizeDisplayText } from "./sanitizer.ts";

const REPLACEMENT = "\u202f";
const COMBINING = "\u0301"; // combining acute, GCB Extend

test("malformed runs up to the threshold pass through", () => {
	assert.deepEqual(sanitizeDisplayText("a" + COMBINING.repeat(30)), "a" + COMBINING.repeat(30));
	assert.deepEqual(sanitizeDisplayText("hello"), "hello");
	assert.deepEqual(sanitizeDisplayText(""), "");
});

test("the 31st malformed char is replaced, then counting restarts", () => {
	assert.deepEqual(
		sanitizeDisplayText("a" + COMBINING.repeat(31)),
		"a" + COMBINING.repeat(30) + REPLACEMENT,
	);
	assert.deepEqual(
		sanitizeDisplayText(COMBINING.repeat(62)),
		COMBINING.repeat(30) + REPLACEMENT + COMBINING.repeat(30) + REPLACEMENT,
	);
	assert.deepEqual(
		sanitizeDisplayText(COMBINING.repeat(100)),
		(COMBINING.repeat(30) + REPLACEMENT).repeat(3) + COMBINING.repeat(7),
	);
});

test("documented example string from the Android investigation", () => {
	// a + 32 BMP combining marks; the 31st (U+05A6) becomes U+202F.
	const input =
		"a\u0711\u0730\u0731\u0732\u0733\u0734\u0735\u0736\u0737\u0738\u0739\u073a\u073b\u073c" +
		"\u073e\u073f\u0740\u0741\u0742\u0743\u0744\u0745\u074a\u0a48\u0a48\u0b3c\u0e34\u0e3a" +
		"\u2de3\u2de8\u05a6\u0598";
	const expected = input.slice(0, -2) + REPLACEMENT + "\u0598";
	assert.deepEqual(sanitizeDisplayText(input), expected);
});

test("threshold 0 means 30, custom thresholds apply", () => {
	assert.deepEqual(
		sanitizeDisplayText(COMBINING.repeat(31), { threshold: 0 }),
		COMBINING.repeat(30) + REPLACEMENT,
	);
	assert.deepEqual(
		sanitizeDisplayText(COMBINING.repeat(5), { threshold: 2 }),
		COMBINING.repeat(2) + REPLACEMENT + COMBINING.repeat(2),
	);
});

test("negative threshold blanks the 14 Arabic marks instead", () => {
	const marks =
		"\u08e3\u08e4\u08e6\u08e7\u08e8\u08e9\u08ed\u08ee\u08ef\u08f0\u08f1\u08f2\u08f6\u08f9";
	assert.deepEqual(sanitizeDisplayText(`x${marks}y`, { threshold: -1 }), `x${" ".repeat(14)}y`);
	// No run limiting in this mode.
	assert.deepEqual(
		sanitizeDisplayText(COMBINING.repeat(100), { threshold: -1 }),
		COMBINING.repeat(100),
	);
});

test("whitespace runs are limited to 100", () => {
	assert.deepEqual(sanitizeDisplayText(" ".repeat(100)), " ".repeat(100));
	assert.deepEqual(sanitizeDisplayText(" ".repeat(101)), " ".repeat(100) + REPLACEMENT);
	assert.deepEqual(
		sanitizeDisplayText(" ".repeat(202)),
		" ".repeat(100) + REPLACEMENT + " ".repeat(100) + REPLACEMENT,
	);
	// Mixed White_Space counts together; U+202F itself resets the run.
	assert.deepEqual(sanitizeDisplayText("\u3000".repeat(101)), "\u3000".repeat(100) + REPLACEMENT);
	const withReset = " ".repeat(60) + REPLACEMENT + " ".repeat(60);
	assert.deepEqual(sanitizeDisplayText(withReset), withReset);
});

test("Android gaps are reproduced: supplementary plane, Prepend, Jamo", () => {
	// UTF-16 scanning: variation selector supplement is never counted.
	const vs = "a" + "\u{e0100}".repeat(1000);
	assert.deepEqual(sanitizeDisplayText(vs), vs);
	const prepend = "\u0600".repeat(1000) + "a";
	assert.deepEqual(sanitizeDisplayText(prepend), prepend);
	const jamo = "\u115f" + "\u1160".repeat(1000);
	assert.deepEqual(sanitizeDisplayText(jamo), jamo);
	// Mc spacing mark with GCB Other (U+102C) is not counted.
	const myanmar = "a" + "\u102c".repeat(100);
	assert.deepEqual(sanitizeDisplayText(myanmar), myanmar);
});

test("isMalformedCharCodeUnit covers the documented set", () => {
	assert.isTrue(isMalformedCharCodeUnit(0x0301)); // Extend
	assert.isTrue(isMalformedCharCodeUnit(0x200d)); // ZWJ
	assert.isTrue(isMalformedCharCodeUnit(0x200c)); // ZWNJ (Extend)
	assert.isTrue(isMalformedCharCodeUnit(0x0a81)); // Gujarati block
	assert.isTrue(isMalformedCharCodeUnit(0x08e3)); // Arabic Extended-A block
	assert.isTrue(isMalformedCharCodeUnit(0x301a)); // extra
	assert.isTrue(isMalformedCharCodeUnit(0x0000)); // Control
	assert.isTrue(isMalformedCharCodeUnit(0xfe0f)); // variation selector
	assert.isFalse(isMalformedCharCodeUnit(0x0061)); // a
	assert.isFalse(isMalformedCharCodeUnit(0x000a)); // LF
	assert.isFalse(isMalformedCharCodeUnit(0x000d)); // CR
	assert.isFalse(isMalformedCharCodeUnit(0x0600)); // Prepend
	assert.isFalse(isMalformedCharCodeUnit(0x102c)); // Mc exception
	assert.isFalse(isMalformedCharCodeUnit(0xdb40)); // high surrogate
	assert.isFalse(isMalformedCharCodeUnit(0xdd00)); // low surrogate
});

test("length never changes and normal text is untouched", () => {
	const text = "こんにちは、世界！\n次の行です。😀";
	assert.deepEqual(sanitizeDisplayText(text), text);
	const long = COMBINING.repeat(500) + " ".repeat(500);
	assert.deepEqual(sanitizeDisplayText(long).length, long.length);
});
