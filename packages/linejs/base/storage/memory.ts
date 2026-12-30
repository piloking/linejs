import { BaseStorage, type Storage } from "./base.ts";

/**
 * Deep-copy plain data (and Uint8Array/Map/Set/Date) so callers
 * cannot mutate stored state through a returned reference, or vice
 * versa (audit base #17). Class instances are passed by reference:
 * cloning them generically (structuredClone) would strip their
 * prototype and private fields.
 */
function cloneValue<T>(value: T, seen = new WeakMap<object, unknown>()): T {
	if (typeof value === "object" && value !== null) {
		const hit = seen.get(value);
		if (hit !== undefined) return hit as T;
	}
	if (Array.isArray(value)) {
		const copy: unknown[] = [];
		seen.set(value, copy);
		for (const item of value) copy.push(cloneValue(item, seen));
		return copy as T;
	}
	if (value instanceof Uint8Array) return Uint8Array.from(value) as T;
	if (value instanceof Map) {
		const copy = new Map();
		seen.set(value, copy);
		for (const [k, v] of value) copy.set(cloneValue(k, seen), cloneValue(v, seen));
		return copy as T;
	}
	if (value instanceof Set) {
		const copy = new Set();
		seen.set(value, copy);
		for (const item of value) copy.add(cloneValue(item, seen));
		return copy as T;
	}
	if (value instanceof Date) return new Date(value.getTime()) as T;
	if (typeof value === "object" && value !== null) {
		const proto = Object.getPrototypeOf(value);
		if (proto === Object.prototype || proto === null) {
			const copy: Record<string, unknown> = {};
			seen.set(value, copy);
			for (const [k, v] of Object.entries(value)) copy[k] = cloneValue(v, seen);
			return copy as T;
		}
	}
	return value;
}

/**
 * @classdesc Memory Storage for LINE Client
 * @constructor
 */
export class MemoryStorage extends BaseStorage {
	/**
	 * Create a new MemoryStorage instance, with initial data.
	 *
	 * @param {Record<Storage["Key"], Storage["Value"]>} [extendData] - Initial data to be stored in the memory storage.
	 */
	constructor(extendData?: Record<Storage["Key"], Storage["Value"]>) {
		super();
		if (extendData) {
			this.data = new Map(Object.entries(extendData).map(([k, v]) => [k, cloneValue(v)]));
		}
	}

	private data: Map<Storage["Key"], Storage["Value"]> = new Map();

	public async set(key: Storage["Key"], value: Storage["Value"]): Promise<void> {
		this.data.set(key, cloneValue(value));
	}

	public async get(key: Storage["Key"]): Promise<Storage["Value"] | undefined> {
		return cloneValue(this.data.get(key));
	}

	public async delete(key: Storage["Key"]): Promise<void> {
		this.data.delete(key);
	}

	public async clear(): Promise<void> {
		this.data.clear();
	}

	public getAll(): Record<Storage["Key"], Storage["Value"]> {
		return Object.fromEntries([...this.data].map(([k, v]) => [k, cloneValue(v)]));
	}

	public async migrate(storage: BaseStorage): Promise<void> {
		const kv = this.getAll();
		await storage.clear();
		for (const [key, value] of Object.entries(kv)) {
			await storage.set(key, value);
		}
	}
}
