/**
 * Pure-TypeScript AES-GCM (NIST SP 800-38D) on top of the in-house AES.
 *
 * WebCrypto has AES-GCM, but only asynchronously.  Letter Sealing v2
 * encrypt/decrypt in linejs is synchronous (`encryptE2EETextMessage`,
 * `decryptE2EEMessageV2` and their callers), so a browser-standard-only
 * build needs a synchronous GCM or an API-breaking async conversion of
 * the whole E2EE surface.  This module keeps the synchronous API;
 * prefer WebCrypto where the call site can be async.
 *
 * GHASH is the textbook bit-by-bit GF(2^128) multiplication over
 * BigInt.  It is not constant-time; message sizes here are small
 * (Letter Sealing text), and media payloads use AES-CTR + HMAC, not
 * GCM.
 */

import { Aes } from "./aes.ts";
import { timingSafeEqualBytes } from "../core/bytes.ts";

// R = 11100001 || 0^120, the GHASH reduction constant (SP 800-38D §6.3).
const R = 0xe1000000000000000000000000000000n;

function blockToBigInt(block: Uint8Array): bigint {
	let value = 0n;
	for (const byte of block) {
		value = (value << 8n) | BigInt(byte);
	}
	return value;
}

function bigIntToBlock(value: bigint): Uint8Array {
	const out = new Uint8Array(16);
	let rest = value;
	for (let i = 15; i >= 0; i--) {
		out[i] = Number(rest & 0xffn);
		rest >>= 8n;
	}
	return out;
}

/** GF(2^128) multiplication as defined for GHASH (SP 800-38D Algorithm 1). */
function gf128Mul(x: bigint, y: bigint): bigint {
	let z = 0n;
	let v = y;
	for (let i = 0; i < 128; i++) {
		if ((x >> BigInt(127 - i)) & 1n) z ^= v;
		v = (v & 1n) === 0n ? v >> 1n : (v >> 1n) ^ R;
	}
	return z;
}

function ghash(h: bigint, aad: Uint8Array, ciphertext: Uint8Array): bigint {
	let y = 0n;
	const absorb = (data: Uint8Array) => {
		for (let offset = 0; offset < data.length; offset += 16) {
			const block = new Uint8Array(16);
			block.set(data.subarray(offset, offset + 16));
			y = gf128Mul(y ^ blockToBigInt(block), h);
		}
	};
	absorb(aad);
	absorb(ciphertext);
	const lengths = new Uint8Array(16);
	const view = new DataView(lengths.buffer);
	view.setBigUint64(0, BigInt(aad.length) * 8n);
	view.setBigUint64(8, BigInt(ciphertext.length) * 8n);
	return gf128Mul(y ^ blockToBigInt(lengths), h);
}

function deriveJ0(h: bigint, nonce: Uint8Array): Uint8Array {
	if (nonce.length === 12) {
		const j0 = new Uint8Array(16);
		j0.set(nonce);
		j0[15] = 1;
		return j0;
	}
	// J0 = GHASH_H(nonce || 0^(s+64) || [len(nonce)]_64) for other lengths.
	let y = 0n;
	for (let offset = 0; offset < nonce.length; offset += 16) {
		const block = new Uint8Array(16);
		block.set(nonce.subarray(offset, offset + 16));
		y = gf128Mul(y ^ blockToBigInt(block), h);
	}
	const lengths = new Uint8Array(16);
	new DataView(lengths.buffer).setBigUint64(8, BigInt(nonce.length) * 8n);
	return bigIntToBlock(gf128Mul(y ^ blockToBigInt(lengths), h));
}

function inc32(block: Uint8Array): Uint8Array {
	const out = Uint8Array.from(block);
	const view = new DataView(out.buffer);
	view.setUint32(12, (view.getUint32(12) + 1) >>> 0);
	return out;
}

function gctr(aes: Aes, initialCounter: Uint8Array, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(data.length);
	let counter = initialCounter;
	for (let offset = 0; offset < data.length; offset += 16) {
		const keystream = aes.encryptBlock(counter);
		const length = Math.min(16, data.length - offset);
		for (let i = 0; i < length; i++) {
			out[offset + i] = data[offset + i] ^ keystream[i];
		}
		counter = inc32(counter);
	}
	return out;
}

function computeTag(
	aes: Aes,
	h: bigint,
	j0: Uint8Array,
	aad: Uint8Array,
	ciphertext: Uint8Array,
): Uint8Array {
	const s = bigIntToBlock(ghash(h, aad, ciphertext));
	const mask = aes.encryptBlock(j0);
	const tag = new Uint8Array(16);
	for (let i = 0; i < 16; i++) tag[i] = s[i] ^ mask[i];
	return tag;
}

/**
 * AES-GCM encrypt. Returns ciphertext concatenated with the 16-byte
 * authentication tag, matching how Letter Sealing v2 chunks are laid
 * out (and Node.js `cipher.update + final + getAuthTag`).
 */
export function aesGcmEncrypt(
	key: Uint8Array,
	nonce: Uint8Array,
	plaintext: Uint8Array,
	aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
	const aes = new Aes(key);
	const h = blockToBigInt(aes.encryptBlock(new Uint8Array(16)));
	const j0 = deriveJ0(h, nonce);
	const ciphertext = gctr(aes, inc32(j0), plaintext);
	const tag = computeTag(aes, h, j0, aad, ciphertext);
	const out = new Uint8Array(ciphertext.length + 16);
	out.set(ciphertext);
	out.set(tag, ciphertext.length);
	return out;
}

/**
 * AES-GCM decrypt of ciphertext concatenated with the 16-byte tag.
 * Throws when the tag does not verify.
 */
export function aesGcmDecrypt(
	key: Uint8Array,
	nonce: Uint8Array,
	data: Uint8Array,
	aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
	if (data.length < 16) {
		throw new Error("AES-GCM authentication failed: unable to authenticate data");
	}
	const ciphertext = data.subarray(0, data.length - 16);
	const tag = data.subarray(data.length - 16);
	const aes = new Aes(key);
	const h = blockToBigInt(aes.encryptBlock(new Uint8Array(16)));
	const j0 = deriveJ0(h, nonce);
	const expected = computeTag(aes, h, j0, aad, ciphertext);
	if (!timingSafeEqualBytes(expected, tag)) {
		throw new Error("AES-GCM authentication failed: unable to authenticate data");
	}
	return gctr(aes, inc32(j0), ciphertext);
}
