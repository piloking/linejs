// oxlint-disable no-explicit-any
import { isBinary, utf8Decode } from "../../core/bytes.ts";
import type { ParsedThrift } from "./declares.ts";
import { TBinaryProtocol, TCompactProtocol, type TProtocol, ThriftType } from "./protocol.ts";

export type ProtocolClass = typeof TCompactProtocol | typeof TBinaryProtocol;

function readStruct(input: TProtocol): any {
	const returnData: Record<PropertyKey, any> = {};
	input.readStructBegin();
	while (true) {
		const { ftype, fid } = input.readFieldBegin();
		if (ftype == ThriftType.STOP) {
			break;
		}
		returnData[fid] = readValue(input, ftype);
		input.readFieldEnd();
	}
	input.readStructEnd();
	return returnData;
}

function i64ToNumberOrBigInt(value: bigint): number | bigint {
	if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
		return Number(value);
	}
	return value;
}

function readValue(input: TProtocol, ftype: number): any {
	if (ftype == ThriftType.STRUCT) {
		return readStruct(input);
	} else if (ftype == ThriftType.I32) {
		return input.readI32();
	} else if (ftype == ThriftType.I64) {
		return i64ToNumberOrBigInt(input.readI64());
	} else if (ftype == ThriftType.STRING) {
		const bin = input.readBinary();
		if (isBinary(bin)) {
			return bin;
		} else {
			return utf8Decode(bin);
		}
	} else if (ftype == ThriftType.LIST) {
		const returnData: any[] = [];
		const { size, etype } = input.readListBegin();
		for (let _i = 0; _i < size; ++_i) {
			returnData.push(readValue(input, etype));
		}
		input.readListEnd();
		return returnData;
	} else if (ftype == ThriftType.MAP) {
		const returnData: Record<PropertyKey, any> = {};
		const { size, ktype, vtype } = input.readMapBegin();
		for (let _i = 0; _i < size; ++_i) {
			const key = readValue(input, ktype);
			const val = readValue(input, vtype);
			returnData[key] = val;
		}
		input.readMapEnd();
		return returnData;
	} else if (ftype == ThriftType.SET) {
		const returnData: any[] = [];
		const { size, etype } = input.readSetBegin();
		for (let _i = 0; _i < size; ++_i) {
			returnData.push(readValue(input, etype));
		}
		input.readSetEnd();
		return returnData;
	} else if (ftype == ThriftType.BOOL) {
		return input.readBool();
	} else if (ftype == ThriftType.BYTE) {
		return input.readByte();
	} else if (ftype == ThriftType.I16) {
		return input.readI16();
	} else if (ftype == ThriftType.DOUBLE) {
		return input.readDouble();
	} else {
		input.skip(ftype);
		return;
	}
}

function _readThrift(data: Uint8Array, Protocol: ProtocolClass = TCompactProtocol): ParsedThrift {
	const proto = new Protocol(data);
	const msg_info = proto.readMessageBegin();
	const tdata = readStruct(proto);
	proto.readMessageEnd();
	return { data: tdata, _info: msg_info };
}

export function readThrift(
	data: Uint8Array,
	Protocol: ProtocolClass = TCompactProtocol,
): ParsedThrift {
	return _readThrift(data, Protocol);
}

export function readThriftStruct(
	data: Uint8Array,
	Protocol: ProtocolClass = TCompactProtocol,
): any {
	const proto = new Protocol(data);
	return readStruct(proto);
}
