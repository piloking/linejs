import { BaseStorage, type Storage } from "./base.ts";

/**
 * Deep-copy plain data (and Uint8Array/Map/Set/Date) so callers
 * cannot mutate stored state through a returned reference, or vice
 * versa (audit base #17). Class instances are passed by reference:
 * cloning them generically (structuredClone) would strip their
 * prototype and private fields.
 */
function cloneValue<T>(value: T): T {
	if (Array.isArray(value)) return value.map(cloneValue) as T;
	if (value instanceof Uint8Array) return Uint8Array.from(value) as T;
	if (value instanceof Map) {
		return new Map([...value].map(([k, v]) => [cloneValue(k), cloneValue(v)])) as T;
	}
	if (value instanceof Set) return new Set([...value].map(cloneValue)) as T;
	if (value instanceof Date) return new Date(value.getTime()) as T;
	if (typeof value === "object" && value !== null) {
		const proto = Object.getPrototypeOf(value);
		if (proto === Object.prototype || proto === null) {
			return Object.fromEntries(
				Object.entries(value).map(([k, v]) => [k, cloneValue(v)]),
			) as T;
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
			this.data = new Map(
				Object.entries(extendData).map(([k, v]) => [k, cloneValue(v)]),
			);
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
		for (const [key, value] of Object.entries(this.getAll())) {
			await storage.set(key, value);
		}
	}
}
