import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { parseFlags, renderThriftModule } from "./tool.ts";
import { parseThrift } from "./parser.ts";

test("tool flags reject silent no-ops and empty paths", () => {
	assert.throws(() => parseFlags(["--input=/x.thrift"]), /together/);
	assert.throws(() => parseFlags(["--thrift=/x.ts"]), /together/);
	assert.throws(() => parseFlags(["positional"]), /positional/);
	assert.throws(() => parseFlags(["--type="]), /non-empty/);
	assert.throws(() => parseFlags([]), /nothing to do/);
	assert.deepEqual(parseFlags(["--type=/tmp/t.ts"]), { type: "/tmp/t.ts" });
});

test("renderThriftModule matches committed format and parseEnum is total", () => {
	const rendered = renderThriftModule({ Foo: { "0": "A" } });
	assert.match(rendered, /type LooseType = any;/);
	assert.match(rendered, /\[name\]\?\.\[value\] \?\? null/);
});

test("parser keeps binary markers and nested containers", () => {
	const schema = parseThrift(`
		struct Inner { 1: binary data }
		struct Outer {
			1: list<list<Inner>> matrix,
			2: map<string, list<binary>> blobs,
			3: binary raw,
			4: set<i32> ids
		}
		enum Color { RED = 0 }
	`);
	assert.deepEqual(schema.Inner, [{ fid: 1, name: "data", type: 11, binary: true }]);
	const outer = schema.Outer as Record<string, unknown>[];
	assert.deepEqual(outer[0], { fid: 1, name: "matrix", list: 15, elem: { list: "Inner" } });
	assert.deepEqual(outer[1], {
		fid: 2,
		name: "blobs",
		key: 11,
		map: 15,
		value: { list: 11, binary: true },
	});
	assert.deepEqual(outer[2], { fid: 3, name: "raw", type: 11, binary: true });
	assert.deepEqual(outer[3], { fid: 4, name: "ids", set: 8 });
	assert.deepEqual(schema.Color, { "0": "RED" });
});
