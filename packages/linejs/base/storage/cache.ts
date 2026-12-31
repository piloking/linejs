import { BaseStorage, type Storage } from "./base.ts";

/**
 * A single cache record: a flat object whose `key` is the primary key
 * within its store. Search metadata (chatMid, createdAt, ...) lives in
 * flat fields next to the payload (e.g. a thrift envelope) so backends
 * can index it; the payload remains the source of truth.
 */
export interface CacheRecord {
	key: string;
	[field: string]: unknown;
}

/** Index values usable for range scans: strings and numbers only. */
export type ScanIndexValue = string | number;

export interface ScanRange {
	gte?: ScanIndexValue;
	gt?: ScanIndexValue;
	lte?: ScanIndexValue;
	lt?: ScanIndexValue;
}

export interface ScanOptions {
	/**
	 * Flat record field to order/range by. Records whose field is missing
	 * or not a string/number are excluded, like an IndexedDB index.
	 * Defaults to the primary key (`"key"`).
	 */
	index?: string;
	/** Bounds on the index value (or on `key` when no index is given). */
	range?: ScanRange;
	/** Maximum number of records to yield, after ordering. */
	limit?: number;
	/** `"asc"` (default) or `"desc"`. Ties break by `key`, same direction. */
	order?: "asc" | "desc";
}

/**
 * Storage backend for the client cache, on top of the KV contract.
 *
 * Extends {@link BaseStorage}, so one instance serves both the KV uses
 * (auth, sync cursors) and the cache stores; KV-only backends simply
 * mean the cache is disabled. `clear()` clears KV and every store,
 * while `clearStore()` clears one store and leaves KV untouched.
 */
export abstract class CacheBaseStorage extends BaseStorage {
	/** Get one record by primary key, or `undefined` if absent. */
	public abstract getRecord(store: string, key: string): Promise<CacheRecord | undefined>;

	/** Insert or replace one record (keyed by `record.key`). */
	public abstract putRecord(store: string, record: CacheRecord): Promise<void>;

	/** Insert or replace many records, in one transaction where supported. */
	public abstract putMany(store: string, records: Iterable<CacheRecord>): Promise<void>;

	/** Delete one record by primary key. Missing records/stores are a no-op. */
	public abstract deleteRecord(store: string, key: string): Promise<void>;

	/**
	 * Scan a store in index order (see {@link ScanOptions}). Scanning a
	 * missing store yields nothing. Implementations may materialize the
	 * matching records before yielding; `limit` bounds that.
	 */
	public abstract scan(store: string, opts?: ScanOptions): AsyncIterable<CacheRecord>;

	/** Clear one store. KV and other stores are untouched. */
	public abstract clearStore(store: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Shared scan semantics (Memory/File backends and option validation).
// The helpers below are exported for the node-only File backend
// (storage/file.ts); they are internal, not public API.
// ---------------------------------------------------------------------------

/** @internal */
export interface NormalizedScan {
	index?: string;
	lower?: ScanIndexValue;
	lowerOpen: boolean;
	upper?: ScanIndexValue;
	upperOpen: boolean;
	limit?: number;
	order: "asc" | "desc";
}

function assertIndexValue(value: unknown, name: string): ScanIndexValue {
	if (typeof value === "string") return value;
	if (typeof value === "number" && !Number.isNaN(value)) return value;
	throw new TypeError(`scan range ${name} must be a string or a non-NaN number`);
}

/** @internal */
export function normalizeScanOptions(opts: ScanOptions = {}): NormalizedScan {
	const { index, range, limit, order = "asc" } = opts;
	if (index !== undefined && (typeof index !== "string" || index === "")) {
		throw new TypeError("scan index must be a non-empty string");
	}
	if (order !== "asc" && order !== "desc") {
		throw new TypeError('scan order must be "asc" or "desc"');
	}
	if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
		throw new TypeError("scan limit must be a non-negative integer");
	}
	const normalized: NormalizedScan = { index, lowerOpen: false, upperOpen: false, order, limit };
	if (range) {
		if (range.gte !== undefined && range.gt !== undefined) {
			throw new TypeError("scan range: specify only one of gte/gt");
		}
		if (range.lte !== undefined && range.lt !== undefined) {
			throw new TypeError("scan range: specify only one of lte/lt");
		}
		if (range.gte !== undefined) normalized.lower = assertIndexValue(range.gte, "gte");
		if (range.gt !== undefined) {
			normalized.lower = assertIndexValue(range.gt, "gt");
			normalized.lowerOpen = true;
		}
		if (range.lte !== undefined) normalized.upper = assertIndexValue(range.lte, "lte");
		if (range.lt !== undefined) {
			normalized.upper = assertIndexValue(range.lt, "lt");
			normalized.upperOpen = true;
		}
	}
	if (normalized.lower !== undefined && normalized.upper !== undefined) {
		const cmp = compareIndexValues(normalized.lower, normalized.upper);
		if (cmp > 0 || (cmp === 0 && (normalized.lowerOpen || normalized.upperOpen))) {
			throw new TypeError("scan range lower bound exceeds upper bound");
		}
	}
	return normalized;
}

/** IndexedDB key order for the supported types: numbers before strings. */
function compareIndexValues(a: ScanIndexValue, b: ScanIndexValue): number {
	if (typeof a === "number" && typeof b === "number") {
		return a < b ? -1 : a > b ? 1 : 0;
	}
	if (typeof a === "string" && typeof b === "string") {
		return a < b ? -1 : a > b ? 1 : 0;
	}
	return typeof a === "number" ? -1 : 1;
}

function inRange(value: ScanIndexValue, scan: NormalizedScan): boolean {
	if (scan.lower !== undefined) {
		const cmp = compareIndexValues(value, scan.lower);
		if (cmp < 0 || (scan.lowerOpen && cmp === 0)) return false;
	}
	if (scan.upper !== undefined) {
		const cmp = compareIndexValues(value, scan.upper);
		if (cmp > 0 || (scan.upperOpen && cmp === 0)) return false;
	}
	return true;
}

/** @internal */
export function scanRecords(records: Iterable<CacheRecord>, scan: NormalizedScan): CacheRecord[] {
	const field = scan.index ?? "key";
	const matched: { value: ScanIndexValue; record: CacheRecord }[] = [];
	for (const record of records) {
		const value = record[field];
		if (typeof value !== "string" && typeof value !== "number") continue;
		if (typeof value === "number" && Number.isNaN(value)) continue;
		if (!inRange(value, scan)) continue;
		matched.push({ value, record });
	}
	matched.sort((a, b) => {
		const cmp = compareIndexValues(a.value, b.value);
		return cmp !== 0 ? cmp : compareIndexValues(a.record.key, b.record.key);
	});
	if (scan.order === "desc") matched.reverse();
	const limited = scan.limit === undefined ? matched : matched.slice(0, scan.limit);
	return limited.map(({ record }) => record);
}

/** @internal */
export function assertRecord(record: CacheRecord): void {
	if (
		record === null ||
		typeof record !== "object" ||
		Array.isArray(record) ||
		typeof record.key !== "string" ||
		record.key === ""
	) {
		throw new TypeError("cache record must be a plain object with a non-empty string key");
	}
	const proto = Object.getPrototypeOf(record);
	if (proto !== Object.prototype && proto !== null) {
		throw new TypeError("cache record must be a plain object");
	}
	for (const value of Object.values(record)) {
		if (value instanceof Date) {
			throw new TypeError(
				"cache record fields must not be Date (index semantics differ by backend)",
			);
		}
	}
}
/** @internal */
export function assertStore(store: string): void {
	if (typeof store !== "string" || store === "")
		throw new TypeError("cache store name must be a non-empty string");
}

async function collectRecords(records: AsyncIterable<CacheRecord>): Promise<CacheRecord[]> {
	const collected: CacheRecord[] = [];
	for await (const record of records) collected.push(record);
	return collected;
}

/**
 * Shared migrate(): KV always moves; cache stores move too when the
 * target is itself a CacheBaseStorage.
 */
/** @internal */
export async function migrateCacheStorage(
	source: CacheBaseStorage,
	target: BaseStorage,
	kv: Iterable<readonly [Storage["Key"], Storage["Value"]]>,
	stores: Iterable<string>,
): Promise<void> {
	// Snapshot first, then clear the target: stale records from another
	// account must not survive, and a KV-only target must not silently
	// drop cache stores.
	const kvSnapshot = [...kv].map(([k, v]) => [k, structuredClone(v)] as const);
	const storeNames = [...stores];
	const storeSnapshot = new Map<string, CacheRecord[]>();
	for (const store of storeNames) {
		storeSnapshot.set(store, await collectRecords(source.scan(store)));
	}
	const hasRecords = [...storeSnapshot.values()].some((r) => r.length > 0);
	if (!(target instanceof CacheBaseStorage) && hasRecords) {
		throw new TypeError("migrate: target storage cannot hold cache stores");
	}
	await target.clear();
	for (const [key, value] of kvSnapshot) await target.set(key, value);
	if (target instanceof CacheBaseStorage) {
		for (const [store, records] of storeSnapshot) await target.putMany(store, records);
	}
}

// ---------------------------------------------------------------------------
// Memory backend
// ---------------------------------------------------------------------------

/**
 * In-memory {@link CacheBaseStorage} for tests and throwaway use.
 * Records are structured-cloned on write and read, matching IndexedDB,
 * so callers cannot mutate stored state through a held reference.
 * KV values are structured-cloned, matching IndexedDB.
 */
export class MemoryCacheStorage extends CacheBaseStorage {
	constructor(extendData?: Record<Storage["Key"], Storage["Value"]>) {
		super();
		if (extendData) {
			this.data = new Map(Object.entries(extendData).map(([k, v]) => [k, structuredClone(v)]));
		}
	}

	private data: Map<Storage["Key"], Storage["Value"]> = new Map();
	private stores: Map<string, Map<string, CacheRecord>> = new Map();

	public async set(key: Storage["Key"], value: Storage["Value"]): Promise<void> {
		this.data.set(key, structuredClone(value));
	}

	public async get(key: Storage["Key"]): Promise<Storage["Value"] | undefined> {
		const v = this.data.get(key);
		return v === undefined ? undefined : structuredClone(v);
	}

	public async delete(key: Storage["Key"]): Promise<void> {
		this.data.delete(key);
	}

	/** Clear KV and every cache store. */
	public async clear(): Promise<void> {
		this.data.clear();
		this.stores.clear();
	}

	public getAll(): Record<Storage["Key"], Storage["Value"]> {
		return Object.fromEntries([...this.data].map(([k, v]) => [k, structuredClone(v)]));
	}

	public async migrate(storage: BaseStorage): Promise<void> {
		await migrateCacheStorage(this, storage, this.data.entries(), this.stores.keys());
	}

	public async getRecord(store: string, key: string): Promise<CacheRecord | undefined> {
		assertStore(store);
		const record = this.stores.get(store)?.get(key);
		return record === undefined ? undefined : structuredClone(record);
	}

	public async putRecord(store: string, record: CacheRecord): Promise<void> {
		await this.putMany(store, [record]);
	}

	public async putMany(store: string, records: Iterable<CacheRecord>): Promise<void> {
		assertStore(store);
		// Validate and clone everything before mutating, so a bad record
		// does not leave a partial write behind.
		const prepared = [...records].map((record) => {
			assertRecord(record);
			return structuredClone(record);
		});
		let target = this.stores.get(store);
		if (!target) {
			target = new Map();
			this.stores.set(store, target);
		}
		for (const record of prepared) {
			target.set(record.key, record);
		}
	}

	public async deleteRecord(store: string, key: string): Promise<void> {
		assertStore(store);
		this.stores.get(store)?.delete(key);
	}

	public async *scan(store: string, opts?: ScanOptions): AsyncIterable<CacheRecord> {
		assertStore(store);
		const scan = normalizeScanOptions(opts);
		const records = this.stores.get(store);
		if (!records) return;
		for (const record of scanRecords(records.values(), scan)) {
			yield structuredClone(record);
		}
	}

	public async clearStore(store: string): Promise<void> {
		assertStore(store);
		this.stores.delete(store);
	}
}

// ---------------------------------------------------------------------------
// IndexedDB backend
// ---------------------------------------------------------------------------

export interface IndexedDBCacheStorageOptions {
	/** Database name. Defaults to `"linejs-cache"`. */
	dbName?: string;
	/** IDBFactory to use instead of the global `indexedDB` (tests). */
	indexedDB?: IDBFactory;
}

const KV_STORE = "__kv";
const CACHE_STORE_PREFIX = "cache:";

function cacheStoreName(store: string): string {
	return CACHE_STORE_PREFIX + store;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

function transactionDone(tx: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
		tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
	});
}

function toKeyRange(scan: NormalizedScan): IDBKeyRange | undefined {
	const { lower, lowerOpen, upper, upperOpen } = scan;
	if (lower !== undefined && upper !== undefined) {
		return IDBKeyRange.bound(lower, upper, lowerOpen, upperOpen);
	}
	if (lower !== undefined) return IDBKeyRange.lowerBound(lower, lowerOpen);
	if (upper !== undefined) return IDBKeyRange.upperBound(upper, upperOpen);
	return undefined;
}

/**
 * Browser {@link CacheBaseStorage} backed by IndexedDB.
 *
 * KV lives in a `__kv` object store; each cache store is an object
 * store `cache:<name>` with `keyPath: "key"`. Stores and indexes are
 * created lazily: the first write to a store (or scan by a new index
 * field) closes the database and reopens it with `version + 1`,
 * creating what is missing in the upgrade transaction. Reads of a
 * missing store never create it. Scans use a real index cursor when an
 * index field is given, and materialize matches before yielding (an
 * IndexedDB transaction cannot survive a consumer pausing between
 * yields); `limit` bounds the materialization.
 */
export class IndexedDBCacheStorage extends CacheBaseStorage {
	constructor(options: IndexedDBCacheStorageOptions = {}) {
		super();
		const factory = options.indexedDB ?? globalThis.indexedDB;
		if (!factory) {
			throw new TypeError("IndexedDBCacheStorage: indexedDB is not available in this environment");
		}
		this.factory = factory;
		this.dbName = options.dbName ?? "linejs-cache";
	}

	private factory: IDBFactory;
	private dbName: string;
	private db: IDBDatabase | null = null;
	private closeGeneration = 0;

	/** Close the database connection. Later use reopens it lazily. */
	public close(): void {
		this.closeGeneration++;
		this.db?.close();
		this.db = null;
	}
	/** Serializes open/upgrade so concurrent first-writes don't race. */
	private opening: Promise<unknown> = Promise.resolve();

	private open(
		version?: number,
		onUpgrade?: (db: IDBDatabase, tx: IDBTransaction) => void,
	): Promise<IDBDatabase> {
		const generation = this.closeGeneration;
		let blocked = false;
		return new Promise((resolve, reject) => {
			const request =
				version === undefined
					? this.factory.open(this.dbName)
					: this.factory.open(this.dbName, version);
			request.onupgradeneeded = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains(KV_STORE)) {
					db.createObjectStore(KV_STORE, { keyPath: "key" });
				}
				if (request.transaction) onUpgrade?.(db, request.transaction);
			};
			request.onsuccess = () => {
				const db = request.result;
				if (blocked || generation !== this.closeGeneration) {
					db.close();
					reject(new Error(`IndexedDBCacheStorage: opening "${this.dbName}" was superseded`));
					return;
				}
				// Validate pre-existing schema instead of assuming it.
				try {
					const names = [...db.objectStoreNames];
					if (names.length > 0) {
						const tx = db.transaction(names, "readonly");
						for (const name of names) {
							const os = tx.objectStore(name);
							if (
								(name === KV_STORE || name.startsWith(CACHE_STORE_PREFIX)) &&
								os.keyPath !== "key"
							) {
								throw new TypeError(
									`IndexedDBCacheStorage: store "${name}" has incompatible keyPath`,
								);
							}
							for (const idxName of [...os.indexNames]) {
								const idx = os.index(idxName);
								if (idx.keyPath !== idxName || idx.unique) {
									throw new TypeError(`IndexedDBCacheStorage: index "${idxName}" is incompatible`);
								}
							}
						}
					}
				} catch (e) {
					db.close();
					reject(e);
					return;
				}
				db.onversionchange = () => {
					// Another instance/tab is upgrading; let it proceed and
					// reopen lazily on next use.
					db.close();
					if (this.db === db) this.db = null;
				};
				this.db = db;
				resolve(db);
			};
			request.onerror = () => reject(request.error);
			request.onblocked = () => {
				blocked = true;
				reject(
					new Error(
						`IndexedDBCacheStorage: opening "${this.dbName}" is blocked by another connection`,
					),
				);
			};
		});
	}

	/**
	 * Open the database, creating the KV store plus the given cache
	 * store / index field if requested and missing (version bump).
	 */
	private ensure(storeName?: string, indexField?: string): Promise<IDBDatabase> {
		const run = async (): Promise<IDBDatabase> => {
			let db = this.db ?? (await this.open());
			const needsStore = storeName !== undefined && !db.objectStoreNames.contains(storeName);
			let needsIndex = false;
			if (!needsStore && storeName !== undefined && indexField !== undefined) {
				const tx = db.transaction(storeName, "readonly");
				needsIndex = !tx.objectStore(storeName).indexNames.contains(indexField);
			}
			if (db.objectStoreNames.contains(KV_STORE) && !needsStore && !needsIndex) {
				return db;
			}
			const nextVersion = db.version + 1;
			db.close();
			this.db = null;
			db = await this.open(nextVersion, (upgradeDb, tx) => {
				if (storeName !== undefined && !upgradeDb.objectStoreNames.contains(storeName)) {
					upgradeDb.createObjectStore(storeName, { keyPath: "key" });
				}
				if (storeName !== undefined && indexField !== undefined) {
					const objectStore = tx.objectStore(storeName);
					if (!objectStore.indexNames.contains(indexField)) {
						objectStore.createIndex(indexField, indexField);
					}
				}
			});
			return db;
		};
		const result = this.opening.then(run, run);
		// Keep the chain alive without leaking rejections into later opens.
		this.opening = result.catch(() => undefined);
		return result;
	}

	/**
	 * Run `fn` against an ensured database. If the connection was closed
	 * under us by another instance's upgrade, reopen and retry once.
	 */
	private async withDb<T>(
		storeName: string | undefined,
		indexField: string | undefined,
		fn: (db: IDBDatabase) => Promise<T>,
	): Promise<T> {
		const db = await this.ensure(storeName, indexField);
		try {
			return await fn(db);
		} catch (error) {
			if (error instanceof DOMException && error.name === "InvalidStateError" && this.db !== db) {
				return await fn(await this.ensure(storeName, indexField));
			}
			throw error;
		}
	}

	public async set(key: Storage["Key"], value: Storage["Value"]): Promise<void> {
		const cloned = structuredClone(value);
		await this.withDb(undefined, undefined, async (db) => {
			const tx = db.transaction(KV_STORE, "readwrite");
			tx.objectStore(KV_STORE).put({ key, value: cloned });
			await transactionDone(tx);
		});
	}

	public async get(key: Storage["Key"]): Promise<Storage["Value"] | undefined> {
		return await this.withDb(undefined, undefined, async (db) => {
			const tx = db.transaction(KV_STORE, "readonly");
			const entry = (await requestToPromise(tx.objectStore(KV_STORE).get(key))) as
				| { key: string; value: Storage["Value"] }
				| undefined;
			return entry?.value;
		});
	}

	public async delete(key: Storage["Key"]): Promise<void> {
		await this.withDb(undefined, undefined, async (db) => {
			const tx = db.transaction(KV_STORE, "readwrite");
			tx.objectStore(KV_STORE).delete(key);
			await transactionDone(tx);
		});
	}

	/** Clear KV and every cache store. */
	public async clear(): Promise<void> {
		await this.withDb(undefined, undefined, async (db) => {
			const names = [...db.objectStoreNames];
			const tx = db.transaction(names, "readwrite");
			for (const name of names) tx.objectStore(name).clear();
			await transactionDone(tx);
		});
	}

	public async getAll(): Promise<Record<Storage["Key"], Storage["Value"]>> {
		return await this.withDb(undefined, undefined, async (db) => {
			if (!db.objectStoreNames.contains(KV_STORE)) return {};
			const tx = db.transaction(KV_STORE, "readonly");
			const entries = (await requestToPromise(tx.objectStore(KV_STORE).getAll())) as {
				key: string;
				value: Storage["Value"];
			}[];
			return Object.fromEntries(entries.map(({ key, value }) => [key, value]));
		});
	}

	public async migrate(storage: BaseStorage): Promise<void> {
		const { kv, stores } = await this.withDb(undefined, undefined, async (db) => {
			const tx = db.transaction(KV_STORE, "readonly");
			const entries = (await requestToPromise(tx.objectStore(KV_STORE).getAll())) as {
				key: string;
				value: Storage["Value"];
			}[];
			return {
				kv: entries.map(({ key, value }) => [key, value] as const),
				stores: [...db.objectStoreNames]
					.filter((name) => name.startsWith(CACHE_STORE_PREFIX))
					.map((name) => name.slice(CACHE_STORE_PREFIX.length)),
			};
		});
		await migrateCacheStorage(this, storage, kv, stores);
	}

	public async getRecord(store: string, key: string): Promise<CacheRecord | undefined> {
		assertStore(store);
		const storeName = cacheStoreName(store);
		return await this.withDb(undefined, undefined, async (db) => {
			if (!db.objectStoreNames.contains(storeName)) return undefined;
			const tx = db.transaction(storeName, "readonly");
			return (await requestToPromise(tx.objectStore(storeName).get(key))) as
				| CacheRecord
				| undefined;
		});
	}

	public async putRecord(store: string, record: CacheRecord): Promise<void> {
		await this.putMany(store, [record]);
	}

	public async putMany(store: string, records: Iterable<CacheRecord>): Promise<void> {
		assertStore(store);
		const prepared = [...records].map((record) => {
			assertRecord(record);
			return structuredClone(record);
		});
		if (prepared.length === 0) return;
		const storeName = cacheStoreName(store);
		await this.withDb(storeName, undefined, async (db) => {
			const tx = db.transaction(storeName, "readwrite");
			const objectStore = tx.objectStore(storeName);
			for (const record of prepared) objectStore.put(record);
			await transactionDone(tx);
		});
	}

	public async deleteRecord(store: string, key: string): Promise<void> {
		assertStore(store);
		const storeName = cacheStoreName(store);
		await this.withDb(undefined, undefined, async (db) => {
			if (!db.objectStoreNames.contains(storeName)) return;
			const tx = db.transaction(storeName, "readwrite");
			tx.objectStore(storeName).delete(key);
			await transactionDone(tx);
		});
	}

	public async *scan(store: string, opts?: ScanOptions): AsyncIterable<CacheRecord> {
		assertStore(store);
		const scan = normalizeScanOptions(opts);
		if (scan.limit === 0) return;
		const storeName = cacheStoreName(store);
		// "key" is the primary key; no secondary index needed for it.
		const indexField = scan.index === "key" ? undefined : scan.index;
		const records = await this.withDb(undefined, undefined, async (db) => {
			if (!db.objectStoreNames.contains(storeName)) return [];
			// Store exists: lazily create the index if this is its
			// first indexed scan (may reopen the database).
			const ready = indexField === undefined ? db : await this.ensure(storeName, indexField);
			const tx = ready.transaction(storeName, "readonly");
			const objectStore = tx.objectStore(storeName);
			const source = indexField === undefined ? objectStore : objectStore.index(indexField);
			const request = source.openCursor(toKeyRange(scan), scan.order === "desc" ? "prev" : "next");
			const collected: CacheRecord[] = [];
			let cursor = await requestToPromise(request);
			while (cursor) {
				const record = cursor.value as CacheRecord;
				const indexValue = record[scan.index ?? "key"];
				if (
					typeof indexValue === "string" ||
					(typeof indexValue === "number" && !Number.isNaN(indexValue))
				) {
					collected.push(record);
				}
				if (scan.limit !== undefined && collected.length >= scan.limit) break;
				const next = requestToPromise(request);
				cursor.continue();
				cursor = await next;
			}
			return collected;
		});
		yield* records;
	}

	public async clearStore(store: string): Promise<void> {
		assertStore(store);
		const storeName = cacheStoreName(store);
		await this.withDb(undefined, undefined, async (db) => {
			if (!db.objectStoreNames.contains(storeName)) return;
			const tx = db.transaction(storeName, "readwrite");
			tx.objectStore(storeName).clear();
			await transactionDone(tx);
		});
	}
}
