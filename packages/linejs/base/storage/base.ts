import type { LooseType } from "../types.ts";

export interface Storage {
	Key: string;
	// Plain JSON-shaped values only: bigint, Map, Uint8Array and
	// ThriftStruct values are NOT representable in every backend
	// (structured clone in IndexedDB/memory, JSON in file) and
	// must be encoded (e.g. base64 / envelope) by the caller.
	// FileStorage rejects non-plain values instead of degrading
	// them to `{}`; MemoryStorage deep-copies on set/get so
	// references are not shared. Callers must not JSON-stringify
	// objects before set(). Arrays are included for list-shaped
	// values (e.g. sync state).
	Value: string | number | boolean | null | Record<string | number, LooseType> | LooseType[];
}

/**
 * @classdesc Base Storage for LINE Client
 */
export abstract class BaseStorage {
	/**
	 * @description Set a value.
	 *
	 * @param {Storage["Key"]} key
	 * @param {Storage["Value"]} value
	 */
	public abstract set(key: Storage["Key"], value: Storage["Value"]): Promise<void>;

	/**
	 * @description Get a value.
	 *
	 * @param {Storage["Key"]} key
	 *
	 * @returns {Promise<Storage["Value"] | undefined>} value
	 */
	public abstract get(key: Storage["Key"]): Promise<Storage["Value"] | undefined>;

	/**
	 * @description Delete a value.
	 *
	 * @param {Storage["Key"]} key
	 */
	public abstract delete(key: Storage["Key"]): Promise<void>;

	/**
	 * @description Clear all data.
	 */
	public abstract clear(): Promise<void>;

	/**
	 * @description Migrate all data to another storage. The target is
	 * cleared first so stale keys from another account cannot survive.
	 * Not atomic: a failure mid-migrate leaves a partial copy.
	 */
	public abstract migrate(storage: BaseStorage): Promise<void>;

	/** All KV entries, where the backend can enumerate them. */
	public getAll?():
		| Promise<Record<Storage["Key"], Storage["Value"]>>
		| Record<Storage["Key"], Storage["Value"]>;
}
