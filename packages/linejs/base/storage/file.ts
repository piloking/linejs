// Node.js-only storage. Import via "@evex-dev/linejs/storage/file";
// it is kept out of storage/mod.ts so the base import graph has no
// node:fs in it.
import * as fs from "node:fs";
import * as path from "node:path";
import { BaseStorage, type Storage } from "./base.ts";

function parseData(text: string, file: string): Record<Storage["Key"], Storage["Value"]> {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch (e) {
		throw new Error(`FileStorage: corrupt JSON in ${file}: ${(e as Error).message}`);
	}
	if (!data || typeof data !== "object" || Array.isArray(data)) {
		throw new Error(`FileStorage: expected a JSON object in ${file}`);
	}
	return data as Record<Storage["Key"], Storage["Value"]>;
}
function assertJsonValue(value: unknown, seen = new Set<object>()): void {
	if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
		if (typeof value === "number" && !Number.isFinite(value))
			throw new TypeError("FileStorage: non-finite numbers are not JSON values");
		return;
	}
	if (Array.isArray(value)) {
		if (seen.has(value)) throw new TypeError("FileStorage: circular values are not JSON values");
		seen.add(value);
		for (const v of value) assertJsonValue(v, seen);
		seen.delete(value);
		return;
	}
	if (typeof value === "object") {
		const proto = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) {
			throw new TypeError(
				"FileStorage: only plain JSON values can be stored (bigint/Map/Uint8Array/struct would be lossy)",
			);
		}
		if (seen.has(value as object))
			throw new TypeError("FileStorage: circular values are not JSON values");
		seen.add(value as object);
		for (const v of Object.values(value as object)) assertJsonValue(v, seen);
		seen.delete(value as object);
		return;
	}
	throw new TypeError(`FileStorage: ${typeof value} values are not JSON values`);
}

/**
 * File Storage for LINE Client. JSON object file; writes are atomic
 * (temp file + rename) and errors propagate instead of overwriting
 * existing data.
 */
export class FileStorage extends BaseStorage {
	private writeLock: Promise<void> = Promise.resolve();
	private path: string;
	constructor(filePath: string, extendData?: string) {
		super();
		this.path = filePath;
		if (extendData !== undefined) parseData(extendData, filePath);
		try {
			parseData(fs.readFileSync(this.path, "utf-8"), this.path);
			if (extendData !== undefined) this.writeSync(extendData);
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
			fs.mkdirSync(path.dirname(path.resolve(this.path)), { recursive: true });
			this.writeSync(extendData || "{}");
		}
	}
	private writeSync(text: string): void {
		const tmp = `${this.path}.tmp-${process.pid}-${Date.now()}`;
		fs.writeFileSync(tmp, text, "utf-8");
		fs.renameSync(tmp, this.path);
	}
	private async writeAll(data: Record<Storage["Key"], Storage["Value"]>): Promise<void> {
		const tmp = `${this.path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
		await fs.promises.writeFile(tmp, JSON.stringify(data), "utf-8");
		await fs.promises.rename(tmp, this.path);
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
		assertJsonValue(value);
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
	public async getAll(): Promise<Record<Storage["Key"], Storage["Value"]>> {
		const file = await fs.promises.readFile(this.path, "utf-8");
		return parseData(file, this.path);
	}
	public async migrate(storage: BaseStorage): Promise<void> {
		const kv = await this.getAll();
		await storage.clear();
		for (const [key, value] of Object.entries(kv)) await storage.set(key, value);
	}
}
