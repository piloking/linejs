/**
 * AES-GCM via WebCrypto, with the 16-byte authentication tag appended
 * to the ciphertext (the Letter Sealing v2 chunk layout, and Node.js
 * `cipher.update + final + getAuthTag`).
 *
 * Asynchronous because `crypto.subtle` is; there is no in-house
 * fallback.  Note that WebCrypto implementations reject very short
 * nonces (Node.js requires at least 12 bytes); Letter Sealing v2
 * nonces are 12 bytes.
 */
import { bufferSource, importRawKey, subtleCrypto } from "./webcrypto.ts";

function assertGcmKeyNonce(key: Uint8Array, nonce: Uint8Array): void {
	if (![16, 24, 32].includes(key.length)) {
		throw new RangeError(`AES-GCM key must be 16, 24 or 32 bytes, got ${key.length}`);
	}
	if (nonce.length === 0) throw new RangeError("AES-GCM nonce must not be empty");
}

function gcmParams(nonce: Uint8Array, aad: Uint8Array): AesGcmParams {
	return {
		name: "AES-GCM",
		iv: bufferSource(nonce),
		additionalData: bufferSource(aad),
		tagLength: 128,
	};
}

/** AES-GCM encrypt. Returns ciphertext concatenated with the tag. */
export async function aesGcmEncrypt(
	key: Uint8Array,
	nonce: Uint8Array,
	plaintext: Uint8Array,
	aad: Uint8Array = new Uint8Array(0),
): Promise<Uint8Array> {
	assertGcmKeyNonce(key, nonce);
	const cryptoKey = await importRawKey({ name: "AES-GCM" }, key, ["encrypt"]);
	return new Uint8Array(
		await subtleCrypto().encrypt(gcmParams(nonce, aad), cryptoKey, bufferSource(plaintext)),
	);
}

/**
 * AES-GCM decrypt of ciphertext concatenated with the 16-byte tag.
 * Throws when the tag does not verify.
 */
export async function aesGcmDecrypt(
	key: Uint8Array,
	nonce: Uint8Array,
	data: Uint8Array,
	aad: Uint8Array = new Uint8Array(0),
): Promise<Uint8Array> {
	if (data.length < 16) {
		throw new Error("AES-GCM authentication failed: unable to authenticate data");
	}
	// Key/nonce problems are caller bugs, not authentication
	// failures; validate before the try that maps to auth failure.
	assertGcmKeyNonce(key, nonce);
	const params = gcmParams(nonce, aad);
	const cryptoKey = await importRawKey({ name: "AES-GCM" }, key, ["decrypt"]);
	try {
		return new Uint8Array(await subtleCrypto().decrypt(params, cryptoKey, bufferSource(data)));
	} catch {
		throw new Error("AES-GCM authentication failed: unable to authenticate data");
	}
}
