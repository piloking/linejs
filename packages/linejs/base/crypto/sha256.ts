/**
 * SHA-256 (FIPS 180-4), HMAC-SHA256 (RFC 2104) and HKDF-SHA256
 * (RFC 5869) via WebCrypto.
 *
 * All operations are asynchronous because `crypto.subtle` is; Letter
 * Sealing key derivation (`getSHA256Sum`), media key-material
 * derivation (HKDF) and media tagging (HMAC) await them.  There is no
 * in-house fallback.
 */
import { bufferSource, importRawKey, subtleCrypto } from "./webcrypto.ts";

/** SHA-256 digest of `data` as 32 bytes. */
export async function sha256(data: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await subtleCrypto().digest("SHA-256", bufferSource(data)));
}

/** HMAC-SHA256 of `data` under `key` as 32 bytes. */
export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const cryptoKey = await importRawKey({ name: "HMAC", hash: "SHA-256" }, key, ["sign"]);
	return new Uint8Array(await subtleCrypto().sign("HMAC", cryptoKey, bufferSource(data)));
}

/**
 * HKDF-SHA256 (RFC 5869). An empty salt means a string of 32 zero
 * bytes, matching Node.js `crypto.hkdf` with an empty salt (the media
 * key-material derivation relies on that).
 */
export async function hkdfSha256(
	ikm: Uint8Array,
	salt: Uint8Array,
	info: Uint8Array,
	length: number,
): Promise<Uint8Array> {
	if (!Number.isInteger(length) || length < 0 || length > 255 * 32) {
		throw new RangeError(`HKDF length must be 0..${255 * 32}, got ${length}`);
	}
	if (length === 0) return new Uint8Array(0);
	const cryptoKey = await importRawKey("HKDF", ikm, ["deriveBits"]);
	const bits = await subtleCrypto().deriveBits(
		{
			name: "HKDF",
			hash: "SHA-256",
			salt: bufferSource(salt.length === 0 ? new Uint8Array(32) : salt),
			info: bufferSource(info),
		},
		cryptoKey,
		length * 8,
	);
	return new Uint8Array(bits);
}
