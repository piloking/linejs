/**
 * In-house Apache Thrift TBinaryProtocol / TCompactProtocol implementation.
 *
 * Written against the Thrift wire-format specifications using only
 * `Uint8Array` / `DataView` / `TextEncoder`, so the thrift layer no
 * longer needs the `thrift` npm package (which pulls in Node.js
 * `Buffer`, `net`, `tls`, ...), `node-int64`, or `Buffer` itself.
 *
 * Byte-for-byte compatibility with the previous `thrift`-package based
 * implementation is pinned by golden vectors in `protocol.test.ts`
 * (captured from thrift@0.25.0 before this replacement).
 *
 * Only the subset linejs uses is implemented: message begin, struct /
 * field headers, bool, byte, i16, i32, i64 (bigint), double, string /
 * binary, map, set and list headers, and skip. Server/transport code
 * from the upstream package is intentionally not reproduced.
 */

/** Thrift type ids (TType). */
export const ThriftType = {
	STOP: 0,
	VOID: 1,
	BOOL: 2,
	BYTE: 3,
	DOUBLE: 4,
	I16: 6,
	I32: 8,
	I64: 10,
	STRING: 11,
	STRUCT: 12,
	MAP: 13,
	SET: 14,
	LIST: 15,
	UUID: 16,
} as const;

export interface TMessage {
	fname: string;
	mtype: number;
	rseqid: number;
}

export interface TField {
	fname: string;
	ftype: number;
	fid: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

/** Growable byte sink shared by both protocol writers. */
class ByteWriter {
	#chunks: Uint8Array[] = [];
	#length = 0;

	writeByte(byte: number): void {
		this.#chunks.push(Uint8Array.of(byte & 0xff));
		this.#length += 1;
	}

	writeBytes(bytes: Uint8Array): void {
		this.#chunks.push(bytes);
		this.#length += bytes.length;
	}

	toUint8Array(): Uint8Array {
		const out = new Uint8Array(this.#length);
		let offset = 0;
		for (const chunk of this.#chunks) {
			out.set(chunk, offset);
			offset += chunk.length;
		}
		return out;
	}
}

/** Cursor over an input buffer shared by both protocol readers. */
class ByteReader {
	readonly #data: Uint8Array;
	#pos = 0;

	constructor(data: Uint8Array) {
		this.#data = data;
	}

	get remaining(): number {
		return this.#data.length - this.#pos;
	}

	readByte(): number {
		if (this.#pos >= this.#data.length) {
			throw new RangeError("thrift: unexpected end of input");
		}
		return this.#data[this.#pos++];
	}

	readBytes(length: number): Uint8Array {
		if (length < 0 || this.#pos + length > this.#data.length) {
			throw new RangeError("thrift: unexpected end of input");
		}
		const out = this.#data.subarray(this.#pos, this.#pos + length);
		this.#pos += length;
		return out;
	}

	skipBytes(length: number): void {
		this.readBytes(length);
	}
}

export abstract class TProtocol {
	protected writer = new ByteWriter();
	protected reader: ByteReader | undefined;

	/** Construct a reader over `data`, or a writer when omitted. */
	constructor(data?: Uint8Array) {
		if (data) this.reader = new ByteReader(data);
	}

	/** Bytes written so far (writer mode). */
	flush(): Uint8Array {
		return this.writer.toUint8Array();
	}

	protected get input(): ByteReader {
		if (!this.reader) throw new Error("thrift: protocol is in write mode");
		return this.reader;
	}

	abstract readMessageBegin(): TMessage;
	abstract readStructBegin(): void;
	abstract readFieldBegin(): TField;
	abstract readMapBegin(): { ktype: number; vtype: number; size: number };
	abstract readListBegin(): { etype: number; size: number };
	abstract readSetBegin(): { etype: number; size: number };
	abstract readBool(): boolean;
	abstract readByte(): number;
	abstract readI16(): number;
	abstract readI32(): number;
	/** Signed 64-bit value as bigint (no node-int64). */
	abstract readI64(): bigint;
	abstract readDouble(): number;
	abstract readBinary(): Uint8Array;

	readString(): string {
		return textDecoder.decode(this.readBinary());
	}

	/** Raw bytes of a fixed-length value (e.g. UUID, unknown ttypes). */
	readRawBytes(length: number): Uint8Array {
		return Uint8Array.from(this.input.readBytes(length));
	}

	/** Emit raw bytes verbatim (counterpart of readRawBytes). */
	writeRawBytes(bytes: Uint8Array): void {
		this.writer.writeBytes(bytes);
	}

	// End markers carry no wire data in either protocol.
	readMessageEnd(): void {}
	readStructEnd(): void {}
	readFieldEnd(): void {}
	readMapEnd(): void {}
	readListEnd(): void {}
	readSetEnd(): void {}

	abstract writeStructBegin(name: string): void;
	abstract writeFieldBegin(name: string, ftype: number, fid: number): void;
	abstract writeFieldStop(): void;
	abstract writeMapBegin(ktype: number, vtype: number, size: number): void;
	abstract writeListBegin(etype: number, size: number): void;
	abstract writeSetBegin(etype: number, size: number): void;
	abstract writeBool(value: boolean): void;
	abstract writeByte(value: number): void;
	abstract writeI16(value: number): void;
	abstract writeI32(value: number): void;
	abstract writeI64(value: number | bigint): void;
	abstract writeDouble(value: number): void;
	abstract writeBinary(value: Uint8Array): void;

	writeString(value: string): void {
		this.writeBinary(textEncoder.encode(value));
	}

	writeStructEnd(): void {}
	writeFieldEnd(): void {}
	writeMapEnd(): void {}
	writeListEnd(): void {}
	writeSetEnd(): void {}

	/** Skip a value of the given type (TProtocolUtil.skip equivalent). */
	skip(ftype: number): void {
		switch (ftype) {
			case ThriftType.BOOL:
			case ThriftType.BYTE:
				this.readByte();
				break;
			case ThriftType.I16:
				this.readI16();
				break;
			case ThriftType.I32:
				this.readI32();
				break;
			case ThriftType.I64:
				this.readI64();
				break;
			case ThriftType.DOUBLE:
				this.readDouble();
				break;
			case ThriftType.STRING:
				this.readBinary();
				break;
			case ThriftType.UUID:
				this.input.skipBytes(16);
				break;
			case ThriftType.STRUCT: {
				this.readStructBegin();
				while (true) {
					const field = this.readFieldBegin();
					if (field.ftype === ThriftType.STOP) break;
					this.skip(field.ftype);
					this.readFieldEnd();
				}
				this.readStructEnd();
				break;
			}
			case ThriftType.MAP: {
				const { ktype, vtype, size } = this.readMapBegin();
				for (let i = 0; i < size; i++) {
					this.skip(ktype);
					this.skip(vtype);
				}
				this.readMapEnd();
				break;
			}
			case ThriftType.SET:
			case ThriftType.LIST: {
				const { etype, size } =
					ftype === ThriftType.SET ? this.readSetBegin() : this.readListBegin();
				for (let i = 0; i < size; i++) this.skip(etype);
				if (ftype === ThriftType.SET) this.readSetEnd();
				else this.readListEnd();
				break;
			}
			default:
				throw new Error(`thrift: cannot skip unknown type ${ftype}`);
		}
	}
}

const BINARY_VERSION_MASK = 0xffff0000;
const BINARY_VERSION_1 = 0x80010000;

/** Apache Thrift binary protocol (protocolType 3 in linejs). */
export class TBinaryProtocol extends TProtocol {
	readMessageBegin(): TMessage {
		const size = this.readI32();
		if (size < 0) {
			const version = (size & BINARY_VERSION_MASK) >>> 0;
			if (version !== BINARY_VERSION_1) {
				throw new Error(`thrift: bad binary protocol version ${version}`);
			}
			const fname = this.readString();
			const rseqid = this.readI32();
			return { fname, mtype: size & 0x000000ff, rseqid };
		}
		// Legacy unversioned header: size is the method-name length.
		const fname = textDecoder.decode(this.input.readBytes(size));
		const mtype = this.readByte();
		const rseqid = this.readI32();
		return { fname, mtype, rseqid };
	}

	readStructBegin(): void {}

	readFieldBegin(): TField {
		const ftype = this.readByte();
		if (ftype === ThriftType.STOP) return { fname: "", ftype, fid: 0 };
		const fid = this.readI16();
		return { fname: "", ftype, fid };
	}

	readMapBegin(): { ktype: number; vtype: number; size: number } {
		const ktype = this.readByte();
		const vtype = this.readByte();
		const size = this.readI32();
		return { ktype, vtype, size };
	}

	readListBegin(): { etype: number; size: number } {
		const etype = this.readByte();
		const size = this.readI32();
		return { etype, size };
	}

	readSetBegin(): { etype: number; size: number } {
		return this.readListBegin();
	}

	readBool(): boolean {
		return this.readByte() !== 0;
	}

	readByte(): number {
		const byte = this.input.readByte();
		return byte > 127 ? byte - 256 : byte;
	}

	readI16(): number {
		const bytes = this.input.readBytes(2);
		return new DataView(bytes.buffer, bytes.byteOffset, 2).getInt16(0);
	}

	readI32(): number {
		const bytes = this.input.readBytes(4);
		return new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0);
	}

	readI64(): bigint {
		const bytes = this.input.readBytes(8);
		return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigInt64(0);
	}

	readDouble(): number {
		const bytes = this.input.readBytes(8);
		return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0);
	}

	readBinary(): Uint8Array {
		const size = this.readI32();
		// Copy so callers cannot mutate the input buffer.
		return Uint8Array.from(this.input.readBytes(size));
	}

	writeStructBegin(_name: string): void {}

	writeFieldBegin(_name: string, ftype: number, fid: number): void {
		this.writer.writeByte(ftype);
		this.writeI16(fid);
	}

	writeFieldStop(): void {
		this.writer.writeByte(ThriftType.STOP);
	}

	writeMapBegin(ktype: number, vtype: number, size: number): void {
		this.writer.writeByte(ktype);
		this.writer.writeByte(vtype);
		this.writeI32(size);
	}

	writeListBegin(etype: number, size: number): void {
		this.writer.writeByte(etype);
		this.writeI32(size);
	}

	writeSetBegin(etype: number, size: number): void {
		this.writeListBegin(etype, size);
	}

	writeBool(value: boolean): void {
		this.writer.writeByte(value ? 1 : 0);
	}

	writeByte(value: number): void {
		this.writer.writeByte(value);
	}

	writeI16(value: number): void {
		const bytes = new Uint8Array(2);
		new DataView(bytes.buffer).setInt16(0, value);
		this.writer.writeBytes(bytes);
	}

	writeI32(value: number): void {
		const bytes = new Uint8Array(4);
		new DataView(bytes.buffer).setInt32(0, value);
		this.writer.writeBytes(bytes);
	}

	writeI64(value: number | bigint): void {
		const bytes = new Uint8Array(8);
		new DataView(bytes.buffer).setBigInt64(0, BigInt(value));
		this.writer.writeBytes(bytes);
	}

	writeDouble(value: number): void {
		const bytes = new Uint8Array(8);
		new DataView(bytes.buffer).setFloat64(0, value);
		this.writer.writeBytes(bytes);
	}

	writeBinary(value: Uint8Array): void {
		this.writeI32(value.length);
		this.writer.writeBytes(value);
	}
}

// Compact protocol type ids.
const CT = {
	STOP: 0,
	BOOLEAN_TRUE: 1,
	BOOLEAN_FALSE: 2,
	BYTE: 3,
	I16: 4,
	I32: 5,
	I64: 6,
	DOUBLE: 7,
	BINARY: 8,
	LIST: 9,
	SET: 10,
	MAP: 11,
	STRUCT: 12,
	// Compact type ids fit in a nibble; UUID is 13 in the Apache
	// compact protocol (16 would overflow into the delta nibble).
	UUID: 13,
} as const;

const TTYPE_TO_CTYPE: Record<number, number> = {
	[ThriftType.STOP]: CT.STOP,
	[ThriftType.BOOL]: CT.BOOLEAN_TRUE,
	[ThriftType.BYTE]: CT.BYTE,
	[ThriftType.I16]: CT.I16,
	[ThriftType.I32]: CT.I32,
	[ThriftType.I64]: CT.I64,
	[ThriftType.DOUBLE]: CT.DOUBLE,
	[ThriftType.STRING]: CT.BINARY,
	[ThriftType.LIST]: CT.LIST,
	[ThriftType.SET]: CT.SET,
	[ThriftType.MAP]: CT.MAP,
	[ThriftType.STRUCT]: CT.STRUCT,
	[ThriftType.UUID]: CT.UUID,
};

const CTYPE_TO_TTYPE: Record<number, number> = {
	[CT.STOP]: ThriftType.STOP,
	[CT.BOOLEAN_TRUE]: ThriftType.BOOL,
	[CT.BOOLEAN_FALSE]: ThriftType.BOOL,
	[CT.BYTE]: ThriftType.BYTE,
	[CT.I16]: ThriftType.I16,
	[CT.I32]: ThriftType.I32,
	[CT.I64]: ThriftType.I64,
	[CT.DOUBLE]: ThriftType.DOUBLE,
	[CT.BINARY]: ThriftType.STRING,
	[CT.LIST]: ThriftType.LIST,
	[CT.SET]: ThriftType.SET,
	[CT.MAP]: ThriftType.MAP,
	[CT.STRUCT]: ThriftType.STRUCT,
	[CT.UUID]: ThriftType.UUID,
};

const COMPACT_PROTOCOL_ID = 0x82;
const COMPACT_VERSION = 1;

/** Apache Thrift compact protocol (protocolType 4 in linejs). */
export class TCompactProtocol extends TProtocol {
	#lastFieldIdStack: number[] = [];
	#lastFieldId = 0;
	/** Bool field values are carried in the field header type nibble. */
	#pendingBoolValue: boolean | undefined;

	readMessageBegin(): TMessage {
		const protocolId = this.input.readByte();
		if (protocolId !== COMPACT_PROTOCOL_ID) {
			throw new Error(`thrift: bad compact protocol id ${protocolId}`);
		}
		const versionAndType = this.input.readByte();
		const version = versionAndType & 0x1f;
		if (version !== COMPACT_VERSION) {
			throw new Error(`thrift: bad compact protocol version ${version}`);
		}
		const mtype = (versionAndType >> 5) & 0x07;
		const rseqid = Number(this.#readVarint());
		const fname = this.readString();
		return { fname, mtype, rseqid };
	}

	readStructBegin(): void {
		this.#lastFieldIdStack.push(this.#lastFieldId);
		this.#lastFieldId = 0;
	}

	override readStructEnd(): void {
		this.#lastFieldId = this.#lastFieldIdStack.pop() ?? 0;
	}

	readFieldBegin(): TField {
		const byte = this.input.readByte();
		if (byte === CT.STOP) {
			return { fname: "", ftype: ThriftType.STOP, fid: 0 };
		}
		const delta = (byte & 0xf0) >> 4;
		const ctype = byte & 0x0f;
		let fid: number;
		if (delta === 0) {
			fid = this.readI16();
		} else {
			fid = this.#lastFieldId + delta;
		}
		this.#lastFieldId = fid;
		if (ctype === CT.BOOLEAN_TRUE || ctype === CT.BOOLEAN_FALSE) {
			this.#pendingBoolValue = ctype === CT.BOOLEAN_TRUE;
		}
		const ftype = CTYPE_TO_TTYPE[ctype];
		if (ftype === undefined) {
			throw new Error(`thrift: unknown compact type ${ctype}`);
		}
		return { fname: "", ftype, fid };
	}

	readMapBegin(): { ktype: number; vtype: number; size: number } {
		const size = Number(this.#readVarint());
		if (size === 0) return { ktype: 0, vtype: 0, size: 0 };
		const byte = this.input.readByte();
		const ktype = CTYPE_TO_TTYPE[(byte & 0xf0) >> 4];
		const vtype = CTYPE_TO_TTYPE[byte & 0x0f];
		return { ktype, vtype, size };
	}

	readListBegin(): { etype: number; size: number } {
		const byte = this.input.readByte();
		let size = (byte & 0xf0) >> 4;
		const etype = CTYPE_TO_TTYPE[byte & 0x0f];
		if (size === 15) size = Number(this.#readVarint());
		return { etype, size };
	}

	readSetBegin(): { etype: number; size: number } {
		return this.readListBegin();
	}

	readBool(): boolean {
		if (this.#pendingBoolValue !== undefined) {
			const value = this.#pendingBoolValue;
			this.#pendingBoolValue = undefined;
			return value;
		}
		return this.input.readByte() === CT.BOOLEAN_TRUE;
	}

	readByte(): number {
		const byte = this.input.readByte();
		return byte > 127 ? byte - 256 : byte;
	}

	readI16(): number {
		return Number(this.#zigzagToBigInt(this.#readVarint()));
	}

	readI32(): number {
		return Number(this.#zigzagToBigInt(this.#readVarint()));
	}

	readI64(): bigint {
		return this.#zigzagToBigInt(this.#readVarint());
	}

	readDouble(): number {
		// Compact protocol writes doubles little-endian.
		const bytes = this.input.readBytes(8);
		return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true);
	}

	readBinary(): Uint8Array {
		const size = Number(this.#readVarint());
		return Uint8Array.from(this.input.readBytes(size));
	}

	writeStructBegin(_name: string): void {
		this.#lastFieldIdStack.push(this.#lastFieldId);
		this.#lastFieldId = 0;
	}

	writeFieldBegin(_name: string, ftype: number, fid: number): void {
		this.#writeFieldBeginInternal(ftype, fid);
	}

	/**
	 * Bool fields encode the value in the header, so the generic writer
	 * in write.ts calls this instead of writeFieldBegin + writeBool.
	 */
	writeBoolField(fid: number, value: boolean): void {
		this.#writeFieldBeginInternal(ThriftType.BOOL, fid, value ? CT.BOOLEAN_TRUE : CT.BOOLEAN_FALSE);
	}

	#writeFieldBeginInternal(ftype: number, fid: number, ctypeOverride?: number): void {
		const ctype = ctypeOverride ?? TTYPE_TO_CTYPE[ftype];
		if (ctype === undefined) {
			throw new Error(`thrift: unknown type ${ftype}`);
		}
		const delta = fid - this.#lastFieldId;
		if (delta > 0 && delta <= 15) {
			this.writer.writeByte((delta << 4) | ctype);
		} else {
			this.writer.writeByte(ctype);
			this.writeI16(fid);
		}
		this.#lastFieldId = fid;
	}

	writeFieldStop(): void {
		this.writer.writeByte(CT.STOP);
		this.#lastFieldId = this.#lastFieldIdStack.pop() ?? 0;
	}

	writeMapBegin(ktype: number, vtype: number, size: number): void {
		if (size === 0) {
			this.writer.writeByte(0);
			return;
		}
		this.#writeVarint(BigInt(size));
		this.writer.writeByte((TTYPE_TO_CTYPE[ktype] << 4) | TTYPE_TO_CTYPE[vtype]);
	}

	writeListBegin(etype: number, size: number): void {
		this.#writeCollectionBegin(etype, size);
	}

	writeSetBegin(etype: number, size: number): void {
		this.#writeCollectionBegin(etype, size);
	}

	#writeCollectionBegin(etype: number, size: number): void {
		const ctype = TTYPE_TO_CTYPE[etype];
		if (size < 15) {
			this.writer.writeByte((size << 4) | ctype);
		} else {
			this.writer.writeByte(0xf0 | ctype);
			this.#writeVarint(BigInt(size));
		}
	}

	writeBool(value: boolean): void {
		this.writer.writeByte(value ? CT.BOOLEAN_TRUE : CT.BOOLEAN_FALSE);
	}

	writeByte(value: number): void {
		this.writer.writeByte(value);
	}

	writeI16(value: number): void {
		this.#writeVarint(this.#bigIntToZigzag(BigInt(value)));
	}

	writeI32(value: number): void {
		this.#writeVarint(this.#bigIntToZigzag(BigInt(value)));
	}

	writeI64(value: number | bigint): void {
		this.#writeVarint(this.#bigIntToZigzag(BigInt(value)));
	}

	writeDouble(value: number): void {
		const bytes = new Uint8Array(8);
		new DataView(bytes.buffer).setFloat64(0, value, true);
		this.writer.writeBytes(bytes);
	}

	writeBinary(value: Uint8Array): void {
		this.#writeVarint(BigInt(value.length));
		this.writer.writeBytes(value);
	}

	#readVarint(): bigint {
		let result = 0n;
		let shift = 0n;
		while (true) {
			const byte = this.input.readByte();
			result |= BigInt(byte & 0x7f) << shift;
			if ((byte & 0x80) === 0) return result;
			shift += 7n;
			if (shift > 70n) throw new Error("thrift: varint too long");
		}
	}

	#writeVarint(value: bigint): void {
		let rest = value;
		while (true) {
			if (rest < 0x80n) {
				this.writer.writeByte(Number(rest));
				return;
			}
			this.writer.writeByte(Number(rest & 0x7fn) | 0x80);
			rest >>= 7n;
		}
	}

	#bigIntToZigzag(value: bigint): bigint {
		return BigInt.asUintN(64, (value << 1n) ^ (value >> 63n));
	}

	#zigzagToBigInt(value: bigint): bigint {
		return (value >> 1n) ^ -(value & 1n);
	}
}
