/**
 * SHA-1 (FIPS 180-1) and HMAC-SHA1 (RFC 2104) via WebCrypto.
 *
 * Both operations are asynchronous because `crypto.subtle` is; call
 * sites (HMAC-SHA1 primary-token derivation) await them.  There is no
 * in-house fallback.
 */
import { bufferSource, importRawKey, subtleCrypto } from "./webcrypto.ts";

/** SHA-1 digest of `data` as 20 bytes. */
export async function sha1(data: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await subtleCrypto().digest("SHA-1", bufferSource(data)));
}

/** HMAC-SHA1 of `data` under `key` as 20 bytes. */
export async function hmacSha1(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const cryptoKey = await importRawKey({ name: "HMAC", hash: "SHA-1" }, key, ["sign"]);
	return new Uint8Array(await subtleCrypto().sign("HMAC", cryptoKey, bufferSource(data)));
}
