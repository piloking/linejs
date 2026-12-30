import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { FileStorage } from "./file.ts";
import { MemoryStorage } from "./memory.ts";

test("FileStorage does not overwrite corrupt data", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linejs-storage-"));
	const file = path.join(dir, "sub", "data.json");
	const storage = new FileStorage(file);
	await storage.set("a", { x: 1 });
	assert.deepEqual(await storage.get("a"), { x: 1 });
	fs.writeFileSync(file, "{corrupt");
	assert.throws(() => new FileStorage(file));
	assert.equal(fs.readFileSync(file, "utf-8"), "{corrupt");
	await assertRejects(() => storage.getAll());
	await assertRejects(() => storage.set("b", 1n as never));
});

test("MemoryStorage clones and migrate clears target", async () => {
	const source = new MemoryStorage();
	const value = { nested: { x: 1 } };
	await source.set("k", value);
	value.nested.x = 2;
	assert.deepEqual(await source.get("k"), { nested: { x: 1 } });
	const target = new MemoryStorage({ stale: "old" });
	await source.migrate(target);
	assert.equal(await target.get("stale"), undefined);
	assert.deepEqual(await target.get("k"), { nested: { x: 1 } });
});
