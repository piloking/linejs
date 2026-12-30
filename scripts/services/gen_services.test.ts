import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { parseArgs, shortDirName, validateManifest } from "./gen_services.ts";

test("manifest without methods is an error, not every RPC", () => {
	assert.throws(
		() => validateManifest({ NewService: { endpoint: "/x", protocolType: 1 } }),
		/methods/,
	);
	// SKIP_LIST entries are exempt.
	validateManifest({ TalkService: { endpoint: "/x", protocolType: 1 } });
	validateManifest({
		ShopService: { endpoint: "/x", protocolType: 1, methods: ["getProduct"] },
	});
});

test("manifest validation rejects injection and duplicates", () => {
	assert.throws(
		() =>
			validateManifest({
				ShopService: { endpoint: '/x"', protocolType: 1, methods: [] },
			}),
		/endpoint/,
	);
	assert.throws(
		() =>
			validateManifest({
				ShopService: { endpoint: "/x", protocolType: 1, methods: ["a", "a"] },
			}),
		/duplicate/,
	);
	assert.throws(
		() =>
			validateManifest({
				ShopService: { endpoint: "/x", protocolType: 1, methods: ["constructor"] },
			}),
		/invalid method/,
	);
});

test("args require values", () => {
	assert.throws(() => parseArgs(["--manifest"]), /needs a path/);
	assert.throws(() => parseArgs(["--manifest", "--apply"]), /needs a path/);
	assert.throws(() => parseArgs(["--service"]), /needs a name/);
});

test("shortDirName keeps livetalk", () => {
	assert.equal(shortDirName("SquareLiveTalkService"), "livetalk");
	assert.equal(shortDirName("ShopService"), "shop");
});
