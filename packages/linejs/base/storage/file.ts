// Node.js-only storage. Import via "@evex-dev/linejs/storage/file";
// it is kept out of storage/mod.ts so the base import graph has no
// node:fs in it.
import * as fs from "node:fs";
import * as path from "node:path";
import { BaseStorage, type Storage } from "./base.ts";
import {
	assertRecord,
	assertStore,
	CacheBaseStorage,
	type CacheRecord,
	migrateCacheStorage,
	normalizeScanOptions,
	type ScanOptions,
	scanRecords,
} from "./cache.ts";

type Data = Record<Storage["Key"], Storage["Value"]>;

function parseData(text: string, filePath: string): Data {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text || "{}");
	} catch (error) {
		throw new Error(`FileStorage: ${filePath} is not valid JSON; refusing to overwrite it`, {
			cause: error,
		});
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`FileStorage: ${filePath} does not contain a JSON object`);
	}
	return parsed as Data;
}

/**
 * FileStorage persists JSON, so values must be plain JSON data.
 * bigint / Uint8Array / Map / class instances (e.g. ThriftStruct)
 * would silently degrade to `{}` or throw inside JSON.stringify;
 * reject them up front instead (audit base #17).
 */
function assertJsonValue(value: unknown, where: string, seen = new Set<object>()): void {
	if (value === null || typeof value === "string" || typeof value === "boolean") return;
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw new TypeError(`FileStorage: ${where} is not finite`);
		return;
	}
	if (Array.isArray(value)) {
		if (seen.has(value)) throw new TypeError(`FileStorage: ${where} is circular`);
		seen.add(value);
		value.forEach((item, i) => assertJsonValue(item, `${where}[${i}]`, seen));
		seen.delete(value);
		return;
	}
	if (typeof value === "object") {
		const proto = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) {
			throw new TypeError(
				`FileStorage: ${where} is not plain JSON data (${value.constructor?.name ?? "object"})`,
			);
		}
		if (seen.has(value)) throw new TypeError(`FileStorage: ${where} is circular`);
		seen.add(value);
		for (const [key, item] of Object.entries(value)) {
			assertJsonValue(item, `${where}.${key}`, seen);
		}
		seen.delete(value);
		return;
	}
	throw new TypeError(`FileStorage: ${where} has non-JSON type ${typeof value}`);
}

/**
 * File Storage for LINE Client. JSON object file; writes are atomic
 * (temp file + rename) and errors propagate instead of overwriting
 * existing data.
 */
export class FileStorage extends BaseStorage {
	private writeLock: Promise<void> = Promise.resolve();
	private path: string;
	private tmpCounter = 0;

	/**
	 * @description Construct a FileStorage with the given path and data.
	 *
	 * A missing file (and missing parent directories) is created.
	 * An existing file is validated and never overwritten on error:
	 * a corrupt or unreadable file throws instead of being reset to
	 * `{}` (audit base #5).
	 *
	 * @param {string} path - The path to the file.
	 * @param {string} [extendData] - JSON object text replacing the
	 * file contents (or creating the file with it).
	 */
	constructor(filePath: string, extendData?: string) {
		super();
		this.path = filePath;
		if (extendData !== undefined) parseData(extendData, filePath);
		let existing: string | undefined;
		try {
			existing = fs.readFileSync(this.path, "utf-8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		if (existing !== undefined) parseData(existing, filePath);
		if (existing === undefined || extendData !== undefined) {
			fs.mkdirSync(path.dirname(path.resolve(this.path)), { recursive: true });
			this.writeSync(extendData ?? "{}");
		}
	}

	private writeSync(text: string): void {
		const tmp = `${this.path}.tmp-${process.pid}-${this.tmpCounter++}-${Math.random().toString(36).slice(2)}`;
		try {
			fs.writeFileSync(tmp, text, "utf-8");
			fs.renameSync(tmp, this.path);
		} catch (error) {
			try {
				fs.unlinkSync(tmp);
			} catch {
				// tmp may not exist; the original error matters.
			}
			throw error;
		}
	}

	private async writeAll(data: Data): Promise<void> {
		// Atomic replace: a crash mid-write leaves the old file, not
		// truncated JSON that the next constructor would reset.
		const tmp = `${this.path}.tmp-${process.pid}-${this.tmpCounter++}-${Math.random().toString(36).slice(2)}`;
		try {
			await fs.promises.mkdir(path.dirname(path.resolve(this.path)), { recursive: true });
			await fs.promises.writeFile(tmp, JSON.stringify(data), "utf-8");
			await fs.promises.rename(tmp, this.path);
		} catch (error) {
			await fs.promises.unlink(tmp).catch(() => {});
			throw error;
		}
	}
	private async withLock<T>(fn: () => Promise<T>): Promise<T> {
		let resolve!: () => void;
		const next = new Promise<void>((r) => {
			resolve = r;
		});
		const prev = this.writeLock;
		this.writeLock = next;
		await prev;
		try {
			return await fn();
		} finally {
			resolve();
		}
	}
	public async set(key: Storage["Key"], value: Storage["Value"]): Promise<void> {
		assertJsonValue(value, `value for "${key}"`);
		await this.withLock(async () => {
			const data = await this.getAll();
			data[key] = value;
			await this.writeAll(data);
		});
	}
	public async get(key: Storage["Key"]): Promise<Storage["Value"] | undefined> {
		return (await this.getAll())[key];
	}
	public async delete(key: Storage["Key"]): Promise<void> {
		await this.withLock(async () => {
			const data = await this.getAll();
			delete data[key];
			await this.writeAll(data);
		});
	}
	public async clear(): Promise<void> {
		await this.withLock(async () => {
			await this.writeAll({});
		});
	}

	public async getAll(): Promise<Data> {
		let file: string;
		try {
			file = await fs.promises.readFile(this.path, "utf-8");
		} catch (error) {
			// Only a missing file means "empty"; other read errors
			// must not turn into `{}` that the next set() persists
			// over the real data.
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
			throw error;
		}
		return parseData(file, this.path);
	}

	public async migrate(storage: BaseStorage): Promise<void> {
		const kv = await this.getAll();
		await storage.clear();
		for (const [key, value] of Object.entries(kv)) await storage.set(key, value);
	}
}

// ---------------------------------------------------------------------------
// File cache backend (JSONL append log per store)
// ---------------------------------------------------------------------------

export interface FileCacheStorageOptions {
	/**
	 * Compaction runs after a write when dead lines (superseded puts and
	 * tombstones) exceed `2 * liveRecords + compactAfterDeadLines`.
	 * @default 1000
	 */
	compactAfterDeadLines?: number;
}

interface StoreState {
	records: Map<string, CacheRecord>;
	/** Complete lines currently in the log file. */
	lines: number;
	loaded: boolean;
	/** Byte offset to truncate a torn tail to before the next append. */
	truncateTo?: number;
	/** Last line was complete JSON but had no trailing newline. */
	needsNewline: boolean;
	lock: Promise<void>;
}

const SAFE_STORE_NAME = /^[A-Za-z0-9_-]+$/;

/**
 * Store name -> file basename (without `.jsonl`). Safe names (the known
 * cache stores) stay readable; anything else is base64url behind a `%`
 * marker safe names cannot contain, so arbitrary names cannot traverse
 * out of the stores directory or collide with a safe name.
 */
function storeFileBaseName(store: string): string {
	if (SAFE_STORE_NAME.test(store)) return store;
	const encoded = `%${Buffer.from(store, "utf-8").toString("base64url")}`;
	if (encoded.length > 240) {
		throw new TypeError(`FileCacheStorage: store name is too long: ${JSON.stringify(store)}`);
	}
	return encoded;
}

/** Inverse of {@link storeFileBaseName}; `undefined` for foreign files. */
function storeNameFromFileBaseName(base: string): string | undefined {
	if (SAFE_STORE_NAME.test(base)) return base;
	if (!base.startsWith("%")) return undefined;
	const decoded = Buffer.from(base.slice(1), "base64url").toString("utf-8");
	// Reject non-canonical encodings (foreign or damaged file names).
	return storeFileBaseName(decoded) === base ? decoded : undefined;
}

type LogEntry = { k: string; r: CacheRecord } | { k: string; d: 1 };

function parseLogEntry(text: string): LogEntry {
	const parsed: unknown = JSON.parse(text);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("log entry is not an object");
	}
	const entry = parsed as Record<string, unknown>;
	if (typeof entry.k !== "string" || entry.k === "") {
		throw new Error("log entry has no key");
	}
	if (entry.d === 1) return { k: entry.k, d: 1 };
	const record = entry.r as CacheRecord;
	assertRecord(record);
	if (record.key !== entry.k) throw new Error("log entry key does not match record key");
	return { k: entry.k, r: record };
}

/**
 * Node.js {@link CacheBaseStorage} backed by files under one directory:
 *
 * ```
 * <dir>/kv.json               KV, via {@link FileStorage}
 * <dir>/stores/<store>.jsonl  one append-only log per cache store
 * ```
 *
 * Log lines are `{"k":<key>,"r":<record>}` for a put and
 * `{"k":<key>,"d":1}` for a delete. A store is replayed into an
 * in-memory Map on first access; reads and scans serve from memory
 * (the client cache is memory-resident anyway), writes append one line
 * per record. When dead lines (superseded puts, tombstones) exceed
 * `2 * live + compactAfterDeadLines`, the log is rewritten with only
 * the live records (temp file + rename).
 *
 * Crash behavior: a torn final line (no trailing newline, unparseable)
 * is ignored and truncated before the next append. Corruption anywhere
 * else moves the log aside to `<store>.jsonl.corrupt` (with a
 * `console.warn`) and the store starts empty — cache data is
 * reconstructible, unlike KV, whose corruption still throws via
 * {@link FileStorage}. No fsync is performed, matching FileStorage.
 *
 * Records must be plain JSON data (envelopes and string/number meta
 * already are); non-JSON values are rejected like FileStorage KV
 * values. Concurrent use from multiple processes is not supported.
 */
export class FileCacheStorage extends CacheBaseStorage {
	private dir: string;
	private kv: FileStorage;
	private compactAfterDeadLines: number;
	private states: Map<string, StoreState> = new Map();
	private tmpCounter = 0;

	/**
	 * @param dirPath - Directory holding `kv.json` and `stores/`.
	 * Created if missing. An existing corrupt `kv.json` throws.
	 */
	constructor(dirPath: string, options: FileCacheStorageOptions = {}) {
		super();
		const threshold = options.compactAfterDeadLines ?? 1000;
		if (!Number.isInteger(threshold) || threshold < 0) {
			throw new RangeError(
				`FileCacheStorage: compactAfterDeadLines must be a non-negative integer: ${threshold}`,
			);
		}
		this.dir = dirPath;
		this.compactAfterDeadLines = threshold;
		this.kv = new FileStorage(path.join(dirPath, "kv.json"));
	}

	private storesDir(): string {
		return path.join(this.dir, "stores");
	}

	private storeFile(store: string): string {
		return path.join(this.storesDir(), `${storeFileBaseName(store)}.jsonl`);
	}

	private stateOf(store: string): StoreState {
		let state = this.states.get(store);
		if (!state) {
			state = {
				records: new Map(),
				lines: 0,
				loaded: false,
				needsNewline: false,
				lock: Promise.resolve(),
			};
			this.states.set(store, state);
		}
		return state;
	}

	private async withLock<T>(state: StoreState, fn: () => Promise<T>): Promise<T> {
		let resolve!: () => void;
		const next = new Promise<void>((r) => {
			resolve = r;
		});
		const prev = state.lock;
		state.lock = next;
		await prev;
		try {
			return await fn();
		} finally {
			resolve();
		}
	}

	/** Run `fn` under the store's lock with its log replayed. */
	private async withStore<T>(store: string, fn: (state: StoreState) => Promise<T>): Promise<T> {
		const state = this.stateOf(store);
		return await this.withLock(state, async () => {
			await this.ensureLoaded(store, state);
			return await fn(state);
		});
	}

	private async ensureLoaded(store: string, state: StoreState): Promise<void> {
		if (state.loaded) return;
		const file = this.storeFile(store);
		let content: Buffer;
		try {
			content = await fs.promises.readFile(file);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				state.loaded = true;
				return;
			}
			throw error;
		}
		const records = new Map<string, CacheRecord>();
		let lines = 0;
		let truncateTo: number | undefined;
		let needsNewline = false;
		try {
			const lastNewline = content.lastIndexOf(0x0a);
			const complete = content.subarray(0, lastNewline + 1).toString("utf-8");
			const tail = content.subarray(lastNewline + 1).toString("utf-8");
			const completeLines = complete === "" ? [] : complete.slice(0, -1).split("\n");
			for (const line of completeLines) {
				const entry = parseLogEntry(line);
				if ("d" in entry) records.delete(entry.k);
				else records.set(entry.k, entry.r);
				lines++;
			}
			if (tail !== "") {
				// No trailing newline: either a complete final line whose
				// newline was lost, or a torn write. Accept the former,
				// drop (and later truncate) the latter.
				try {
					const entry = parseLogEntry(tail);
					if ("d" in entry) records.delete(entry.k);
					else records.set(entry.k, entry.r);
					lines++;
					needsNewline = true;
				} catch {
					truncateTo = lastNewline + 1;
				}
			}
		} catch (error) {
			// Corruption before the tail: the cache is reconstructible, so
			// move the log aside and start empty instead of throwing.
			const aside = await this.moveAside(file);
			console.warn(
				`FileCacheStorage: corrupt cache log for store ${JSON.stringify(store)} ` +
					`moved to ${aside}; starting with an empty store`,
				error,
			);
			state.records = new Map();
			state.lines = 0;
			state.truncateTo = undefined;
			state.needsNewline = false;
			state.loaded = true;
			return;
		}
		state.records = records;
		state.lines = lines;
		state.truncateTo = truncateTo;
		state.needsNewline = needsNewline;
		state.loaded = true;
	}

	/** Rename `file` to `<file>.corrupt` (suffixed if taken); return the target. */
	private async moveAside(file: string): Promise<string> {
		for (let i = 0; ; i++) {
			const target = i === 0 ? `${file}.corrupt` : `${file}.corrupt-${i}`;
			try {
				await fs.promises.link(file, target);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
				throw error;
			}
			await fs.promises.unlink(file);
			return target;
		}
	}

	/** Append log lines under the store lock; repairs a torn tail first. */
	private async appendLines(store: string, state: StoreState, text: string): Promise<void> {
		const file = this.storeFile(store);
		await fs.promises.mkdir(this.storesDir(), { recursive: true });
		if (state.truncateTo !== undefined) {
			await fs.promises.truncate(file, state.truncateTo);
			state.truncateTo = undefined;
		}
		const prefix = state.needsNewline ? "\n" : "";
		await fs.promises.appendFile(file, prefix + text, "utf-8");
		state.needsNewline = false;
	}

	private async maybeCompact(store: string, state: StoreState): Promise<void> {
		const live = state.records.size;
		const dead = state.lines - live;
		if (dead <= 2 * live + this.compactAfterDeadLines) return;
		const file = this.storeFile(store);
		const tmp = `${file}.tmp-${process.pid}-${this.tmpCounter++}-${Math.random().toString(36).slice(2)}`;
		try {
			const text = [...state.records.values()]
				.map((record) => `${JSON.stringify({ k: record.key, r: record })}\n`)
				.join("");
			await fs.promises.writeFile(tmp, text, "utf-8");
			await fs.promises.rename(tmp, file);
			state.lines = live;
			state.truncateTo = undefined;
			state.needsNewline = false;
		} catch (error) {
			await fs.promises.unlink(tmp).catch(() => {});
			// The append already succeeded; compaction is housekeeping and
			// retries after the next write.
			console.warn(`FileCacheStorage: compaction of store ${JSON.stringify(store)} failed`, error);
		}
	}

	/** Store names present on disk (decoded) plus any already loaded. */
	private async knownStores(): Promise<string[]> {
		const names = new Set(this.states.keys());
		let entries: string[];
		try {
			entries = await fs.promises.readdir(this.storesDir());
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [...names];
			throw error;
		}
		for (const entry of entries) {
			if (!entry.endsWith(".jsonl")) continue;
			const name = storeNameFromFileBaseName(entry.slice(0, -".jsonl".length));
			if (name !== undefined) names.add(name);
		}
		return [...names];
	}

	// KV: delegated to FileStorage (<dir>/kv.json).

	public async set(key: Storage["Key"], value: Storage["Value"]): Promise<void> {
		await this.kv.set(key, value);
	}

	public async get(key: Storage["Key"]): Promise<Storage["Value"] | undefined> {
		return await this.kv.get(key);
	}

	public async delete(key: Storage["Key"]): Promise<void> {
		await this.kv.delete(key);
	}

	public async getAll(): Promise<Record<Storage["Key"], Storage["Value"]>> {
		return await this.kv.getAll();
	}

	/** Clear KV and every cache store, including corrupt-log backups. */
	public async clear(): Promise<void> {
		for (const store of await this.knownStores()) {
			await this.clearStore(store);
		}
		// Foreign/undecodable log files and leftovers are cache too; a
		// cleared storage must not keep stale records around.
		let entries: string[] = [];
		try {
			entries = await fs.promises.readdir(this.storesDir());
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		for (const entry of entries) {
			if (entry.endsWith(".jsonl") || entry.includes(".jsonl.corrupt") || entry.includes(".tmp-")) {
				await fs.promises.unlink(path.join(this.storesDir(), entry)).catch((error) => {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				});
			}
		}
		await this.kv.clear();
	}

	public async migrate(storage: BaseStorage): Promise<void> {
		const kv = await this.kv.getAll();
		await migrateCacheStorage(this, storage, Object.entries(kv), await this.knownStores());
	}

	// Cache stores.

	public async getRecord(store: string, key: string): Promise<CacheRecord | undefined> {
		assertStore(store);
		return await this.withStore(store, async (state) => {
			const record = state.records.get(key);
			return record === undefined ? undefined : structuredClone(record);
		});
	}

	public async putRecord(store: string, record: CacheRecord): Promise<void> {
		await this.putMany(store, [record]);
	}

	public async putMany(store: string, records: Iterable<CacheRecord>): Promise<void> {
		assertStore(store);
		// Validate and clone everything before writing, so a bad record
		// does not leave a partial write behind.
		const prepared = [...records].map((record) => {
			assertRecord(record);
			assertJsonValue(record, `record "${record.key}" in store "${store}"`);
			return structuredClone(record);
		});
		if (prepared.length === 0) return;
		const text = prepared
			.map((record) => `${JSON.stringify({ k: record.key, r: record })}\n`)
			.join("");
		await this.withStore(store, async (state) => {
			await this.appendLines(store, state, text);
			for (const record of prepared) state.records.set(record.key, record);
			state.lines += prepared.length;
			await this.maybeCompact(store, state);
		});
	}

	public async deleteRecord(store: string, key: string): Promise<void> {
		assertStore(store);
		await this.withStore(store, async (state) => {
			if (!state.records.has(key)) return;
			await this.appendLines(store, state, `${JSON.stringify({ k: key, d: 1 })}\n`);
			state.records.delete(key);
			state.lines += 1;
			await this.maybeCompact(store, state);
		});
	}

	public async *scan(store: string, opts?: ScanOptions): AsyncIterable<CacheRecord> {
		assertStore(store);
		const scan = normalizeScanOptions(opts);
		const records = await this.withStore(store, async (state) =>
			scanRecords(state.records.values(), scan).map((record) => structuredClone(record)),
		);
		yield* records;
	}

	public async clearStore(store: string): Promise<void> {
		assertStore(store);
		const state = this.stateOf(store);
		await this.withLock(state, async () => {
			const file = this.storeFile(store);
			await fs.promises.unlink(file).catch((error) => {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			});
			// Corrupt-log backups hold the same records; clear them too.
			let entries: string[] = [];
			try {
				entries = await fs.promises.readdir(this.storesDir());
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
			const corruptPrefix = `${path.basename(file)}.corrupt`;
			for (const entry of entries) {
				if (entry === corruptPrefix || entry.startsWith(`${corruptPrefix}-`)) {
					await fs.promises.unlink(path.join(this.storesDir(), entry)).catch((error) => {
						if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
					});
				}
			}
			state.records = new Map();
			state.lines = 0;
			state.truncateTo = undefined;
			state.needsNewline = false;
			state.loaded = true;
		});
	}
}
