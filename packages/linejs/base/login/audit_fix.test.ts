import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { Login } from "./mod.ts";
import { getRSACrypto } from "./rsa-verify.ts";

test("C-18 RSA key validation and no plaintext in result", async () => {
	await assertRejects(() => getRSACrypto("msg", { nvalue: "zz", evalue: "10001" } as never));
	await assertRejects(() => getRSACrypto("msg", {} as never));
	// 512-bit-ish modulus with leading zeros: size from modulus value.
	const n = "00" + "ab".repeat(64);
	const out = await getRSACrypto("msg", { nvalue: n, evalue: "10001", keynm: "k" } as never);
	assert.isOk(out.credentials.length > 0);
	assert.isFalse("message" in out);
	assert.isFalse("keyname" in out);
});

test("C-16 poll params validated, C-38 cert type checked", async () => {
	const stored = new Map<string, unknown>([
		["cert:a@example.com", 123],
		["qrCert", null],
	]);
	const login = new Login({
		storage: {
			get: async (k: string) => stored.get(k),
			set: async (k: string, v: unknown) => {
				stored.set(k, v);
			},
			delete: async (k: string) => {
				stored.delete(k);
			},
		},
		request: { request: async () => ({}) },
	} as never);
	await assertRejects(() => login.checkQrCodeVerified("s", 0, 30));
	await assertRejects(() => login.checkPinCodeVerified("s", 1, Number.NaN));
	assert.equal(await login.getCert("a@example.com"), undefined);
	assert.equal(await login.getQrCert(), undefined);
	await login.registerCert(null, "a@example.com");
	assert.isFalse(stored.has("cert:a@example.com"));
});
