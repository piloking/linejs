import {
	createStruct,
	ThriftList,
	ThriftMap,
	ThriftStruct,
	type ThriftStructLike,
	ThriftType,
} from "../base/thrift/mod.ts";

/**
 * Shared ThriftStruct helpers for the client layer (v4).
 *
 * Entity `raw` values are ThriftStruct instances end to end: service
 * results, cache storage (envelope form), and `_patch` inputs. Plain
 * objects only appear as user-constructed request inputs, never as a
 * raw struct. Enumeration of a raw goes through `$fields()`, copying
 * through `$clone()` / the envelope, never Object.entries/spread.
 */

/** Creates a raw struct of the named schema type from plain init fields. */
export function createRaw<T extends ThriftStructLike>(
	structName: string,
	init: Record<string, unknown> = {},
): T {
	return createStruct(structName, init) as unknown as T;
}

/** Deep-copies a raw field value (struct/list/map/binary), scalars as-is. */
export function cloneStructValue<T>(value: T): T {
	if (value instanceof ThriftStruct) {
		return value.$clone() as T;
	}
	if (value instanceof ThriftList) {
		return new ThriftList(
			value.$kind,
			value.$etype,
			value.$spec,
			value.map((item) => cloneStructValue(item)),
		) as T;
	}
	if (value instanceof ThriftMap) {
		return new ThriftMap(
			value.$ktype,
			value.$vtype,
			value.$spec,
			[...value.entries()].map(([key, entryValue]) => [key, cloneStructValue(entryValue)] as const),
		) as T;
	}
	if (value instanceof Uint8Array) {
		return value.slice() as T;
	}
	return value;
}

/**
 * Field-merge `next` into `old`, returning a new struct (neither input
 * is mutated, so Manager old-snapshots keep reading the old raw):
 * fields absent in `next` keep their old values, nested structs merge
 * recursively (bounded depth, so map fields like `memberMids` still
 * replace wholesale), lists/maps/scalars replace. Unknown fields and
 * wire ttypes from both sides are preserved.
 */
export function mergeStructFields<T extends ThriftStructLike>(old: T, next: T, levels = 3): T {
	const merged = old.$clone() as T;
	for (const field of next.$fields()) {
		if (field.value === undefined) continue;
		const oldValue = merged.$get(field.fid);
		const value =
			levels > 1 && oldValue instanceof ThriftStruct && field.value instanceof ThriftStruct
				? mergeStructFields(oldValue, field.value, levels - 1)
				: cloneStructValue(field.value);
		merged.$set(field.fid, value, { ttype: field.ttype });
	}
	return merged;
}

/** Wholesale-replacement copy of a raw struct for `_patch` (merge: false). */
export function replaceStruct<T extends ThriftStructLike>(raw: T): T {
	return raw.$clone() as T;
}

/**
 * Applies plain user-input fields onto a copy of `raw` (e.g.
 * `updateSquare({ square: { name } })` merged over the current raw).
 * `undefined` entries are skipped; the input raw is not mutated.
 */
export function applyPlainFields<T extends ThriftStructLike>(
	raw: T,
	fields: Record<string, unknown>,
): T {
	const out = raw.$clone() as T;
	for (const [key, value] of Object.entries(fields)) {
		if (value !== undefined) out.$set(key, value);
	}
	return out;
}

/** True when `raw` carries any field beyond the given id field names. */
export function hasFieldBeyond(raw: ThriftStructLike, ...idFieldNames: string[]): boolean {
	return raw
		.$fields()
		.some((field) => field.name === undefined || !idFieldNames.includes(field.name));
}

/** Empty `contentMetadata` default for message getters. */
export function emptyContentMetadata(): ThriftMap<string, string> {
	return new ThriftMap<string, string>(ThriftType.STRING, ThriftType.STRING);
}

/** Utilization-type property snapshot for `_patch` change detection. */
export function snapshotProps(obj: object, props: readonly string[]): Map<string, unknown> {
	const out = new Map<string, unknown>();
	for (const prop of props) {
		out.set(prop, (obj as Record<string, unknown>)[prop]);
	}
	return out;
}

function encodeValue(value: unknown): unknown {
	if (typeof value === "bigint") return `bigint:${value}`;
	if (value instanceof Uint8Array) return { $bytes: [...value] };
	if (value instanceof ThriftStruct) return value.$serialize();
	if (value instanceof ThriftMap) {
		return [...value.entries()].map(([key, entryValue]) => [
			encodeValue(key),
			encodeValue(entryValue),
		]);
	}
	if (Array.isArray(value)) return value.map(encodeValue);
	if (value !== null && typeof value === "object") {
		return Object.entries(value as Record<string, unknown>)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([key, entryValue]) => [key, encodeValue(entryValue)]);
	}
	return value;
}

/**
 * Changed utilization-type property names between two snapshots.
 * Values compare by content (ThriftStruct envelope, ThriftMap entries,
 * bigint/binary safe), not by reference.
 */
export function diffProps(before: Map<string, unknown>, after: Map<string, unknown>): Set<string> {
	const changed = new Set<string>();
	for (const [prop, value] of after) {
		const old = before.get(prop);
		if (Object.is(old, value)) continue;
		if (JSON.stringify(encodeValue(old)) !== JSON.stringify(encodeValue(value))) {
			changed.add(prop);
		}
	}
	return changed;
}
