export { BaseStorage, type Storage } from "./base.ts";
// FileStorage/FileCacheStorage (node:fs) are deliberately not
// re-exported here: they live behind the
// "@evex-dev/linejs/storage/file" subpath so importing
// BaseStorage/MemoryStorage (as base/mod.ts does) stays browser-safe.
export { MemoryStorage } from "./memory.ts";
export {
	CacheBaseStorage,
	type CacheRecord,
	IndexedDBCacheStorage,
	type IndexedDBCacheStorageOptions,
	MemoryCacheStorage,
	type ScanIndexValue,
	type ScanOptions,
	type ScanRange,
} from "./cache.ts";
