import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { clampX25519, E2EE } from "./mod.ts";
import { concatBytes, randomBytes, utf8Encode } from "../core/bytes.ts";
import { aesGcmSivEncrypt } from "../crypto/aes_gcm_siv.ts";
import { x25519PublicKey } from "../crypto/x25519.ts";

// End-to-end Letter Sealing round-trips on the crypto stack
// (X25519 + SHA-256 + AES-GCM / AES-CBC / AES-ECB), with no Buffer,
// node:crypto or external crypto dependency involved.
function makeE2EE(): E2EE {
	return new E2EE({ log: () => {} } as never);
}

async function keyPair(): Promise<{ privKey: Uint8Array; pubKey: Uint8Array }> {
	const privKey = clampX25519(randomBytes(32));
	return { privKey, pubKey: await x25519PublicKey(privKey) };
}

test("E2EE v2 text encrypt/decrypt round-trips between two key pairs", async () => {
	const e2ee = makeE2EE();
	const alice = await keyPair();
	const bob = await keyPair();
	assert.isTrue(await e2ee.verifyE2EEKeyPair(alice.privKey, alice.pubKey));
	assert.isFalse(await e2ee.verifyE2EEKeyPair(alice.privKey, bob.pubKey));

	const shared = await e2ee.generateSharedSecret(alice.privKey, bob.pubKey);
	const chunks = await e2ee.encryptE2EETextMessage(
		3,
		7,
		shared,
		2,
		"hello e2ee",
		"u-bob",
		"u-alice",
	);
	for (const chunk of chunks) assert.isOk(chunk instanceof Uint8Array);

	const decrypted = await e2ee.decryptE2EEMessageV2(
		"u-bob",
		"u-alice",
		chunks,
		bob.privKey,
		alice.pubKey,
		2,
		0,
	);
	assert.equal(decrypted.text, "hello e2ee");

	const tampered = chunks.map((chunk) => Uint8Array.from(chunk));
	tampered[1][0] ^= 1;
	await assertRejects(() =>
		e2ee.decryptE2EEMessageV2("u-bob", "u-alice", tampered, bob.privKey, alice.pubKey, 2, 0),
	);
});

test("E2EE v1 text encrypt/decrypt round-trips", async () => {
	const e2ee = makeE2EE();
	const alice = await keyPair();
	const bob = await keyPair();
	const shared = await e2ee.generateSharedSecret(alice.privKey, bob.pubKey);
	const chunks = await e2ee.encryptE2EETextMessageV1(3, 7, shared, "v1 hello");
	const decrypted = await e2ee.decryptE2EEMessageV1(chunks, bob.privKey, alice.pubKey);
	assert.equal(decrypted.text, "v1 hello");
});

test("decryptEncryptedQrIdentifier unwraps an AES-GCM-SIV QR identifier", async () => {
	const e2ee = makeE2EE();
	const alice = await keyPair();
	const bob = await keyPair();
	const shared = await e2ee.generateSharedSecret(alice.privKey, bob.pubKey);
	const nonce = randomBytes(12);
	const plaintext = utf8Encode("qr-identifier-payload");
	const wire = concatBytes([nonce, await aesGcmSivEncrypt(shared, nonce, plaintext)]);
	assert.deepEqual(
		await e2ee.decryptEncryptedQrIdentifier(wire, bob.privKey, alice.pubKey),
		plaintext,
	);
});
