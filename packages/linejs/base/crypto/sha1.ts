/**
 * Pure-TypeScript SHA-1 (FIPS 180-1).
 *
 * WebCrypto can do SHA-1 via `crypto.subtle.digest`, but only
 * asynchronously.  Synchronous call sites (RSA-OAEP label hashing for
 * the LEGY `x-lcs` header, HMAC-SHA1 primary-token derivation) need a
 * synchronous implementation in a browser-standard-only build.
 */

function leftRotate(value: number, amount: number): number {
	return ((value << amount) | (value >>> (32 - amount))) >>> 0;
}

/** SHA-1 digest of `data` as 20 bytes. */
export function sha1(data: Uint8Array): Uint8Array {
	let h0 = 0x67452301;
	let h1 = 0xefcdab89;
	let h2 = 0x98badcfe;
	let h3 = 0x10325476;
	let h4 = 0xc3d2e1f0;

	const bitLength = BigInt(data.length) * 8n;
	const paddedLength = (((data.length + 8) >> 6) + 1) << 6;
	const padded = new Uint8Array(paddedLength);
	padded.set(data);
	padded[data.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setBigUint64(paddedLength - 8, bitLength);

	const w = new Uint32Array(80);
	for (let offset = 0; offset < paddedLength; offset += 64) {
		for (let i = 0; i < 16; i++) {
			w[i] = view.getUint32(offset + i * 4);
		}
		for (let i = 16; i < 80; i++) {
			w[i] = leftRotate(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
		}
		let [a, b, c, d, e] = [h0, h1, h2, h3, h4];
		for (let i = 0; i < 80; i++) {
			let f: number;
			let k: number;
			if (i < 20) {
				f = (b & c) | (~b & d);
				k = 0x5a827999;
			} else if (i < 40) {
				f = b ^ c ^ d;
				k = 0x6ed9eba1;
			} else if (i < 60) {
				f = (b & c) | (b & d) | (c & d);
				k = 0x8f1bbcdc;
			} else {
				f = b ^ c ^ d;
				k = 0xca62c1d6;
			}
			const temp = (leftRotate(a, 5) + f + e + k + w[i]) >>> 0;
			e = d;
			d = c;
			c = leftRotate(b, 30);
			b = a;
			a = temp;
		}
		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
	}

	const out = new Uint8Array(20);
	const outView = new DataView(out.buffer);
	outView.setUint32(0, h0);
	outView.setUint32(4, h1);
	outView.setUint32(8, h2);
	outView.setUint32(12, h3);
	outView.setUint32(16, h4);
	return out;
}

/** HMAC-SHA1 (RFC 2104) with a synchronous SHA-1. */
export function hmacSha1(key: Uint8Array, data: Uint8Array): Uint8Array {
	const blockKey = key.length > 64 ? sha1(key) : key;
	const ipad = new Uint8Array(64).fill(0x36);
	const opad = new Uint8Array(64).fill(0x5c);
	for (let i = 0; i < blockKey.length; i++) {
		ipad[i] ^= blockKey[i];
		opad[i] ^= blockKey[i];
	}
	const inner = new Uint8Array(64 + data.length);
	inner.set(ipad);
	inner.set(data, 64);
	const outer = new Uint8Array(64 + 20);
	outer.set(opad);
	outer.set(sha1(inner), 64);
	return sha1(outer);
}
