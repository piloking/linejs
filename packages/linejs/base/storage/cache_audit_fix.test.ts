import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { MemoryCacheStorage } from "./cache.ts";
import { MemoryStorage } from "./memory.ts";

test("C-07 migrate clears stale target records; KV-only target rejected", async () => {
	const source = new MemoryCacheStorage();
	await source.set("cache:accountMid", "u-a");
	await source.putRecord("chats", { key: "c1" });
	const target = new MemoryCacheStorage();
	await target.set("staleKv", "x");
	await target.putRecord("chats", { key: "b-stale" });
	await source.migrate(target);
	assert.equal(await target.get("staleKv"), undefined);
	assert.equal(await target.getRecord("chats", "b-stale"), undefined);
	assert.isOk(await target.getRecord("chats", "c1"));
	await assertRejects(() => source.migrate(new MemoryStorage()));
});

test("C-26/C-28 scan range, KV clone, record shape", async () => {
	const storage = new MemoryCacheStorage();
	await assertRejects(async () => {
		for await (const _ of storage.scan("chats", { range: { gte: 5, lte: 1 } })) {
			/* */
		}
	});
	await assertRejects(() => storage.putRecord("chats", { key: "c1", at: new Date() } as never));
	await assertRejects(() => storage.putRecord("", { key: "c1" }));
	const value = { x: 1 };
	await storage.set("k", value);
	value.x = 2;
	assert.deepEqual(await storage.get("k"), { x: 1 });
	assert.deepEqual(storage.getAll(), { k: { x: 1 } });
});
