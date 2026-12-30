import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import {
	detectRevisionGap,
	loadSyncData,
	parseSyncData,
	saveSyncData,
	serializeSyncData,
} from "./sync_store.ts";

test("sync data round-trips through serialization, bigint-safe", () => {
	const sync = {
		square: "token",
		talk: { revision: 9007199254740993n, globalRev: 2, individualRev: 3n },
	};
	assert.deepEqual(parseSyncData(serializeSyncData(sync)), {
		square: "token",
		talk: { revision: 9007199254740993n, globalRev: 2n, individualRev: 3n },
	});
	assert.deepEqual(parseSyncData({ square: "t", talk: { revision: 5 } }), {
		square: "t",
		talk: { revision: 5n, globalRev: undefined, individualRev: undefined },
	});
	assert.deepEqual(parseSyncData("not json"), null);
	assert.deepEqual(parseSyncData(null), null);
	assert.deepEqual(parseSyncData(42), null);
});

test("load/save go through the storage adapter; load failures propagate", async () => {
	const data = new Map<string, unknown>();
	const storage = {
		get: (key: string) => Promise.resolve(data.get(key)),
		set: (key: string, value: Record<string, unknown>) => {
			data.set(key, value);
			return Promise.resolve();
		},
	};
	await saveSyncData(storage, { square: "s", talk: { revision: 10n } });
	assert.deepEqual(await loadSyncData(storage), {
		square: "s",
		talk: { revision: 10n, globalRev: undefined, individualRev: undefined },
	});
	const broken = {
		get: () => Promise.reject(new Error("nope")),
		set: () => Promise.reject(new Error("nope")),
	};
	await assertRejects(() => loadSyncData(broken), /nope/);
});

test("detectRevisionGap finds jumps and ignores contiguous batches", () => {
	assert.deepEqual(detectRevisionGap(10, [{ revision: 11 }, { revision: 12 }]), null);
	assert.deepEqual(detectRevisionGap(10, [{ revision: 13 }]), {
		expected: 11n,
		received: 13n,
		missing: 2n,
	});
	assert.deepEqual(detectRevisionGap(10, [{ revision: 11 }, { revision: 15 }]), {
		expected: 12n,
		received: 15n,
		missing: 3n,
	});
	// No baseline (fresh sync) is not a gap.
	assert.deepEqual(detectRevisionGap(0, [{ revision: 100 }]), null);
	assert.deepEqual(detectRevisionGap(undefined, [{ revision: 100 }]), null);
	assert.deepEqual(detectRevisionGap(10, []), null);
	assert.deepEqual(detectRevisionGap(10n, [{ revision: 11n }]), null);
});
