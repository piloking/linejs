import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { Buffer } from "node:buffer";
import { clampX25519, E2EE, isClampedX25519, x25519Unclamped } from "./mod.ts";

function makeE2EE(logs: unknown[] = []) {
	return new E2EE({
		profile: { mid: "u-self" },
		storage: { get: async () => undefined, set: async () => {}, delete: async () => {} },
		log: (_t: string, d: unknown) => logs.push(d),
		getToType: () => 0,
	} as never);
}

test("C-35 clamp helpers validate length", async () => {
	assert.throws(() => clampX25519(new Uint8Array(31)));
	assert.throws(() => isClampedX25519(new Uint8Array(33)));
	await assertRejects(() => x25519Unclamped(new Uint8Array(31), new Uint8Array(32)));
});

test("C-04 unreadable e2eeInfo throws instead of new-key fallback", async () => {
	const e2ee = makeE2EE();
	await assertRejects(() => e2ee.decodeE2EEKeyV1({ 1: "AAAA" }, new Uint8Array(32)));
	await assertRejects(() => e2ee.decodeE2EEKeyV1("not json", new Uint8Array(32)));
	assert.equal(await e2ee.decodeE2EEKeyV1(undefined, new Uint8Array(32)), undefined);
});

test("C-02 encrypt V2 log carries no plaintext/key", async () => {
	const logs: unknown[] = [];
	const e2ee = makeE2EE(logs);
	await e2ee.encryptE2EEMessageV2(
		Buffer.from("secret-plaintext"),
		new Uint8Array(32).fill(7),
		new Uint8Array(12),
		new Uint8Array(82),
	);
	const text = JSON.stringify(logs);
	assert.isFalse(text.includes("secret-plaintext"));
	assert.isFalse(text.includes("gcmKey"));
});

test("C-09 decrypt entry validates chunks/toType/contentType", async () => {
	const e2ee = makeE2EE();
	await assertRejects(() =>
		e2ee.decryptE2EETextMessage({
			from: "u-a",
			to: "u-self",
			toType: "USER",
			contentType: "NONE",
			contentMetadata: { e2eeVersion: "2" },
			chunks: [],
		} as never),
	);
	await assertRejects(() =>
		e2ee.decryptE2EETextMessage({
			from: "u-a",
			to: "u-self",
			toType: "BOGUS",
			contentType: "NONE",
			contentMetadata: { e2eeVersion: "2" },
			chunks: [
				new Uint8Array(16),
				new Uint8Array(32),
				new Uint8Array(12),
				new Uint8Array(4),
				new Uint8Array(4),
			],
		} as never),
	);
});
