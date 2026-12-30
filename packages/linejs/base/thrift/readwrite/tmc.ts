import { bytesToHex } from "../../core/bytes.ts";

/**
 * TMoreCompactProtocol decoder.
 *
 * Ported from CHRLINE Python implementation by YinMo
 * Author: YinMo (https://github.com/WEDeach)
 * Source: CHRLINE (https://github.com/DeachSword/CHRLINE))
 *
 * Wire format (no method name header):
 *
 *   [3 bytes: skipped, contents unknown]
 *   [varint headerLen][headerLen bytes: Huffman-coded field type sequence]
 *   [varint tableSize][tableSize × 17 bytes: string table entries]
 *   [struct body]
 *
 * The Huffman bitstream (MSB first) encodes the thrift type of every
 * struct field in the message, in the order fields are read
 * (preorder: a struct field's type, then its nested fields when the
 * value is read). Collection element / map key / map value types are
 * not in the sequence; they ride in the body as compact type nibbles,
 * like TCompact.
 *
 * A struct body is [varint fieldBitmap][field values in ascending fid
 * order], bit n of the bitmap meaning fid n is present. The top-level
 * message is a bare struct body (for sync, fid 0 = success). Values:
 *   bool   varint 0/1            byte   1 raw byte (signed)
 *   double float64 little-endian i16/i32/i64  zigzag varint
 *   string varint length + bytes
 *   struct bitmap + values       list/set  compact-style header byte
 *   map    varint size + [compact key/value nibbles] + entries
 * plus two string pseudo-types that only appear as field types:
 *   16: zigzag varint delta added to a running string id (starts at
 *       0); the value is the decimal string of the resulting id
 *   17: varint index into the string table; each entry is 1 prefix
 *       byte plus 16 bytes rendered as hex, i.e. a 33-char id like a
 *       mid
 * Both normalize to ttype 11 with a string value.
 *
 * The decoder is schema-less: it emits a raw field tree
 * ({@link TmcField}: fid, wire ttype, value) in wire order, so
 * unknown fids survive exactly like the compact/binary direct
 * decode. Schema-driven conversion to `ThriftStruct` lives in
 * `../object/mod.ts` (`decodeTmcStruct`). An unknown ttype throws:
 * its encoded length is unknowable, so it cannot be captured.
 * There is no TMC encoder; re-encoding goes through compact.
 *
 * Known limits (audit A-23): Huffman type-sequence leftovers cannot
 * be distinguished from final-byte padding (padding 0 bits decode
 * as i64 codes), so unconsumed types are not an error. String-table
 * prefix bytes are rendered latin1; real prefixes are ASCII id
 * letters, and a non-ASCII prefix would not survive UTF-8
 * re-encoding as a string field.
 */

/** One decoded field: fid, wire ttype (16/17 normalized to 11), value. */
export interface TmcField {
	fid: number;
	ttype: number;
	value: TmcValue;
}

export interface TmcList {
	etype: number;
	items: TmcValue[];
}

export interface TmcMap {
	ktype: number;
	vtype: number;
	entries: [TmcValue, TmcValue][];
}

/**
 * Raw decoded value. ttype 11 from the wire is `Uint8Array` (the
 * string/binary distinction is schema knowledge); ttype 16/17
 * pseudo-types decode to `string`. Struct values are `TmcField[]`
 * in wire (ascending fid) order. i64 is always `bigint`.
 */
export type TmcValue =
	| boolean
	| number
	| bigint
	| string
	| Uint8Array
	| TmcField[]
	| TmcList
	| TmcMap;

const MAX_DEPTH = 256;

// Huffman codes for field types, as bit strings (format constants;
// the same table CHRLINE uses). Prefix-free; 16/17 are the string
// pseudo-types described above.
const HUFFMAN_CODES = new Map<string, number>([
	["1011", 2], // bool
	["10101001", 3], // byte
	["10101000", 4], // double
	["1010111", 6], // i16
	["01", 8], // i32
	["00", 10], // i64
	["10100", 11], // string
	["1101", 12], // struct
	["1010110", 13], // map
	["1010101", 14], // set
	["1100", 15], // list
	["111", 16], // string id delta
	["100", 17], // string table reference
]);
const MAX_CODE_BITS = 8;

// Compact type nibble -> thrift type (bool nibbles 1 and 2 both mean
// 2), for collection element and map key/value types in the body.
// Nibbles 0 and 13-15 have no TMC meaning and are rejected.
const TTYPE_OF_COMPACT: Record<number, number> = {
	1: 2,
	2: 2,
	3: 3,
	4: 6,
	5: 8,
	6: 10,
	7: 4,
	8: 11,
	9: 15,
	10: 14,
	11: 13,
	12: 12,
};

export class TMoreCompactProtocol {
	#fields: TmcField[] = [];

	/** Top-level struct fields in wire order (a copy; audit A-35). */
	get fields(): TmcField[] {
		return [...this.#fields];
	}

	#data: Uint8Array = new Uint8Array(0);
	#pos = 0;
	#types: number[] = [];
	#typeIndex = 0;
	#stringTable: string[] = [];
	#lastStringId = 0n;

	constructor(inputData?: Uint8Array) {
		if (inputData) {
			this.#fields = this.#parse(inputData);
		}
	}

	/** Decode a TMC message into its top-level raw field tree. */
	static decode(data: Uint8Array): TmcField[] {
		return new TMoreCompactProtocol(data).fields;
	}

	get #remaining(): number {
		return this.#data.length - this.#pos;
	}

	#byte(): number {
		if (this.#pos >= this.#data.length) {
			throw new Error("tmc: unexpected end of buffer");
		}
		return this.#data[this.#pos++];
	}

	#bytes(length: number): Uint8Array {
		if (!Number.isInteger(length) || length < 0 || length > this.#remaining) {
			throw new Error("tmc: unexpected end of buffer");
		}
		const out = this.#data.subarray(this.#pos, this.#pos + length);
		this.#pos += length;
		return out;
	}

	// Unsigned varint. maxBytes bounds the value: 10 bytes for 64-bit
	// quantities, more for field bitmaps (bit n = fid n, so wide fids
	// need a wide bitmap).
	#varint(maxBytes = 10): bigint {
		let result = 0n;
		let shift = 0n;
		for (let i = 0; ; i++) {
			if (i >= maxBytes) throw new Error("tmc: varint too long");
			const byte = this.#byte();
			if (maxBytes === 10 && i === 9 && byte > 1) {
				throw new Error("tmc: varint too long");
			}
			result |= BigInt(byte & 0x7f) << shift;
			if ((byte & 0x80) === 0) return result;
			shift += 7n;
		}
	}

	#zigzag(): bigint {
		const value = this.#varint();
		return (value >> 1n) ^ -(value & 1n);
	}

	#parse(data: Uint8Array): TmcField[] {
		this.#data = data;
		if (data.length < 4) {
			throw new Error(`tmc: invalid data: ${bytesToHex(data)}`);
		}
		// 3 skipped bytes, then the Huffman header.
		this.#pos = 3;
		const headerLength = this.#varint();
		if (headerLength > BigInt(this.#remaining)) {
			throw new Error("tmc: header length out of range");
		}
		this.#types = decodeTypeSequence(this.#bytes(Number(headerLength)));
		// String table: 1 prefix byte + 16 bytes as hex per entry.
		const tableSize = this.#varint();
		if (tableSize > BigInt(this.#remaining) / 17n) {
			throw new Error("tmc: string table size out of range");
		}
		for (let i = 0n; i < tableSize; i++) {
			const entry = this.#bytes(17);
			this.#stringTable.push(String.fromCharCode(entry[0]) + bytesToHex(entry.subarray(1)));
		}
		const fields = this.#readStruct(0);
		if (this.#remaining !== 0) {
			throw new Error("tmc: trailing bytes after message body");
		}
		return fields;
	}

	#nextType(): number {
		if (this.#typeIndex >= this.#types.length) {
			throw new Error("tmc: field type sequence exhausted");
		}
		return this.#types[this.#typeIndex++];
	}

	#readStruct(depth: number): TmcField[] {
		if (depth > MAX_DEPTH) throw new Error("tmc: nesting too deep");
		// Bitmap varint can be wide (fid n = bit n); bound it by the
		// remaining buffer so a corrupt bitmap cannot loop forever.
		const bitmap = this.#varint(this.#remaining + 10);
		const fields: TmcField[] = [];
		let rest = bitmap;
		let fid = 0;
		while (rest !== 0n) {
			// fid is an i16 on every other wire; a bitmap bit beyond
			// that would truncate on re-encode (audit A-23).
			if (fid > 32767) throw new Error(`tmc: fid out of range: ${fid}`);
			if ((rest & 1n) !== 0n) {
				const { ttype, value } = this.#readValue(this.#nextType(), depth);
				fields.push({ fid, ttype, value });
			}
			rest >>= 1n;
			fid++;
		}
		return fields;
	}

	// Read a value whose thrift type is already known. Field types
	// come from the Huffman sequence (and may be 16/17); collection
	// element and map key/value types come from compact nibbles
	// (never 16/17). Pseudo-types 16/17 normalize to ttype 11.
	#readValue(type: number, depth: number): { ttype: number; value: TmcValue } {
		if (depth > MAX_DEPTH) throw new Error("tmc: nesting too deep");
		switch (type) {
			case 2: {
				const value = this.#varint();
				if (value !== 0n && value !== 1n) {
					throw new Error("tmc: invalid bool varint");
				}
				return { ttype: type, value: value === 1n };
			}
			case 3: {
				const byte = this.#byte();
				return { ttype: type, value: byte > 127 ? byte - 256 : byte };
			}
			case 4: {
				const raw = this.#bytes(8);
				const value = new DataView(raw.buffer, raw.byteOffset, 8).getFloat64(0, true);
				return { ttype: type, value };
			}
			case 6:
				return {
					ttype: type,
					value: rangedNumber(this.#zigzag(), -32768, 32767, "i16"),
				};
			case 8:
				return {
					ttype: type,
					value: rangedNumber(this.#zigzag(), -2147483648, 2147483647, "i32"),
				};
			case 10:
				return { ttype: type, value: this.#zigzag() };
			case 11: {
				const length = this.#varint();
				if (length > BigInt(this.#remaining)) {
					throw new Error("tmc: string length out of range");
				}
				// Copy: the raw bytes outlive the input buffer view.
				return { ttype: type, value: Uint8Array.from(this.#bytes(Number(length))) };
			}
			case 12:
				return { ttype: type, value: this.#readStruct(depth + 1) };
			case 14:
			case 15: {
				const header = this.#byte();
				const etype = TTYPE_OF_COMPACT[header & 0x0f];
				if (etype === undefined) {
					throw new Error(`tmc: cannot capture unknown ttype nibble ${header & 0x0f}`);
				}
				let size = BigInt(header >> 4);
				if (size === 15n) size = this.#varint();
				// Every element occupies at least one byte on the wire.
				if (size > BigInt(this.#remaining)) {
					throw new Error("tmc: list size out of range");
				}
				const items: TmcValue[] = [];
				for (let i = 0n; i < size; i++) {
					items.push(this.#readValue(etype, depth + 1).value);
				}
				return { ttype: type, value: { etype, items } };
			}
			case 13: {
				const size = this.#varint();
				if (size === 0n) {
					// No type byte on the wire for an empty map; the
					// schema conversion fills ktype/vtype from the spec.
					return { ttype: type, value: { ktype: 0, vtype: 0, entries: [] } };
				}
				if (size > BigInt(this.#remaining) / 2n) {
					throw new Error("tmc: map size out of range");
				}
				const typesByte = this.#byte();
				const ktype = TTYPE_OF_COMPACT[typesByte >> 4];
				const vtype = TTYPE_OF_COMPACT[typesByte & 0x0f];
				if (ktype === undefined || vtype === undefined) {
					throw new Error(`tmc: cannot capture unknown ttype nibble in map types ${typesByte}`);
				}
				const entries: [TmcValue, TmcValue][] = [];
				for (let i = 0n; i < size; i++) {
					const key = this.#readValue(ktype, depth + 1).value;
					const entryValue = this.#readValue(vtype, depth + 1).value;
					entries.push([key, entryValue]);
				}
				return { ttype: type, value: { ktype, vtype, entries } };
			}
			case 16: {
				this.#lastStringId += this.#zigzag();
				if (this.#lastStringId < 0n) {
					throw new Error("tmc: negative string id");
				}
				return { ttype: 11, value: String(this.#lastStringId) };
			}
			case 17: {
				const index = this.#varint();
				if (index >= BigInt(this.#stringTable.length)) {
					throw new Error(`tmc: string table index out of range: ${index}`);
				}
				return { ttype: 11, value: this.#stringTable[Number(index)] };
			}
			default:
				// A ttype whose encoded length is unknowable cannot be
				// captured; throw rather than silently dropping it.
				throw new Error(`tmc: cannot capture unknown ttype ${type}`);
		}
	}
}

function rangedNumber(value: bigint, min: number, max: number, what: string): number {
	if (value < BigInt(min) || value > BigInt(max)) {
		throw new Error(`tmc: ${what} out of range`);
	}
	return Number(value);
}

// Decode the Huffman header into the field type sequence. Trailing
// bits that form only a partial code are final-byte padding and are
// dropped; complete codes decoded from padding bits stay in the
// sequence as unconsumed leftovers.
function decodeTypeSequence(headerBytes: Uint8Array): number[] {
	const types: number[] = [];
	let bits = "";
	for (const byte of headerBytes) {
		for (let mask = 0x80; mask !== 0; mask >>= 1) {
			bits += byte & mask ? "1" : "0";
			const type = HUFFMAN_CODES.get(bits);
			if (type !== undefined) {
				types.push(type);
				bits = "";
			} else if (bits.length >= MAX_CODE_BITS) {
				throw new Error("tmc: invalid Huffman code");
			}
		}
	}
	return types;
}
