/**
 * Pure-TypeScript MD5 (RFC 1321).
 *
 * WebCrypto intentionally has no MD5, but LINE timeline / VOOM request
 * signing uses it (`base/timeline/mod.ts`), so it stays in-house
 * behind an async interface matching the WebCrypto-backed digests.
 * MD5 is used here only for protocol compatibility, not for security.
 */

const S = [
	7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
	20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
	10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

// K[i] = floor(abs(sin(i + 1)) * 2^32), computed to avoid a typo-prone table.
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000));

function leftRotate(value: number, amount: number): number {
	return ((value << amount) | (value >>> (32 - amount))) >>> 0;
}

/** MD5 digest of `data` as 16 bytes. */
function md5Sync(data: Uint8Array): Uint8Array {
	let a0 = 0x67452301;
	let b0 = 0xefcdab89;
	let c0 = 0x98badcfe;
	let d0 = 0x10325476;

	const bitLength = BigInt(data.length) * 8n;
	const paddedLength = (((data.length + 8) >> 6) + 1) << 6;
	const padded = new Uint8Array(paddedLength);
	padded.set(data);
	padded[data.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setBigUint64(paddedLength - 8, bitLength, true);

	const words = new Uint32Array(16);
	for (let offset = 0; offset < paddedLength; offset += 64) {
		for (let i = 0; i < 16; i++) {
			words[i] = view.getUint32(offset + i * 4, true);
		}
		let [a, b, c, d] = [a0, b0, c0, d0];
		for (let i = 0; i < 64; i++) {
			let f: number;
			let g: number;
			if (i < 16) {
				f = (b & c) | (~b & d);
				g = i;
			} else if (i < 32) {
				f = (d & b) | (~d & c);
				g = (5 * i + 1) % 16;
			} else if (i < 48) {
				f = b ^ c ^ d;
				g = (3 * i + 5) % 16;
			} else {
				f = c ^ (b | ~d);
				g = (7 * i) % 16;
			}
			const sum = (a + f + K[i] + words[g]) >>> 0;
			a = d;
			d = c;
			c = b;
			b = (b + leftRotate(sum, S[i])) >>> 0;
		}
		a0 = (a0 + a) >>> 0;
		b0 = (b0 + b) >>> 0;
		c0 = (c0 + c) >>> 0;
		d0 = (d0 + d) >>> 0;
	}

	const out = new Uint8Array(16);
	const outView = new DataView(out.buffer);
	outView.setUint32(0, a0, true);
	outView.setUint32(4, b0, true);
	outView.setUint32(8, c0, true);
	outView.setUint32(12, d0, true);
	return out;
}

/** MD5 digest of `data` as 16 bytes. */
export async function md5(data: Uint8Array): Promise<Uint8Array> {
	return md5Sync(data);
}
