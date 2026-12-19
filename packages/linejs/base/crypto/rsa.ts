/**
 * Synchronous RSA public-key encryption with BigInt modexp:
 * RSAES-OAEP (SHA-1 / MGF1-SHA1) and RSAES-PKCS1-v1_5.
 *
 * Why in-house: WebCrypto RSA-OAEP is async-only and has no
 * PKCS1-v1_5 encryption at all.  linejs needs both synchronously
 * (LEGY `x-lcs` header generation, email-login RSA verification
 * payload), and `node:crypto` / `node-bignumber` are Node-only.
 *
 * Only public-key operations are implemented (no private keys), so
 * the classic padding-oracle concerns of private-key decryption do
 * not apply.  BigInt modexp is not constant-time; with a public
 * exponent and public modulus that leaks nothing secret beyond the
 * padded plaintext length class, same as other pure-JS RSA.
 */
import {
	base64ToBytes,
	bigIntToBytes,
	bytesToBigInt,
	concatBytes,
	randomBytes,
} from "../core/bytes.ts";
import { sha1 } from "./sha1.ts";

export interface RsaPublicKey {
	modulus: bigint;
	exponent: bigint;
	/** Modulus length in bytes. */
	size: number;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
	let result = 1n;
	let b = base % modulus;
	let e = exponent;
	while (e > 0n) {
		if (e & 1n) result = (result * b) % modulus;
		b = (b * b) % modulus;
		e >>= 1n;
	}
	return result;
}

/**
 * Parse an RSA public key from PEM SubjectPublicKeyInfo (the format of
 * the hard-coded LINE public key) or a bare PKCS#1 RSAPublicKey DER.
 * Minimal DER walker: SEQUENCE { SEQUENCE { OID, NULL }, BIT STRING }
 * wrapping SEQUENCE { INTEGER modulus, INTEGER exponent }.
 */
export function parseRsaPublicKeyPem(pem: string): RsaPublicKey {
	const base64 = pem
		.replace(/-----BEGIN [^-]+-----/, "")
		.replace(/-----END [^-]+-----/, "")
		.replace(/\s/g, "");
	return parseRsaPublicKeyDer(base64ToBytes(base64));
}

export function parseRsaPublicKeyDer(der: Uint8Array): RsaPublicKey {
	let offset = 0;
	const readLength = (): number => {
		const first = der[offset++];
		if (first < 0x80) return first;
		const count = first & 0x7f;
		let length = 0;
		for (let i = 0; i < count; i++) length = (length << 8) | der[offset++];
		return length;
	};
	const expect = (tag: number): number => {
		if (der[offset++] !== tag) throw new Error("invalid DER: unexpected tag");
		return readLength();
	};
	const readInteger = (): bigint => {
		const length = expect(0x02);
		const bytes = der.subarray(offset, offset + length);
		offset += length;
		return bytesToBigInt(bytes);
	};

	expect(0x30); // outer SEQUENCE
	// SubjectPublicKeyInfo has an algorithm SEQUENCE before the BIT
	// STRING; a bare PKCS#1 key starts directly with the modulus.
	if (der[offset] === 0x30) {
		const algorithmLength = expect(0x30);
		offset += algorithmLength;
		const bitStringLength = expect(0x03);
		if (der[offset] !== 0) throw new Error("invalid DER: BIT STRING unused bits");
		offset += 1;
		void bitStringLength;
		expect(0x30); // RSAPublicKey SEQUENCE
	}
	const modulus = readInteger();
	const exponent = readInteger();
	const size = Math.ceil(modulus.toString(16).length / 2);
	return { modulus, exponent, size };
}

function mgf1Sha1(seed: Uint8Array, length: number): Uint8Array {
	const out = new Uint8Array(length);
	let generated = 0;
	for (let counter = 0; generated < length; counter++) {
		const counterBytes = new Uint8Array(4);
		new DataView(counterBytes.buffer).setUint32(0, counter);
		const hash = sha1(concatBytes([seed, counterBytes]));
		const take = Math.min(hash.length, length - generated);
		out.set(hash.subarray(0, take), generated);
		generated += take;
	}
	return out;
}

function xor(a: Uint8Array, b: Uint8Array): Uint8Array {
	const out = new Uint8Array(a.length);
	for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
	return out;
}

/**
 * RSAES-OAEP encrypt with SHA-1 and MGF1-SHA1, empty label
 * (Node `publicEncrypt` with RSA_PKCS1_OAEP_PADDING + oaepHash sha1).
 */
export function rsaOaepSha1Encrypt(key: RsaPublicKey, message: Uint8Array): Uint8Array {
	const hashLength = 20;
	if (message.length > key.size - 2 * hashLength - 2) {
		throw new RangeError("message too long for RSA-OAEP");
	}
	const labelHash = sha1(new Uint8Array(0));
	const paddingLength = key.size - message.length - 2 * hashLength - 2;
	const db = concatBytes([labelHash, new Uint8Array(paddingLength), Uint8Array.of(1), message]);
	const seed = randomBytes(hashLength);
	const maskedDb = xor(db, mgf1Sha1(seed, key.size - hashLength - 1));
	const maskedSeed = xor(seed, mgf1Sha1(maskedDb, hashLength));
	const encoded = concatBytes([Uint8Array.of(0), maskedSeed, maskedDb]);
	return bigIntToBytes(modPow(bytesToBigInt(encoded), key.exponent, key.modulus), key.size);
}

/**
 * RSAES-PKCS1-v1_5 encrypt
 * (Node `publicEncrypt` with RSA_PKCS1_PADDING).  WebCrypto cannot do
 * this at all; email login still needs it.
 */
export function rsaPkcs1V15Encrypt(key: RsaPublicKey, message: Uint8Array): Uint8Array {
	if (message.length > key.size - 11) {
		throw new RangeError("message too long for RSA PKCS#1 v1.5");
	}
	const paddingLength = key.size - message.length - 3;
	const padding = new Uint8Array(paddingLength);
	// Padding bytes must be non-zero random.
	let filled = 0;
	while (filled < paddingLength) {
		for (const byte of randomBytes(paddingLength - filled)) {
			if (byte !== 0) padding[filled++] = byte;
		}
	}
	const encoded = concatBytes([Uint8Array.of(0, 2), padding, Uint8Array.of(0), message]);
	return bigIntToBytes(modPow(bytesToBigInt(encoded), key.exponent, key.modulus), key.size);
}
