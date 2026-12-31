/**
 * @description Generate `packages/types/struct_types.ts`: the v4
 *              ThriftStruct type surface (one `XStruct` interface per
 *              schema struct, enum name unions, and the
 *              `ThriftStructRegistry`) from the schema metadata in
 *              `packages/types/thrift.ts`.
 *
 * The runtime class lives in `packages/linejs/base/thrift/object/mod.ts`;
 * importing it here would be circular (linejs depends on types), so the
 * base interfaces below (`ThriftStructLike`, `ThriftListLike`,
 * `ThriftMapLike`, ...) are structural mirrors of that public API. Keep
 * them in sync when the runtime API changes.
 *
 * Like gen_typedef.ts, the emitted source is formatted
 * afterwards with `pnpm exec vp fmt`; regen.test.ts guards that
 * regenerating + formatting is a no-op against the committed file.
 */

import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Thrift as _Thrift } from "../../packages/types/thrift.ts";

const scriptDir = dirname(fileURLToPath(import.meta.url));

type tspec = {
	binary?: boolean;
	type?: number;
	struct?: string;
	list?: string | number;
	set?: string | number;
	map?: string | number;
	key?: string | number;
	/** Nested container element/value sub-spec, see gen_typedef.ts. */
	elem?: tspec;
	value?: tspec;
};
type tfield = tspec & { fid: number; name: string };

/** Names the generated base block already declares; an enum with one of
 *  these names (or one colliding with a struct's `XStruct` interface)
 *  is emitted with an `Enum` suffix so the file always compiles. */
const BASE_NAMES = new Set([
	"ThriftStructLike",
	"ThriftListLike",
	"ThriftMapLike",
	"ThriftFieldInfoLike",
	"ThriftEnvelopeLike",
	"ThriftNestedArrayLike",
	"ThriftSetOptions",
	"ThriftValueSpecLike",
	"ThriftFieldSpecLike",
	"ThriftStructRegistry",
	"StructName",
	"StructOf",
]);

/** Field names the runtime does not turn into accessors
 *  (`structClass` in mod.ts skips `$`-prefixed and these), so the
 *  generated interface must not declare them either — `toJSON` would
 *  also clash with the base interface. The fid key still covers them. */
const RESERVED_FIELD_NAMES = new Set(["then", "toJSON", "constructor", "prototype", "__proto__"]);

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Structural base interfaces, emitted verbatim at the top of
 *  struct_types.ts. Mirrors the public API of `ThriftStruct` /
 *  `ThriftList` / `ThriftMap` in
 *  `packages/linejs/base/thrift/object/mod.ts`. */
const BASE_BLOCK = `/**
 * Structural mirror of the \`ThriftStruct\` public API
 * (packages/linejs/base/thrift/object/mod.ts). Defined structurally
 * because types -> linejs would be a circular import; the runtime
 * class satisfies this interface.
 */
export interface ThriftStructLike {
	/** Free fid access for 0..255; absent or unknown fid reads undefined. */
	[fid: number]: unknown;
	readonly $structName: string | undefined;
	readonly $dirty: boolean;
	$get(key: number | string): unknown;
	$set(key: number | string, value: unknown, options?: ThriftSetOptions): this;
	$has(key: number | string): boolean;
	$delete(key: number | string): boolean;
	$field(key: number | string): ThriftFieldInfoLike | undefined;
	$fields(): ThriftFieldInfoLike[];
	$ttype(key: number | string): number | undefined;
	$clone(): this;
	$equals(other: ThriftStructLike): boolean;
	$toPlain(): Record<string, unknown>;
	$toNestedArray(): ThriftNestedArrayLike;
	$serialize(): ThriftEnvelopeLike;
	toJSON(): ThriftEnvelopeLike;
	$markClean(): void;
	$sortFieldsByFid(): this;
	/** @internal Wire mutation notification to the owning struct. */
	$attachDirty(notify: () => void): void;
	[Symbol.iterator](): Iterator<ThriftFieldInfoLike>;
}

/** Options for \`ThriftStructLike.$set\` (runtime \`SetOptions\`). */
export interface ThriftSetOptions {
	/** Required when setting a fid the schema does not know. */
	ttype?: number;
}

/** Public field view returned by \`$fields()\` / \`$field()\`
 *  (runtime \`ThriftFieldInfo\`). */
export interface ThriftFieldInfoLike {
	fid: number;
	name?: string;
	ttype: number;
	value: unknown;
	/** True when the wire ttype differs from the schema ttype. */
	schemaMismatch: boolean;
	/** Decode a ttype-11 Uint8Array value as UTF-8 text. */
	asString(): string;
}

/** Lossless envelope form returned by \`$serialize()\` / \`toJSON()\`
 *  (runtime \`ThriftEnvelope\`): \`{ $thrift: 1, struct, fields }\` with
 *  \`[ttype, fid, value]\` triples in wire order. */
export interface ThriftEnvelopeLike {
	$thrift: 1;
	struct: string | null;
	fields: [number, number, unknown][];
}

/** Loose structural form of the writer's NestedArray
 *  (\`[ttype, fid, value]\` triples); the precise union lives with the
 *  runtime in packages/linejs. */
export type ThriftNestedArrayLike = Array<null | undefined | [number, number, unknown?]>;

/** One container element / map value sub-spec from the schema
 *  metadata (runtime \`ValueSpec\`). */
export interface ThriftValueSpecLike {
	type?: number;
	struct?: string;
	list?: number | string;
	set?: number | string;
	map?: number | string;
	key?: number | string;
	elem?: ThriftValueSpecLike;
	value?: ThriftValueSpecLike;
	binary?: boolean;
}

/** One field description from the schema metadata
 *  (runtime \`FieldSpec\`). */
export interface ThriftFieldSpecLike extends ThriftValueSpecLike {
	fid: number;
	name: string;
}

/** list/set value: Array subclass carrying kind and element type
 *  (runtime \`ThriftList\`). */
export interface ThriftListLike<T = unknown> extends Array<T> {
	readonly $kind: "list" | "set";
	readonly $etype: number;
	readonly $spec?: ThriftValueSpecLike;
	/** @internal Wire mutation notification to the owning struct. */
	$attachDirty(notify: () => void): void;
}

/** map value: Map subclass carrying key/value wire types
 *  (runtime \`ThriftMap\`). */
export interface ThriftMapLike<K = unknown, V = unknown> extends Map<K, V> {
	readonly $ktype: number;
	readonly $vtype: number;
	readonly $spec?: ThriftValueSpecLike;
	/** @internal Wire mutation notification to the owning struct. */
	$attachDirty(notify: () => void): void;
}
`;

export function generateStructTypes(
	Thrift: Record<string, any[] | Record<string, string>> = _Thrift,
): string {
	const structs: [string, tfield[]][] = [];
	const enums: [string, Record<string, string>][] = [];
	for (const [name, element] of Object.entries(Thrift)) {
		if (Array.isArray(element)) structs.push([name, element as tfield[]]);
		else enums.push([name, element as Record<string, string>]);
	}
	for (const [name] of [...structs, ...enums]) {
		if (!IDENT.test(name)) {
			throw new Error(
				`gen_struct_types: schema name is not a valid identifier: ${JSON.stringify(name)}`,
			);
		}
	}
	const structNames = new Set(structs.map(([name]) => name));
	const enumTypeName = new Map<string, string>();
	const emittedNames = new Map<string, string>();
	const claimName = (emitted: string, origin: string) => {
		const previous = emittedNames.get(emitted);
		if (previous !== undefined) {
			throw new Error(
				`gen_struct_types: generated name collision: ${emitted} from both ${previous} and ${origin}`,
			);
		}
		emittedNames.set(emitted, origin);
	};
	for (const name of BASE_NAMES) claimName(name, "base block");
	for (const [name] of structs) claimName(`${name}Struct`, `struct ${name}`);
	for (const [name] of enums) {
		const collides = BASE_NAMES.has(name) || structNames.has(name.replace(/Struct$/, ""));
		const emitted = collides ? `${name}Enum` : name;
		claimName(emitted, `enum ${name}`);
		enumTypeName.set(name, emitted);
	}
	const dangling = new Set<string>();

	/** Scalar wire ttype -> TS type. i64 is `bigint` (the runtime
	 *  stores it as bigint, unlike line_types' `number | bigint`);
	 *  binary is `Uint8Array` (the runtime decodes it to bytes, unlike
	 *  line_types' `string | Uint8Array`). Unknown ttypes degrade to
	 *  `unknown` instead of breaking generation. */
	function scalarType(ttype: number, binary?: boolean): string {
		switch (ttype) {
			case 2:
				return "boolean";
			case 3: // byte
			case 4: // double
			case 6: // i16
			case 8: // i32
				return "number";
			case 10: // i64
				return "bigint";
			case 11: // string / binary
				return binary ? "Uint8Array" : "string";
			default:
				return "unknown";
		}
	}

	/** A named type reference: struct -> `XStruct`, enum -> its name
	 *  union type, anything the schema does not define -> `unknown`
	 *  (the census schema has dangling references; generation must not
	 *  fall over on them). */
	function namedType(name: string): string {
		if (structNames.has(name)) return `${name}Struct`;
		const enumName = enumTypeName.get(name);
		if (enumName !== undefined) return enumName;
		dangling.add(name);
		return "unknown";
	}

	/** Container slot: a wire ttype number or a named struct/enum. The
	 *  field-level `binary` marker describes the element/value when
	 *  the slot is the string ttype. */
	function slotType(slot: string | number, binary?: boolean): string {
		return typeof slot === "number" ? scalarType(slot, binary) : namedType(slot);
	}

	function keyType(key: string | number | undefined): string {
		if (key === undefined) return "string";
		if (typeof key === "number") return scalarType(key);
		if (key === "_anykey") return "string | number | bigint";
		return namedType(key);
	}

	function specType(spec: tspec): string {
		if (spec.type !== undefined) return scalarType(spec.type, spec.binary);
		if (spec.struct !== undefined) return namedType(spec.struct);
		if (spec.map !== undefined) {
			const value = spec.value ? specType(spec.value) : slotType(spec.map, spec.binary);
			return `ThriftMapLike<${keyType(spec.key)}, ${value}>`;
		}
		const listSlot = spec.list ?? spec.set;
		if (listSlot !== undefined) {
			const elem = spec.elem ? specType(spec.elem) : slotType(listSlot, spec.binary);
			return `ThriftListLike<${elem}>`;
		}
		return "unknown";
	}

	const out: string[] = [];
	out.push(`// oxlint-disable
/*
 * @module
 * LINEJS Types (v4 ThriftStruct surface)
 * Autogenerated by scripts/thrift/gen_struct_types.ts from
 * packages/types/thrift.ts — do not edit by hand. Regenerate with
 *   node scripts/thrift/gen_struct_types.ts
 * then format with \`pnpm exec vp fmt\` (see packages/types/README.md).
 *
 * Field types are read types (i64 = bigint, enum = name | number for
 * unknown wire values, containers = ThriftListLike/ThriftMapLike).
 * Writing accepts wider StructInit forms via createStruct/$set.
 * This module is types-only: it has no runtime exports.
 */
`);
	out.push(BASE_BLOCK);

	// Enum name unions plus `number`: the runtime surfaces known enum
	// values as their name string, but unknown wire values pass
	// through as numbers, and init/plain input may also set an enum
	// field numerically (line_types' enums are name-or-numeric-literal
	// unions, and service params still use those). Modelling only the
	// names would make both unrepresentable and force callers to drop
	// the numeric arm of the name-or-number comparisons that exist
	// precisely for the numeric form.
	for (const [name, table] of enums) {
		const names = [...new Set(Object.values(table))];
		const union = names.length ? names.map((n) => JSON.stringify(n)).join(" | ") : "string";
		out.push(`export type ${enumTypeName.get(name)} = ${union} | number;`);
	}
	out.push("");

	// One interface per struct, args/result structs included. Every
	// field is optional (thrift fields may be absent on the wire) and
	// declared under both its fname and its fid, mirroring the runtime
	// accessors. Duplicate fids collapse to a union; duplicate names
	// keep the last field's type, matching the runtime accessor
	// overwrite. Field types are READ types: writes may also use the
	// StructInit forms (plain arrays/objects, number for i64) via
	// createStruct/$set, which direct assignment typing rejects.
	for (const [name, fields] of structs) {
		const byKey = new Map<string, string[]>();
		const addKey = (key: string, type: string) => {
			const types = byKey.get(key) ?? [];
			if (!types.includes(type)) types.push(type);
			byKey.set(key, types);
		};
		for (const field of fields) {
			const type = specType(field);
			if (!field.name.startsWith("$") && !RESERVED_FIELD_NAMES.has(field.name)) {
				const key = IDENT.test(field.name) ? field.name : JSON.stringify(field.name);
				byKey.set(key, [type]);
			}
			addKey(String(field.fid), type);
		}
		const members = [...byKey].map(([key, types]) => `\t${key}?: ${types.join(" | ")};`);
		out.push(
			members.length
				? `export interface ${name}Struct extends ThriftStructLike {\n${members.join("\n")}\n}`
				: `export interface ${name}Struct extends ThriftStructLike {}`,
		);
	}
	out.push("");

	const registry = structs.map(([name]) => {
		const key = IDENT.test(name) ? name : JSON.stringify(name);
		return `\t${key}: ${name}Struct;`;
	});
	out.push(`export interface ThriftStructRegistry {\n${registry.join("\n")}\n}`);
	out.push(`export type StructName = keyof ThriftStructRegistry;`);
	out.push(`export type StructOf<N extends StructName> = ThriftStructRegistry[N];`);
	// Aliases matching line_types' Operation/ContactRelation renames.
	if (structNames.has("Pb1_C13154r6")) {
		out.push(`export type OperationStruct = Pb1_C13154r6Struct;`);
	}
	const contactRelation = enumTypeName.get("Pb1_EnumC13151r3");
	if (contactRelation !== undefined) {
		out.push(`export type ContactRelation = ${contactRelation};`);
	}
	out.push("");
	if (dangling.size) {
		// Surface schema degradation instead of silently emitting
		// `unknown`: count + names land in the generated header.
		out.splice(
			1,
			0,
			`/* Dangling type references (${dangling.size}, emitted as unknown): ${[...dangling].sort().join(", ")} */`,
		);
	}

	return out.join("\n");
}

export function main(
	Thrift: Record<string, any[] | Record<string, string>> = _Thrift,
	path?: string,
) {
	writeFileSync(
		path || resolve(scriptDir, "../../packages/types/struct_types.ts"),
		generateStructTypes(Thrift),
	);
}

if (import.meta.main) {
	main();
}
