import { concatBytes } from "../../core/bytes.ts";
import type { LooseType } from "../../types.ts";
import { genHeader, type NestedArray, type ProtocolKey, type Protocols } from "./declares.ts";
import { TBinaryProtocol, TCompactProtocol, type TProtocol, ThriftType } from "./protocol.ts";

type ProtocolClass = (typeof Protocols)[ProtocolKey];

export function writeThrift(value: NestedArray, name: string, Protocol: ProtocolClass): Uint8Array {
	const body = writeStruct(value, Protocol);
	const header = genHeader[Protocol == TBinaryProtocol ? 3 : 4](name);
	return concatBytes([header, body, Uint8Array.of(0)]);
}

export function writeStruct(value: NestedArray, Protocol: ProtocolClass): Uint8Array {
	const output = new Protocol();
	_writeStruct(output, value);
	return output.flush();
}

function _writeStruct(output: TProtocol, value: NestedArray = []): void {
	if (!value.length) {
		return;
	}
	output.writeStructBegin("");

	for (let i = 0, L = value.length; i < L; i++) {
		const e = value[i];
		if (e === null || e === undefined) {
			continue;
		}
		writeValue(output, e[0], e[1], e[2]);
	}

	output.writeFieldStop();
	output.writeStructEnd();
	return;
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

function writeValue(output: TProtocol, ftype: number, fid: number, val: WriteVal): void {
	if (val === undefined || val === null) {
		return;
	}
	switch (ftype) {
		case ThriftType.STRING:
			if (val instanceof Uint8Array) {
				output.writeFieldBegin("", ThriftType.STRING, fid);
				output.writeBinary(val);
				output.writeFieldEnd();
			} else {
				if (typeof val !== "string") {
					throw new TypeError(`ftype=${ftype}: value is not string`);
				}
				output.writeFieldBegin("", ThriftType.STRING, fid);
				output.writeString(val.toString());
				output.writeFieldEnd();
			}
			break;

		case ThriftType.BYTE:
			if (typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeFieldBegin("", ThriftType.BYTE, fid);
			output.writeByte(val);
			output.writeFieldEnd();
			break;

		case ThriftType.I16:
			if (typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeFieldBegin("", ThriftType.I16, fid);
			output.writeI16(val);
			output.writeFieldEnd();
			break;

		case ThriftType.DOUBLE:
			if (typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeFieldBegin("", ThriftType.DOUBLE, fid);
			output.writeDouble(val);
			output.writeFieldEnd();
			break;

		case ThriftType.I64:
			if (typeof val !== "bigint" && typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeFieldBegin("", ThriftType.I64, fid);
			output.writeI64(val);
			output.writeFieldEnd();
			break;

		case ThriftType.I32:
			if (typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeFieldBegin("", ThriftType.I32, fid);
			output.writeI32(val);
			output.writeFieldEnd();
			break;

		case ThriftType.BOOL: {
			if (typeof val !== "boolean" && typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not boolean`);
			}
			// Compact protocol carries the bool value in the field header.
			if (output instanceof TCompactProtocol) {
				output.writeBoolField(fid, Boolean(val));
			} else {
				output.writeFieldBegin("", ThriftType.BOOL, fid);
				output.writeBool(Boolean(val));
			}
			output.writeFieldEnd();
			break;
		}

		case ThriftType.STRUCT:
			if (!Array.isArray(val)) {
				throw new TypeError(`ftype=${ftype}: value is not struct`);
			}
			if (!val.length) {
				return;
			}
			output.writeFieldBegin("", ThriftType.STRUCT, fid);
			_writeStruct(output, val as NestedArray);
			output.writeFieldEnd();
			break;

		case ThriftType.MAP: {
			const mapVal = val as [number, number, object];
			if (!mapVal[2]) {
				return;
			}
			output.writeFieldBegin("", ThriftType.MAP, fid);
			// A Map keeps entry order and typed keys (thrift-object
			// layer); a plain record keeps the legacy behavior.
			const mapEntries: [string | number | bigint, LooseType][] =
				mapVal[2] instanceof Map
					? [...(mapVal[2] as Map<string | number | bigint, LooseType>).entries()]
					: Object.entries(mapVal[2] as Record<string, LooseType>);
			const keyType = mapVal[0];
			// JS object keys are always strings, but the wire format
			// needs the declared key type (often I32/I64).  Coerce
			// strings → numbers for the numeric key types so callers
			// can pass plain `Record<number, V>` ergonomically.
			const coerceKey = (k: string): string | number | bigint => {
				switch (keyType) {
					case ThriftType.I64:
						return BigInt(k);
					case ThriftType.I32:
					case ThriftType.DOUBLE:
					case ThriftType.BYTE:
					case ThriftType.I16:
						return Number(k);
					default:
						return k;
				}
			};
			output.writeMapBegin(keyType, mapVal[1], mapEntries.length);
			for (const [kiter, viter] of mapEntries) {
				writeValue_(output, keyType, typeof kiter === "string" ? coerceKey(kiter) : kiter);
				writeValue_(output, mapVal[1], viter);
			}
			output.writeMapEnd();
			output.writeFieldEnd();
			break;
		}
		case ThriftType.LIST: {
			const listVal = val as [number, Array<LooseType>];
			if (!listVal[1]) {
				return;
			}
			output.writeFieldBegin("", ThriftType.LIST, fid);
			const arr = listVal[1] as LooseType[];
			output.writeListBegin(listVal[0], arr.length);
			for (let i = 0, L = arr.length; i < L; i++) {
				writeValue_(output, listVal[0], arr[i]);
			}
			output.writeListEnd();
			output.writeFieldEnd();
			break;
		}
		case ThriftType.SET: {
			const setVal = val as [number, Array<LooseType>];
			if (!setVal[1]) {
				return;
			}
			output.writeFieldBegin("", ThriftType.SET, fid);
			const arr = setVal[1] as LooseType[];
			output.writeSetBegin(setVal[0], arr.length);
			for (let i = 0, L = arr.length; i < L; i++) {
				writeValue_(output, setVal[0], arr[i]);
			}
			output.writeSetEnd();
			output.writeFieldEnd();
			break;
		}
		default:
			// Unknown ttype with raw bytes (thrift-object layer keeps
			// e.g. UUID fields verbatim). Anything else is a bug in
			// the caller; do not silently drop the field.
			if (val instanceof Uint8Array) {
				output.writeFieldBegin("", ftype, fid);
				output.writeRawBytes(val);
				output.writeFieldEnd();
			} else {
				throw new TypeError(`ftype=${ftype}: unknown thrift type`);
			}
			break;
	}
}

function writeValue_(output: TProtocol, ftype: number, val: WriteVal): void {
	if (val === undefined || val === null) {
		return;
	}
	switch (ftype) {
		case ThriftType.STRING:
			if (val instanceof Uint8Array) {
				output.writeBinary(val);
			} else {
				if (typeof val !== "string") {
					throw new TypeError(`ftype=${ftype}: value is not string`);
				}
				output.writeString(val.toString());
			}
			break;

		case ThriftType.DOUBLE:
			if (typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeDouble(val);
			break;

		case ThriftType.I64:
			if (typeof val !== "bigint" && typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeI64(val);
			break;

		case ThriftType.I32:
			if (typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeI32(val);
			break;

		case ThriftType.BOOL:
			if (typeof val !== "boolean" && typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not boolean`);
			}
			output.writeBool(Boolean(val));
			break;

		case ThriftType.BYTE:
			if (typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeByte(val);
			break;

		case ThriftType.I16:
			if (typeof val !== "number") {
				throw new TypeError(`ftype=${ftype}: value is not number`);
			}
			output.writeI16(val);
			break;

		case ThriftType.STRUCT:
			if (!Array.isArray(val)) {
				throw new TypeError(`ftype=${ftype}: value is not struct`);
			}
			_writeStruct(output, val as NestedArray);
			break;

		case ThriftType.MAP: {
			const mapVal = val as [number, number, object];
			if (!mapVal[2]) {
				return;
			}
			const mapEntries: [string | number | bigint, LooseType][] =
				mapVal[2] instanceof Map
					? [...(mapVal[2] as Map<string | number | bigint, LooseType>).entries()]
					: Object.entries(mapVal[2] as Record<string, LooseType>);
			output.writeMapBegin(mapVal[0], mapVal[1], mapEntries.length);
			for (const [kiter, viter] of mapEntries) {
				// Same numeric-key coercion as the top-level MAP
				// case in writeValue: object keys are strings, the
				// wire needs the declared key type. Map keys are
				// already typed and keep their order.
				const key =
					typeof kiter !== "string"
						? kiter
						: mapVal[0] === ThriftType.I64
							? BigInt(kiter)
							: (
										[ThriftType.I32, ThriftType.DOUBLE, ThriftType.BYTE, ThriftType.I16] as number[]
								  ).includes(mapVal[0])
								? Number(kiter)
								: kiter;
				writeValue_(output, mapVal[0], key);
				writeValue_(output, mapVal[1], viter);
			}
			output.writeMapEnd();
			break;
		}

		case ThriftType.LIST:
		case ThriftType.SET: {
			const listVal = val as [number, Array<LooseType>];
			if (!listVal[1]) {
				return;
			}
			if (ftype === ThriftType.LIST) output.writeListBegin(listVal[0], listVal[1].length);
			else output.writeSetBegin(listVal[0], listVal[1].length);
			for (const item of listVal[1]) {
				writeValue_(output, listVal[0], item);
			}
			if (ftype === ThriftType.LIST) output.writeListEnd();
			else output.writeSetEnd();
			break;
		}

		default:
			if (val instanceof Uint8Array) {
				output.writeRawBytes(val);
			} else {
				throw new TypeError(`ftype=${ftype}: unknown thrift type`);
			}
			break;
	}
}
