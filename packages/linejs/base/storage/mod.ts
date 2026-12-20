export { BaseStorage, type Storage } from "./base.ts";
// FileStorage (node:fs) is deliberately not re-exported here: it lives
// behind the "@evex-dev/linejs/storage/file" subpath so importing
// BaseStorage/MemoryStorage (as base/mod.ts does) stays browser-safe.
export { MemoryStorage } from "./memory.ts";
