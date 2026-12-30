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
	/** Decode a ttype-11 Uint8Array value as UTF-8 text. */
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

/** list/set value: Array subclass carrying kind and element type. */
export class ThriftList<T = unknown> extends Array<T> {
	static override get [Symbol.species](): ArrayConstructor {
		return Array;
	}
	readonly $kind: "list" | "set";
	readonly $etype: number;
	readonly $spec?: ValueSpec;
	#notify: (() => void) | undefined;

	constructor(kind: "list" | "set", etype: number, spec?: ValueSpec, items: T[] = []) {
		super();
		this.$kind = kind;
		this.$etype = etype;
		this.$spec = spec;
		super.push(...items);
	}

	/** @internal Wire mutation notification to the owning struct. */
	$attachDirty(notify: () => void): void {
		this.#notify = notify;
		for (const item of this) attachDirty(item, notify);
	}

	override push(...items: T[]): number {
		const result = super.push(...items);
		for (const item of items) attachDirty(item, this.#notify);
		this.#notify?.();
		return result;
	}
	override pop(): T | undefined {
		const result = super.pop();
		this.#notify?.();
		return result;
	}
	override shift(): T | undefined {
		const result = super.shift();
		this.#notify?.();
		return result;
	}
	override unshift(...items: T[]): number {
		const result = super.unshift(...items);
		for (const item of items) attachDirty(item, this.#notify);
		this.#notify?.();
		return result;
	}
	override splice(start: number, deleteCount?: number, ...items: T[]): T[] {
		const result =
			deleteCount === undefined ? super.splice(start) : super.splice(start, deleteCount, ...items);
		for (const item of items) attachDirty(item, this.#notify);
		this.#notify?.();
		return result;
	}
	override sort(compareFn?: (a: T, b: T) => number): this {
		super.sort(compareFn);
		this.#notify?.();
		return this;
	}
	override reverse(): this {
		super.reverse();
		this.#notify?.();
		return this;
	}
	override fill(value: T, start?: number, end?: number): this {
		super.fill(value, start, end);
		this.#notify?.();
		return this;
	}
	override copyWithin(target: number, start: number, end?: number): this {
		super.copyWithin(target, start, end);
		this.#notify?.();
		return this;
	}
}

/** map value: Map subclass carrying key/value wire types. */
export class ThriftMap<K = unknown, V = unknown> extends Map<K, V> {
	readonly $ktype: number;
	readonly $vtype: number;
	readonly $spec?: ValueSpec;
	#notify: (() => void) | undefined;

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

	/** @internal Wire mutation notification to the owning struct. */
	$attachDirty(notify: () => void): void {
		this.#notify = notify;
		for (const value of this.values()) attachDirty(value, notify);
	}

	override set(key: K, value: V): this {
		super.set(key, value);
		attachDirty(value, this.#notify);
		this.#notify?.();
		return this;
	}
	override delete(key: K): boolean {
		const result = super.delete(key);
		if (result) this.#notify?.();
		return result;
	}
	override clear(): void {
		super.clear();
		this.#notify?.();
	}
}

function attachDirty(value: unknown, notify: (() => void) | undefined): void {
	if (!notify) return;
	if (value instanceof ThriftStruct || value instanceof ThriftList || value instanceof ThriftMap) {
		value.$attachDirty(notify);
	}
}

/** Convert a plain/init value to the raw in-memory form for `spec`. */
function plainToRaw(spec: ValueSpec | FieldSpec | undefined, value: unknown): unknown {
	if (value === undefined || value === null) return value;
	if (value instanceof ThriftStruct || value instanceof ThriftList || value instanceof ThriftMap) {
		return value;
	}
	if (spec?.struct !== undefined) {
		if (isEnumSchema(spec.struct)) return value; // name string or number
		if (typeof value === "object") return fromPlain(spec.struct, value as Record<string, unknown>);
		return value;
	}
	if (spec?.list !== undefined || spec?.set !== undefined) {
		if (!Array.isArray(value)) throw new TypeError("thrift-object: expected an array value");
		const kind = spec.list !== undefined ? "list" : "set";
		const eSpec = elemSpec(spec);
		const etype = specTtype(eSpec) ?? ThriftType.STRUCT;
		return new ThriftList(
			kind,
			etype,
			spec,
			value.map((item) => plainToRaw(eSpec, item)),
		);
	}
	if (spec?.map !== undefined) {
		const ktype = spec.key ?? ThriftType.STRING;
		const vSpec = mapValueSpec(spec);
		const vtype = specTtype(vSpec) ?? ThriftType.STRUCT;
		const entries: [unknown, unknown][] = [];
		const source =
			value instanceof Map ? value.entries() : Object.entries(value as Record<string, unknown>);
		for (const [key, entryValue] of source) {
			entries.push([plainMapKey(ktype, key), plainToRaw(vSpec, entryValue)]);
		}
		return new ThriftMap(ktype, vtype, spec, entries);
	}
	if (spec?.type === ThriftType.I64) return BigInt(value as number | bigint);
	return value;
}

function plainMapKey(ktype: number, key: unknown): unknown {
	switch (ktype) {
		case ThriftType.I64:
			return BigInt(key as number | bigint | string);
		case ThriftType.BYTE:
		case ThriftType.I16:
		case ThriftType.I32:
		case ThriftType.DOUBLE:
			return Number(key);
		case ThriftType.BOOL:
			return key === true || key === "true" || key === 1;
		default:
			return key;
	}
}

/** Convert a raw value back to the NestedArray element form for the writer. */
function rawToNestedValue(ttype: number, value: unknown, spec?: ValueSpec | FieldSpec): unknown {
	if (value === undefined || value === null) return value;
	switch (ttype) {
		case ThriftType.STRUCT: {
			if (!(value instanceof ThriftStruct)) {
				throw new TypeError("thrift-object: struct field value is not a ThriftStruct");
			}
			const nested = value.$toNestedArray();
			// [null] sentinel: an empty struct must still emit its STOP.
			return nested.length ? nested : [null];
		}
		case ThriftType.LIST:
		case ThriftType.SET: {
			const list = value as ThriftList;
			const eSpec = elemSpec(spec) ?? list.$spec;
			return [list.$etype, Array.from(list, (item) => rawToNestedValue(list.$etype, item, eSpec))];
		}
		case ThriftType.MAP: {
			const map = value as ThriftMap;
			const vSpec = mapValueSpec(spec) ?? map.$spec;
			const entries = new Map<unknown, unknown>();
			for (const [key, entryValue] of map) {
				entries.set(key, rawToNestedValue(map.$vtype, entryValue, vSpec));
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

function rawToPlainValue(value: unknown): unknown {
	if (value instanceof ThriftStruct) return value.$toPlain();
	if (value instanceof ThriftList) return Array.from(value, rawToPlainValue);
	if (value instanceof ThriftMap) {
		const out: Record<string, unknown> = {};
		for (const [key, entryValue] of value) out[String(key)] = rawToPlainValue(entryValue);
		return out;
	}
	return value;
}

const RESERVED_NAMES = new Set(["then", "toJSON", "constructor", "prototype", "__proto__"]);

const structClassCache = new Map<string, typeof ThriftStruct>();

/**
 * Runtime-generated subclass for a schema struct: fname and fid
 * accessors live on the prototype, generated lazily on first use.
 * Unknown structs use the base class directly.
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
		if (!definedFids.has(fid)) {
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
	#fields: RawField[];
	#structName: string | undefined;
	#dirty = false;
	#notify: (() => void) | undefined;

	constructor(fields: RawField[] = [], structName?: string) {
		this.#fields = fields;
		this.#structName = structName;
		for (const field of fields) attachDirty(field.value, () => this.#markDirty());
	}

	get $structName(): string | undefined {
		return this.#structName;
	}

	/** True after any mutation through accessors, $set, or children. */
	get $dirty(): boolean {
		return this.#dirty;
	}

	#markDirty(): void {
		this.#dirty = true;
		this.#notify?.();
	}

	/** @internal Wire mutation notification to the owning struct. */
	$attachDirty(notify: () => void): void {
		this.#notify = notify;
	}

	$markClean(): void {
		this.#dirty = false;
		for (const field of this.#fields) {
			const value = field.value;
			if (value instanceof ThriftStruct) value.$markClean();
			if (value instanceof ThriftList || value instanceof ThriftMap) {
				for (const item of value.values()) {
					if (item instanceof ThriftStruct) item.$markClean();
				}
			}
		}
	}

	#resolveFid(key: number | string): number {
		if (typeof key === "number") return key;
		if (/^-?\d+$/.test(key)) return Number(key);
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
	 * Write a field by fid or fname. `undefined` deletes the field.
	 * Duplicate fids collapse to one field at the first position.
	 * Unknown fids require an explicit `ttype`; no JS-type inference.
	 */
	$set(key: number | string, value: unknown, options: SetOptions = {}): this {
		const fid = this.#resolveFid(key);
		const firstIndex = this.#fields.findIndex((f) => f.fid === fid);
		if (value === undefined) {
			if (firstIndex !== -1) {
				this.#fields = this.#fields.filter((f) => f.fid !== fid);
				this.#markDirty();
			}
			return this;
		}
		const spec = specByFid(this.#structName, fid);
		const existing = firstIndex === -1 ? undefined : this.#fields[firstIndex];
		const ttype = options.ttype ?? specTtype(spec) ?? existing?.ttype;
		if (ttype === undefined) {
			throw new Error(
				`thrift-object: $set(${fid}) on ${this.#structName ?? "<unknown struct>"} needs an explicit ttype`,
			);
		}
		const raw = plainToRaw(spec, value);
		const field: RawField = { ttype, fid, value: raw, spec };
		attachDirty(raw, () => this.#markDirty());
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
		const fid = this.#resolveFid(key);
		const before = this.#fields.length;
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
		this.#fields = [...this.#fields].sort((a, b) => a.fid - b.fid);
		return this;
	}

	/** NestedArray form for the existing writer (`writeStruct` etc.). */
	$toNestedArray(): NestedArray {
		return this.#fields.map((field) => [
			field.ttype,
			field.fid,
			rawToNestedValue(field.ttype, field.value, field.spec),
		]) as NestedArray;
	}

	/** Name-keyed plain object (lossy: ttype/order/unknown detail drops). */
	$toPlain(): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (const field of this.#fields) {
			const spec = field.spec ?? specByFid(this.#structName, field.fid);
			out[spec?.name ?? String(field.fid)] = rawToPlainValue(field.value);
		}
		return out;
	}

	$clone(): this {
		return fromEnvelope(this.$serialize()) as this;
	}

	/** Order-independent equality over the envelope form. */
	$equals(other: ThriftStructLike): boolean {
		return canonicalEnvelope(this.$serialize()) === canonicalEnvelope(other.$serialize());
	}

	/** Lossless envelope form (see `fromEnvelope`). JSON-safe. */
	$serialize(): ThriftEnvelope {
		return {
			$thrift: 1,
			struct: this.#structName ?? null,
			fields: this.#fields.map((field) => [
				field.ttype,
				field.fid,
				encodeEnvelopeValue(field.ttype, field.value, field.spec),
			]),
		};
	}

	toJSON(): ThriftEnvelope {
		return this.$serialize();
	}

	[Symbol.for("nodejs.util.inspect.custom")](): string {
		const plain = this.$toPlain();
		return `${this.#structName ?? "ThriftStruct"} ${JSON.stringify(plain, (_k, v) =>
			typeof v === "bigint" ? `${v}n` : v instanceof Uint8Array ? `<${v.length} bytes>` : v,
		)}`;
	}
}

export type ThriftStructBase = ThriftStruct;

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

function encodeEnvelopeValue(ttype: number, value: unknown, spec?: ValueSpec | FieldSpec): unknown {
	if (value === undefined || value === null) return value;
	switch (ttype) {
		case ThriftType.STRUCT:
			return (value as ThriftStruct).$serialize();
		case ThriftType.LIST:
		case ThriftType.SET: {
			const list = value as ThriftList;
			const eSpec = elemSpec(spec) ?? list.$spec;
			return [
				list.$etype,
				Array.from(list, (item) => encodeEnvelopeValue(list.$etype, item, eSpec)),
			];
		}
		case ThriftType.MAP: {
			const map = value as ThriftMap;
			const vSpec = mapValueSpec(spec) ?? map.$spec;
			return [
				map.$ktype,
				map.$vtype,
				Array.from(map, ([key, entryValue]) => [
					encodeEnvelopeKey(map.$ktype, key),
					encodeEnvelopeValue(map.$vtype, entryValue, vSpec),
				]),
			];
		}
		case ThriftType.I64:
			return String(value);
		case ThriftType.DOUBLE:
			return typeof value === "number" && !Number.isFinite(value)
				? { $double: String(value) }
				: value;
		case ThriftType.STRING:
			return value instanceof Uint8Array ? { $binary: bytesToBase64(value) } : value;
		default:
			// Unknown ttype: raw bytes.
			return value instanceof Uint8Array ? { $binary: bytesToBase64(value) } : value;
	}
}

function encodeEnvelopeKey(ktype: number, key: unknown): unknown {
	return ktype === ThriftType.I64 ? String(key) : key;
}

function decodeEnvelopeValue(ttype: number, value: unknown, spec?: ValueSpec | FieldSpec): unknown {
	if (value === undefined || value === null) return value;
	switch (ttype) {
		case ThriftType.STRUCT:
			return fromEnvelope(value as ThriftEnvelope);
		case ThriftType.LIST:
		case ThriftType.SET: {
			const [etype, items] = value as [number, unknown[]];
			const eSpec = elemSpec(spec);
			return new ThriftList(
				ttype === ThriftType.LIST ? "list" : "set",
				etype,
				spec,
				items.map((item) => decodeEnvelopeValue(etype, item, eSpec)),
			);
		}
		case ThriftType.MAP: {
			const [ktype, vtype, entries] = value as [number, number, [unknown, unknown][]];
			const vSpec = mapValueSpec(spec);
			return new ThriftMap(
				ktype,
				vtype,
				spec,
				entries.map(
					([key, entryValue]) =>
						[plainMapKey(ktype, key), decodeEnvelopeValue(vtype, entryValue, vSpec)] as [
							unknown,
							unknown,
						],
				),
			);
		}
		case ThriftType.I64:
			return BigInt(value as string | number | bigint);
		case ThriftType.DOUBLE:
			return typeof value === "object" && value !== null && "$double" in value
				? Number((value as { $double: string }).$double)
				: value;
		case ThriftType.STRING:
			return typeof value === "object" && value !== null && "$binary" in value
				? base64ToBytes((value as { $binary: string }).$binary)
				: value;
		default:
			return typeof value === "object" && value !== null && "$binary" in value
				? base64ToBytes((value as { $binary: string }).$binary)
				: value;
	}
}

export function fromEnvelope<N extends keyof ThriftStructRegistry>(
	envelope: ThriftEnvelope & { struct: N },
): ThriftStruct & StructOf<N>;
export function fromEnvelope(envelope: ThriftEnvelope): ThriftStruct;
export function fromEnvelope(envelope: ThriftEnvelope): ThriftStruct {
	if (!envelope || envelope.$thrift !== 1 || !Array.isArray(envelope.fields)) {
		throw new TypeError("thrift-object: not a $thrift:1 envelope");
	}
	const structName = envelope.struct ?? undefined;
	const fields: RawField[] = envelope.fields.map(([ttype, fid, value]) => {
		const spec = specByFid(structName, fid);
		return { ttype, fid, value: decodeEnvelopeValue(ttype, value, spec), spec };
	});
	const cls = structClass(structName);
	return new cls(fields, structName);
}

function canonicalEnvelope(envelope: ThriftEnvelope): string {
	const fields = [...envelope.fields].sort(
		(a, b) => a[1] - b[1] || a[0] - b[0] || String(a[2]).localeCompare(String(b[2])),
	);
	return JSON.stringify({ ...envelope, fields });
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
		K in keyof T as K extends `$${string}`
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
		if (value === undefined) continue;
		instance.$set(key, value);
	}
	instance.$sortFieldsByFid();
	instance.$markClean();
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
	if (value.$structName === structName) return value as ThriftStruct;
	return decodeStruct(encodeStruct(value), structName);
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
		case ThriftType.STRING: {
			// Pseudo-types 16/17 already decoded to string. Wire bytes:
			// known string fields decode to string (invalid UTF-8 stays
			// bytes so the round trip is exact); binary fields and
			// unknown fields keep Uint8Array, no UTF-8 heuristic.
			if (typeof value === "string") return value;
			const bytes = value as Uint8Array;
			if (spec?.binary || spec === undefined) return bytes;
			try {
				return utf8Decoder.decode(bytes);
			} catch {
				return bytes;
			}
		}
		case ThriftType.I32:
			return spec?.struct !== undefined && isEnumSchema(spec.struct)
				? enumName(spec.struct, value as number)
				: value;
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

/** Namespace mirroring the design's `Struct.create(...)` surface. */
export const Struct = {
	create: createStruct,
	fromPlain,
	fromEnvelope,
	decodeTmc: decodeTmcStruct,
	decode: decodeStruct,
	encode: encodeStruct,
};

function readRawValue(
	proto: TProtocol,
	ftype: number,
	spec: ValueSpec | FieldSpec | undefined,
): unknown {
	switch (ftype) {
		case ThriftType.STRUCT: {
			const childName =
				spec?.struct !== undefined && isStructSchema(spec.struct) ? spec.struct : undefined;
			return readRawStruct(proto, childName);
		}
		case ThriftType.LIST:
		case ThriftType.SET: {
			const { size, etype } =
				ftype === ThriftType.LIST ? proto.readListBegin() : proto.readSetBegin();
			const eSpec = elemSpec(spec);
			const items: unknown[] = [];
			for (let i = 0; i < size; i++) items.push(readRawValue(proto, etype, eSpec));
			if (ftype === ThriftType.LIST) proto.readListEnd();
			else proto.readSetEnd();
			return new ThriftList(ftype === ThriftType.LIST ? "list" : "set", etype, spec, items);
		}
		case ThriftType.MAP: {
			const { size, ktype, vtype } = proto.readMapBegin();
			const vSpec = mapValueSpec(spec);
			const entries: [unknown, unknown][] = [];
			for (let i = 0; i < size; i++) {
				const key = readRawValue(proto, ktype, { type: ktype });
				const entryValue = readRawValue(proto, vtype, vSpec);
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
		case ThriftType.STRING: {
			const bytes = proto.readBinary();
			// Known string fields decode to string (invalid UTF-8 stays
			// bytes so the round trip is exact); binary fields and
			// unknown fields keep Uint8Array, no UTF-8 heuristic.
			if (spec?.binary || spec === undefined) return bytes;
			try {
				return utf8Decoder.decode(bytes);
			} catch {
				return bytes;
			}
		}
		case ThriftType.I64:
			return proto.readI64();
		case ThriftType.I32: {
			const value = proto.readI32();
			return spec?.struct !== undefined && isEnumSchema(spec.struct)
				? enumName(spec.struct, value)
				: value;
		}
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
			return new Uint8Array(0);
		default:
			// A ttype whose encoded length is unknowable cannot be
			// captured; throw rather than silently dropping the field.
			throw new Error(`thrift-object: cannot capture unknown ttype ${ftype}`);
	}
}

function readRawStruct(proto: TProtocol, structName: string | undefined): ThriftStruct {
	const fields: RawField[] = [];
	proto.readStructBegin();
	while (true) {
		const { ftype, fid } = proto.readFieldBegin();
		if (ftype === ThriftType.STOP) break;
		const spec = specByFid(structName, fid);
		const value = readRawValue(proto, ftype, spec);
		proto.readFieldEnd();
		fields.push({ ttype: ftype, fid, value, spec });
	}
	proto.readStructEnd();
	const cls = structClass(structName);
	return new cls(fields, structName);
}

/** Decode bare struct bytes (no message header) into a ThriftStruct. */
export function decodeStruct<N extends keyof ThriftStructRegistry>(
	data: Uint8Array,
	structName: N,
	Protocol?: ProtocolClass,
): ThriftStruct & StructOf<N>;
export function decodeStruct(
	data: Uint8Array,
	structName?: string,
	Protocol?: ProtocolClass,
): ThriftStruct;
export function decodeStruct(
	data: Uint8Array,
	structName?: string,
	Protocol: ProtocolClass = TCompactProtocol,
): ThriftStruct {
	return readRawStruct(new Protocol(data), structName);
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
