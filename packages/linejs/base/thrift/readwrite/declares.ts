import { concatBytes, utf8Encode } from "../../core/bytes.ts";
import type { LooseType } from "../../types.ts";
import { TBinaryProtocol, TCompactProtocol, type TMessage } from "./protocol.ts";

export const genHeader = {
	3: (name: string): Uint8Array => {
		const nameBuf = utf8Encode(String(name));
		if (nameBuf.length > 0xff) {
			throw new RangeError("genHeader v3: name too long");
		}
		const prefix = Uint8Array.from([0x80, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, nameBuf.length]);
		const suffix = Uint8Array.from([0x00, 0x00, 0x00, 0x00]);
		return concatBytes([prefix, nameBuf, suffix]);
	},
	4: (name: string): Uint8Array => {
		const nameBuf = utf8Encode(String(name));
		if (nameBuf.length > 0xff) {
			throw new RangeError("genHeader v4: name too long (max 255 bytes)");
		}
		const header = Uint8Array.from([0x82, 0x21, 0x00, nameBuf.length]);
		return concatBytes([header, nameBuf]);
	},
};

export const Protocols = {
	4: TCompactProtocol,
	//4: TMoreCompactProtocol,
	3: TBinaryProtocol,
};

export type ProtocolKey = keyof typeof Protocols;

/**
 * @description NestedArray is an array that represents each value of thrift that is compatible with CHRLINE.
 * ```
 * [thrift_type, field_id, value]
 * ```
 *
 * Binary (type 11) values are `Uint8Array`; Node.js `Buffer` values are
 * still accepted because `Buffer` is a `Uint8Array` subclass.
 */
export type NestedArray = Array<
	| null
	| undefined
	| [2, number, 0 | 1 | boolean | undefined]
	| [3, number, number?]
	| [4, number, number?]
	| [6, number, number?]
	| [8, number, number?]
	| [10, number, number | bigint | undefined]
	| [11, number, string | Uint8Array | undefined]
	| [12, number, NestedArray?]
	| [
			13,
			number,
			[
				number,
				number,
				Record<string | number, NestedArray> | Record<string | number, unknown> | undefined,
			]?,
	  ]
	| [14, number, [number, NestedArray[] | unknown[] | undefined]?]
	| [15, number, [number, NestedArray[] | unknown[] | undefined]?]
>;
export interface ParsedThrift {
	data: LooseType;
	_info: TMessage;
}
