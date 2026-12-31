import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, expect, test } from "vite-plus/test";
import { MemoryCacheStorage } from "./cache.ts";
import { FileCacheStorage, FileStorage } from "./file.ts";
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

function tmpDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), "linejs-file-cache-"));
}

function storeLog(dir: string, store: string): string {
	return path.join(dir, "stores", `${store}.jsonl`);
}

test("FileCacheStorage persists KV and records across instances (replay)", async () => {
	const dir = tmpDir();
	const first = new FileCacheStorage(dir);
	await first.set("cert", "abc");
	await first.putMany("messages", [
		{ key: "c1:1", chatMid: "c1", createdAt: 100 },
		{ key: "c1:2", chatMid: "c1", createdAt: 200 },
	]);
	await first.putRecord("messages", { key: "c1:1", chatMid: "c1", createdAt: 101 });
	await first.deleteRecord("messages", "c1:2");
	await first.putRecord("chats", { key: "c1", lastMessageAt: 300 });

	const second = new FileCacheStorage(dir);
	assert.strictEqual(await second.get("cert"), "abc");
	assert.deepEqual(await second.getAll(), { cert: "abc" });
	assert.deepEqual(await second.getRecord("messages", "c1:1"), {
		key: "c1:1",
		chatMid: "c1",
		createdAt: 101,
	});
	assert.strictEqual(await second.getRecord("messages", "c1:2"), undefined);
	assert.deepEqual(await second.getRecord("chats", "c1"), {
		key: "c1",
		lastMessageAt: 300,
	});
	// Log is append-only: put, put, overwrite, tombstone.
	const lines = fs.readFileSync(storeLog(dir, "messages"), "utf-8").trim().split("\n");
	assert.strictEqual(lines.length, 4);
	assert.deepEqual(JSON.parse(lines[3]), { k: "c1:2", d: 1 });
});

test("FileCacheStorage clones records on write and read, rejects non-JSON", async () => {
	const storage = new FileCacheStorage(tmpDir());
	const record = { key: "c1", envelope: { fields: [1] } };
	await storage.putRecord("chats", record);
	record.envelope.fields.push(2);
	const read = await storage.getRecord("chats", "c1");
	assert.deepEqual(read, { key: "c1", envelope: { fields: [1] } });
	if (read) read.envelope = { fields: [9] };
	assert.deepEqual(await storage.getRecord("chats", "c1"), {
		key: "c1",
		envelope: { fields: [1] },
	});
	await expect(storage.putRecord("chats", { key: "c2", at: 1n } as never)).rejects.toThrow();
	await expect(
		storage.putMany("chats", [{ key: "c3" }, { key: "c4", bad: undefined } as never]),
	).rejects.toThrow();
	// The valid record of a rejected putMany is not written either.
	assert.strictEqual(await storage.getRecord("chats", "c3"), undefined);
});

test("FileCacheStorage ignores a torn final line and repairs before append", async () => {
	const dir = tmpDir();
	const first = new FileCacheStorage(dir);
	await first.putRecord("messages", { key: "c1:1", createdAt: 100 });
	// Simulate a crash mid-append: partial JSON, no trailing newline.
	fs.appendFileSync(storeLog(dir, "messages"), '{"k":"c1:2","r":{"key":"c1');

	const second = new FileCacheStorage(dir);
	assert.deepEqual(await second.getRecord("messages", "c1:1"), {
		key: "c1:1",
		createdAt: 100,
	});
	assert.strictEqual(await second.getRecord("messages", "c1:2"), undefined);
	await second.putRecord("messages", { key: "c1:3", createdAt: 300 });

	const third = new FileCacheStorage(dir);
	assert.deepEqual(await third.getRecord("messages", "c1:3"), {
		key: "c1:3",
		createdAt: 300,
	});
	assert.strictEqual(await third.getRecord("messages", "c1:2"), undefined);
});

test("FileCacheStorage moves a corrupt log aside and starts empty", async () => {
	const dir = tmpDir();
	const first = new FileCacheStorage(dir);
	await first.set("cert", "abc");
	await first.putRecord("messages", { key: "c1:1" });
	await first.putRecord("messages", { key: "c1:2" });
	// Corruption in a complete (newline-terminated) middle line.
	const lines = fs.readFileSync(storeLog(dir, "messages"), "utf-8").split("\n");
	lines[0] = "{corrupt";
	fs.writeFileSync(storeLog(dir, "messages"), lines.join("\n"));

	const warnings: unknown[][] = [];
	const originalWarn = console.warn;
	console.warn = (...args: unknown[]) => warnings.push(args);
	try {
		const second = new FileCacheStorage(dir);
		assert.strictEqual(await second.getRecord("messages", "c1:1"), undefined);
		assert.strictEqual(await second.getRecord("messages", "c1:2"), undefined);
		// KV is untouched by cache corruption.
		assert.strictEqual(await second.get("cert"), "abc");
		await second.putRecord("messages", { key: "c1:9" });
		assert.deepEqual(await second.getRecord("messages", "c1:9"), { key: "c1:9" });
	} finally {
		console.warn = originalWarn;
	}
	assert.strictEqual(warnings.length, 1);
	assert.strictEqual(fs.existsSync(`${storeLog(dir, "messages")}.corrupt`), true);
});

test("FileCacheStorage compacts when dead lines exceed the threshold", async () => {
	const dir = tmpDir();
	const storage = new FileCacheStorage(dir, { compactAfterDeadLines: 4 });
	for (let i = 0; i < 10; i++) {
		await storage.putRecord("chats", { key: "c1", n: i });
	}
	const lines = fs.readFileSync(storeLog(dir, "chats"), "utf-8").trim().split("\n");
	// Compacted at least once: far fewer lines than the 10 puts.
	assert.strictEqual(lines.length < 10, true);
	assert.deepEqual(await storage.getRecord("chats", "c1"), { key: "c1", n: 9 });
	const reopened = new FileCacheStorage(dir);
	assert.deepEqual(await reopened.getRecord("chats", "c1"), { key: "c1", n: 9 });
});

test("FileCacheStorage clear/clearStore remove logs and corrupt backups", async () => {
	const dir = tmpDir();
	const storage = new FileCacheStorage(dir);
	await storage.set("cert", "abc");
	await storage.putRecord("messages", { key: "c1:1" });
	await storage.putRecord("chats", { key: "c1" });
	fs.writeFileSync(`${storeLog(dir, "messages")}.corrupt`, "stale");
	await storage.clearStore("messages");
	assert.strictEqual(fs.existsSync(storeLog(dir, "messages")), false);
	assert.strictEqual(fs.existsSync(`${storeLog(dir, "messages")}.corrupt`), false);
	assert.strictEqual(await storage.get("cert"), "abc");
	assert.deepEqual(await storage.getRecord("chats", "c1"), { key: "c1" });

	await storage.clear();
	assert.strictEqual(await storage.get("cert"), undefined);
	assert.strictEqual(fs.existsSync(storeLog(dir, "chats")), false);
	const reopened = new FileCacheStorage(dir);
	assert.strictEqual(await reopened.getRecord("chats", "c1"), undefined);
});

test("FileCacheStorage migrate moves KV and stores; corrupt KV still throws", async () => {
	const dir = tmpDir();
	const storage = new FileCacheStorage(dir);
	await storage.set("cert", "abc");
	await storage.putRecord("messages", { key: "c1:1", createdAt: 100 });

	// A fresh instance (nothing loaded yet) still finds stores on disk.
	const reopened = new FileCacheStorage(dir);
	const target = new MemoryCacheStorage();
	await reopened.migrate(target);
	assert.strictEqual(await target.get("cert"), "abc");
	assert.deepEqual(await target.getRecord("messages", "c1:1"), {
		key: "c1:1",
		createdAt: 100,
	});

	fs.writeFileSync(path.join(dir, "kv.json"), "{corrupt");
	assert.throws(() => new FileCacheStorage(dir));
});

test("FileCacheStorage escapes arbitrary store names", async () => {
	const dir = tmpDir();
	const storage = new FileCacheStorage(dir);
	const weird = "../escape/..\\store name:ü";
	await storage.putRecord(weird, { key: "k1" });
	await storage.putRecord("messages", { key: "c1:1" });
	// Nothing was written outside <dir>/stores.
	assert.deepEqual(fs.readdirSync(dir).sort(), ["kv.json", "stores"]);
	for (const entry of fs.readdirSync(path.join(dir, "stores"))) {
		assert.strictEqual(entry.includes("/") || entry.includes("\\"), false);
	}
	const reopened = new FileCacheStorage(dir);
	assert.deepEqual(await reopened.getRecord(weird, "k1"), { key: "k1" });
	// Migrate enumerates and decodes the escaped name.
	const target = new MemoryCacheStorage();
	await reopened.migrate(target);
	assert.deepEqual(await target.getRecord(weird, "k1"), { key: "k1" });
	assert.deepEqual(await target.getRecord("messages", "c1:1"), { key: "c1:1" });
});
