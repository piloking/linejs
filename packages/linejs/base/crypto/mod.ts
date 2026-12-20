/**
 * Crypto primitives for browser-standard builds, all asynchronous.
 *
 * AES-CBC / AES-CTR / AES-GCM, SHA-1 / SHA-256, HMAC, HKDF and
 * RSA-OAEP run on WebCrypto (`crypto.subtle`) with no fallback.
 * AES-ECB, AES-GCM-SIV, X25519, MD5 and RSA PKCS1-v1_5 encryption
 * have no (or no uniform) WebCrypto equivalent, so they stay
 * in-house behind the same async interface and can be swapped if
 * WebCrypto gains them.  See docs/browser-standard.md.
 */
export {
	aesCbcDecrypt,
	aesCbcEncrypt,
	aesCtrCrypt,
	aesEcbDecrypt,
	aesEcbEncrypt,
	type AesModeOptions,
} from "./aes.ts";
export { aesGcmDecrypt, aesGcmEncrypt } from "./aes_gcm.ts";
export { aesGcmSivDecrypt, aesGcmSivEncrypt } from "./aes_gcm_siv.ts";
export { md5 } from "./md5.ts";
export { hkdfSha256, hmacSha256, sha256 } from "./sha256.ts";
export { hmacSha1, sha1 } from "./sha1.ts";
export {
	parseRsaPublicKeyDer,
	parseRsaPublicKeyPem,
	rsaOaepSha1Encrypt,
	rsaPkcs1V15Encrypt,
	type RsaPublicKey,
} from "./rsa.ts";
export { x25519, x25519PublicKey, x25519SharedSecret } from "./x25519.ts";
