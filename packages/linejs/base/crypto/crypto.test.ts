import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { bytesToHex, hexToBytes, utf8Encode } from "../core/bytes.ts";
import {
	Aes,
	aesCbcDecrypt,
	aesCbcEncrypt,
	aesCtrCrypt,
	aesEcbDecrypt,
	aesEcbEncrypt,
} from "./aes.ts";
import { md5 } from "./md5.ts";
import { x25519PublicKey, x25519SharedSecret } from "./x25519.ts";
import { hmacSha1, sha1 } from "./sha1.ts";
import {
	parseRsaPublicKeyDer,
	parseRsaPublicKeyPem,
	rsaOaepSha1Encrypt,
	rsaPkcs1V15Encrypt,
} from "./rsa.ts";

// FIPS-197 Appendix B / C vectors.
test("AES block cipher known vectors", async () => {
	const plaintext = hexToBytes("00112233445566778899aabbccddeeff");
	const cases: Array<[string, string]> = [
		["000102030405060708090a0b0c0d0e0f", "69c4e0d86a7b0430d8cdb78070b4c55a"],
		["000102030405060708090a0b0c0d0e0f1011121314151617", "dda97ca4864cdfe06eaf70a0ec0d7191"],
		[
			"000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
			"8ea2b7ca516745bfeafc49904b496089",
		],
	];
	for (const [keyHex, cipherHex] of cases) {
		const aes = new Aes(hexToBytes(keyHex));
		assert.equal(bytesToHex(aes.encryptBlock(plaintext)), cipherHex);
		assert.deepEqual(aes.decryptBlock(hexToBytes(cipherHex)), plaintext);
	}
});

// NIST SP 800-38A F.1 / F.2 / F.5 vectors (AES-128).
test("AES ECB/CBC/CTR modes match SP 800-38A and node:crypto", async () => {
	const { createCipheriv, createDecipheriv } = await import("node:crypto");
	const key = hexToBytes("2b7e151628aed2a6abf7158809cf4f3c");
	const iv = hexToBytes("000102030405060708090a0b0c0d0e0f");
	const plaintext = hexToBytes(
		"6bc1bee22e409f96e93d7e117393172a" +
			"ae2d8a571e03ac9c9eb76fac45af8e51" +
			"30c81c46a35ce411e5fbc1191a0a52ef" +
			"f69f2445df4f9b17ad2b417be66c3710",
	);

	const ecb = await aesEcbEncrypt(key, plaintext, { padding: false });
	assert.equal(bytesToHex(ecb.subarray(0, 16)), "3ad77bb40d7a3660a89ecaf32466ef97");
	assert.deepEqual(await aesEcbDecrypt(key, ecb, { padding: false }), plaintext);

	const cbc = await aesCbcEncrypt(key, iv, plaintext, { padding: false });
	assert.equal(bytesToHex(cbc.subarray(0, 16)), "7649abac8119b246cee98e9b12e9197d");
	assert.deepEqual(await aesCbcDecrypt(key, iv, cbc, { padding: false }), plaintext);

	const ctrIv = hexToBytes("f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff");
	const ctr = await aesCtrCrypt(key, ctrIv, plaintext);
	assert.equal(bytesToHex(ctr.subarray(0, 16)), "874d6191b620e3261bef6864990db6ce");
	assert.deepEqual(await aesCtrCrypt(key, ctrIv, ctr), plaintext);

	// Cross-check padded CBC/ECB against node:crypto (the current impl).
	for (const algorithm of ["aes-256-cbc", "aes-256-ecb"] as const) {
		const key256 = hexToBytes("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
		const data = utf8Encode("letter sealing v1 sign chunk test");
		const cipher = createCipheriv(algorithm, key256, algorithm.endsWith("cbc") ? iv : null);
		const expected = Buffer.concat([cipher.update(data), cipher.final()]);
		const actual =
			algorithm === "aes-256-cbc"
				? await aesCbcEncrypt(key256, iv, data)
				: await aesEcbEncrypt(key256, data);
		assert.deepEqual(actual, new Uint8Array(expected));
		const decipher = createDecipheriv(algorithm, key256, algorithm.endsWith("cbc") ? iv : null);
		assert.deepEqual(Buffer.concat([decipher.update(actual), decipher.final()]), Buffer.from(data));
	}
});

// RFC 1321 test suite.
test("MD5 known vectors", async () => {
	const cases: Array<[string, string]> = [
		["", "d41d8cd98f00b204e9800998ecf8427e"],
		["a", "0cc175b9c0f1b6a831c399e269772661"],
		["abc", "900150983cd24fb0d6963f7d28e17f72"],
		["message digest", "f96b697d7cb7938d525a2f31aaf161d0"],
		["abcdefghijklmnopqrstuvwxyz", "c3fcd3d76192e4007dfb496cca67e13b"],
		[
			"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
			"d174ab98d277d9f5a5611c2c9f419d9f",
		],
		["1234567890".repeat(8), "57edf4a22be3c955ac49da2e2107b67a"],
	];
	for (const [input, expected] of cases) {
		assert.equal(bytesToHex(await md5(utf8Encode(input))), expected);
	}
});

// RFC 7748 section 6.1 Alice keypair, plus cross-checks against
// node:crypto X25519 (the implementation curve25519-js replaces).
test("X25519 known vector and node:crypto agreement", async () => {
	const { createPrivateKey, createPublicKey, diffieHellman } = await import("node:crypto");
	const alicePrivate = hexToBytes(
		"77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
	);
	const alicePublic = hexToBytes(
		"8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a",
	);
	assert.deepEqual(await x25519PublicKey(alicePrivate), alicePublic);

	const otherPrivate = hexToBytes(
		"0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210",
	);
	const otherPublic = await x25519PublicKey(otherPrivate);
	assert.deepEqual(
		await x25519SharedSecret(alicePrivate, otherPublic),
		await x25519SharedSecret(otherPrivate, alicePublic),
	);

	const pkcs8Prefix = hexToBytes("302e020100300506032b656e04220420");
	const spkiPrefix = hexToBytes("302a300506032b656e032100");
	const nodePrivate = createPrivateKey({
		key: Buffer.concat([pkcs8Prefix, alicePrivate]),
		format: "der",
		type: "pkcs8",
	});
	const nodePublic = createPublicKey({
		key: Buffer.concat([spkiPrefix, otherPublic]),
		format: "der",
		type: "spki",
	});
	assert.deepEqual(
		await x25519SharedSecret(alicePrivate, otherPublic),
		new Uint8Array(diffieHellman({ privateKey: nodePrivate, publicKey: nodePublic })),
	);
	await assertRejects(() => x25519SharedSecret(alicePrivate, new Uint8Array(32)));
});

// FIPS 180-1 / RFC 2202 vectors.
test("SHA-1 and HMAC-SHA1 known vectors", async () => {
	const { createHash, createHmac } = await import("node:crypto");
	assert.equal(
		bytesToHex(await sha1(utf8Encode("abc"))),
		"a9993e364706816aba3e25717850c26c9cd0d89d",
	);
	assert.equal(
		bytesToHex(await sha1(utf8Encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))),
		"84983e441c3bd26ebaae4aa1f95129e5e54670f1",
	);
	const data = utf8Encode("legy x-lcs label");
	assert.deepEqual(await sha1(data), new Uint8Array(createHash("sha1").update(data).digest()));
	const key = utf8Encode("primary-token-key");
	assert.deepEqual(
		await hmacSha1(key, data),
		new Uint8Array(createHmac("sha1", key).update(data).digest()),
	);
});

test("RSA-OAEP-SHA1 and PKCS1-v1.5 encrypt decrypt under node:crypto", async () => {
	const { constants, generateKeyPairSync, privateDecrypt } = await import("node:crypto");
	const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const pem = publicKey.export({ format: "pem", type: "spki" }).toString();
	const parsed = parseRsaPublicKeyPem(pem);
	assert.equal(parsed.size, 256);
	assert.equal(parsed.exponent, 65537n);

	const message = hexToBytes("000102030405060708090a0b0c0d0e0f");
	const oaep = await rsaOaepSha1Encrypt(parsed, message);
	assert.equal(oaep.length, 256);
	assert.deepEqual(
		privateDecrypt(
			{ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" },
			oaep,
		),
		Buffer.from(message),
	);

	const pkcs1 = await rsaPkcs1V15Encrypt(parsed, message);
	assert.deepEqual(
		privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, pkcs1),
		Buffer.from(message),
	);
});

// FIPS 180-4 / RFC 4231 / RFC 5869 vectors.
test("SHA-256, HMAC-SHA256 and HKDF-SHA256 known vectors", async () => {
	const { createHash, createHmac, hkdfSync } = await import("node:crypto");
	const { sha256, hmacSha256, hkdfSha256 } = await import("./sha256.ts");
	assert.equal(
		bytesToHex(await sha256(utf8Encode("abc"))),
		"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
	);
	assert.equal(
		bytesToHex(
			await sha256(utf8Encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")),
		),
		"248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
	);
	const data = utf8Encode("letter sealing key derivation");
	assert.deepEqual(await sha256(data), new Uint8Array(createHash("sha256").update(data).digest()));
	// RFC 4231 test case 1.
	assert.equal(
		bytesToHex(await hmacSha256(new Uint8Array(20).fill(0x0b), utf8Encode("Hi There"))),
		"b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
	);
	const key = utf8Encode("media-mac-key");
	assert.deepEqual(
		await hmacSha256(key, data),
		new Uint8Array(createHmac("sha256", key).update(data).digest()),
	);
	// RFC 5869 test case 1.
	assert.equal(
		bytesToHex(
			await hkdfSha256(
				new Uint8Array(22).fill(0x0b),
				hexToBytes("000102030405060708090a0b0c"),
				hexToBytes("f0f1f2f3f4f5f6f7f8f9"),
				42,
			),
		),
		"3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
	);
	// Empty salt must match Node.js crypto.hkdf (media key material).
	assert.deepEqual(
		await hkdfSha256(
			new Uint8Array(32).fill(7),
			new Uint8Array(0),
			utf8Encode("FileEncryption"),
			76,
		),
		new Uint8Array(
			hkdfSync("sha256", new Uint8Array(32).fill(7), new Uint8Array(0), "FileEncryption", 76),
		),
	);
});

// NIST SP 800-38D / McGrew-Viega GCM vectors, cross-checked with node:crypto.
test("AES-GCM known vectors and node:crypto agreement", async () => {
	const { createCipheriv, randomBytes } = await import("node:crypto");
	const { aesGcmDecrypt, aesGcmEncrypt } = await import("./aes_gcm.ts");
	// AES-128, zero key/nonce, empty plaintext and AAD: tag only.
	assert.equal(
		bytesToHex(await aesGcmEncrypt(new Uint8Array(16), new Uint8Array(12), new Uint8Array(0))),
		"58e2fccefa7e3061367f1d57a4e7455a",
	);
	// AES-128 / AES-256, zero key/nonce, 16 zero plaintext bytes.
	assert.equal(
		bytesToHex(await aesGcmEncrypt(new Uint8Array(16), new Uint8Array(12), new Uint8Array(16))),
		"0388dace60b6a392f328c2b971b2fe78" + "ab6e47d42cec13bdf53a67b21257bddf",
	);
	assert.equal(
		bytesToHex(await aesGcmEncrypt(new Uint8Array(32), new Uint8Array(12), new Uint8Array(16))),
		"cea7403d4d606b6e074ec5d3baf39d18" + "d0d1c8a799996bf0265b98b5d48ab919",
	);
	for (const [keyLength, nonceLength] of [
		[32, 12],
		[16, 12],
		[32, 16],
		[24, 12],
	] as const) {
		const key = new Uint8Array(randomBytes(keyLength));
		const nonce = new Uint8Array(randomBytes(nonceLength));
		const plaintext = new Uint8Array(randomBytes(37));
		const aad = new Uint8Array(randomBytes(20));
		const cipher = createCipheriv(`aes-${keyLength * 8}-gcm` as "aes-256-gcm", key, nonce);
		cipher.setAAD(aad);
		const expected = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
		const actual = await aesGcmEncrypt(key, nonce, plaintext, aad);
		assert.deepEqual(actual, new Uint8Array(expected));
		assert.deepEqual(await aesGcmDecrypt(key, nonce, actual, aad), plaintext);
		const tampered = Uint8Array.from(actual);
		tampered[tampered.length - 1] ^= 1;
		await assertRejects(() => aesGcmDecrypt(key, nonce, tampered, aad));
	}
});

// RFC 8452 Appendix C vectors.
test("AES-GCM-SIV known vectors", async () => {
	const { aesGcmSivDecrypt, aesGcmSivEncrypt } = await import("./aes_gcm_siv.ts");
	const cases: Array<[string, string, string, string, string]> = [
		// key, nonce, aad, plaintext, ciphertext+tag
		[
			"01000000000000000000000000000000",
			"030000000000000000000000",
			"01",
			"0200000000000000",
			"1e6daba35669f4273b0a1a2560969cdf790d99759abd1508",
		],
		[
			"0100000000000000000000000000000000000000000000000000000000000000",
			"030000000000000000000000",
			"01",
			"0200000000000000",
			"1de22967237a813291213f267e3b452f02d01ae33e4ec854",
		],
		[
			"01000000000000000000000000000000",
			"030000000000000000000000",
			"",
			"",
			"dc20e2d83f25705bb49e439eca56de25",
		],
		[
			"01000000000000000000000000000000",
			"030000000000000000000000",
			"02",
			"010000000000000000000000",
			"4bf5d7884da143fe3917f2b6c960a1cda4acf9274a11c073b19c8bca",
		],
	];
	for (const [key, nonce, aad, plaintext, expected] of cases) {
		const encrypted = await aesGcmSivEncrypt(
			hexToBytes(key),
			hexToBytes(nonce),
			hexToBytes(plaintext),
			hexToBytes(aad),
		);
		assert.equal(bytesToHex(encrypted), expected);
		assert.deepEqual(
			await aesGcmSivDecrypt(hexToBytes(key), hexToBytes(nonce), encrypted, hexToBytes(aad)),
			hexToBytes(plaintext),
		);
		const tampered = Uint8Array.from(encrypted);
		tampered[0] ^= 1;
		await assertRejects(() =>
			aesGcmSivDecrypt(hexToBytes(key), hexToBytes(nonce), tampered, hexToBytes(aad)),
		);
	}
});

// Audit base #33: argument validation and strict DER parsing.
test("crypto argument validation", async () => {
	const { aesCbcEncrypt, aesCtrCrypt } = await import("./aes.ts");
	const { aesGcmDecrypt } = await import("./aes_gcm.ts");
	const { hkdfSha256 } = await import("./sha256.ts");
	await assertRejects(
		() => aesCbcEncrypt(new Uint8Array(16), new Uint8Array(8), new Uint8Array(16)),
		RangeError,
	);
	await assertRejects(
		() => aesCtrCrypt(new Uint8Array(16), new Uint8Array(0), new Uint8Array(1)),
		RangeError,
	);
	// Bad key length is a caller bug, not an authentication failure.
	await assertRejects(
		() => aesGcmDecrypt(new Uint8Array(10), new Uint8Array(12), new Uint8Array(16)),
		RangeError,
	);
	await assertRejects(
		() => hkdfSha256(new Uint8Array(32), new Uint8Array(0), new Uint8Array(0), 1.5),
		RangeError,
	);
	// Negative INTEGER modulus, trailing bytes, indefinite length.
	assert.throws(() =>
		parseRsaPublicKeyDer(Uint8Array.from([0x30, 0x06, 0x02, 0x01, 0x80, 0x02, 0x01, 0x03])),
	);
	assert.throws(() =>
		parseRsaPublicKeyDer(
			Uint8Array.from([0x30, 0x06, 0x02, 0x02, 0x01, 0x01, 0x02, 0x01, 0x03, 0x00]),
		),
	);
	assert.throws(() => parseRsaPublicKeyDer(Uint8Array.from([0x30, 0x80, 0x02, 0x01, 0x03])));
	const key = parseRsaPublicKeyDer(
		Uint8Array.from([0x30, 0x09, 0x02, 0x04, 0x00, 0xc0, 0x01, 0x01, 0x02, 0x01, 0x03]),
	);
	assert.equal(key.exponent, 3n);
});
