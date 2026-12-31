import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, describe, test } from "vite-plus/test";
import { BaseStorage } from "./base.ts";
import {
	CacheBaseStorage,
	type CacheRecord,
	IndexedDBCacheStorage,
	MemoryCacheStorage,
	type ScanOptions,
} from "./cache.ts";
import { FileCacheStorage } from "./file.ts";
import { MemoryStorage } from "./memory.ts";

async function collect(records: AsyncIterable<CacheRecord>): Promise<CacheRecord[]> {
	const collected: CacheRecord[] = [];
	for await (const record of records) collected.push(record);
	return collected;
}

async function scanKeys(
	storage: CacheBaseStorage,
	store: string,
	opts?: ScanOptions,
): Promise<string[]> {
	return (await collect(storage.scan(store, opts))).map((r) => r.key);
}

async function assertRejects(promise: Promise<unknown>): Promise<void> {
	let rejected = false;
	try {
		await promise;
	} catch {
		rejected = true;
	}
	assert.strictEqual(rejected, true, "expected promise to reject");
}

const MESSAGES: CacheRecord[] = [
	{ key: "c1:3", chatMid: "c1", createdAt: 300, envelope: { $thrift: 1 } },
	{ key: "c1:1", chatMid: "c1", createdAt: 100, envelope: { $thrift: 1 } },
	{ key: "c1:2", chatMid: "c1", createdAt: 200, envelope: { $thrift: 1 } },
	{ key: "c2:1", chatMid: "c2", createdAt: 200, envelope: { $thrift: 1 } },
	{ key: "c2:2", chatMid: "c2", envelope: { $thrift: 1 } }, // no createdAt
];

function cacheStorageSuite(name: string, make: () => CacheBaseStorage): void {
	describe(name, () => {
		test("works as a BaseStorage (KV contract)", async () => {
			const storage: BaseStorage = make();
			assert.strictEqual(storage instanceof BaseStorage, true);
			assert.strictEqual(await storage.get("cert"), undefined);
			await storage.set("cert", "abc");
			await storage.set("reqseq", { talk: 3 });
			assert.strictEqual(await storage.get("cert"), "abc");
			assert.deepEqual(await storage.get("reqseq"), { talk: 3 });
			await storage.delete("cert");
			assert.strictEqual(await storage.get("cert"), undefined);
			await storage.clear();
			assert.strictEqual(await storage.get("reqseq"), undefined);
		});

		test("putRecord/getRecord roundtrip and overwrite", async () => {
			const storage = make();
			assert.strictEqual(await storage.getRecord("messages", "c1:1"), undefined);
			await storage.putRecord("messages", MESSAGES[1]);
			assert.deepEqual(await storage.getRecord("messages", "c1:1"), MESSAGES[1]);
			await storage.putRecord("messages", {
				key: "c1:1",
				chatMid: "c1",
				createdAt: 101,
			});
			assert.strictEqual((await storage.getRecord("messages", "c1:1"))?.createdAt, 101);
		});

		test("putMany + scan defaults to key order", async () => {
			const storage = make();
			await storage.putMany("messages", MESSAGES);
			assert.deepEqual(await scanKeys(storage, "messages"), [
				"c1:1",
				"c1:2",
				"c1:3",
				"c2:1",
				"c2:2",
			]);
			assert.deepEqual(await scanKeys(storage, "messages", { order: "desc" }), [
				"c2:2",
				"c2:1",
				"c1:3",
				"c1:2",
				"c1:1",
			]);
		});

		test("scan by index field, ties by key, missing field excluded", async () => {
			const storage = make();
			await storage.putMany("messages", MESSAGES);
			// c2:2 has no createdAt and must not appear.
			assert.deepEqual(await scanKeys(storage, "messages", { index: "createdAt" }), [
				"c1:1",
				"c1:2",
				"c2:1",
				"c1:3",
			]);
			assert.deepEqual(
				await scanKeys(storage, "messages", {
					index: "createdAt",
					order: "desc",
				}),
				["c1:3", "c2:1", "c1:2", "c1:1"],
			);
			assert.deepEqual(await scanKeys(storage, "messages", { index: "chatMid" }), [
				"c1:1",
				"c1:2",
				"c1:3",
				"c2:1",
				"c2:2",
			]);
		});

		test("scan range bounds on index and on key", async () => {
			const storage = make();
			await storage.putMany("messages", MESSAGES);
			assert.deepEqual(
				await scanKeys(storage, "messages", {
					index: "createdAt",
					range: { gte: 200, lt: 300 },
				}),
				["c1:2", "c2:1"],
			);
			assert.deepEqual(
				await scanKeys(storage, "messages", {
					index: "createdAt",
					range: { gt: 200, lte: 300 },
				}),
				["c1:3"],
			);
			assert.deepEqual(
				await scanKeys(storage, "messages", {
					index: "createdAt",
					range: { gte: 200 },
					order: "desc",
				}),
				["c1:3", "c2:1", "c1:2"],
			);
			assert.deepEqual(
				await scanKeys(storage, "messages", {
					range: { gte: "c1:2", lt: "c2:" },
				}),
				["c1:2", "c1:3"],
			);
		});

		test("scan limit applies after ordering", async () => {
			const storage = make();
			await storage.putMany("messages", MESSAGES);
			assert.deepEqual(
				await scanKeys(storage, "messages", {
					index: "createdAt",
					order: "desc",
					limit: 2,
				}),
				["c1:3", "c2:1"],
			);
			assert.deepEqual(await scanKeys(storage, "messages", { limit: 0 }), []);
			assert.deepEqual(await scanKeys(storage, "messages", { limit: 100 }), [
				"c1:1",
				"c1:2",
				"c1:3",
				"c2:1",
				"c2:2",
			]);
		});

		test("deleteRecord, missing record/store are no-ops", async () => {
			const storage = make();
			await storage.putMany("messages", MESSAGES);
			await storage.deleteRecord("messages", "c1:2");
			assert.strictEqual(await storage.getRecord("messages", "c1:2"), undefined);
			await storage.deleteRecord("messages", "missing");
			await storage.deleteRecord("missing-store", "x");
			assert.deepEqual(await collect(storage.scan("missing-store")), []);
			assert.strictEqual(await storage.getRecord("missing-store", "x"), undefined);
		});

		test("clearStore leaves KV and other stores intact", async () => {
			const storage = make();
			await storage.set("cert", "abc");
			await storage.putMany("messages", MESSAGES);
			await storage.putRecord("chats", { key: "c1", lastMessageAt: 300 });
			await storage.clearStore("messages");
			assert.deepEqual(await collect(storage.scan("messages")), []);
			assert.strictEqual(await storage.get("cert"), "abc");
			assert.deepEqual(await scanKeys(storage, "chats"), ["c1"]);
			await storage.clearStore("missing-store");
			assert.strictEqual(await storage.get("cert"), "abc");
		});

		test("clear() clears KV and every store", async () => {
			const storage = make();
			await storage.set("cert", "abc");
			await storage.putMany("messages", MESSAGES);
			await storage.clear();
			assert.strictEqual(await storage.get("cert"), undefined);
			assert.deepEqual(await collect(storage.scan("messages")), []);
		});

		test("migrate moves KV, and stores too for cache targets", async () => {
			const storage = make();
			await storage.set("cert", "abc");
			await storage.putMany("messages", MESSAGES);

			const kvOnly = new MemoryStorage();
			// Cache records must not be silently dropped.
			await assertRejects(storage.migrate(kvOnly));
			assert.strictEqual(await kvOnly.get("cert"), undefined);

			const cacheTarget = new MemoryCacheStorage();
			await storage.migrate(cacheTarget);
			assert.strictEqual(await cacheTarget.get("cert"), "abc");
			assert.deepEqual(
				await scanKeys(cacheTarget, "messages", {
					index: "createdAt",
				}),
				["c1:1", "c1:2", "c2:1", "c1:3"],
			);
		});

		test("invalid records and scan options are rejected", async () => {
			const storage = make();
			await assertRejects(storage.putRecord("messages", { key: 1 } as never));
			await assertRejects(
				collect(
					storage.scan("messages", {
						range: { gte: 1, gt: 2 },
					}),
				),
			);
			await assertRejects(collect(storage.scan("messages", { limit: -1 })));
		});
	});
}

cacheStorageSuite("MemoryCacheStorage", () => new MemoryCacheStorage());

cacheStorageSuite(
	"FileCacheStorage",
	() => new FileCacheStorage(fs.mkdtempSync(path.join(os.tmpdir(), "linejs-file-cache-"))),
);

test("MemoryCacheStorage clones records on write and read", async () => {
	const storage = new MemoryCacheStorage();
	const record: CacheRecord = { key: "c1", envelope: { fields: [1] } };
	await storage.putRecord("chats", record);
	(record.envelope as { fields: number[] }).fields.push(2);
	const read = await storage.getRecord("chats", "c1");
	assert.deepEqual(read, { key: "c1", envelope: { fields: [1] } });
	assert.notStrictEqual(read, undefined);
	(read as CacheRecord).envelope = { fields: [1, 3] };
	assert.deepEqual(await storage.getRecord("chats", "c1"), {
		key: "c1",
		envelope: { fields: [1] },
	});
});

// IndexedDB is absent in the node test environment. The suite below runs
// in a browser, or when fake-indexeddb is installed; otherwise it is
// skipped explicitly (the Memory suite above covers the shared semantics).
async function loadIDBFactory(): Promise<IDBFactory | undefined> {
	if (typeof indexedDB !== "undefined") return indexedDB;
	try {
		const specifier = "fake-indexeddb";
		const mod = (await import(/* @vite-ignore */ specifier)) as {
			indexedDB?: IDBFactory;
			default?: { indexedDB?: IDBFactory };
		};
		return mod.indexedDB ?? mod.default?.indexedDB;
	} catch {
		return undefined;
	}
}

const idbFactory = await loadIDBFactory();
let idbCounter = 0;

if (idbFactory) {
	cacheStorageSuite("IndexedDBCacheStorage", () => {
		const storage = new IndexedDBCacheStorage({
			dbName: `linejs-cache-test-${idbCounter++}`,
			indexedDB: idbFactory,
		});
		return storage;
	});
} else {
	test.skip("IndexedDBCacheStorage suite (skipped: no indexedDB or fake-indexeddb in this environment)", () => {});
}

test.skipIf(!idbFactory)(
	"IndexedDBCacheStorage persists across instances, lazily adding stores/indexes",
	async () => {
		const dbName = `linejs-cache-test-persist-${idbCounter++}`;
		const first = new IndexedDBCacheStorage({
			dbName,
			indexedDB: idbFactory,
		});
		await first.set("cert", "abc");
		await first.putMany("messages", MESSAGES);
		first.close();

		// A fresh instance on the same database sees KV and records, and
		// can add a new store + index (version bump) without losing data.
		const second = new IndexedDBCacheStorage({
			dbName,
			indexedDB: idbFactory,
		});
		assert.strictEqual(await second.get("cert"), "abc");
		assert.deepEqual(await scanKeys(second, "messages", { index: "createdAt" }), [
			"c1:1",
			"c1:2",
			"c2:1",
			"c1:3",
		]);
		await second.putRecord("chats", { key: "c1", lastMessageAt: 300 });
		assert.deepEqual(await scanKeys(second, "chats", { index: "lastMessageAt" }), ["c1"]);
		assert.strictEqual(await second.get("cert"), "abc");
	},
);

test.skipIf(typeof indexedDB !== "undefined")(
	"IndexedDBCacheStorage constructor throws without indexedDB",
	() => {
		assert.throws(() => new IndexedDBCacheStorage());
	},
);
