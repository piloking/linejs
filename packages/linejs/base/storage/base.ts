import type { LooseType } from "../types.ts";

export interface Storage {
	Key: string;
	// Plain JSON-shaped values only. Backends differ beyond that:
	// FileStorage persists JSON and rejects non-plain values
	// (bigint/Uint8Array/Map/class instances) instead of degrading
	// them to `{}`; MemoryStorage deep-copies plain data on set/get
	// so references are not shared. Callers must not JSON-stringify
	// objects before set(). Arrays are included for list-shaped
	// values (e.g. sync state).
	Value:
		| string
		| number
		| boolean
		| null
		| Record<string | number, LooseType>
		| LooseType[];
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
	 * @description Migrate all data to another storage.
	 */
	public abstract migrate(storage: BaseStorage): Promise<void>;
}
