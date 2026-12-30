import { assert, test } from "vite-plus/test";
import { BaseClient } from "./mod.ts";

test("jsonReplacer handles null, redacts token keys, anchors mid matching", () => {
	const out = JSON.parse(
		JSON.stringify(
			{
				a: null,
				authToken: "SECRET",
				refreshToken: "SECRET2",
				mid: `u${"0".repeat(32)}`,
				text: `see u${"0".repeat(32)} here`,
				map: new Map([["k", "v"]]),
			},
			BaseClient.jsonReplacer,
		),
	);
	assert.deepEqual(out.a, null);
	assert.deepEqual(out.authToken, "[AuthToken]");
	assert.deepEqual(out.refreshToken, "[AuthToken]");
	assert.deepEqual(out.mid, "[U mid]");
	assert.include(out.text, "see u");
	assert.deepEqual(out.map, { k: "v" });
});

test("getReqseq sanitizes corrupt stored values", async () => {
	const base = new BaseClient({ device: "DESKTOPWIN" });
	await base.storage.set("reqseq", { talk: "x" } as never);
	assert.deepEqual(await base.getReqseq(), 0);
	assert.deepEqual(await base.getReqseq(), 1);
});
