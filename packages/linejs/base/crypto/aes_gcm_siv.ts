/**
 * Pure-TypeScript AES-GCM-SIV (RFC 8452) on top of the in-house AES.
 *
 * WebCrypto has no AES-GCM-SIV at all, so it stays in-house behind an
 * async interface matching the WebCrypto-backed modes.  In linejs it
 * is used only by
 * `E2EE.decryptAESGCMSIV` / `decryptEncryptedQrIdentifier`, the
 * secure-login / QR-identity flow, where the wire format is fixed by
 * the LINE servers — there is no other algorithm to substitute, so a
 * browser-standard-only build must implement it (previously
 * `@noble/ciphers`).  Only the RFC 8452 key sizes (128 / 256) and
 * 12-byte nonces are supported, matching the previous dependency's
 * use here.
 *
 * POLYVAL is evaluated with textbook GF(2^128) arithmetic over
 * BigInt; it is not constant-time.  Inputs here are small
 * (QR identifiers).
 */

import { Aes } from "./aes.ts";
import { timingSafeEqualBytes } from "../core/bytes.ts";

// POLYVAL field polynomial x^128 + x^127 + x^126 + x^121 + 1, and the
// inverse of x^128 in that field, used by the POLYVAL dot product
// dot(a, b) = a * b * x^-128 (RFC 8452 §3).
const FIELD_POLYNOMIAL = (1n << 128n) | (1n << 127n) | (1n << 126n) | (1n << 121n) | 1n;
const INV_X128 = 0x92040000000000000000000000000001n;

function degree(value: bigint): number {
	return value === 0n ? -1 : value.toString(2).length - 1;
}

function fieldReduce(value: bigint): bigint {
	let result = value;
	while (degree(result) >= 128) {
		result ^= FIELD_POLYNOMIAL << BigInt(degree(result) - 128);
	}
	return result;
}

function fieldMul(a: bigint, b: bigint): bigint {
	let result = 0n;
	let x = a;
	let y = b;
	while (y > 0n) {
		if (y & 1n) result ^= x;
		x <<= 1n;
		y >>= 1n;
	}
	return fieldReduce(result);
}

// POLYVAL blocks are little-endian: byte i, bit j is the coefficient
// of x^(8i + j).
function blockToField(block: Uint8Array): bigint {
	let value = 0n;
	for (let i = block.length - 1; i >= 0; i--) {
		value = (value << 8n) | BigInt(block[i]);
	}
	return value;
}

function fieldToBlock(value: bigint): Uint8Array {
	const out = new Uint8Array(16);
	let rest = value;
	for (let i = 0; i < 16; i++) {
		out[i] = Number(rest & 0xffn);
		rest >>= 8n;
	}
	return out;
}

function polyval(authKey: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array {
	const h = blockToField(authKey);
	let s = 0n;
	const absorb = (data: Uint8Array) => {
		for (let offset = 0; offset < data.length; offset += 16) {
			const block = new Uint8Array(16);
			block.set(data.subarray(offset, offset + 16));
			s = fieldMul(fieldMul(s ^ blockToField(block), h), INV_X128);
		}
	};
	absorb(aad);
	absorb(plaintext);
	const lengths = new Uint8Array(16);
	const view = new DataView(lengths.buffer);
	view.setBigUint64(0, BigInt(aad.length) * 8n, true);
	view.setBigUint64(8, BigInt(plaintext.length) * 8n, true);
	s = fieldMul(fieldMul(s ^ blockToField(lengths), h), INV_X128);
	return fieldToBlock(s);
}

function deriveKeys(
	key: Uint8Array,
	nonce: Uint8Array,
): { authKey: Uint8Array; encKey: Uint8Array } {
	if (key.length !== 16 && key.length !== 32) {
		throw new RangeError(`AES-GCM-SIV key must be 16 or 32 bytes, got ${key.length}`);
	}
	if (nonce.length !== 12) {
		throw new RangeError(`AES-GCM-SIV nonce must be 12 bytes, got ${nonce.length}`);
	}
	const aes = new Aes(key);
	const derive = (counter: number): Uint8Array => {
		const block = new Uint8Array(16);
		new DataView(block.buffer).setUint32(0, counter, true);
		block.set(nonce, 4);
		return aes.encryptBlock(block).subarray(0, 8);
	};
	const authKey = new Uint8Array(16);
	authKey.set(derive(0), 0);
	authKey.set(derive(1), 8);
	const encKeyLength = key.length;
	const encKey = new Uint8Array(encKeyLength);
	for (let i = 0; i < encKeyLength / 8; i++) {
		encKey.set(derive(2 + i), i * 8);
	}
	return { authKey, encKey };
}

function computeTag(
	authKey: Uint8Array,
	encAes: Aes,
	nonce: Uint8Array,
	aad: Uint8Array,
	plaintext: Uint8Array,
): Uint8Array {
	const s = polyval(authKey, aad, plaintext);
	for (let i = 0; i < 12; i++) s[i] ^= nonce[i];
	s[15] &= 0x7f;
	return encAes.encryptBlock(s);
}

function ctrCrypt(encAes: Aes, tag: Uint8Array, data: Uint8Array): Uint8Array {
	const counter = Uint8Array.from(tag);
	counter[15] |= 0x80;
	const out = new Uint8Array(data.length);
	const view = new DataView(counter.buffer);
	for (let offset = 0; offset < data.length; offset += 16) {
		const keystream = encAes.encryptBlock(counter);
		const length = Math.min(16, data.length - offset);
		for (let i = 0; i < length; i++) {
			out[offset + i] = data[offset + i] ^ keystream[i];
		}
		// The counter is the first 32 bits, little-endian (RFC 8452 §4).
		view.setUint32(0, (view.getUint32(0, true) + 1) >>> 0, true);
	}
	return out;
}

/**
 * AES-GCM-SIV encrypt. Returns ciphertext concatenated with the
 * 16-byte tag.
 */
function aesGcmSivEncryptSync(
	key: Uint8Array,
	nonce: Uint8Array,
	plaintext: Uint8Array,
	aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
	const { authKey, encKey } = deriveKeys(key, nonce);
	const encAes = new Aes(encKey);
	const tag = computeTag(authKey, encAes, nonce, aad, plaintext);
	const ciphertext = ctrCrypt(encAes, tag, plaintext);
	const out = new Uint8Array(ciphertext.length + 16);
	out.set(ciphertext);
	out.set(tag, ciphertext.length);
	return out;
}

/**
 * AES-GCM-SIV decrypt of ciphertext concatenated with the 16-byte
 * tag. Throws when the tag does not verify.
 */
function aesGcmSivDecryptSync(
	key: Uint8Array,
	nonce: Uint8Array,
	data: Uint8Array,
	aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
	if (data.length < 16) {
		throw new Error("AES-GCM-SIV authentication failed");
	}
	const ciphertext = data.subarray(0, data.length - 16);
	const tag = data.subarray(data.length - 16);
	const { authKey, encKey } = deriveKeys(key, nonce);
	const encAes = new Aes(encKey);
	const plaintext = ctrCrypt(encAes, tag, ciphertext);
	const expected = computeTag(authKey, encAes, nonce, aad, plaintext);
	if (!timingSafeEqualBytes(expected, tag)) {
		throw new Error("AES-GCM-SIV authentication failed");
	}
	return plaintext;
}

/**
 * AES-GCM-SIV encrypt. Returns ciphertext concatenated with the
 * 16-byte tag.
 */
export async function aesGcmSivEncrypt(
	key: Uint8Array,
	nonce: Uint8Array,
	plaintext: Uint8Array,
	aad: Uint8Array = new Uint8Array(0),
): Promise<Uint8Array> {
	return aesGcmSivEncryptSync(key, nonce, plaintext, aad);
}

/**
 * AES-GCM-SIV decrypt of ciphertext concatenated with the 16-byte
 * tag. Throws when the tag does not verify.
 */
export async function aesGcmSivDecrypt(
	key: Uint8Array,
	nonce: Uint8Array,
	data: Uint8Array,
	aad: Uint8Array = new Uint8Array(0),
): Promise<Uint8Array> {
	return aesGcmSivDecryptSync(key, nonce, data, aad);
}
