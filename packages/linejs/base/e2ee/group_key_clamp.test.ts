import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import { x25519 } from "../crypto/x25519.ts";
import { bytesToBase64 } from "../core/bytes.ts";
import { createStruct } from "../thrift/mod.ts";
import { clampX25519, E2EE, isClampedX25519, x25519Unclamped } from "./mod.ts";

// #301: the LINE apps run X25519 over all 256 bits of a group key without
// clamping. linejs used to register unclamped random group keys, so the apps
// and linejs derived different message keys from the same group key.

const BASE = Buffer.alloc(32);
BASE[0] = 9;

function unclampedKey(): Buffer {
	for (;;) {
		const key = crypto.randomBytes(32);
		if (!isClampedX25519(key)) return key;
	}
}

test("x25519Unclamped — RFC 7748 vector on a clamped scalar", async () => {
	const scalar = clampX25519(
		Buffer.from("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4", "hex"),
	);
	const u = Buffer.from("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c", "hex");
	assert.deepEqual(
		Buffer.from(await x25519Unclamped(scalar, u)).toString("hex"),
		"c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552",
	);
});

test("x25519Unclamped — equals X25519 for clamped keys", async () => {
	for (let i = 0; i < 8; i++) {
		const priv = clampX25519(crypto.randomBytes(32));
		const pub = await x25519(clampX25519(crypto.randomBytes(32)), BASE);
		assert.deepEqual(await x25519Unclamped(priv, pub), await x25519(priv, pub));
	}
});

test("x25519Unclamped — an unclamped key agrees with its unclamped public key", async () => {
	const groupKey = unclampedKey();
	const member = clampX25519(crypto.randomBytes(32));
	const memberPub = await x25519(member, BASE);
	const groupPub = await x25519Unclamped(groupKey, BASE);
	const fromGroup = await x25519Unclamped(groupKey, memberPub);
	assert.deepEqual(fromGroup, await x25519(member, groupPub));
	assert.notDeepEqual(fromGroup, await x25519(groupKey, memberPub));
});

function fakeE2EE(store = new Map<string, any>(), talk: Record<string, unknown> = {}) {
	const base = {
		profile: { mid: "u-self" },
		storage: {
			get: (k: string) => Promise.resolve(store.get(k) ?? null),
			set: (k: string, v: string) => (store.set(k, v), Promise.resolve()),
		},
		talk,
		log() {},
	};
	return new E2EE(base as never);
}

async function groupMessage(
	e2ee: E2EE,
	secret: Uint8Array,
	aad: Uint8Array,
	text: string,
): Promise<Uint8Array[]> {
	const salt = crypto.randomBytes(16);
	const nonce = crypto.randomBytes(12);
	const gcmKey = await e2ee.getSHA256Sum(Buffer.from(secret), salt, "Key");
	const body = await e2ee.encryptE2EEMessageV2(
		Buffer.from(JSON.stringify({ text })),
		gcmKey,
		nonce,
		aad,
	);
	return [salt, body, nonce, Buffer.from([0, 0, 0, 3]), Buffer.from([0, 0, 0, 7])];
}

test("decryptE2EEMessageV2 — an unclamped group key reads both conventions", async () => {
	const e2ee = fakeE2EE();
	const groupKey = unclampedKey();
	const senderPub = Buffer.from(await x25519(clampX25519(crypto.randomBytes(32)), BASE));
	const aad = e2ee.generateAAD("c-group", "u-sender", 3, 7, 2, 0);

	// Sent by a LINE app: the raw 256-bit ladder.
	const fromApp = await groupMessage(e2ee, await x25519Unclamped(groupKey, senderPub), aad, "app");
	// Sent by linejs before #301: clamped X25519.
	const fromLinejs = await groupMessage(e2ee, await x25519(groupKey, senderPub), aad, "linejs");

	const read = async (chunks: Uint8Array[], isGroupKey: boolean) =>
		(
			await e2ee.decryptE2EEMessageV2(
				"c-group",
				"u-sender",
				chunks,
				groupKey,
				senderPub,
				2,
				0,
				isGroupKey,
			)
		).text;
	assert.strictEqual(await read(fromApp, true), "app");
	assert.strictEqual(await read(fromLinejs, true), "linejs");
	await assertRejects(() => read(fromApp, false));
});

test("tryRegisterE2EEGroupKey — registers a clamped group key", async () => {
	const store = new Map<string, any>();
	const self = clampX25519(crypto.randomBytes(32));
	const selfPub = Buffer.from(await x25519(self, BASE));
	store.set("e2eeKeys:5", { privKey: bytesToBase64(self), pubKey: selfPub.toString("base64") });
	let registered: { members: string[]; encryptedSharedKeys: Uint8Array[] } | undefined;
	const e2ee = fakeE2EE(store, {
		getLastE2EEPublicKeys: () =>
			Promise.resolve(
				new Map([["u-self", createStruct("Pb1_C13097n4", { keyId: 5, keyData: selfPub })]]),
			),
		registerE2EEGroupKey: (args: typeof registered) => ((registered = args), Promise.resolve({})),
	});

	for (let i = 0; i < 8; i++) {
		await e2ee.tryRegisterE2EEGroupKey("c-group");
		const secret = Buffer.from(await e2ee.generateSharedSecret(self, selfPub));
		const decipher = crypto.createDecipheriv(
			"aes-256-cbc",
			await e2ee.getSHA256Sum(secret, "Key"),
			e2ee.xor(await e2ee.getSHA256Sum(secret, "IV")),
		);
		const groupKey = Buffer.concat([
			decipher.update(registered!.encryptedSharedKeys[0]),
			decipher.final(),
		]);
		assert.isTrue(isClampedX25519(groupKey));
	}
});
