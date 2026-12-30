/**
 * @description generate `ThriftRenameParser.def` from thrift IDL
 */

import thriftIdl from "./thrift-idl.js";

const TYPE: Record<string, number> = {
	STOP: 0,
	VOID: 1,
	BOOL: 2,
	BYTE: 3,
	I08: 3,
	DOUBLE: 4,
	I16: 6,
	I32: 8,
	I64: 10,
	STRING: 11,
	BINARY: 11,
	UTF7: 11,
	STRUCT: 12,
	MAP: 13,
	SET: 14,
	LIST: 15,
	UTF8: 16,
	UTF16: 17,
};

type Spec = Record<string, unknown>;

/** Wire ttype / referenced name for a non-container type node. */
function leafType(obj: any): string | number {
	if (obj.type === "BaseType") {
		const ttype = TYPE[obj.baseType.toUpperCase()];
		if (ttype === undefined) throw new Error(`unknown base type: ${obj.baseType}`);
		return ttype;
	}
	if (obj.type === "Identifier") return obj.name;
	throw new Error(`unsupported type node: ${obj.type}`);
}

function isBinary(obj: any): boolean {
	return obj.type === "BaseType" && obj.baseType.toUpperCase() === "BINARY";
}

function isContainer(obj: any): boolean {
	return obj.type === "Map" || obj.type === "List" || obj.type === "Set";
}

/**
 * Build a schema field spec, mirroring thrift.ts shapes: scalar
 * `{type, binary?}`, reference `{struct}`, container `{list|set|map, key?}`
 * with nested containers described recursively via `elem`/`value`.
 */
function specFor(obj: any): Spec {
	if (obj.type === "Identifier") return { struct: obj.name };
	if (obj.type === "BaseType") {
		const spec: Spec = { type: leafType(obj) };
		if (isBinary(obj)) spec.binary = true;
		return spec;
	}
	if (obj.type === "List" || obj.type === "Set") {
		const kind = obj.type === "List" ? "list" : "set";
		const inner = obj.valueType;
		if (isContainer(inner)) {
			return { [kind]: TYPE[inner.type.toUpperCase()], elem: specFor(inner) };
		}
		const spec: Spec = { [kind]: leafType(inner) };
		if (isBinary(inner)) spec.binary = true;
		return spec;
	}
	if (obj.type === "Map") {
		const inner = obj.valueType;
		const spec: Spec = { key: leafType(obj.keyType) };
		if (isContainer(inner)) {
			spec.map = TYPE[inner.type.toUpperCase()];
			spec.value = specFor(inner);
		} else {
			spec.map = leafType(inner);
			if (isBinary(inner)) spec.binary = true;
		}
		return spec;
	}
	throw new Error(`unsupported type node: ${obj.type}`);
}

/**
 * @param input thrift File
 * @returns thrift
 */
export function parseThrift(input: string): Record<string, any[] | Record<string, string>> {
	const def = thriftIdl.parse(input);
	const thrift_def: Record<string, Record<string, string> | any[]> = {};
	def.definitions.forEach((e: any) => {
		if (e.type === "Struct" || e.type === "Exception") {
			const name = e.id.name;
			const fields_def = e.fields.map((field: any) => ({
				fid: field.id.value,
				name: field.name,
				...specFor(field.valueType),
			}));
			thrift_def[name] = fields_def;
		} else if (e.type === "Enum") {
			const name = e.id.name;
			const defs_def: any = {};
			for (const def of e.definitions) {
				defs_def[def.value.value] = def.id.name;
			}
			thrift_def[name] = defs_def;
		}
	});
	return thrift_def;
}
