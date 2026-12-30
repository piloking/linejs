export { type NestedArray, type ProtocolKey, Protocols } from "./readwrite/declares.ts";
export {
	TBinaryProtocol,
	TCompactProtocol,
	ThriftType,
	type TField,
	type TMessage,
} from "./readwrite/protocol.ts";
export {
	createStruct,
	decodeMessage,
	decodeStruct,
	decodeTmcStruct,
	encodeMessage,
	encodeStruct,
	fromEnvelope,
	fromPlain,
	isEnumSchema,
	isStructSchema,
	reinterpretStruct,
	structClass,
	type DecodedMessage,
	type DecodeStructOptions,
	type ProtocolClass,
	type RawField,
	type StructInit,
	type StructOf,
	type ThriftEnvelope,
	type ThriftFieldInfo,
	ThriftList,
	ThriftMap,
	ThriftStruct,
	type ThriftListLike,
	type ThriftMapLike,
	type ThriftStructLike,
	type ThriftStructRegistry,
	thriftEnumName,
	thriftEnumValue,
} from "./object/mod.ts";
import {
	createStruct,
	decodeMessage,
	decodeStruct,
	decodeTmcStruct,
	encodeMessage,
	encodeStruct,
	fromEnvelope,
	fromPlain,
} from "./object/mod.ts";
import { writeThrift } from "./readwrite/write.ts";

/**
 * Thrift codec surface kept on the client (`client.thrift`).
 * v4: values are `ThriftStruct`; there is no plain-object read or
 * rename step (the generated struct.ts and the rename parser are
 * deleted). The low-level NestedArray writer remains for hand-built
 * payloads.
 */
export class Thrift {
	writeThrift(...params: Parameters<typeof writeThrift>): ReturnType<typeof writeThrift> {
		return writeThrift(...params);
	}

	createStruct(...params: Parameters<typeof createStruct>): ReturnType<typeof createStruct> {
		return createStruct(...params);
	}

	decodeMessage(...params: Parameters<typeof decodeMessage>): ReturnType<typeof decodeMessage> {
		return decodeMessage(...params);
	}

	decodeStruct(...params: Parameters<typeof decodeStruct>): ReturnType<typeof decodeStruct> {
		return decodeStruct(...params);
	}

	encodeStruct(...params: Parameters<typeof encodeStruct>): ReturnType<typeof encodeStruct> {
		return encodeStruct(...params);
	}

	encodeMessage(...params: Parameters<typeof encodeMessage>): ReturnType<typeof encodeMessage> {
		return encodeMessage(...params);
	}

	decodeTmcStruct(
		...params: Parameters<typeof decodeTmcStruct>
	): ReturnType<typeof decodeTmcStruct> {
		return decodeTmcStruct(...params);
	}

	fromPlain(...params: Parameters<typeof fromPlain>): ReturnType<typeof fromPlain> {
		return fromPlain(...params);
	}

	fromEnvelope(...params: Parameters<typeof fromEnvelope>): ReturnType<typeof fromEnvelope> {
		return fromEnvelope(...params);
	}
}
