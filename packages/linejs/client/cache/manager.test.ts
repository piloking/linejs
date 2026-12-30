import { assert, test } from "vite-plus/test";
import { createStruct, type ThriftStruct } from "../../base/thrift/mod.ts";
import { mergeStructFields } from "../struct-utils.ts";
import { Collection } from "./collection.ts";
import { CachedManager } from "./manager.ts";
import type { CachedManagerHooks } from "./manager.ts";

type FakeRaw = ThriftStruct & {
	mid?: string;
	displayName?: string;
	createdTimeMillis?: bigint;
};

const fakeRaw = (init: { mid: string; displayName?: string; createdTimeMillis?: number }) =>
	createStruct("Profile", init) as FakeRaw;

/** 利用型classの代役: getterはraw参照に対して働く。 */
class FakeEntity {
	raw: FakeRaw;
	partial: boolean;
	constructor(raw: FakeRaw, partial = false) {
		this.raw = raw;
		this.partial = partial;
	}
	get id(): string {
		return this.raw.mid ?? "";
	}
	get name(): string {
		return this.raw.displayName ?? "";
	}
	get count(): number {
		return Number(this.raw.createdTimeMillis ?? 0);
	}
}

function buildManager(overrides: Partial<CachedManagerHooks<FakeEntity, FakeRaw>> = {}) {
	const persisted: string[] = [];
	const deletePersisted: string[] = [];
	const hooks: CachedManagerHooks<FakeEntity, FakeRaw> = {
		idOf: (raw) => raw.mid ?? "",
		idOfEntity: (entity) => entity.id,
		create: (raw, ctx) => new FakeEntity(raw, ctx.partial),
		patch: (entity, raw, ctx) => {
			// fieldマージ (struct-utils): raw参照を差し替える。
			const before = { name: entity.name, count: entity.count };
			entity.raw = mergeStructFields(entity.raw, raw);
			const changed = new Set<string>();
			if (entity.name !== before.name) changed.add("name");
			if (entity.count !== before.count) changed.add("count");
			if (!ctx.partial) entity.partial = false;
			return changed;
		},
		clone: (entity) => new FakeEntity(entity.raw.$clone() as FakeRaw, entity.partial),
		isPartial: (entity) => entity.partial,
		onPersist: (entity) => {
			persisted.push(entity.id);
		},
		onDeletePersist: (id) => {
			deletePersisted.push(id);
		},
		...overrides,
	};
	return { manager: new CachedManager(hooks), persisted, deletePersisted };
}

async function assertRejects(promise: Promise<unknown>): Promise<Error> {
	try {
		await promise;
	} catch (error) {
		assert.instanceOf(error, Error);
		return error as Error;
	}
	assert.fail("expected promise to reject");
	throw new Error("unreachable");
}

test("Collection — filter/find/map/first/last", () => {
	const collection = new Collection<string, number>([
		["a", 1],
		["b", 2],
		["c", 3],
		["d", 4],
	]);
	assert.instanceOf(collection, Map);

	const even = collection.filter((value) => value % 2 === 0);
	assert.instanceOf(even, Collection);
	assert.deepEqual(
		[...even.entries()],
		[
			["b", 2],
			["d", 4],
		],
	);

	assert.strictEqual(
		collection.find((value) => value > 2),
		3,
	);
	assert.strictEqual(
		collection.find((value) => value > 9),
		undefined,
	);
	assert.deepEqual(
		collection.map((value, key) => `${key}:${value}`),
		["a:1", "b:2", "c:3", "d:4"],
	);

	assert.strictEqual(collection.first(), 1);
	assert.deepEqual(collection.first(2), [1, 2]);
	assert.deepEqual(collection.first(0), []);
	assert.strictEqual(collection.last(), 4);
	assert.deepEqual(collection.last(2), [3, 4]);
	assert.deepEqual(collection.last(0), []);

	const empty = new Collection<string, number>();
	assert.strictEqual(empty.first(), undefined);
	assert.strictEqual(empty.last(), undefined);
	assert.deepEqual(empty.first(3), []);
	assert.deepEqual(empty.last(3), []);
});

test("_add — identity保持: 同一IDは同一instanceをpatchする", () => {
	const { manager, persisted } = buildManager();
	const first = manager._add(fakeRaw({ mid: "u1", displayName: "alice", createdTimeMillis: 1 }));
	const second = manager._add(fakeRaw({ mid: "u1", displayName: "alice2" }));

	assert.strictEqual(second, first);
	assert.strictEqual(manager.get("u1"), first);
	assert.strictEqual(manager.cache.size, 1);
	assert.strictEqual(first.name, "alice2");
	// fieldマージ: countは旧保持
	assert.strictEqual(first.count, 1);
	assert.deepEqual(persisted, ["u1", "u1"]);
});

test("create/update/deleteイベントとchanged Set", async () => {
	const { manager } = buildManager();
	const events: string[] = [];
	let updateArgs: [FakeEntity, FakeEntity, ReadonlySet<string>] | undefined;
	manager.on("create", (entity) => events.push(`create:${entity.id}`));
	manager.on("update", (oldEntity, newEntity, changed) => {
		events.push(`update:${newEntity.id}`);
		updateArgs = [oldEntity, newEntity, changed];
	});
	manager.on("delete", (entity) => events.push(`delete:${entity.id}`));

	const entity = manager._add(fakeRaw({ mid: "u1", displayName: "alice", createdTimeMillis: 1 }));
	manager._add(fakeRaw({ mid: "u1", displayName: "alice2", createdTimeMillis: 1 }));

	assert.deepEqual(events, ["create:u1", "update:u1"]);
	assert.isOk(updateArgs);
	const [oldEntity, newEntity, changed] = updateArgs as [
		FakeEntity,
		FakeEntity,
		ReadonlySet<string>,
	];
	assert.strictEqual(newEntity, entity);
	// 旧snapshotはpatch前の値を持つ (clone hook経由)
	assert.strictEqual(oldEntity.name, "alice");
	assert.strictEqual(newEntity.name, "alice2");
	assert.deepEqual(changed, new Set(["name"]));

	// 変化なしpatchではupdateは発火しない
	manager._add(fakeRaw({ mid: "u1", displayName: "alice2", createdTimeMillis: 1 }));
	assert.deepEqual(events, ["create:u1", "update:u1"]);

	const removed = await manager._remove("u1");
	assert.strictEqual(removed, entity);
	assert.deepEqual(events, ["create:u1", "update:u1", "delete:u1"]);
	assert.isFalse(manager.has("u1"));
});

test("clone hook無し — 浅いコピーsnapshotで旧値が読める", () => {
	const { manager } = buildManager({ clone: undefined });
	let oldName: string | undefined;
	manager.on("update", (oldEntity) => {
		oldName = oldEntity.name;
	});
	manager._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	manager._add(fakeRaw({ mid: "u1", displayName: "alice2" }));
	// patchがraw参照を差し替えるため、prototype保持の浅いコピーで旧値が残る
	assert.strictEqual(oldName, "alice");
});

test("_remove — deleteイベント→cache除去→onDeletePersistの順序", async () => {
	const order: string[] = [];
	let managerRef: CachedManager<FakeEntity, FakeRaw> | undefined;
	const { manager } = buildManager({
		onDeletePersist: async (id) => {
			order.push("persist");
			// cache除去はstorage削除の前に済んでいる (再追加との競合回避)
			assert.isFalse(managerRef?.has(id));
			await Promise.resolve();
		},
	});
	managerRef = manager;
	manager.on("delete", (entity) => {
		order.push("event");
		// イベント時点ではonDeletePersist未実行・cacheに残る (unsend要件)
		assert.deepEqual(order, ["event"]);
		assert.isTrue(manager.has(entity.id));
		assert.strictEqual(manager.get(entity.id)?.name, "alice");
	});

	manager._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	const removed = await manager._remove("u1");
	assert.strictEqual(removed?.id, "u1");
	assert.deepEqual(order, ["event", "persist"]);
	assert.isFalse(manager.has("u1"));
});

test("_remove — 存在しないIDはundefinedでイベント無し", async () => {
	const { manager, deletePersisted } = buildManager();
	let fired = false;
	manager.on("delete", () => {
		fired = true;
	});
	assert.strictEqual(await manager._remove("nope"), undefined);
	assert.isFalse(fired);
	assert.deepEqual(deletePersisted, []);
});

test("_remove — onDeletePersist失敗でもcache除去され、エラーは伝播", async () => {
	const { manager } = buildManager({
		onDeletePersist: () => {
			throw new Error("storage down");
		},
	});
	manager._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	const error = await assertRejects(manager._remove("u1"));
	assert.strictEqual(error.message, "storage down");
	assert.isFalse(manager.has("u1"));
});

test("resolve — ID・instance・同一IDの別instance", () => {
	const { manager } = buildManager();
	const entity = manager._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	assert.strictEqual(manager.resolve("u1"), entity);
	assert.strictEqual(manager.resolve(entity), entity);
	// cache外で作られた同一ID instanceはcache内instanceへ寄る
	const foreign = new FakeEntity(fakeRaw({ mid: "u1", displayName: "stale" }));
	assert.strictEqual(manager.resolve(foreign), entity);
	assert.strictEqual(manager.resolve("nope"), undefined);
});

test("partial — 永続化せず、完全化で同一instanceが保存される", () => {
	const { manager, persisted } = buildManager();
	const partial = manager._add(fakeRaw({ mid: "u1" }), { partial: true });
	assert.isTrue(partial.partial);
	assert.deepEqual(persisted, []);

	const completed = manager._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	assert.strictEqual(completed, partial);
	assert.isFalse(partial.partial);
	assert.strictEqual(partial.name, "alice");
	assert.deepEqual(persisted, ["u1"]);

	// partialなrawで完全な既存を上書きしない
	let updates = 0;
	manager.on("update", () => updates++);
	const again = manager._add(fakeRaw({ mid: "u1" }), { partial: true });
	assert.strictEqual(again, partial);
	assert.strictEqual(partial.name, "alice");
	assert.strictEqual(updates, 0);
});

test("_add cache:false — cacheに入らずcreateも永続化もしない", () => {
	const { manager, persisted } = buildManager();
	let creates = 0;
	manager.on("create", () => creates++);
	const entity = manager._add(fakeRaw({ mid: "u1", displayName: "alice" }), { cache: false });
	assert.strictEqual(entity.name, "alice");
	assert.isFalse(manager.has("u1"));
	assert.strictEqual(creates, 0);
	assert.deepEqual(persisted, []);

	const cached = manager._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	assert.strictEqual(creates, 1);
	assert.strictEqual(manager.get("u1"), cached);
});

test("_addMany — ID引きCollectionを返しidentityを保つ", () => {
	const { manager } = buildManager();
	const existing = manager._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	const result = manager._addMany([
		fakeRaw({ mid: "u1", displayName: "alice2" }),
		fakeRaw({ mid: "u2", displayName: "bob" }),
	]);
	assert.instanceOf(result, Collection);
	assert.strictEqual(result.get("u1"), existing);
	assert.strictEqual(result.get("u2")?.name, "bob");
	assert.strictEqual(manager.cache.size, 2);
});

test("onPersist失敗 — _addは継続しonPersistErrorへ通知", async () => {
	const errors: unknown[] = [];
	const { manager } = buildManager({
		onPersist: (entity) => {
			if (entity.id === "sync") throw new Error("sync fail");
			return Promise.reject(new Error("async fail"));
		},
		onPersistError: (error) => errors.push(error),
	});
	let creates = 0;
	manager.on("create", () => creates++);

	manager._add(fakeRaw({ mid: "sync", displayName: "a" }));
	manager._add(fakeRaw({ mid: "async", displayName: "b" }));
	assert.strictEqual(creates, 2);
	assert.strictEqual(manager.cache.size, 2);
	await Promise.resolve();
	assert.deepEqual(
		errors.map((e) => (e as Error).message),
		["sync fail", "async fail"],
	);
});

test("fetch — cache優先、miss/partial/forceでfetchOne委譲", async () => {
	const fetched: string[] = [];
	const { manager } = buildManager({
		fetchOne: (id) => {
			fetched.push(id);
			return Promise.resolve(fakeRaw({ mid: id, displayName: `fetched:${id}` }));
		},
	});

	// miss → fetchOne → cache入り
	const first = await manager.fetch("u1");
	assert.strictEqual(first.name, "fetched:u1");
	assert.strictEqual(manager.get("u1"), first);
	assert.deepEqual(fetched, ["u1"]);

	// 完全なcacheがあれば取得しない
	assert.strictEqual(await manager.fetch("u1"), first);
	assert.deepEqual(fetched, ["u1"]);

	// forceで取得し直すがinstanceは同一
	assert.strictEqual(await manager.fetch("u1", { force: true }), first);
	assert.deepEqual(fetched, ["u1", "u1"]);

	// partialはfetchで完全化 (同一instance)
	const partial = manager._add(fakeRaw({ mid: "u2" }), { partial: true });
	const completed = await manager.fetch("u2");
	assert.strictEqual(completed, partial);
	assert.isFalse(partial.partial);
	assert.strictEqual(partial.name, "fetched:u2");
});

test("fetch — hook無しはcacheのみ、無ければthrow。not foundもthrow", async () => {
	const { manager } = buildManager();
	const cached = manager._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	assert.strictEqual(await manager.fetch("u1"), cached);
	// partialでもhookが無ければcacheを返す
	const partial = manager._add(fakeRaw({ mid: "u2" }), { partial: true });
	assert.strictEqual(await manager.fetch("u2"), partial);
	const error = await assertRejects(manager.fetch("nope"));
	assert.include(error.message, "no fetchOne hook");

	const { manager: manager2 } = buildManager({
		fetchOne: () => Promise.resolve(undefined),
	});
	const error2 = await assertRejects(manager2.fetch("nope"));
	assert.include(error2.message, "not found");
});

test("fetchMany — 不足分だけfetchMany hookへ委譲", async () => {
	const requested: string[][] = [];
	const { manager } = buildManager({
		fetchMany: (ids) => {
			requested.push(ids);
			return Promise.resolve(ids.map((id) => fakeRaw({ mid: id, displayName: `fetched:${id}` })));
		},
	});
	const existing = manager._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	const result = await manager.fetchMany(["u1", "u2", "u3", "u2"]);
	assert.deepEqual(requested, [["u2", "u3"]]);
	assert.instanceOf(result, Collection);
	assert.strictEqual(result.get("u1"), existing);
	assert.strictEqual(result.get("u2")?.name, "fetched:u2");
	assert.strictEqual(result.size, 3);

	// 全てcacheにあればhookを呼ばない
	await manager.fetchMany(["u1", "u2"]);
	assert.deepEqual(requested, [["u2", "u3"]]);
});

test("fetchMany — fetchMany hook無しはfetchOneをID毎に、両方無しはcacheのみ", async () => {
	const fetched: string[] = [];
	const { manager } = buildManager({
		fetchOne: (id) => {
			fetched.push(id);
			return Promise.resolve(
				id === "gone" ? undefined : fakeRaw({ mid: id, displayName: `fetched:${id}` }),
			);
		},
	});
	const result = await manager.fetchMany(["u1", "gone"]);
	assert.deepEqual([...fetched].sort(), ["gone", "u1"]);
	assert.strictEqual(result.get("u1")?.name, "fetched:u1");
	// 取得できなかったIDは結果から欠ける
	assert.isFalse(result.has("gone"));

	const { manager: cacheOnly } = buildManager();
	cacheOnly._add(fakeRaw({ mid: "u1", displayName: "alice" }));
	const subset = await cacheOnly.fetchMany(["u1", "u2"]);
	assert.deepEqual([...subset.keys()], ["u1"]);
});
