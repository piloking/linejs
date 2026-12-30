// Shared protobuf varint codec for cassini.ts and schema.ts.

/**
 * Encode a protobuf varint. Negative values are encoded as the 10-byte
 * two's-complement form protobuf uses for int32/int64/enum fields.
 */
export function encodeVarint(n: number | bigint): Uint8Array {
	if (typeof n === "number" && !Number.isInteger(n)) {
		throw new Error(`encodeVarint: not an integer: ${n}`);
	}
	let v = typeof n === "bigint" ? n : BigInt(n);
	if (v < 0n) v += 1n << 64n;
	if (v >= 1n << 64n) throw new Error("encodeVarint: exceeds 64 bits");
	const out: number[] = [];
	while (v > 0x7fn) {
		out.push(Number((v & 0x7fn) | 0x80n));
		v >>= 7n;
	}
	out.push(Number(v));
	return new Uint8Array(out);
}

/** Decode a protobuf varint. Returns [value, byte length]. Throws on
 *  truncation or values exceeding 64 bits. */
export function decodeVarint(buf: Uint8Array, off: number): [bigint, number] {
	if (!Number.isInteger(off) || off < 0 || off >= buf.length) {
		throw new Error("decodeVarint: offset out of range");
	}
	let v = 0n;
	let shift = 0n;
	let i = off;
	while (i < buf.length) {
		const b = BigInt(buf[i]);
		if (shift === 63n && (b & 0x7en) !== 0n) {
			throw new Error("decodeVarint: exceeds 64 bits");
		}
		v |= (b & 0x7fn) << shift;
		shift += 7n;
		i++;
		if ((b & 0x80n) === 0n) return [v, i - off];
		if (i - off >= 10) throw new Error("decodeVarint: exceeds 64 bits");
	}
	throw new Error("decodeVarint: truncated varint");
}
