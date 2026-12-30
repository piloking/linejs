import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, expect, test } from "vite-plus/test";
import { FileStorage } from "./file.ts";
import { MemoryStorage } from "./memory.ts";

function tmpFile(): string {
	return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linejs-storage-")), "sub", "data.json");
}

// Audit base #5: corrupt/unreadable files were reset to {} and the
// next set() persisted the loss.
test("FileStorage creates missing file and parent dirs, round-trips", async () => {
	const file = tmpFile();
	const storage = new FileStorage(file);
	await storage.set("cert", "abc");
	await storage.set("reqseq", { a: 1 });
	assert.deepEqual(await storage.get("cert"), "abc");
	const reopened = new FileStorage(file);
	assert.deepEqual(await reopened.getAll(), { cert: "abc", reqseq: { a: 1 } });
	await reopened.delete("cert");
	assert.deepEqual(await reopened.getAll(), { reqseq: { a: 1 } });
});

test("FileStorage refuses to overwrite a corrupt file", async () => {
	const file = tmpFile();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, "{corrupt");
	assert.throws(() => new FileStorage(file));
	assert.equal(fs.readFileSync(file, "utf-8"), "{corrupt");
	// Corruption after construction: getAll/set throw, data stays.
	fs.writeFileSync(file, JSON.stringify({ keep: 1 }));
	const storage = new FileStorage(file);
	fs.writeFileSync(file, "not json");
	await expect(storage.getAll()).rejects.toThrow();
	await expect(storage.set("x", 1)).rejects.toThrow();
	assert.equal(fs.readFileSync(file, "utf-8"), "not json");
});

test("FileStorage rejects non-JSON values instead of degrading them", async () => {
	const storage = new FileStorage(tmpFile());
	await expect(storage.set("n", 1n as never)).rejects.toThrow();
	await expect(storage.set("b", new Uint8Array([1]) as never)).rejects.toThrow();
	await expect(storage.set("m", new Map() as never)).rejects.toThrow();
	await expect(storage.set("u", undefined as never)).rejects.toThrow();
});

// Audit base #17/#40: MemoryStorage aliasing.
test("MemoryStorage does not share references with callers", async () => {
	const storage = new MemoryStorage();
	const value = { nested: { n: 1 }, list: [1] };
	await storage.set("k", value);
	value.nested.n = 99;
	const got = (await storage.get("k")) as typeof value;
	assert.equal(got.nested.n, 1);
	got.list.push(2);
	assert.deepEqual(((await storage.get("k")) as typeof value).list, [1]);
	const all = storage.getAll();
	(all.k as typeof value).nested.n = 7;
	assert.equal(((await storage.get("k")) as typeof value).nested.n, 1);
});
