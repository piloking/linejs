/**
 * RSA public-key encryption: RSAES-OAEP (SHA-1 / MGF1-SHA1) via
 * WebCrypto, and RSAES-PKCS1-v1_5 in-house.
 *
 * WebCrypto has RSA-OAEP but no PKCS1-v1_5 encryption at all, and
 * email login still needs PKCS1-v1_5, so that one stays in-house
 * (BigInt modexp) behind an async interface matching the
 * WebCrypto-backed operation.  Only public-key operations are
 * implemented (no private keys), so the classic padding-oracle
 * concerns of private-key decryption do not apply.  BigInt modexp is
 * not constant-time; with a public exponent and public modulus that
 * leaks nothing secret beyond the padded plaintext length class, same
 * as other pure-JS RSA.
 */
import {
	base64ToBytes,
	bigIntToBytes,
	bytesToBigInt,
	concatBytes,
	randomBytes,
} from "../core/bytes.ts";
import { bufferSource, subtleCrypto } from "./webcrypto.ts";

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

function derLength(length: number): Uint8Array {
	if (length < 0x80) return Uint8Array.of(length);
	const bytes: number[] = [];
	for (let value = length; value > 0; value >>= 8) bytes.unshift(value & 0xff);
	return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function derTlv(tag: number, contents: Uint8Array): Uint8Array {
	return concatBytes([Uint8Array.of(tag), derLength(contents.length), contents]);
}

function derInteger(value: bigint): Uint8Array {
	let bytes = bigIntToBytes(value, Math.max(1, Math.ceil(value.toString(16).length / 2)));
	if (bytes[0] & 0x80) bytes = concatBytes([Uint8Array.of(0), bytes]);
	return derTlv(0x02, bytes);
}

/**
 * SubjectPublicKeyInfo DER for `key`, the form WebCrypto `importKey`
 * takes.  Rebuilt from modulus/exponent so callers that only have
 * those (email login's hex `nvalue` / `evalue`) work unchanged.
 */
function rsaPublicKeySpkiDer(key: RsaPublicKey): Uint8Array {
	// AlgorithmIdentifier: rsaEncryption OID 1.2.840.113549.1.1.1, NULL.
	const algorithm = derTlv(
		0x30,
		concatBytes([
			Uint8Array.of(0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01),
			Uint8Array.of(0x05, 0x00),
		]),
	);
	const pkcs1 = derTlv(0x30, concatBytes([derInteger(key.modulus), derInteger(key.exponent)]));
	const bitString = derTlv(0x03, concatBytes([Uint8Array.of(0), pkcs1]));
	return derTlv(0x30, concatBytes([algorithm, bitString]));
}

/**
 * RSAES-OAEP encrypt with SHA-1 and MGF1-SHA1, empty label
 * (Node `publicEncrypt` with RSA_PKCS1_OAEP_PADDING + oaepHash sha1),
 * via WebCrypto.
 */
export async function rsaOaepSha1Encrypt(
	key: RsaPublicKey,
	message: Uint8Array,
): Promise<Uint8Array> {
	const hashLength = 20;
	if (message.length > key.size - 2 * hashLength - 2) {
		throw new RangeError("message too long for RSA-OAEP");
	}
	const cryptoKey = await subtleCrypto().importKey(
		"spki",
		bufferSource(rsaPublicKeySpkiDer(key)),
		{ name: "RSA-OAEP", hash: "SHA-1" },
		false,
		["encrypt"],
	);
	return new Uint8Array(
		await subtleCrypto().encrypt({ name: "RSA-OAEP" }, cryptoKey, bufferSource(message)),
	);
}

/**
 * RSAES-PKCS1-v1_5 encrypt
 * (Node `publicEncrypt` with RSA_PKCS1_PADDING).  WebCrypto cannot do
 * this at all; email login still needs it, so it stays in-house
 * behind an async interface.
 */
export async function rsaPkcs1V15Encrypt(
	key: RsaPublicKey,
	message: Uint8Array,
): Promise<Uint8Array> {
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
