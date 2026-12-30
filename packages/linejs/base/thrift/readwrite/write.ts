import { concatBytes } from "../../core/bytes.ts";
import type { LooseType } from "../../types.ts";
import { genHeader, type NestedArray, type ProtocolKey, type Protocols } from "./declares.ts";
import { TBinaryProtocol, TCompactProtocol, type TProtocol, ThriftType } from "./protocol.ts";

type ProtocolClass = (typeof Protocols)[ProtocolKey];

const MAX_DEPTH = 256;

export function writeThrift(value: NestedArray, name: string, Protocol: ProtocolClass): Uint8Array {
	const body = writeStruct(value, Protocol);
	const header = genHeader[Protocol == TBinaryProtocol ? 3 : 4](name);
	// Trailing 0: for an empty struct body this is the STOP byte; for
	// a non-empty body it is one extra STOP the LINE server has
	// always accepted (golden vectors pin it). Kept for wire
	// compatibility; decoders must tolerate it (audit A-14/A-32).
	return concatBytes([header, body, Uint8Array.of(0)]);
}

export function writeStruct(value: NestedArray, Protocol: ProtocolClass): Uint8Array {
	const output = new Protocol();
	_writeStruct(output, value, 0);
	return output.flush();
}

function _writeStruct(output: TProtocol, value: NestedArray, depth: number): void {
	if (depth > MAX_DEPTH) throw new Error("thrift: nesting too deep");
	// An empty field list writes nothing (no STOP): at field level an
	// empty struct field is omitted entirely, and the top-level empty
	// struct relies on writeThrift's trailing 0. A struct that must
	// reach the wire empty is written as [null] (one skipped entry,
	// then STOP) — see the LiffContext union slot.
	if (!value.length) {
		return;
	}
	output.writeStructBegin("");
	for (let i = 0, L = value.length; i < L; i++) {
		const e = value[i];
		if (e === null || e === undefined) {
			continue;
		}
		writeValue(output, e[0], e[1], e[2], depth);
	}
	output.writeFieldStop();
	output.writeStructEnd();
}

type WriteVal =
	| undefined
	| null
	| NestedArray
	| string
	| boolean
	| number
	| bigint
	| Uint8Array
	| [number, Array<LooseType>?]
	| [number, number, object?];

function coerceMapKey(keyType: number, key: string): string | number | bigint {
	// JS object keys are always strings, but the wire format needs
	// the declared key type (often I32/I64). Coerce strings to
	// numbers for the numeric key types so callers can pass plain
	// `Record<number, V>` ergonomically. A non-numeric key is a bug,
	// not a 0 (audit A-18).
	switch (keyType) {
		case ThriftType.I64:
			if (!/^-?\d+$/.test(key)) throw new TypeError(`thrift: invalid i64 map key "${key}"`);
			return BigInt(key);
		case ThriftType.I32:
		case ThriftType.DOUBLE:
		case ThriftType.BYTE:
		case ThriftType.I16: {
			const num = Number(key);
			if (key.trim() === "" || Number.isNaN(num)) {
				throw new TypeError(`thrift: invalid numeric map key "${key}"`);
			}
			return num;
		}
		case ThriftType.BOOL:
			if (key !== "true" && key !== "false") {
				throw new TypeError(`thrift: invalid bool map key "${key}"`);
			}
			return key === "true" ? 1 : 0;
		default:
			return key;
	}
}

/**
 * Write one value. `fid === null` means a container element / map
 * entry: the header already counted it, so null/undefined (and a
 * missing container payload) must throw instead of silently
 * desyncing the stream (audit A-1). At field level, null/undefined
 * and an empty struct/container payload omit the field.
 */
function writeValue(
	output: TProtocol,
	ftype: number,
	fid: number | null,
	val: WriteVal,
	depth: number,
): void {
	if (depth > MAX_DEPTH) throw new Error("thrift: nesting too deep");
	if (val === undefined || val === null) {
		if (fid === null) {
			throw new TypeError(`thrift: null/undefined element of type ${ftype} cannot be encoded`);
		}
		return;
	}
	const fieldBegin = (type: number): void => {
		if (fid !== null && type !== ThriftType.BOOL) output.writeFieldBegin("", type, fid);
	};
	const fieldEnd = (): void => {
		if (fid !== null) output.writeFieldEnd();
	};
	switch (ftype) {
		case ThriftType.STRING:
			if (val instanceof Uint8Array) {
				fieldBegin(ThriftType.STRING);
				output.writeBinary(val);
			} else {
				if (typeof val !== "string") {
					throw new TypeError(`ftype=${ftype}: value is not string`);
				}
				fieldBegin(ThriftType.STRING);
				output.writeString(val);
			}
			fieldEnd();
			break;
		case ThriftType.BYTE:
		case ThriftType.I16:
		case ThriftType.I32:
		case ThriftType.DOUBLE: {
			if (typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			fieldBegin(ftype);
			if (ftype === ThriftType.BYTE) output.writeByte(val);
			else if (ftype === ThriftType.I16) output.writeI16(val);
			else if (ftype === ThriftType.I32) output.writeI32(val);
			else output.writeDouble(val);
			fieldEnd();
			break;
		}
		case ThriftType.I64:
			if (typeof val !== "bigint" && typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			fieldBegin(ThriftType.I64);
			output.writeI64(val);
			fieldEnd();
			break;
		case ThriftType.BOOL: {
			if (typeof val !== "boolean" && typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not boolean`);
			}
			if (fid !== null && output instanceof TCompactProtocol) {
				// Compact protocol carries the bool value in the header.
				output.writeBoolField(fid, Boolean(val));
			} else {
				if (fid !== null) output.writeFieldBegin("", ThriftType.BOOL, fid);
				output.writeBool(Boolean(val));
			}
			fieldEnd();
			break;
		}
		case ThriftType.STRUCT: {
			if (!Array.isArray(val)) {
				throw new TypeError(`ftype=${ftype}: value is not struct`);
			}
			if (!val.length && fid !== null) {
				// Empty struct field: omitted (see _writeStruct).
				return;
			}
			fieldBegin(ThriftType.STRUCT);
			// An empty struct element still emits its STOP.
			_writeStruct(output, val.length ? (val as NestedArray) : [null], depth + 1);
			fieldEnd();
			break;
		}
		case ThriftType.MAP: {
			const mapVal = val as [number, number, object];
			if (!Array.isArray(mapVal) || mapVal[2] === undefined || mapVal[2] === null) {
				if (fid === null) throw new TypeError("thrift: map element without entries payload");
				return;
			}
			// A Map keeps entry order and typed keys (thrift-object
			// layer); a plain record keeps the legacy behavior.
			const mapEntries: [string | number | bigint | boolean, LooseType][] =
				mapVal[2] instanceof Map
					? [...(mapVal[2] as Map<string | number | bigint | boolean, LooseType>).entries()]
					: Object.entries(mapVal[2] as Record<string, LooseType>);
			fieldBegin(ThriftType.MAP);
			output.writeMapBegin(mapVal[0], mapVal[1], mapEntries.length);
			for (const [kiter, viter] of mapEntries) {
				writeValue(
					output,
					mapVal[0],
					null,
					typeof kiter === "string" ? coerceMapKey(mapVal[0], kiter) : kiter,
					depth + 1,
				);
				writeValue(output, mapVal[1], null, viter, depth + 1);
			}
			output.writeMapEnd();
			fieldEnd();
			break;
		}
		case ThriftType.LIST:
		case ThriftType.SET: {
			const listVal = val as [number, Array<LooseType>];
			if (!Array.isArray(listVal) || listVal[1] === undefined || listVal[1] === null) {
				if (fid === null) throw new TypeError("thrift: list element without items payload");
				return;
			}
			if (!Array.isArray(listVal[1])) {
				throw new TypeError(`ftype=${ftype}: value is not an array`);
			}
			fieldBegin(ftype);
			if (ftype === ThriftType.LIST) output.writeListBegin(listVal[0], listVal[1].length);
			else output.writeSetBegin(listVal[0], listVal[1].length);
			for (const item of listVal[1]) {
				writeValue(output, listVal[0], null, item, depth + 1);
			}
			if (ftype === ThriftType.LIST) output.writeListEnd();
			else output.writeSetEnd();
			fieldEnd();
			break;
		}
		default:
			// Unknown ttype with raw bytes (thrift-object layer keeps
			// e.g. UUID fields verbatim). Anything else is a bug in
			// the caller; do not silently drop the field.
			if (val instanceof Uint8Array) {
				fieldBegin(ftype);
				output.writeRawBytes(val);
				fieldEnd();
			} else {
				throw new TypeError(`ftype=${ftype}: unknown thrift type`);
			}
			break;
	}
}
