import { BaseStorage, type Storage } from "./base.ts";

function cloneValue<T>(value: T): T {
	try {
		return structuredClone(value);
	} catch {
		throw new TypeError("MemoryStorage: value is not structured-cloneable");
	}
}

/** Memory Storage for LINE Client. Values are structured-cloned on
 * read and write, matching IndexedDB, so held references cannot
 * mutate stored state. */
export class MemoryStorage extends BaseStorage {
	constructor(extendData?: Record<Storage["Key"], Storage["Value"]>) {
		super();
		if (extendData)
			this.data = new Map(Object.entries(extendData).map(([k, v]) => [k, cloneValue(v)]));
	}
	private data: Map<Storage["Key"], Storage["Value"]> = new Map();
	public async set(key: Storage["Key"], value: Storage["Value"]): Promise<void> {
		this.data.set(key, cloneValue(value));
	}
	public async get(key: Storage["Key"]): Promise<Storage["Value"] | undefined> {
		const v = this.data.get(key);
		return v === undefined ? undefined : cloneValue(v);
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
		for (const [key, value] of Object.entries(kv)) await storage.set(key, value);
	}
}
