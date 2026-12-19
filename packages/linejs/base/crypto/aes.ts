/**
 * Pure-TypeScript AES (FIPS-197) block cipher with ECB / CBC / CTR modes.
 *
 * Why in-house: WebCrypto (`crypto.subtle`) has no AES-ECB at all, and
 * every operation is asynchronous.  LINE Letter Sealing v1 uses
 * AES-256-ECB for the sign chunk and several call sites are synchronous,
 * so a browser-standard-only build still needs a synchronous AES.
 * AES-GCM / AES-CBC / AES-CTR should prefer WebCrypto where the call
 * site can be async; this module is the fallback for ECB and sync paths.
 *
 * S-boxes are generated from the GF(2^8) definition instead of embedding
 * 512 bytes of tables, which keeps the code auditable.
 */

function gfMul(a: number, b: number): number {
	let result = 0;
	let x = a;
	let y = b;
	while (y > 0) {
		if (y & 1) result ^= x;
		x = x & 0x80 ? ((x << 1) ^ 0x1b) & 0xff : x << 1;
		y >>= 1;
	}
	return result;
}

function gfPow(a: number, exponent: number): number {
	let result = 1;
	let base = a;
	let exp = exponent;
	while (exp > 0) {
		if (exp & 1) result = gfMul(result, base);
		base = gfMul(base, base);
		exp >>= 1;
	}
	return result;
}

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
	const inverse = i === 0 ? 0 : gfPow(i, 254);
	let s = inverse;
	for (let shift = 1; shift <= 4; shift++) {
		s ^= ((inverse << shift) | (inverse >> (8 - shift))) & 0xff;
	}
	s = (s ^ 0x63) & 0xff;
	SBOX[i] = s;
	INV_SBOX[s] = i;
}

const RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

export class Aes {
	readonly #roundKeys: Uint8Array;
	readonly #rounds: number;

	constructor(key: Uint8Array) {
		if (![16, 24, 32].includes(key.length)) {
			throw new RangeError(`AES key must be 16, 24 or 32 bytes, got ${key.length}`);
		}
		const nk = key.length / 4;
		this.#rounds = nk + 6;
		const words = new Uint8Array(16 * (this.#rounds + 1));
		words.set(key);
		for (let i = nk; i < 4 * (this.#rounds + 1); i++) {
			const prev = words.subarray((i - 1) * 4, i * 4);
			let [a, b, c, d] = prev;
			if (i % nk === 0) {
				[a, b, c, d] = [SBOX[b] ^ RCON[i / nk - 1], SBOX[c], SBOX[d], SBOX[a]];
			} else if (nk > 6 && i % nk === 4) {
				[a, b, c, d] = [SBOX[a], SBOX[b], SBOX[c], SBOX[d]];
			}
			const base = words.subarray((i - nk) * 4, (i - nk) * 4 + 4);
			words.set([base[0] ^ a, base[1] ^ b, base[2] ^ c, base[3] ^ d], i * 4);
		}
		this.#roundKeys = words;
	}

	#addRoundKey(state: Uint8Array, round: number): void {
		for (let i = 0; i < 16; i++) {
			state[i] ^= this.#roundKeys[round * 16 + i];
		}
	}

	encryptBlock(block: Uint8Array): Uint8Array {
		if (block.length !== 16) throw new RangeError("AES block must be 16 bytes");
		const state = Uint8Array.from(block);
		this.#addRoundKey(state, 0);
		for (let round = 1; round < this.#rounds; round++) {
			subBytes(state, SBOX);
			shiftRows(state);
			mixColumns(state);
			this.#addRoundKey(state, round);
		}
		subBytes(state, SBOX);
		shiftRows(state);
		this.#addRoundKey(state, this.#rounds);
		return state;
	}

	decryptBlock(block: Uint8Array): Uint8Array {
		if (block.length !== 16) throw new RangeError("AES block must be 16 bytes");
		const state = Uint8Array.from(block);
		this.#addRoundKey(state, this.#rounds);
		for (let round = this.#rounds - 1; round >= 1; round--) {
			invShiftRows(state);
			subBytes(state, INV_SBOX);
			this.#addRoundKey(state, round);
			invMixColumns(state);
		}
		invShiftRows(state);
		subBytes(state, INV_SBOX);
		this.#addRoundKey(state, 0);
		return state;
	}
}

function subBytes(state: Uint8Array, box: Uint8Array): void {
	for (let i = 0; i < 16; i++) state[i] = box[state[i]];
}

// State layout is column-major: state[row + 4 * col], as in FIPS-197.
function shiftRows(state: Uint8Array): void {
	const copy = Uint8Array.from(state);
	for (let row = 0; row < 4; row++) {
		for (let col = 0; col < 4; col++) {
			state[row + 4 * col] = copy[row + 4 * ((col + row) % 4)];
		}
	}
}

function invShiftRows(state: Uint8Array): void {
	const copy = Uint8Array.from(state);
	for (let row = 0; row < 4; row++) {
		for (let col = 0; col < 4; col++) {
			state[row + 4 * col] = copy[row + 4 * ((col - row + 4) % 4)];
		}
	}
}

function mixColumns(state: Uint8Array): void {
	for (let col = 0; col < 4; col++) {
		const i = 4 * col;
		const [a, b, c, d] = [state[i], state[i + 1], state[i + 2], state[i + 3]];
		state[i] = gfMul(a, 2) ^ gfMul(b, 3) ^ c ^ d;
		state[i + 1] = a ^ gfMul(b, 2) ^ gfMul(c, 3) ^ d;
		state[i + 2] = a ^ b ^ gfMul(c, 2) ^ gfMul(d, 3);
		state[i + 3] = gfMul(a, 3) ^ b ^ c ^ gfMul(d, 2);
	}
}

function invMixColumns(state: Uint8Array): void {
	for (let col = 0; col < 4; col++) {
		const i = 4 * col;
		const [a, b, c, d] = [state[i], state[i + 1], state[i + 2], state[i + 3]];
		state[i] = gfMul(a, 14) ^ gfMul(b, 11) ^ gfMul(c, 13) ^ gfMul(d, 9);
		state[i + 1] = gfMul(a, 9) ^ gfMul(b, 14) ^ gfMul(c, 11) ^ gfMul(d, 13);
		state[i + 2] = gfMul(a, 13) ^ gfMul(b, 9) ^ gfMul(c, 14) ^ gfMul(d, 11);
		state[i + 3] = gfMul(a, 11) ^ gfMul(b, 13) ^ gfMul(c, 9) ^ gfMul(d, 14);
	}
}

function xor(a: Uint8Array, b: Uint8Array): Uint8Array {
	const out = new Uint8Array(a.length);
	for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
	return out;
}

function pkcs7Pad(data: Uint8Array): Uint8Array {
	const padLength = 16 - (data.length % 16);
	const out = new Uint8Array(data.length + padLength);
	out.set(data);
	out.fill(padLength, data.length);
	return out;
}

function pkcs7Unpad(data: Uint8Array): Uint8Array {
	if (data.length === 0 || data.length % 16 !== 0) {
		throw new RangeError("invalid padded length");
	}
	const padLength = data[data.length - 1];
	if (padLength < 1 || padLength > 16) throw new RangeError("invalid PKCS#7 padding");
	for (let i = data.length - padLength; i < data.length; i++) {
		if (data[i] !== padLength) throw new RangeError("invalid PKCS#7 padding");
	}
	return data.subarray(0, data.length - padLength);
}

export interface AesModeOptions {
	/** Apply / strip PKCS#7 padding (default true for ECB and CBC). */
	padding?: boolean;
}

/** AES-ECB encrypt. WebCrypto has no ECB; Letter Sealing v1 needs it. */
export function aesEcbEncrypt(
	key: Uint8Array,
	data: Uint8Array,
	options: AesModeOptions = {},
): Uint8Array {
	const aes = new Aes(key);
	const input = options.padding === false ? data : pkcs7Pad(data);
	if (input.length % 16 !== 0) throw new RangeError("ECB input must be a multiple of 16");
	const out = new Uint8Array(input.length);
	for (let i = 0; i < input.length; i += 16) {
		out.set(aes.encryptBlock(input.subarray(i, i + 16)), i);
	}
	return out;
}

export function aesEcbDecrypt(
	key: Uint8Array,
	data: Uint8Array,
	options: AesModeOptions = {},
): Uint8Array {
	const aes = new Aes(key);
	if (data.length % 16 !== 0) throw new RangeError("ECB input must be a multiple of 16");
	const out = new Uint8Array(data.length);
	for (let i = 0; i < data.length; i += 16) {
		out.set(aes.decryptBlock(data.subarray(i, i + 16)), i);
	}
	return options.padding === false ? out : pkcs7Unpad(out);
}

export function aesCbcEncrypt(
	key: Uint8Array,
	iv: Uint8Array,
	data: Uint8Array,
	options: AesModeOptions = {},
): Uint8Array {
	const aes = new Aes(key);
	const input = options.padding === false ? data : pkcs7Pad(data);
	if (input.length % 16 !== 0) throw new RangeError("CBC input must be a multiple of 16");
	const out = new Uint8Array(input.length);
	let previous = iv;
	for (let i = 0; i < input.length; i += 16) {
		const block = aes.encryptBlock(xor(input.subarray(i, i + 16), previous));
		out.set(block, i);
		previous = block;
	}
	return out;
}

export function aesCbcDecrypt(
	key: Uint8Array,
	iv: Uint8Array,
	data: Uint8Array,
	options: AesModeOptions = {},
): Uint8Array {
	const aes = new Aes(key);
	if (data.length % 16 !== 0) throw new RangeError("CBC input must be a multiple of 16");
	const out = new Uint8Array(data.length);
	let previous = iv;
	for (let i = 0; i < data.length; i += 16) {
		const block = data.subarray(i, i + 16);
		out.set(xor(aes.decryptBlock(block), previous), i);
		previous = block;
	}
	return options.padding === false ? out : pkcs7Unpad(out);
}

/** AES-CTR with a full 128-bit big-endian counter (Node aes-*-ctr). */
export function aesCtrCrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
	const aes = new Aes(key);
	const out = new Uint8Array(data.length);
	const counter = Uint8Array.from(iv);
	for (let i = 0; i < data.length; i += 16) {
		const keystream = aes.encryptBlock(counter);
		const length = Math.min(16, data.length - i);
		for (let j = 0; j < length; j++) {
			out[i + j] = data[i + j] ^ keystream[j];
		}
		for (let j = 15; j >= 0; j--) {
			counter[j] = (counter[j] + 1) & 0xff;
			if (counter[j] !== 0) break;
		}
	}
	return out;
}
