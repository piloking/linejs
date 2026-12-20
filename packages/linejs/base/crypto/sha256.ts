/**
 * Pure-TypeScript SHA-256 (FIPS 180-4), HMAC-SHA256 (RFC 2104) and
 * HKDF-SHA256 (RFC 5869).
 *
 * WebCrypto can do all three via `crypto.subtle`, but only
 * asynchronously.  Letter Sealing key derivation (`getSHA256Sum`),
 * media key-material derivation (HKDF) and media tagging (HMAC) sit
 * behind synchronous linejs APIs, and making them async would break
 * every caller, so a browser-standard-only build needs synchronous
 * implementations.  Prefer WebCrypto where the call site can be async.
 */

const K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rightRotate(value: number, amount: number): number {
	return ((value >>> amount) | (value << (32 - amount))) >>> 0;
}

/** SHA-256 digest of `data` as 32 bytes. */
export function sha256(data: Uint8Array): Uint8Array {
	let h0 = 0x6a09e667;
	let h1 = 0xbb67ae85;
	let h2 = 0x3c6ef372;
	let h3 = 0xa54ff53a;
	let h4 = 0x510e527f;
	let h5 = 0x9b05688c;
	let h6 = 0x1f83d9ab;
	let h7 = 0x5be0cd19;

	const bitLength = BigInt(data.length) * 8n;
	const paddedLength = (((data.length + 8) >> 6) + 1) << 6;
	const padded = new Uint8Array(paddedLength);
	padded.set(data);
	padded[data.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setBigUint64(paddedLength - 8, bitLength);

	const w = new Uint32Array(64);
	for (let offset = 0; offset < paddedLength; offset += 64) {
		for (let i = 0; i < 16; i++) {
			w[i] = view.getUint32(offset + i * 4);
		}
		for (let i = 16; i < 64; i++) {
			const s0 = rightRotate(w[i - 15], 7) ^ rightRotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
			const s1 = rightRotate(w[i - 2], 17) ^ rightRotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}
		let [a, b, c, d, e, f, g, h] = [h0, h1, h2, h3, h4, h5, h6, h7];
		for (let i = 0; i < 64; i++) {
			const sum1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25);
			const choose = (e & f) ^ (~e & g);
			const temp1 = (h + sum1 + choose + K[i] + w[i]) >>> 0;
			const sum0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22);
			const majority = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (sum0 + majority) >>> 0;
			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}
		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
		h5 = (h5 + f) >>> 0;
		h6 = (h6 + g) >>> 0;
		h7 = (h7 + h) >>> 0;
	}

	const out = new Uint8Array(32);
	const outView = new DataView(out.buffer);
	const words = [h0, h1, h2, h3, h4, h5, h6, h7];
	for (let i = 0; i < 8; i++) {
		outView.setUint32(i * 4, words[i]);
	}
	return out;
}

/** HMAC-SHA256 (RFC 2104) with a synchronous SHA-256. */
export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
	const blockKey = key.length > 64 ? sha256(key) : key;
	const ipad = new Uint8Array(64).fill(0x36);
	const opad = new Uint8Array(64).fill(0x5c);
	for (let i = 0; i < blockKey.length; i++) {
		ipad[i] ^= blockKey[i];
		opad[i] ^= blockKey[i];
	}
	const inner = new Uint8Array(64 + data.length);
	inner.set(ipad);
	inner.set(data, 64);
	const outer = new Uint8Array(64 + 32);
	outer.set(opad);
	outer.set(sha256(inner), 64);
	return sha256(outer);
}

/**
 * HKDF-SHA256 (RFC 5869). An empty salt means a string of 32 zero
 * bytes, matching Node.js `crypto.hkdf` with an empty salt (the media
 * key-material derivation relies on that).
 */
export function hkdfSha256(
	ikm: Uint8Array,
	salt: Uint8Array,
	info: Uint8Array,
	length: number,
): Uint8Array {
	if (length < 0 || length > 255 * 32) {
		throw new RangeError(`HKDF length must be 0..${255 * 32}, got ${length}`);
	}
	const effectiveSalt = salt.length === 0 ? new Uint8Array(32) : salt;
	const prk = hmacSha256(effectiveSalt, ikm);
	const out = new Uint8Array(length);
	let previous: Uint8Array = new Uint8Array(0);
	let offset = 0;
	for (let counter = 1; offset < length; counter++) {
		const input = new Uint8Array(previous.length + info.length + 1);
		input.set(previous);
		input.set(info, previous.length);
		input[input.length - 1] = counter;
		previous = hmacSha256(prk, input);
		const take = Math.min(32, length - offset);
		out.set(previous.subarray(0, take), offset);
		offset += take;
	}
	return out;
}
