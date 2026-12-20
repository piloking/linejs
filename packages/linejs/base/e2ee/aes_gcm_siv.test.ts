import { assert, test } from "vite-plus/test";
import { E2EE } from "./mod.ts";
import { bytesToHex, hexToBytes } from "../core/bytes.ts";
import { aesGcmSivEncrypt } from "../crypto/aes_gcm_siv.ts";

// RFC 8452 §C.2 test vector: AES-256-GCM-SIV with non-empty AAD.
// key=01000000…, nonce=030000000000000000000000, aad=01, plaintext=0200000000000000
// expected ciphertext+tag = 1de22967237a8132… (full value below).  This used
// to exercise @noble/ciphers directly; it now pins the in-house
// implementation through the public E2EE entry point.
test("AES-GCM-SIV: RFC 8452 §C.2 vector round-trips", async () => {
	const key = hexToBytes("0100000000000000000000000000000000000000000000000000000000000000");
	const nonce = hexToBytes("030000000000000000000000");
	const aad = hexToBytes("01");
	const plaintext = hexToBytes("0200000000000000");

	const ct = await aesGcmSivEncrypt(key, nonce, plaintext, aad);
	assert.equal(bytesToHex(ct), "1de22967237a813291213f267e3b452f02d01ae33e4ec854");

	const e2ee = new E2EE({ log: () => {} } as never);
	assert.deepEqual(await e2ee.decryptAESGCMSIV(key, nonce, ct, aad), plaintext);
});
