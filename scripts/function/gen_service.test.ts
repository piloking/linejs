import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { extractMethodNames } from "./gen_service.ts";

test("extract dedupes across quote styles, keeps order, skips comments", () => {
	const input = [
		'# "sendMessage" in a comment',
		'"""docstring mentions "getProfile"""',
		"a = 'sendMessage'",
		'b = "sendMessage"',
		"c = 'getProfile'",
		'd = "notAnRpc"',
	].join("\n");
	const { square, names } = extractMethodNames(input);
	assert.equal(square, false);
	assert.deepEqual(names, ["sendMessage", "getProfile"]);
});
