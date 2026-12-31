// oxlint-disable no-explicit-any
/**
 * v4 thrift-object layer (branch `v4-thrift-object`).
 *
 * Implements the getter-generation design from
 * `line-apk-census/THRIFT-CLASS-DESIGN.md` §7: thrift values are
 * `ThriftStruct` class instances that keep a RawField tree (ttype,
 * fid, wire order, duplicate fids, unknown fields) internally, while
 * fname accessors and fid accessors are generated lazily at runtime
 * from the schema metadata in `@evex-dev/linejs-types/thrift`. No
 * per-struct code is generated when the thrift schema updates; only
 * the schema metadata changes.
 *
 * This is the only thrift value representation in v4: the request
 * path, services, push/polling and e2ee all circulate
 * `ThriftStruct` (plain objects are accepted only as init input to
 * `createStruct`/`fromPlain` and produced only by `$toPlain()`).
 * Static struct interfaces (`XStruct`, `ThriftStructRegistry`,
 * `StructOf<N>`) are generated into
 * `@evex-dev/linejs-types/struct_types`.
 */
import { Thrift as schemaDef } from "@evex-dev/linejs-types/thrift";
import type {
	StructOf,
	ThriftStructLike,
	ThriftStructRegistry,
} from "@evex-dev/linejs-types/struct_types";
import type { NestedArray } from "../readwrite/declares.ts";
import {
	TBinaryProtocol,
	TCompactProtocol,
	type TMessage,
	type TProtocol,
	ThriftType,
} from "../readwrite/protocol.ts";
import {
	TMoreCompactProtocol,
	type TmcField,
	type TmcList,
	type TmcMap,
	type TmcValue,
} from "../readwrite/tmc.ts";
import { writeStruct, writeThrift } from "../readwrite/write.ts";

export type ProtocolClass = typeof TCompactProtocol | typeof TBinaryProtocol;

/** One field description from the schema metadata. */
export interface FieldSpec {
	fid: number;
	name: string;
	type?: number;
	struct?: string;
	list?: number | string;
	set?: number | string;
	map?: number | string;
	key?: number;
	elem?: ValueSpec;
	value?: ValueSpec;
	binary?: boolean;
}

/** Container element / map value sub-spec. */
export interface ValueSpec {
	type?: number;
	struct?: string;
	list?: number | string;
	set?: number | string;
	map?: number | string;
	key?: number;
	elem?: ValueSpec;
	value?: ValueSpec;
	binary?: boolean;
}

type SchemaDef = Record<string, FieldSpec[] | Record<string, string>>;
const def = schemaDef as SchemaDef;

export function isStructSchema(name: string | undefined): name is string {
	return name !== undefined && Array.isArray(def[name]);
}

export function isEnumSchema(name: string | undefined): name is string {
	return name !== undefined && def[name] !== undefined && !Array.isArray(def[name]);
}

function fieldSpecs(structName: string | undefined): FieldSpec[] {
	if (!isStructSchema(structName)) return [];
	return def[structName] as FieldSpec[];
}

function specByFid(structName: string | undefined, fid: number): FieldSpec | undefined {
	return fieldSpecs(structName).find((f) => f.fid === fid);
}

function specByName(structName: string | undefined, name: string): FieldSpec | undefined {
	return fieldSpecs(structName).find((f) => f.name === name);
}

const enumReverseCache = new Map<string, Map<string, number>>();
function enumName(enumName_: string, value: number): string | number {
	const table = def[enumName_] as Record<string, string> | undefined;
	return table?.[String(value)] ?? value;
}
function enumValue(enumName_: string, value: string | number): number {
	if (typeof value === "number") return value;
	let reverse = enumReverseCache.get(enumName_);
	if (!reverse) {
		reverse = new Map();
		const table = def[enumName_] as Record<string, string> | undefined;
		for (const [num, name] of Object.entries(table ?? {})) reverse.set(name, Number(num));
		enumReverseCache.set(enumName_, reverse);
	}
	const num = reverse.get(value);
	if (num === undefined) throw new Error(`thrift-object: unknown ${enumName_} value "${value}"`);
	return num;
}

/**
 * Numeric value of a thrift enum name (schema-driven replacement for
 * the generated `LINEStruct.<Enum>(value)` converters in the deleted
 * struct.ts). Numbers pass through; an unknown name yields
 * `undefined`, matching the old converters.
 */
export function thriftEnumValue(
	enumName_: string,
	value: string | number | undefined,
): number | undefined {
	if (value === undefined || typeof value === "number") return value;
	if (!isEnumSchema(enumName_)) return undefined;
	try {
		return enumValue(enumName_, value);
	} catch {
		return undefined;
	}
}

/** Enum name for a numeric value; unknown values pass through. */
export function thriftEnumName(enumName_: string, value: number): string | number {
	return enumName(enumName_, value);
}

function specTtype(spec: ValueSpec | FieldSpec | undefined): number | undefined {
	if (!spec) return undefined;
	if (spec.type !== undefined) return spec.type;
	if (spec.struct !== undefined)
		return isEnumSchema(spec.struct) ? ThriftType.I32 : ThriftType.STRUCT;
	if (spec.list !== undefined) return ThriftType.LIST;
	if (spec.set !== undefined) return ThriftType.SET;
	if (spec.map !== undefined) return ThriftType.MAP;
	return undefined;
}

function elemSpec(spec: ValueSpec | FieldSpec | undefined): ValueSpec | undefined {
	if (!spec) return undefined;
	if (spec.elem) return spec.elem;
	const slot = spec.list ?? spec.set;
	if (typeof slot === "string") return { struct: slot };
	if (typeof slot === "number") return { type: slot, binary: spec.binary };
	return undefined;
}

function mapValueSpec(spec: ValueSpec | FieldSpec | undefined): ValueSpec | undefined {
	if (!spec) return undefined;
	if (spec.value) return spec.value;
	if (typeof spec.map === "string") return { struct: spec.map };
	if (typeof spec.map === "number") return { type: spec.map };
	return undefined;
}

/** Internal raw field: wire order and duplicates are preserved. */
export interface RawField {
	ttype: number;
	fid: number;
	value: unknown;
	/** Schema spec when known; drives enum/binary/container conversion. */
	spec?: FieldSpec;
}

/** Public field view returned by `$fields()` / `$field()`. */
export interface ThriftFieldInfo {
	fid: number;
	name?: string;
	ttype: number;
	value: unknown;
	/** True when the wire ttype differs from the schema ttype. */
	schemaMismatch: boolean;
	/** Decode a ttype-11 Uint8Array value as UTF-8 text (lossy:
	 * invalid sequences become U+FFFD; the raw bytes stay in `value`). */
	asString(): string;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8LooseDecoder = new TextDecoder("utf-8");

function fieldInfo(structName: string | undefined, field: RawField): ThriftFieldInfo {
	const spec = field.spec ?? specByFid(structName, field.fid);
	const expected = specTtype(spec);
	return {
		fid: field.fid,
		name: spec?.name,
		ttype: field.ttype,
		value: field.value,
		schemaMismatch: expected !== undefined && expected !== field.ttype,
		asString() {
			if (typeof field.value === "string") return field.value;
			if (field.value instanceof Uint8Array) return utf8LooseDecoder.decode(field.value);
			throw new TypeError(`thrift-object: field ${field.fid} is not a string/binary value`);
		},
	};
}

/**
 * list/set value: Array subclass carrying kind and element type.
 *
 * Mutation notification: push/pop/shift/unshift/splice/sort/reverse/
 * fill/copyWithin notify the owning struct(s). Direct index
 * assignment (`list[i] = x`), `list.length = n` and `delete list[i]`
 * cannot be intercepted on an Array subclass and do NOT mark the
 * parent dirty; call `$markDirty()` after such edits (audit A-3).
 * `map`/`slice`/`filter` etc. return plain Arrays (Symbol.species),
 * without $kind/$etype (audit A-25).
 */
export class ThriftList<T = unknown> extends Array<T> {
	static override get [Symbol.species](): ArrayConstructor {
		return Array;
	}
	readonly $kind: "list" | "set";
	readonly $etype: number;
	readonly $spec?: ValueSpec;
	#notify = new Set<() => void>();
	#frozen = false;

	constructor(kind: "list" | "set", etype: number, spec?: ValueSpec, items: T[] = []) {
		super();
		this.$kind = kind;
		this.$etype = etype;
		this.$spec = spec;
		super.push(...items);
	}

	get $frozen(): boolean {
		return this.#frozen;
	}

	/** @internal Wire mutation notification to owning struct(s). A
	 * child shared by several parents notifies all of them. */
	$attachDirty(notify: () => void, seen = new WeakSet<object>()): void {
		this.#notify.add(notify);
		for (const item of this) attachDirty(item, notify, seen);
	}

	/** @internal Stop notifying `notify` (child removed from parent). */
	$detachDirty(notify: () => void, seen = new WeakSet<object>()): void {
		this.#notify.delete(notify);
		for (const item of this) detachDirty(item, notify, seen);
	}

	/** Mark owning struct(s) dirty after an uninterceptable edit. */
	$markDirty(): void {
		for (const notify of this.#notify) notify();
	}

	/** Freeze this list and its children; mutators throw afterwards. */
	$freeze(): this {
		this.#frozen = true;
		for (const item of this) freezeValue(item);
		Object.freeze(this);
		return this;
	}

	#assertMutable(): void {
		if (this.#frozen) throw new TypeError("thrift-object: ThriftList is frozen");
	}

	override push(...items: T[]): number {
		this.#assertMutable();
		const result = super.push(...items);
		for (const item of items) for (const notify of this.#notify) attachDirty(item, notify);
		this.$markDirty();
		return result;
	}
	override pop(): T | undefined {
		this.#assertMutable();
		const result = super.pop();
		for (const notify of this.#notify) detachDirty(result, notify);
		this.$markDirty();
		return result;
	}
	override shift(): T | undefined {
		this.#assertMutable();
		const result = super.shift();
		for (const notify of this.#notify) detachDirty(result, notify);
		this.$markDirty();
		return result;
	}
	override unshift(...items: T[]): number {
		this.#assertMutable();
		const result = super.unshift(...items);
		for (const item of items) for (const notify of this.#notify) attachDirty(item, notify);
		this.$markDirty();
		return result;
	}
	override splice(start: number, deleteCount?: number, ...items: T[]): T[] {
		this.#assertMutable();
		const result =
			deleteCount === undefined ? super.splice(start) : super.splice(start, deleteCount, ...items);
		for (const item of result) for (const notify of this.#notify) detachDirty(item, notify);
		for (const item of items) for (const notify of this.#notify) attachDirty(item, notify);
		this.$markDirty();
		return result;
	}
	override sort(compareFn?: (a: T, b: T) => number): this {
		this.#assertMutable();
		super.sort(compareFn);
		this.$markDirty();
		return this;
	}
	override reverse(): this {
		this.#assertMutable();
		super.reverse();
		this.$markDirty();
		return this;
	}
	override fill(value: T, start?: number, end?: number): this {
		this.#assertMutable();
		super.fill(value, start, end);
		for (const notify of this.#notify) attachDirty(value, notify);
		this.$markDirty();
		return this;
	}
	override copyWithin(target: number, start: number, end?: number): this {
		this.#assertMutable();
		super.copyWithin(target, start, end);
		for (const item of this) for (const notify of this.#notify) attachDirty(item, notify);
		this.$markDirty();
		return this;
	}
}

/** map value: Map subclass carrying key/value wire types. */
export class ThriftMap<K = unknown, V = unknown> extends Map<K, V> {
	readonly $ktype: number;
	readonly $vtype: number;
	readonly $spec?: ValueSpec;
	#notify = new Set<() => void>();
	#frozen = false;

	constructor(
		ktype: number,
		vtype: number,
		spec?: ValueSpec,
		entries: Iterable<readonly [K, V]> = [],
	) {
		// Not super(entries): Map's constructor calls the overridden
		// set() before #notify is initialized.
		super();
		for (const [key, value] of entries) super.set(key, value);
		this.$ktype = ktype;
		this.$vtype = vtype;
		this.$spec = spec;
	}

	get $frozen(): boolean {
		return this.#frozen;
	}

	/** @internal Wire mutation notification to owning struct(s). */
	$attachDirty(notify: () => void, seen = new WeakSet<object>()): void {
		this.#notify.add(notify);
		for (const [key, value] of this) {
			attachDirty(key, notify, seen);
			attachDirty(value, notify, seen);
		}
	}

	/** @internal Stop notifying `notify` (child removed from parent). */
	$detachDirty(notify: () => void, seen = new WeakSet<object>()): void {
		this.#notify.delete(notify);
		for (const [key, value] of this) {
			detachDirty(key, notify, seen);
			detachDirty(value, notify, seen);
		}
	}

	/** Mark owning struct(s) dirty after an uninterceptable edit. */
	$markDirty(): void {
		for (const notify of this.#notify) notify();
	}

	/** Freeze this map and its keys/values; mutators throw afterwards. */
	$freeze(): this {
		this.#frozen = true;
		for (const [key, value] of this) {
			freezeValue(key);
			freezeValue(value);
		}
		return this;
	}

	#assertMutable(): void {
		if (this.#frozen) throw new TypeError("thrift-object: ThriftMap is frozen");
	}

	override set(key: K, value: V): this {
		this.#assertMutable();
		const previous = super.get(key);
		super.set(key, value);
		if (previous !== undefined && previous !== value) {
			for (const notify of this.#notify) detachDirty(previous, notify);
		}
		for (const notify of this.#notify) {
			attachDirty(key, notify);
			attachDirty(value, notify);
		}
		this.$markDirty();
		return this;
	}
	override delete(key: K): boolean {
		this.#assertMutable();
		const previous = super.get(key);
		const result = super.delete(key);
		if (result) {
			for (const notify of this.#notify) {
				detachDirty(key, notify);
				detachDirty(previous, notify);
			}
			this.$markDirty();
		}
		return result;
	}
	override clear(): void {
		this.#assertMutable();
		const entries = [...this];
		super.clear();
		for (const [key, value] of entries) {
			for (const notify of this.#notify) {
				detachDirty(key, notify);
				detachDirty(value, notify);
			}
		}
		this.$markDirty();
	}
}

function attachDirty(
	value: unknown,
	notify: (() => void) | undefined,
	seen = new WeakSet<object>(),
): void {
	if (!notify) return;
	if (value instanceof ThriftList || value instanceof ThriftMap) {
		if (seen.has(value)) return;
		seen.add(value);
		value.$attachDirty(notify, seen);
	} else if (value instanceof ThriftStruct) {
		value.$attachDirty(notify);
	}
}

function detachDirty(
	value: unknown,
	notify: (() => void) | undefined,
	seen = new WeakSet<object>(),
): void {
	if (!notify) return;
	if (value instanceof ThriftList || value instanceof ThriftMap) {
		if (seen.has(value)) return;
		seen.add(value);
		value.$detachDirty(notify, seen);
	} else if (value instanceof ThriftStruct) {
		value.$detachDirty(notify);
	}
}

function freezeValue(value: unknown): void {
	if (value instanceof ThriftStruct || value instanceof ThriftList || value instanceof ThriftMap) {
		if (!value.$frozen) value.$freeze();
	}
}

function markCleanValue(value: unknown, seen = new WeakSet<object>()): void {
	if (value instanceof ThriftStruct) {
		if (seen.has(value)) return;
		seen.add(value);
		value.$markClean(true, seen);
	} else if (value instanceof ThriftList) {
		if (seen.has(value)) return;
		seen.add(value);
		for (const item of value) markCleanValue(item, seen);
	} else if (value instanceof ThriftMap) {
		if (seen.has(value)) return;
		seen.add(value);
		for (const [key, entryValue] of value) {
			markCleanValue(key, seen);
			markCleanValue(entryValue, seen);
		}
	}
}

function typeError(what: string, value: unknown): TypeError {
	const got = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
	return new TypeError(`thrift-object: expected ${what}, got ${got}`);
}

function checkIntRange(value: unknown, min: number, max: number, what: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
		throw typeError(`${what} in [${min}, ${max}]`, value);
	}
	return value;
}

function checkI64Value(value: unknown): bigint {
	if (typeof value === "bigint") {
		if (value < -(2n ** 63n) || value > 2n ** 63n - 1n) {
			throw new RangeError(`thrift-object: i64 out of range: ${value}`);
		}
		return value;
	}
	if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
	throw typeError("i64 (bigint or safe-integer number)", value);
}

/** Validate a scalar against its wire type; returns the raw form. */
function plainScalar(ttype: number, value: unknown, spec?: ValueSpec | FieldSpec): unknown {
	switch (ttype) {
		case ThriftType.BOOL:
			if (typeof value === "boolean") return value;
			if (value === 0 || value === 1) return value === 1;
			throw typeError("boolean", value);
		case ThriftType.BYTE:
			// 128..255 accepted for unsigned-byte callers (writer parity).
			return checkIntRange(value, -128, 255, "byte");
		case ThriftType.I16:
			return checkIntRange(value, -32768, 32767, "i16");
		case ThriftType.I32:
			if (spec?.struct !== undefined && isEnumSchema(spec.struct)) {
				if (typeof value === "string") {
					enumValue(spec.struct, value); // throws on unknown name
					return value;
				}
				return checkIntRange(value, -2147483648, 2147483647, "enum");
			}
			return checkIntRange(value, -2147483648, 2147483647, "i32");
		case ThriftType.I64:
			return checkI64Value(value);
		case ThriftType.DOUBLE:
			if (typeof value !== "number") throw typeError("double", value);
			return value;
		case ThriftType.STRING:
			if (value instanceof Uint8Array) return value;
			if (typeof value === "string") {
				// Binary fields are Uint8Array in raw form; a string
				// init is UTF-8 encoded so $get matches the type.
				return spec?.binary ? new TextEncoder().encode(value) : value;
			}
			throw typeError(spec?.binary ? "binary (Uint8Array)" : "string", value);
		case ThriftType.UUID:
			if (value instanceof Uint8Array && value.length === 16) return value;
			throw typeError("UUID (16 bytes)", value);
		default:
			if (value instanceof Uint8Array) return value;
			throw new TypeError(`thrift-object: cannot set unknown ttype ${ttype} from plain value`);
	}
}

/**
 * Convert a plain/init value to the raw in-memory form for `spec`
 * (or for an explicit `ttype` when the schema does not know the
 * field). Types are validated here so a wrong-typed init fails at
 * the call site instead of producing a typed lie or a late encode
 * error (audit A-8). null/undefined elements throw (A-1); field
 * level null is handled by $set/fromPlain as deletion (A-9).
 */
function plainToRaw(
	spec: ValueSpec | FieldSpec | undefined,
	value: unknown,
	ttype?: number,
	depth = 0,
): unknown {
	if (depth > 256) throw new Error("thrift-object: nesting too deep (cyclic init?)");
	if (value === undefined || value === null) {
		throw new TypeError("thrift-object: null/undefined is not a thrift value");
	}
	const expected = specTtype(spec) ?? ttype;
	if (value instanceof ThriftStruct) {
		if (expected !== undefined && expected !== ThriftType.STRUCT) {
			throw typeError(`ttype ${expected}`, value);
		}
		if (
			spec?.struct !== undefined &&
			isStructSchema(spec.struct) &&
			value.$structName !== undefined &&
			value.$structName !== spec.struct
		) {
			throw new TypeError(`thrift-object: expected ${spec.struct}, got ${value.$structName}`);
		}
		return value;
	}
	if (value instanceof ThriftList) {
		if (expected !== undefined && expected !== ThriftType.LIST && expected !== ThriftType.SET) {
			throw typeError(`ttype ${expected}`, value);
		}
		const kind = spec?.list !== undefined ? "list" : spec?.set !== undefined ? "set" : undefined;
		if (kind !== undefined && value.$kind !== kind) {
			throw new TypeError(`thrift-object: expected ${kind}, got ${value.$kind}`);
		}
		return value;
	}
	if (value instanceof ThriftMap) {
		if (expected !== undefined && expected !== ThriftType.MAP) {
			throw typeError(`ttype ${expected}`, value);
		}
		return value;
	}
	if (spec?.struct !== undefined) {
		if (isEnumSchema(spec.struct)) return plainScalar(ThriftType.I32, value, spec);
		if (typeof value !== "object" || Array.isArray(value) || value instanceof Uint8Array) {
			throw typeError(`${spec.struct} init object`, value);
		}
		return fromPlain(spec.struct, value as Record<string, unknown>);
	}
	if (spec?.list !== undefined || spec?.set !== undefined) {
		if (!Array.isArray(value)) throw typeError("array", value);
		const kind = spec.list !== undefined ? "list" : "set";
		const eSpec = elemSpec(spec);
		const etype = specTtype(eSpec) ?? ThriftType.STRUCT;
		return new ThriftList(
			kind,
			etype,
			spec,
			value.map((item) => plainToRaw(eSpec, item, etype, depth + 1)),
		);
	}
	if (spec?.map !== undefined) {
		if (!(value instanceof Map) && (typeof value !== "object" || Array.isArray(value))) {
			throw typeError("map (Map or plain record)", value);
		}
		const ktype = spec.key ?? ThriftType.STRING;
		const vSpec = mapValueSpec(spec);
		const vtype = specTtype(vSpec) ?? ThriftType.STRUCT;
		const entries: [unknown, unknown][] = [];
		const source =
			value instanceof Map ? value.entries() : Object.entries(value as Record<string, unknown>);
		for (const [key, entryValue] of source) {
			entries.push([plainMapKey(ktype, key), plainToRaw(vSpec, entryValue, vtype, depth + 1)]);
		}
		return new ThriftMap(ktype, vtype, spec, entries);
	}
	if (expected === undefined) {
		throw new Error("thrift-object: plain value without schema spec or ttype");
	}
	if (
		expected === ThriftType.STRUCT ||
		expected === ThriftType.LIST ||
		expected === ThriftType.SET ||
		expected === ThriftType.MAP
	) {
		// No element/key/value types are known, so a plain container
		// cannot be typed without guessing (audit A-10).
		throw new TypeError(
			`thrift-object: ttype ${expected} needs a ThriftStruct/ThriftList/ThriftMap instance`,
		);
	}
	return plainScalar(expected, value, spec);
}

function numericMapKey(key: unknown): unknown {
	if (typeof key === "string") {
		if (key.trim() === "") throw typeError("numeric map key", key);
		return Number(key);
	}
	return key;
}

function plainMapKey(ktype: number, key: unknown): unknown {
	switch (ktype) {
		case ThriftType.I64:
			if (typeof key === "string" && /^-?\d+$/.test(key)) return checkI64Value(BigInt(key));
			return checkI64Value(key);
		case ThriftType.BYTE:
			return checkIntRange(numericMapKey(key), -128, 255, "byte map key");
		case ThriftType.I16:
			return checkIntRange(numericMapKey(key), -32768, 32767, "i16 map key");
		case ThriftType.I32:
			// Enum map keys have no schema name table (spec carries
			// only the key ttype), so they stay numeric (audit A-18).
			return checkIntRange(numericMapKey(key), -2147483648, 2147483647, "i32 map key");
		case ThriftType.DOUBLE: {
			const num = numericMapKey(key);
			if (typeof num !== "number" || (typeof key === "string" && key.trim() === "")) {
				throw typeError("double map key", key);
			}
			return num;
		}
		case ThriftType.BOOL:
			if (typeof key === "boolean") return key;
			if (key === "true" || key === 1) return true;
			if (key === "false" || key === 0) return false;
			throw typeError("bool map key", key);
		case ThriftType.STRING:
			if (typeof key === "string" || key instanceof Uint8Array) return key;
			throw typeError("string map key", key);
		default:
			return key;
	}
}

/** Convert a raw value back to the NestedArray element form for the writer. */
function rawToNestedValue(
	ttype: number,
	value: unknown,
	spec?: ValueSpec | FieldSpec,
	depth = 0,
): unknown {
	if (depth > 256) throw new Error("thrift-object: nesting too deep (cyclic value?)");
	if (value === undefined || value === null) return value;
	switch (ttype) {
		case ThriftType.STRUCT: {
			if (!(value instanceof ThriftStruct)) {
				throw new TypeError("thrift-object: struct field value is not a ThriftStruct");
			}
			const nested = value.$toNestedArray(depth + 1);
			// [null] sentinel: an empty struct must still emit its STOP.
			return nested.length ? nested : [null];
		}
		case ThriftType.LIST:
		case ThriftType.SET: {
			const list = value as ThriftList;
			const eSpec = elemSpec(spec) ?? list.$spec;
			return [
				list.$etype,
				Array.from(list, (item) => rawToNestedValue(list.$etype, item, eSpec, depth + 1)),
			];
		}
		case ThriftType.MAP: {
			const map = value as ThriftMap;
			const vSpec = mapValueSpec(spec) ?? map.$spec;
			const entries = new Map<unknown, unknown>();
			for (const [key, entryValue] of map) {
				entries.set(key, rawToNestedValue(map.$vtype, entryValue, vSpec, depth + 1));
			}
			return [map.$ktype, map.$vtype, entries];
		}
		case ThriftType.I32:
			// Enum fields carry the enum name in `spec.struct`.
			if (spec?.struct !== undefined && isEnumSchema(spec.struct)) {
				return enumValue(spec.struct, value as string | number);
			}
			return value;
		default:
			// Scalars and unknown-ttype raw bytes pass through.
			return value;
	}
}

function rawToPlainValue(value: unknown, depth = 0): unknown {
	if (depth > 256) throw new Error("thrift-object: nesting too deep (cyclic value?)");
	if (value instanceof ThriftStruct) return value.$toPlain(depth + 1);
	if (value instanceof ThriftList) {
		return Array.from(value, (item) => rawToPlainValue(item, depth + 1));
	}
	if (value instanceof ThriftMap) {
		const out: Record<string, unknown> = {};
		for (const [key, entryValue] of value) {
			out[plainKeyString(key)] = rawToPlainValue(entryValue, depth + 1);
		}
		return out;
	}
	return value;
}

function plainKeyString(key: unknown): string {
	if (key instanceof Uint8Array) return bytesToBase64(key);
	if (key instanceof ThriftStruct) return JSON.stringify(key.$serialize());
	return String(key);
}

const RESERVED_NAMES = new Set(["then", "toJSON", "constructor", "prototype", "__proto__"]);

const structClassCache = new Map<string, typeof ThriftStruct>();

/**
 * Runtime-generated subclass for a schema struct: fname accessors
 * live on the prototype, generated lazily on first use. Fid
 * accessors for 0..255 live on the base prototype (see below);
 * schema fids above that get their own accessor here. Unknown
 * structs use the base class directly.
 */
export function structClass(structName: string | undefined): typeof ThriftStruct {
	if (!isStructSchema(structName)) return ThriftStruct;
	const cached = structClassCache.get(structName);
	if (cached) return cached;
	class Generated extends ThriftStruct {}
	Object.defineProperty(Generated, "name", { value: structName });
	const proto = Generated.prototype as unknown as Record<string, unknown>;
	const definedFids = new Set<number>();
	for (const spec of fieldSpecs(structName)) {
		const fid = spec.fid;
		if (fid > 255 && !definedFids.has(fid)) {
			definedFids.add(fid);
			Object.defineProperty(proto, String(fid), {
				configurable: true,
				enumerable: false,
				get(this: ThriftStruct) {
					return this.$get(fid);
				},
				set(this: ThriftStruct, value: unknown) {
					this.$set(fid, value);
				},
			});
		}
		if (!spec.name.startsWith("$") && !RESERVED_NAMES.has(spec.name)) {
			Object.defineProperty(proto, spec.name, {
				configurable: true,
				enumerable: false,
				get(this: ThriftStruct) {
					return this.$get(fid);
				},
				set(this: ThriftStruct, value: unknown) {
					this.$set(fid, value);
				},
			});
		}
	}
	structClassCache.set(structName, Generated);
	return Generated;
}

export interface SetOptions {
	/** Required when setting a fid the schema does not know. */
	ttype?: number;
}

/**
 * A thrift struct value. The RawField tree is the single source of
 * truth: fname/fid accessors, `$fields()`, encoding, and the
 * envelope form all read from it, so unknown fields, ttypes, wire
 * order, and duplicate fids survive a read → write round trip.
 */
export class ThriftStruct {
	/**
	 * Free fid access for 0..255, Array-style: `obj[fid]` reads like
	 * `$get(fid)` (absent fid is `undefined`, unknown fids included)
	 * and writes like `$set(fid, value)` (unknown fid still needs an
	 * explicit ttype via `$set`, so the setter throws for it).
	 * Accessors are installed on the prototype below the class.
	 */
	[fid: number]: unknown;

	#fields: RawField[];
	#structName: string | undefined;
	#dirty = false;
	#notify = new Set<() => void>();
	#frozen = false;
	// Stable identity so detach can remove exactly this parent.
	#childNotify = (): void => this.#markDirty();

	constructor(fields: RawField[] = [], structName?: string) {
		this.#fields = fields;
		this.#structName = structName;
		for (const field of fields) attachDirty(field.value, this.#childNotify);
	}

	get $frozen(): boolean {
		return this.#frozen;
	}

	#assertMutable(): void {
		if (this.#frozen) {
			throw new TypeError(`thrift-object: ${this.#structName ?? "ThriftStruct"} is frozen`);
		}
	}

	/**
	 * Freeze this struct and all children (audit A-34): $set/$delete,
	 * accessors and container mutators throw afterwards. In-place
	 * Uint8Array edits remain possible and undetectable.
	 */
	$freeze(): this {
		this.#frozen = true;
		for (const field of this.#fields) freezeValue(field.value);
		return this;
	}

	get $structName(): string | undefined {
		return this.#structName;
	}

	/** True after any mutation through accessors, $set, or children. */
	get $dirty(): boolean {
		return this.#dirty;
	}

	#propagating = false;

	#markDirty(): void {
		this.#dirty = true;
		if (this.#propagating) return;
		this.#propagating = true;
		try {
			for (const notify of this.#notify) notify();
		} finally {
			this.#propagating = false;
		}
	}

	/** Mark dirty manually (e.g. after index assignment into a
	 * ThriftList or in-place Uint8Array edits, which cannot be
	 * intercepted; audit A-3). */
	$markDirty(): void {
		this.#assertMutable();
		this.#markDirty();
	}

	/** @internal Wire mutation notification to owning struct(s); a
	 * child shared by several parents notifies all of them. */
	$attachDirty(notify: () => void): void {
		this.#notify.add(notify);
	}

	/** @internal Stop notifying `notify` (child removed from parent). */
	$detachDirty(notify: () => void): void {
		this.#notify.delete(notify);
	}

	/**
	 * Clear $dirty on this struct and, recursively, every nested
	 * struct/container child (audit A-4). `recursive: false` clears
	 * only this struct, leaving pre-existing children untouched.
	 */
	$markClean(recursive = true, seen = new WeakSet<object>()): void {
		this.#dirty = false;
		if (!recursive || seen.has(this)) return;
		seen.add(this);
		for (const field of this.#fields) markCleanValue(field.value, seen);
	}

	#resolveFid(key: number | string): number {
		if (typeof key === "number") {
			if (!Number.isInteger(key) || key < -32768 || key > 32767) {
				throw new RangeError(`thrift-object: fid out of range: ${key}`);
			}
			return key;
		}
		// Only canonical decimal strings are fid keys ("01" is a
		// field name, matching property access; audit A-11).
		if (/^-?(0|[1-9]\d*)$/.test(key)) {
			const fid = Number(key);
			if (fid < -32768 || fid > 32767) {
				throw new RangeError(`thrift-object: fid out of range: ${key}`);
			}
			return fid;
		}
		const spec = specByName(this.#structName, key);
		if (!spec) {
			throw new Error(
				`thrift-object: unknown field "${key}" on ${this.#structName ?? "<unknown struct>"}`,
			);
		}
		return spec.fid;
	}

	/** Last field with this fid/name wins, mirroring duplicate-fid reads. */
	$get(key: number | string): unknown {
		const fid = this.#resolveFid(key);
		for (let i = this.#fields.length - 1; i >= 0; i--) {
			if (this.#fields[i].fid === fid) return this.#fields[i].value;
		}
		return undefined;
	}

	$has(key: number | string): boolean {
		const fid = this.#resolveFid(key);
		return this.#fields.some((f) => f.fid === fid);
	}

	$field(key: number | string): ThriftFieldInfo | undefined {
		const fid = this.#resolveFid(key);
		for (let i = this.#fields.length - 1; i >= 0; i--) {
			if (this.#fields[i].fid === fid) return fieldInfo(this.#structName, this.#fields[i]);
		}
		return undefined;
	}

	$ttype(key: number | string): number | undefined {
		return this.$field(key)?.ttype;
	}

	/** All fields in wire order, duplicates and unknown fields included. */
	$fields(): ThriftFieldInfo[] {
		return this.#fields.map((field) => fieldInfo(this.#structName, field));
	}

	[Symbol.iterator](): Iterator<ThriftFieldInfo> {
		return this.$fields()[Symbol.iterator]();
	}

	/**
	 * Write a field by fid or fname. `undefined` and `null` delete
	 * the field (audit A-9). Duplicate fids collapse to one field at
	 * the first position. Unknown fids require an explicit `ttype`;
	 * no JS-type inference, and container/struct ttypes require a
	 * ThriftList/ThriftMap/ThriftStruct instance (audit A-10). A
	 * `ttype` that disagrees with the schema is rejected.
	 */
	$set(key: number | string, value: unknown, options: SetOptions = {}): this {
		this.#assertMutable();
		const fid = this.#resolveFid(key);
		const firstIndex = this.#fields.findIndex((f) => f.fid === fid);
		if (value === undefined || value === null) {
			if (firstIndex !== -1) {
				for (const field of this.#fields) {
					if (field.fid === fid) detachDirty(field.value, this.#childNotify);
				}
				this.#fields = this.#fields.filter((f) => f.fid !== fid);
				this.#markDirty();
			}
			return this;
		}
		const spec = specByFid(this.#structName, fid);
		const specType = specTtype(spec);
		if (options.ttype !== undefined && specType !== undefined && options.ttype !== specType) {
			throw new TypeError(
				`thrift-object: $set(${fid}) ttype ${options.ttype} disagrees with schema ttype ${specType}`,
			);
		}
		const existing = firstIndex === -1 ? undefined : this.#fields[firstIndex];
		const ttype = options.ttype ?? specType ?? existing?.ttype;
		if (ttype === undefined) {
			throw new Error(
				`thrift-object: $set(${fid}) on ${this.#structName ?? "<unknown struct>"} needs an explicit ttype`,
			);
		}
		const raw = plainToRaw(spec, value, ttype);
		const field: RawField = { ttype, fid, value: raw, spec };
		if (firstIndex !== -1) {
			for (const old of this.#fields) {
				if (old.fid === fid && old.value !== raw) detachDirty(old.value, this.#childNotify);
			}
		}
		attachDirty(raw, this.#childNotify);
		if (firstIndex === -1) {
			this.#fields.push(field);
		} else {
			this.#fields = this.#fields.filter((f) => f.fid !== fid);
			this.#fields.splice(firstIndex, 0, field);
		}
		this.#markDirty();
		return this;
	}

	$delete(key: number | string): boolean {
		this.#assertMutable();
		const fid = this.#resolveFid(key);
		const before = this.#fields.length;
		for (const field of this.#fields) {
			if (field.fid === fid) detachDirty(field.value, this.#childNotify);
		}
		this.#fields = this.#fields.filter((f) => f.fid !== fid);
		if (this.#fields.length !== before) this.#markDirty();
		return this.#fields.length !== before;
	}

	/**
	 * Stable-sort fields by fid. Plain-built structs have no wire
	 * order to preserve, so `fromPlain` canonicalizes to fid order
	 * (the order the deleted generated struct.ts functions emitted).
	 * Decoded structs are never reordered implicitly.
	 */
	$sortFieldsByFid(): this {
		this.#assertMutable();
		const sorted = [...this.#fields].sort((a, b) => a.fid - b.fid);
		if (sorted.some((field, i) => field !== this.#fields[i])) {
			this.#fields = sorted;
			this.#markDirty();
		}
		return this;
	}

	/** NestedArray form for the existing writer (`writeStruct` etc.). */
	$toNestedArray(depth = 0): NestedArray {
		if (depth > 256) throw new Error("thrift-object: nesting too deep (cyclic value?)");
		return this.#fields.map((field) => [
			field.ttype,
			field.fid,
			rawToNestedValue(field.ttype, field.value, field.spec, depth),
		]) as NestedArray;
	}

	/**
	 * Name-keyed plain object (lossy: ttype/order/unknown detail
	 * drops). A duplicated fid with two schema names (MentionableBot
	 * fid 3) is emitted under both names (audit A-19).
	 */
	$toPlain(depth = 0): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (const field of this.#fields) {
			const names = fieldSpecs(this.#structName)
				.filter((spec) => spec.fid === field.fid)
				.map((spec) => spec.name);
			const plain = rawToPlainValue(field.value, depth);
			if (names.length === 0) out[String(field.fid)] = plain;
			else for (const name of names) out[name] = plain;
		}
		return out;
	}

	/** Deep copy via the envelope; the clone starts clean ($dirty false). */
	$clone(): this {
		return fromEnvelope(this.$serialize()) as this;
	}

	/** Order-independent equality over the envelope form. */
	$equals(other: ThriftStructLike): boolean {
		return canonicalEnvelope(this.$serialize()) === canonicalEnvelope(other.$serialize());
	}

	/**
	 * Lossless envelope form (see `fromEnvelope`). JSON-safe.
	 * Spec-dependent: enum/binary interpretation is re-derived from
	 * the schema on decode, so a schema change can reinterpret it.
	 */
	$serialize(depth = 0): ThriftEnvelope {
		if (depth > 256) throw new Error("thrift-object: nesting too deep (cyclic value?)");
		return {
			$thrift: 1,
			struct: this.#structName ?? null,
			fields: this.#fields.map((field) => [
				field.ttype,
				field.fid,
				encodeEnvelopeValue(field.ttype, field.value, field.spec, depth),
			]),
		};
	}

	toJSON(): ThriftEnvelope {
		return this.$serialize();
	}

	[Symbol.for("nodejs.util.inspect.custom")](): string {
		// Field list, not $toPlain: duplicate fids and unknown-fid
		// bytes must stay visible (audit A-35).
		const parts = this.#fields.map((field) => {
			const spec = field.spec ?? specByFid(this.#structName, field.fid);
			const label = spec ? `${spec.name}(${field.fid})` : String(field.fid);
			const value = field.value;
			const shown =
				typeof value === "bigint"
					? `${value}n`
					: value instanceof Uint8Array
						? `<${value.length} bytes>`
						: value instanceof ThriftStruct
							? (value.$structName ?? "ThriftStruct")
							: value instanceof ThriftList
								? `[${value.length} items]`
								: value instanceof ThriftMap
									? `{${value.size} entries}`
									: JSON.stringify(value);
			return `${label}: ${shown}`;
		});
		return `${this.#structName ?? "ThriftStruct"} { ${parts.join(", ")} }`;
	}
}

// Free fid accessors for 0..255 on the base prototype, inherited by
// every generated subclass. Non-enumerable, so keys/spread/JSON are
// unaffected; `fid in obj` is true for the whole range. Schema fids
// above 255 get an accessor from structClass; anything else needs
// $get/$set.
for (let fid = 0; fid <= 255; fid++) {
	Object.defineProperty(ThriftStruct.prototype, String(fid), {
		configurable: true,
		enumerable: false,
		get(this: ThriftStruct) {
			return this.$get(fid);
		},
		set(this: ThriftStruct, value: unknown) {
			this.$set(fid, value);
		},
	});
}

/**
 * Canonical envelope form for storage/JSON:
 * `{ $thrift: 1, struct, fields: [[ttype, fid, value], ...] }`.
 * map values are `[ktype, vtype, [[key, value], ...]]`, list/set
 * values are `[etype, [value, ...]]`, i64 is a decimal string,
 * binary/unknown-ttype bytes are `{ $binary: "<base64>" }`.
 * ttype, unknown fids, wire order, and duplicates are preserved.
 */
export interface ThriftEnvelope {
	$thrift: 1;
	struct: string | null;
	fields: [number, number, unknown][];
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

function base64ToBytes(text: string): Uint8Array {
	const binary = atob(text);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

function encodeEnvelopeValue(
	ttype: number,
	value: unknown,
	spec?: ValueSpec | FieldSpec,
	depth = 0,
): unknown {
	if (depth > 256) throw new Error("thrift-object: nesting too deep (cyclic value?)");
	if (value === undefined || value === null) return value;
	switch (ttype) {
		case ThriftType.STRUCT:
			return (value as ThriftStruct).$serialize(depth + 1);
		case ThriftType.LIST:
		case ThriftType.SET: {
			const list = value as ThriftList;
			const eSpec = elemSpec(spec) ?? list.$spec;
			return [
				list.$etype,
				Array.from(list, (item) => encodeEnvelopeValue(list.$etype, item, eSpec, depth + 1)),
			];
		}
		case ThriftType.MAP: {
			const map = value as ThriftMap;
			const vSpec = mapValueSpec(spec) ?? map.$spec;
			return [
				map.$ktype,
				map.$vtype,
				Array.from(map, ([key, entryValue]) => [
					// Keys go through the same encoding as values so
					// double NaN/Inf/-0, binary and struct keys keep
					// their type through JSON (audit A-5).
					encodeEnvelopeValue(map.$ktype, key, undefined, depth + 1),
					encodeEnvelopeValue(map.$vtype, entryValue, vSpec, depth + 1),
				]),
			];
		}
		case ThriftType.I64:
			return String(value);
		case ThriftType.DOUBLE:
			return typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))
				? { $double: Object.is(value, -0) ? "-0" : String(value) }
				: value;
		case ThriftType.STRING:
			return value instanceof Uint8Array ? { $binary: bytesToBase64(value) } : value;
		default:
			// Unknown ttype: raw bytes.
			return value instanceof Uint8Array ? { $binary: bytesToBase64(value) } : value;
	}
}

function envelopeError(why: string): TypeError {
	return new TypeError(`thrift-object: invalid envelope: ${why}`);
}

function checkEnvelopeInt(value: unknown, min: number, max: number, what: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
		throw envelopeError(`${what} must be an integer in [${min}, ${max}]`);
	}
	return value;
}

function decodeEnvelopeValue(
	ttype: number,
	value: unknown,
	spec?: ValueSpec | FieldSpec,
	depth = 0,
): unknown {
	if (depth > 256) throw envelopeError("nesting too deep");
	if (value === undefined || value === null) {
		throw envelopeError(`null/undefined value for ttype ${ttype}`);
	}
	switch (ttype) {
		case ThriftType.STRUCT:
			return fromEnvelopeInternal(value as ThriftEnvelope, depth + 1);
		case ThriftType.LIST:
		case ThriftType.SET: {
			if (!Array.isArray(value) || value.length !== 2 || !Array.isArray(value[1])) {
				throw envelopeError("list/set value must be [etype, items]");
			}
			const etype = checkEnvelopeInt(value[0], 0, 255, "etype");
			const eSpec = elemSpec(spec);
			return new ThriftList(
				ttype === ThriftType.LIST ? "list" : "set",
				etype,
				spec,
				(value[1] as unknown[]).map((item) => decodeEnvelopeValue(etype, item, eSpec, depth + 1)),
			);
		}
		case ThriftType.MAP: {
			if (!Array.isArray(value) || value.length !== 3 || !Array.isArray(value[2])) {
				throw envelopeError("map value must be [ktype, vtype, entries]");
			}
			const ktype = checkEnvelopeInt(value[0], 0, 255, "ktype");
			const vtype = checkEnvelopeInt(value[1], 0, 255, "vtype");
			const vSpec = mapValueSpec(spec);
			const entries = (value[2] as unknown[]).map((entry) => {
				if (!Array.isArray(entry) || entry.length !== 2) {
					throw envelopeError("map entry must be [key, value]");
				}
				return [
					decodeEnvelopeKey(ktype, entry[0], depth + 1),
					decodeEnvelopeValue(vtype, entry[1], vSpec, depth + 1),
				] as [unknown, unknown];
			});
			return new ThriftMap(ktype, vtype, spec, entries);
		}
		case ThriftType.I64:
			if (typeof value === "string" && /^-?\d+$/.test(value)) return checkI64Value(BigInt(value));
			if (typeof value === "number" || typeof value === "bigint") return checkI64Value(value);
			throw envelopeError("i64 value must be a decimal string");
		case ThriftType.DOUBLE:
			if (typeof value === "number") return value;
			if (typeof value === "object" && "$double" in value) {
				const text = (value as { $double: unknown }).$double;
				if (text === "-0") return -0;
				if (typeof text === "string" && ["NaN", "Infinity", "-Infinity"].includes(text)) {
					return Number(text);
				}
			}
			throw envelopeError("double value must be a number or { $double }");
		case ThriftType.BOOL:
			if (typeof value !== "boolean") throw envelopeError("bool value must be boolean");
			return value;
		case ThriftType.BYTE:
			return checkEnvelopeInt(value, -128, 255, "byte");
		case ThriftType.I16:
			return checkEnvelopeInt(value, -32768, 32767, "i16");
		case ThriftType.I32:
			// Enum fields may carry the name string.
			if (typeof value === "string" && spec?.struct !== undefined && isEnumSchema(spec.struct)) {
				enumValue(spec.struct, value);
				return value;
			}
			return checkEnvelopeInt(value, -2147483648, 2147483647, "i32");
		case ThriftType.STRING:
			if (typeof value === "string") return value;
			if (typeof value === "object" && "$binary" in value) {
				return decodeEnvelopeBinary(value);
			}
			throw envelopeError("string value must be a string or { $binary }");
		default:
			if (typeof value === "object" && "$binary" in value) {
				return decodeEnvelopeBinary(value);
			}
			throw envelopeError(`value for ttype ${ttype} must be { $binary }`);
	}
}

function decodeEnvelopeBinary(value: object): Uint8Array {
	const text = (value as { $binary: unknown }).$binary;
	if (typeof text !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
		throw envelopeError("$binary must be base64");
	}
	try {
		return base64ToBytes(text);
	} catch {
		throw envelopeError("$binary must be base64");
	}
}

function decodeEnvelopeKey(ktype: number, key: unknown, depth: number): unknown {
	// Encoded keys (objects) decode as values; plain keys also accept
	// the legacy forms (i64 decimal string, numeric string) through
	// plainMapKey validation.
	if (typeof key === "object" && key !== null) {
		return decodeEnvelopeValue(ktype, key, undefined, depth);
	}
	return plainMapKey(ktype, key);
}

export function fromEnvelope<N extends keyof ThriftStructRegistry>(
	envelope: ThriftEnvelope & { struct: N },
): ThriftStruct & StructOf<N>;
export function fromEnvelope(envelope: ThriftEnvelope): ThriftStruct;
export function fromEnvelope(envelope: ThriftEnvelope): ThriftStruct {
	return fromEnvelopeInternal(envelope, 0);
}

function fromEnvelopeInternal(envelope: ThriftEnvelope, depth: number): ThriftStruct {
	if (depth > 256) throw envelopeError("nesting too deep");
	if (!envelope || typeof envelope !== "object" || envelope.$thrift !== 1) {
		throw new TypeError("thrift-object: not a $thrift:1 envelope");
	}
	if (envelope.struct !== null && typeof envelope.struct !== "string") {
		throw envelopeError("struct must be a string or null");
	}
	if (!Array.isArray(envelope.fields)) {
		throw envelopeError("fields must be an array");
	}
	const structName = envelope.struct ?? undefined;
	const fields: RawField[] = [];
	for (const entry of envelope.fields) {
		if (!Array.isArray(entry) || entry.length !== 3) {
			throw envelopeError("field must be [ttype, fid, value]");
		}
		const ttype = checkEnvelopeInt(entry[0], 0, 255, "ttype");
		const fid = checkEnvelopeInt(entry[1], -32768, 32767, "fid");
		// Legacy envelopes could carry null for an omitted field;
		// it means "absent" (audit A-9).
		if (entry[2] === null || entry[2] === undefined) continue;
		const spec = specByFid(structName, fid);
		fields.push({ ttype, fid, value: decodeEnvelopeValue(ttype, entry[2], spec, depth), spec });
	}
	const cls = structClass(structName);
	return new cls(fields, structName);
}

/**
 * Canonical form for $equals: fields sorted by (fid, ttype, value)
 * recursively, map entries sorted, enum names normalized to numbers
 * (audit A-6). List/set order and duplicate fids are preserved.
 */
function canonicalEnvelope(envelope: ThriftEnvelope): string {
	return canonicalValue(ThriftType.STRUCT, envelope, envelope.struct ?? undefined);
}

function canonicalValue(
	ttype: number,
	value: unknown,
	specOrStruct: ValueSpec | FieldSpec | string | undefined,
): string {
	switch (ttype) {
		case ThriftType.STRUCT: {
			const envelope = value as ThriftEnvelope;
			const structName =
				typeof specOrStruct === "string" ? specOrStruct : (envelope.struct ?? undefined);
			const fields = envelope.fields.map(([ftype, fid, fieldValue]) => {
				const spec = specByFid(structName, fid);
				return {
					fid,
					ftype,
					canonical: canonicalValue(ftype, fieldValue, spec),
				};
			});
			fields.sort(
				(a, b) => a.fid - b.fid || a.ftype - b.ftype || a.canonical.localeCompare(b.canonical),
			);
			return JSON.stringify([envelope.struct, fields.map((f) => [f.ftype, f.fid, f.canonical])]);
		}
		case ThriftType.LIST:
		case ThriftType.SET: {
			const [etype, items] = value as [number, unknown[]];
			const spec = typeof specOrStruct === "object" ? specOrStruct : undefined;
			const eSpec = elemSpec(spec);
			return JSON.stringify([
				ttype,
				etype,
				items.map((item) => canonicalValue(etype, item, eSpec)),
			]);
		}
		case ThriftType.MAP: {
			const [ktype, vtype, entries] = value as [number, number, [unknown, unknown][]];
			const spec = typeof specOrStruct === "object" ? specOrStruct : undefined;
			const vSpec = mapValueSpec(spec);
			const canonical = entries.map(
				([key, entryValue]) =>
					[
						canonicalValue(ktype, key, undefined),
						canonicalValue(vtype, entryValue, vSpec),
					] as const,
			);
			canonical.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
			return JSON.stringify([ktype, vtype, canonical]);
		}
		case ThriftType.I32: {
			const spec = typeof specOrStruct === "object" ? specOrStruct : undefined;
			if (spec?.struct !== undefined && isEnumSchema(spec.struct)) {
				return JSON.stringify(enumValue(spec.struct, value as string | number));
			}
			return JSON.stringify(value);
		}
		default:
			return JSON.stringify(value);
	}
}

/**
 * Plain init object for a struct type: every field optional, nested
 * structs/containers may be given as plain values (or as already
 * built `ThriftStruct`/`ThriftList`/`ThriftMap` instances), i64
 * fields accept `number | bigint`, map fields accept a plain record
 * or a `Map`. `$`-prefixed members and methods of the struct
 * interface are not init fields.
 */
export type StructInit<T, D extends unknown[] = []> = {
	[
		// The generic number index (free fid access) is not an init
		// field; literal fid keys from the generated types stay.
		K in keyof T as K extends `$${string}`
			? never
			: number extends K
				? never
				: // oxlint-disable-next-line no-explicit-any
					T[K] extends (...args: any[]) => any
					? never
					: K
	]?: InitField<NonNullable<T[K]>, D>;
};

// Depth-limited: struct graphs are cyclic (Message -> ... -> Message),
// and an unbounded mapped recursion hits TS2589 once the registry
// types are concrete. Eight levels covers every real init object.
type InitField<V, D extends unknown[] = []> = D["length"] extends 8
	? V
	: V extends Uint8Array
		? V
		: V extends { readonly $structName: string | undefined }
			? StructInit<V, [...D, unknown]> | V
			: V extends ReadonlyMap<infer K, infer MV>
				? | ReadonlyMap<K, InitField<NonNullable<MV>, [...D, unknown]>>
					| Record<string, InitField<NonNullable<MV>, [...D, unknown]>>
					| V
				: V extends readonly (infer E)[]
					? ReadonlyArray<InitField<NonNullable<E>, [...D, unknown]>> | V
					: V extends bigint
						? bigint | number
						: V extends Record<string, infer MV>
							? Record<string, InitField<NonNullable<MV>, [...D, unknown]>> | V
							: V;

/**
 * Build a struct from an init/plain object keyed by fname (numeric
 * fid keys also accepted for schema-known fields). Unknown fields
 * are rejected: plain values carry no ttype, so guessing would be
 * the silent-misjudgment this design removes. Use `$set` with an
 * explicit ttype, or the envelope form, for unknown fields.
 * Fields are canonicalized to fid order (see `$sortFieldsByFid`).
 */
export function fromPlain<N extends keyof ThriftStructRegistry>(
	structName: N,
	init?: StructInit<ThriftStructRegistry[N]> | ThriftStructLike,
): ThriftStruct & StructOf<N>;
export function fromPlain(
	structName: string,
	init?: Record<string, unknown> | ThriftStructLike,
): ThriftStruct;
export function fromPlain(
	structName: string,
	init: Record<string, unknown> | ThriftStructLike = {},
): ThriftStruct {
	// Generation-side names are validated (audit A-21); decoding an
	// unknown result struct stays permissive in decodeStruct.
	if (!isStructSchema(structName)) {
		throw new Error(`thrift-object: unknown struct "${structName}"`);
	}
	if (init instanceof ThriftStruct) return init.$clone();
	// A structural ThriftStructLike that is not a real instance (the
	// widened init type admits it): rebuild through its envelope so
	// the result is a real instance with the same fields, instead of
	// reading its non-enumerable accessors as an empty plain object.
	if (typeof (init as ThriftStructLike).$serialize === "function") {
		return fromEnvelope((init as ThriftStructLike).$serialize() as ThriftEnvelope);
	}
	const cls = structClass(structName);
	const instance = new cls([], structName);
	for (const [key, value] of Object.entries(init)) {
		// null/undefined init fields are absent fields (audit A-9).
		if (value === undefined || value === null) continue;
		instance.$set(key, value);
	}
	instance.$sortFieldsByFid();
	// Only this instance: pre-existing child instances passed in
	// keep their own dirty state (audit A-4).
	instance.$markClean(false);
	return instance;
}

export function createStruct<N extends keyof ThriftStructRegistry>(
	structName: N,
	init?: StructInit<ThriftStructRegistry[N]> | ThriftStructLike,
): ThriftStruct & StructOf<N>;
export function createStruct(
	structName: string,
	init?: Record<string, unknown> | ThriftStructLike,
): ThriftStruct;
export function createStruct(
	structName: string,
	init: Record<string, unknown> | ThriftStructLike = {},
): ThriftStruct {
	return fromPlain(structName, init as Record<string, unknown>);
}

/**
 * Re-read an unnamed (or differently named) struct as `structName`:
 * re-encodes to wire bytes and decodes with the schema, so nested
 * structs, enums and binary/string fields get their schema types.
 * Used where the result struct is not in the schema but the success
 * or exception struct is (the request layer's string `parse` form).
 */
export function reinterpretStruct<N extends keyof ThriftStructRegistry>(
	value: ThriftStructLike,
	structName: N,
): ThriftStruct & StructOf<N>;
export function reinterpretStruct(value: ThriftStructLike, structName: string): ThriftStruct;
export function reinterpretStruct(value: ThriftStructLike, structName: string): ThriftStruct {
	// Always a fresh instance: returning the input would alias the
	// caller's struct, and a structural Like is not a real instance
	// (audit A-22).
	if (value instanceof ThriftStruct && value.$structName === structName) {
		return value.$clone();
	}
	return decodeStruct(encodeStruct(value), structName);
}

/**
 * Shared string/binary rule for both decode paths (audit A-33):
 * known string fields decode to string (invalid UTF-8 stays bytes
 * so the round trip is exact); binary and unknown fields keep
 * Uint8Array, no UTF-8 heuristic.
 */
function stringBytesToRaw(bytes: Uint8Array, spec: ValueSpec | FieldSpec | undefined): unknown {
	if (spec?.binary || spec === undefined) return bytes;
	try {
		return utf8Decoder.decode(bytes);
	} catch {
		return bytes;
	}
}

/** Shared enum rule: name when the schema knows the enum. */
function enumToRaw(value: number, spec: ValueSpec | FieldSpec | undefined): string | number {
	return spec?.struct !== undefined && isEnumSchema(spec.struct)
		? enumName(spec.struct, value)
		: value;
}

/**
 * Convert one raw TMC value to the in-memory raw form, mirroring
 * `readRawValue` for the compact/binary direct decode: the wire
 * ttype is authoritative, the schema spec only drives enum naming,
 * nested struct naming, and the string/binary distinction.
 */
function tmcValueToRaw(
	ttype: number,
	value: TmcValue,
	spec: ValueSpec | FieldSpec | undefined,
): unknown {
	switch (ttype) {
		case ThriftType.STRUCT: {
			const childName =
				spec?.struct !== undefined && isStructSchema(spec.struct) ? spec.struct : undefined;
			return tmcFieldsToStruct(value as TmcField[], childName);
		}
		case ThriftType.LIST:
		case ThriftType.SET: {
			const list = value as TmcList;
			const eSpec = elemSpec(spec);
			return new ThriftList(
				ttype === ThriftType.LIST ? "list" : "set",
				list.etype,
				spec,
				list.items.map((item) => tmcValueToRaw(list.etype, item, eSpec)),
			);
		}
		case ThriftType.MAP: {
			const map = value as TmcMap;
			const vSpec = mapValueSpec(spec);
			// An empty map carries no type byte on the TMC wire
			// (ktype/vtype 0); fill them from the schema when known.
			const ktype = map.ktype || (spec?.key ?? 0);
			const vtype = map.vtype || (specTtype(vSpec) ?? 0);
			return new ThriftMap(
				ktype,
				vtype,
				spec,
				map.entries.map(
					([key, entryValue]) =>
						[
							tmcValueToRaw(map.ktype, key, { type: map.ktype }),
							tmcValueToRaw(map.vtype, entryValue, vSpec),
						] as [unknown, unknown],
				),
			);
		}
		case ThriftType.STRING:
			// Pseudo-types 16/17 already decoded to string.
			return typeof value === "string" ? value : stringBytesToRaw(value as Uint8Array, spec);
		case ThriftType.I32:
			return enumToRaw(value as number, spec);
		case ThriftType.BOOL:
		case ThriftType.BYTE:
		case ThriftType.I16:
		case ThriftType.I64:
		case ThriftType.DOUBLE:
			return value;
		default:
			// The TMC decoder already rejects unknown ttypes; this is
			// unreachable unless its type table grows without this
			// conversion following.
			throw new Error(`thrift-object: cannot capture unknown ttype ${ttype}`);
	}
}

function tmcFieldsToStruct(fields: TmcField[], structName: string | undefined): ThriftStruct {
	const rawFields: RawField[] = fields.map((field) => {
		const spec = specByFid(structName, field.fid);
		return {
			ttype: field.ttype,
			fid: field.fid,
			value: tmcValueToRaw(field.ttype, field.value, spec),
			spec,
		};
	});
	const cls = structClass(structName);
	return new cls(rawFields, structName);
}

/**
 * Decode a TMoreCompact message into a ThriftStruct. The TMC
 * decoder emits the raw field tree (fid, wire ttype, wire order,
 * unknown fids retained — the Huffman header carries every field
 * type), and the schema drives enum naming, nested struct naming,
 * and string/binary distinction, exactly like the compact/binary
 * direct decode. There is no TMC encoder; `encodeStruct` re-encodes
 * to compact/binary.
 */
export function decodeTmcStruct<N extends keyof ThriftStructRegistry>(
	data: Uint8Array,
	structName: N,
): ThriftStruct & StructOf<N>;
export function decodeTmcStruct(data: Uint8Array, structName?: string): ThriftStruct;
export function decodeTmcStruct(data: Uint8Array, structName?: string): ThriftStruct {
	return tmcFieldsToStruct(TMoreCompactProtocol.decode(data), structName);
}

function readRawValue(
	proto: TProtocol,
	ftype: number,
	spec: ValueSpec | FieldSpec | undefined,
	depth = 0,
): unknown {
	if (depth > 256) throw new Error("thrift-object: nesting too deep");
	switch (ftype) {
		case ThriftType.STRUCT: {
			const childName =
				spec?.struct !== undefined && isStructSchema(spec.struct) ? spec.struct : undefined;
			return readRawStruct(proto, childName, depth + 1);
		}
		case ThriftType.LIST:
		case ThriftType.SET: {
			const { size, etype } =
				ftype === ThriftType.LIST ? proto.readListBegin() : proto.readSetBegin();
			const eSpec = elemSpec(spec);
			const items: unknown[] = [];
			for (let i = 0; i < size; i++) items.push(readRawValue(proto, etype, eSpec, depth + 1));
			if (ftype === ThriftType.LIST) proto.readListEnd();
			else proto.readSetEnd();
			return new ThriftList(ftype === ThriftType.LIST ? "list" : "set", etype, spec, items);
		}
		case ThriftType.MAP: {
			const { size, ktype, vtype } = proto.readMapBegin();
			const vSpec = mapValueSpec(spec);
			const entries: [unknown, unknown][] = [];
			for (let i = 0; i < size; i++) {
				const key = readRawValue(proto, ktype, { type: ktype }, depth + 1);
				const entryValue = readRawValue(proto, vtype, vSpec, depth + 1);
				entries.push([key, entryValue]);
			}
			proto.readMapEnd();
			// An empty map carries no type byte on the wire
			// (ktype/vtype 0); fill them from the schema when known,
			// matching the TMC conversion.
			return new ThriftMap(
				ktype || (spec?.key ?? 0),
				vtype || (specTtype(vSpec) ?? 0),
				spec,
				entries,
			);
		}
		case ThriftType.STRING:
			return stringBytesToRaw(proto.readBinary(), spec);
		case ThriftType.I64:
			return proto.readI64();
		case ThriftType.I32:
			return enumToRaw(proto.readI32(), spec);
		case ThriftType.BOOL:
			return proto.readBool();
		case ThriftType.BYTE:
			return proto.readByte();
		case ThriftType.I16:
			return proto.readI16();
		case ThriftType.DOUBLE:
			return proto.readDouble();
		case ThriftType.UUID:
			// Unknown-to-the-schema ttype with a known length: keep the
			// raw bytes so re-encoding is byte-identical.
			return proto.readRawBytes(16);
		case ThriftType.VOID:
			// Captured as empty bytes: binary re-encodes it, compact
			// has no VOID type id and encoding throws (audit A-17).
			return new Uint8Array(0);
		default:
			// A ttype whose encoded length is unknowable cannot be
			// captured; throw rather than silently dropping the field.
			throw new Error(`thrift-object: cannot capture unknown ttype ${ftype}`);
	}
}

function readRawStruct(proto: TProtocol, structName: string | undefined, depth = 0): ThriftStruct {
	if (depth > 256) throw new Error("thrift-object: nesting too deep");
	const fields: RawField[] = [];
	proto.readStructBegin();
	while (true) {
		const { ftype, fid } = proto.readFieldBegin();
		if (ftype === ThriftType.STOP) break;
		const spec = specByFid(structName, fid);
		const value = readRawValue(proto, ftype, spec, depth);
		proto.readFieldEnd();
		fields.push({ ttype: ftype, fid, value, spec });
	}
	proto.readStructEnd();
	const cls = structClass(structName);
	return new cls(fields, structName);
}

export interface DecodeStructOptions {
	/**
	 * Reject bytes after the struct STOP. Off by default: real
	 * payloads carry trailing padding (the E2EE login keychain is
	 * CBC-decrypted without unpadding, leaving pad bytes after the
	 * struct), so strictness is opt-in (audit A-14).
	 */
	strictTrailing?: boolean;
}

/** Decode bare struct bytes (no message header) into a ThriftStruct. */
export function decodeStruct<N extends keyof ThriftStructRegistry>(
	data: Uint8Array,
	structName: N,
	Protocol?: ProtocolClass,
	options?: DecodeStructOptions,
): ThriftStruct & StructOf<N>;
export function decodeStruct(
	data: Uint8Array,
	structName?: string,
	Protocol?: ProtocolClass,
	options?: DecodeStructOptions,
): ThriftStruct;
export function decodeStruct(
	data: Uint8Array,
	structName?: string,
	Protocol: ProtocolClass = TCompactProtocol,
	options: DecodeStructOptions = {},
): ThriftStruct {
	const proto = new Protocol(data);
	const result = readRawStruct(proto, structName);
	if (options.strictTrailing && proto.remaining !== 0) {
		throw new Error(`thrift-object: ${proto.remaining} trailing bytes after struct`);
	}
	return result;
}

export interface DecodedMessage<N extends keyof ThriftStructRegistry = never> {
	data: [N] extends [never] ? ThriftStruct : ThriftStruct & StructOf<N>;
	_info: TMessage;
}

/** Decode a full thrift message; `structName` names the result struct. */
export function decodeMessage<N extends keyof ThriftStructRegistry>(
	data: Uint8Array,
	structName: N,
	Protocol?: ProtocolClass,
): DecodedMessage<N>;
export function decodeMessage(
	data: Uint8Array,
	structName?: string,
	Protocol?: ProtocolClass,
): DecodedMessage;
export function decodeMessage(
	data: Uint8Array,
	structName?: string,
	Protocol: ProtocolClass = TCompactProtocol,
): DecodedMessage {
	const proto = new Protocol(data);
	const info = proto.readMessageBegin();
	const result = readRawStruct(proto, structName);
	proto.readMessageEnd();
	// writeThrift appends a trailing STOP byte (see write.ts);
	// tolerate trailing zero padding, reject anything else (A-14).
	for (let i = data.length - proto.remaining; i < data.length; i++) {
		if (data[i] !== 0) throw new Error("thrift-object: trailing bytes after message");
	}
	return { data: result, _info: info };
}

/** Encode to bare struct bytes through the existing NestedArray writer. */
export function encodeStruct(
	value: ThriftStructLike,
	Protocol: ProtocolClass = TCompactProtocol,
): Uint8Array {
	const nested = value.$toNestedArray() as NestedArray;
	return writeStruct(nested.length ? nested : [null], Protocol);
}

/** Encode to a full thrift message through the existing writer. */
export function encodeMessage(
	value: ThriftStructLike,
	name: string,
	Protocol: ProtocolClass = TCompactProtocol,
): Uint8Array {
	const nested = value.$toNestedArray() as NestedArray;
	return writeThrift(nested.length ? nested : [null], name, Protocol);
}

/**
 * Static struct interfaces are generated into
 * `@evex-dev/linejs-types/struct_types` (`XStruct` per schema
 * struct, all fields optional, fname + fid keys). Re-exported here
 * so base code has a single thrift import surface.
 */
export type {
	StructOf,
	ThriftListLike,
	ThriftMapLike,
	ThriftStructLike,
	ThriftStructRegistry,
} from "@evex-dev/linejs-types/struct_types";
