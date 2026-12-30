/**
 * Browser-standard byte helpers.
 *
 * These replace the small subset of Node.js `Buffer` behaviour linejs
 * relies on (UTF-8 / hex / base64 conversion, concatenation and
 * constant-time comparison) using only `Uint8Array`, `TextEncoder` /
 * `TextDecoder`, `atob` / `btoa` and `crypto.getRandomValues`, all of
 * which are available in browsers, Node.js, Deno and Bun.
 *
 * Part of the browser-standard research branch; see
 * `docs/browser-standard.md` at the repository root.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

/** Encode a string as UTF-8 bytes (`Buffer.from(str, "utf8")`). */
export function utf8Encode(str: string): Uint8Array {
	return textEncoder.encode(str);
}

/** Decode UTF-8 bytes to a string (`buf.toString("utf8")`). */
export function utf8Decode(bytes: Uint8Array): string {
	return textDecoder.decode(bytes);
}

/** True when the bytes are not valid UTF-8 (i.e. really binary data). */
export function isBinary(bytes: Uint8Array): boolean {
	try {
		new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		return false;
	} catch {
		return true;
	}
}

/** Concatenate byte arrays (`Buffer.concat`). */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const part of parts) total += part.length;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

const HEX = "0123456789abcdef";

/** Lowercase hex encoding (`buf.toString("hex")`). */
export function bytesToHex(bytes: Uint8Array): string {
	let out = "";
	for (const byte of bytes) {
		out += HEX[byte >> 4] + HEX[byte & 0x0f];
	}
	return out;
}

/** Decode a hex string (`Buffer.from(str, "hex")`). Odd length is padded. */
export function hexToBytes(hex: string): Uint8Array {
	if (!/^[0-9a-fA-F]*$/.test(hex)) throw new TypeError("invalid hex string");
	const clean = hex.length % 2 === 1 ? "0" + hex : hex;
	const out = new Uint8Array(clean.length / 2);
	for (let i = 0; i < out.length; i++) {
		out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

/** Standard base64 encoding (`buf.toString("base64")`). */
export function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

/** Decode standard or URL-safe base64 (`Buffer.from(str, "base64")`). */
export function base64ToBytes(base64: string): Uint8Array {
	const compact = base64.replace(/\s+/g, "");
	if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(compact) || compact.length % 4 === 1) {
		throw new TypeError("invalid base64 string");
	}
	const normalized = compact.replace(/-/g, "+").replace(/_/g, "/");
	const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
	const binary = atob(padded);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

/** URL-safe base64 without padding (`buf.toString("base64url")`). */
export function bytesToBase64Url(bytes: Uint8Array): string {
	return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Constant-time equality (`crypto.timingSafeEqual`).
 * Returns false immediately on length mismatch, like the Node.js version
 * throws; callers that need the throw can check lengths themselves.
 */
export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) {
		diff |= a[i] ^ b[i];
	}
	return diff === 0;
}

/** Cryptographically secure random bytes (`crypto.randomBytes`). */
export function randomBytes(length: number): Uint8Array {
	const out = new Uint8Array(length);
	// getRandomValues rejects views larger than 65536 bytes.
	for (let offset = 0; offset < length; offset += 65536) {
		crypto.getRandomValues(out.subarray(offset, offset + 65536));
	}
	return out;
}

/** Interpret big-endian bytes as an unsigned bigint. */
export function bytesToBigInt(bytes: Uint8Array): bigint {
	let value = 0n;
	for (const byte of bytes) {
		value = (value << 8n) | BigInt(byte);
	}
	return value;
}

/** Encode a non-negative bigint as big-endian bytes of the given length. */
export function bigIntToBytes(value: bigint, length: number): Uint8Array {
	if (!Number.isInteger(length) || length < 0) {
		throw new RangeError("byte length must be a non-negative integer");
	}
	if (value < 0n) throw new RangeError("cannot encode a negative bigint as unsigned bytes");
	if (value >= 1n << BigInt(length * 8)) {
		throw new RangeError("bigint does not fit in the requested byte length");
	}
	const out = new Uint8Array(length);
	let rest = value;
	for (let i = length - 1; i >= 0; i--) {
		out[i] = Number(rest & 0xffn);
		rest >>= 8n;
	}
	return out;
}
