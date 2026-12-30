// Node.js-only storage. Import via "@evex-dev/linejs/storage/file";
// it is kept out of storage/mod.ts so the base import graph has no
// node:fs in it.
import * as fs from "node:fs";
import * as path from "node:path";
import { BaseStorage, type Storage } from "./base.ts";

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
