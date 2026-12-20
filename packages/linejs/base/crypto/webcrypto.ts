/**
 * Shared WebCrypto (`crypto.subtle`) access for the crypto modules.
 *
 * WebCrypto is a hard requirement for the operations that use it:
 * there is no synchronous or in-house fallback.  Environments without
 * `crypto.subtle` (non-secure contexts, very old Node.js) fail here
 * with a clear error instead of silently taking another code path.
 * Node.js >= 19 and every browser in a secure context provide it;
 * linejs already relies on `crypto.getRandomValues` the same way.
 */

export function subtleCrypto(): SubtleCrypto {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) {
		throw new Error(
			"WebCrypto (crypto.subtle) is not available in this environment; " +
				"linejs crypto requires a secure context or Node.js >= 19",
		);
	}
	return subtle;
}

/**
 * `Uint8Array` as a WebCrypto `BufferSource`.  The runtime accepts any
 * ArrayBuffer view (including subarrays and Node.js Buffers); the cast
 * only bridges the `Uint8Array<ArrayBufferLike>` typing.
 */
export function bufferSource(data: Uint8Array): BufferSource {
	return data as BufferSource;
}

/** Import a raw symmetric key for one WebCrypto operation. */
export async function importRawKey(
	algorithm: AlgorithmIdentifier | HmacImportParams | AesKeyAlgorithm,
	key: Uint8Array,
	usages: KeyUsage[],
): Promise<CryptoKey> {
	return await subtleCrypto().importKey("raw", bufferSource(key), algorithm, false, usages);
}
