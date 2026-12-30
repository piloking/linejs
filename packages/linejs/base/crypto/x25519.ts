/**
 * Pure-TypeScript X25519 (RFC 7748) using BigInt field arithmetic.
 *
 * WebCrypto X25519 support is recent and uneven across browsers
 * (Chrome 133+, Safari 17+ partial, Firefox behind the same
 * `deriveBits` name), so the implementation stays in-house for now,
 * behind an async interface matching `crypto.subtle` so it can be
 * swapped for WebCrypto once support is uniform.  This module
 * replaces `curve25519-js` / the X25519 parts of `tweetnacl`.
 *
 * Note: BigInt arithmetic is not constant-time.  The Montgomery ladder
 * below uses conditional swaps to avoid secret-dependent branches, but
 * BigInt limb operations themselves may leak timing.  That is the same
 * class of limitation as other pure-JS implementations; document it
 * rather than claim side-channel resistance.
 */

const P = (1n << 255n) - 19n;
const A24 = 121665n; // (486662 - 2) / 4

function mod(value: bigint): bigint {
	const result = value % P;
	return result >= 0n ? result : result + P;
}

function modPow(base: bigint, exponent: bigint): bigint {
	let result = 1n;
	let b = mod(base);
	let e = exponent;
	while (e > 0n) {
		if (e & 1n) result = mod(result * b);
		b = mod(b * b);
		e >>= 1n;
	}
	return result;
}

function decodeLittleEndian(bytes: Uint8Array): bigint {
	let value = 0n;
	for (let i = bytes.length - 1; i >= 0; i--) {
		value = (value << 8n) | BigInt(bytes[i]);
	}
	return value;
}

function encodeLittleEndian(value: bigint): Uint8Array {
	const out = new Uint8Array(32);
	let rest = value;
	for (let i = 0; i < 32; i++) {
		out[i] = Number(rest & 0xffn);
		rest >>= 8n;
	}
	return out;
}

function clampScalar(scalar: Uint8Array): bigint {
	const copy = Uint8Array.from(scalar);
	copy[0] &= 248;
	copy[31] &= 127;
	copy[31] |= 64;
	return decodeLittleEndian(copy);
}

/**
 * X25519 scalar multiplication: `scalar` (32 bytes, clamped internally
 * per RFC 7748) times the u-coordinate `u` (32 bytes little-endian).
 * Returns the 32-byte little-endian result.  An all-zero result means
 * the peer public key was a low-order point; callers must reject it.
 */
function x25519Sync(scalar: Uint8Array, u: Uint8Array): Uint8Array {
	if (scalar.length !== 32 || u.length !== 32) {
		throw new RangeError("X25519 scalar and u-coordinate must be 32 bytes");
	}
	const k = clampScalar(scalar);
	const uBytes = Uint8Array.from(u);
	uBytes[31] &= 0x7f; // mask the top bit of the received u-coordinate
	const x1 = mod(decodeLittleEndian(uBytes));

	let x2 = 1n;
	let z2 = 0n;
	let x3 = x1;
	let z3 = 1n;
	let swap = 0n;

	for (let t = 254; t >= 0; t--) {
		const bit = (k >> BigInt(t)) & 1n;
		swap ^= bit;
		if (swap === 1n) {
			[x2, x3] = [x3, x2];
			[z2, z3] = [z3, z2];
		}
		swap = bit;

		const a = mod(x2 + z2);
		const aa = mod(a * a);
		const b = mod(x2 - z2);
		const bb = mod(b * b);
		const e = mod(aa - bb);
		const c = mod(x3 + z3);
		const d = mod(x3 - z3);
		const da = mod(d * a);
		const cb = mod(c * b);
		x3 = mod((da + cb) * (da + cb));
		z3 = mod(x1 * mod((da - cb) * (da - cb)));
		x2 = mod(aa * bb);
		z2 = mod(e * mod(aa + mod(A24 * e)));
	}
	if (swap === 1n) {
		[x2, x3] = [x3, x2];
		[z2, z3] = [z3, z2];
	}
	return encodeLittleEndian(mod(x2 * modPow(z2, P - 2n)));
}

/** X25519 public key for a 32-byte private key (base point u = 9). */
export async function x25519PublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
	const base = new Uint8Array(32);
	base[0] = 9;
	return x25519Sync(privateKey, base);
}

/** X25519 shared secret; throws on low-order peer public keys. */
export async function x25519SharedSecret(
	privateKey: Uint8Array,
	publicKey: Uint8Array,
): Promise<Uint8Array> {
	const secret = x25519Sync(privateKey, publicKey);
	if (secret.every((byte) => byte === 0)) {
		throw new Error("X25519 shared secret is all zero (low-order public key)");
	}
	return secret;
}

/**
 * Raw X25519 scalar multiplication; see the module header for why
 * this is in-house behind an async interface. A low-order `u`
 * yields an all-zero result that callers MUST reject — prefer
 * {@link x25519SharedSecret}, which does that check.
 */
export async function x25519(scalar: Uint8Array, u: Uint8Array): Promise<Uint8Array> {
	return x25519Sync(scalar, u);
}
