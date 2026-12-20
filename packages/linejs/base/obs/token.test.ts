import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import {
	EncryptedAccessTokenManager,
	encryptedTokenMarginSeconds,
	parseEncryptedAccessToken,
} from "./token.ts";

test("parseEncryptedAccessToken parses <ttl>\\x1e<token>, token is the remainder", () => {
	assert.deepEqual(parseEncryptedAccessToken("3600\x1eabc\x1fdef"), {
		ttlSeconds: 3600,
		token: "abc\x1fdef",
	});
});

test("parseEncryptedAccessToken rejects malformed responses", () => {
	for (const raw of ["", "no-separator", "\x1etoken", "3600\x1e", "x\x1etoken", "0\x1etoken"]) {
		let threw = false;
		try {
			parseEncryptedAccessToken(raw);
		} catch (error) {
			threw = /format/.test(String(error));
		}
		assert.isOk(threw, `expected format error for ${JSON.stringify(raw)}`);
	}
});

test("encryptedTokenMarginSeconds is max(30, min(600, ttl/20)) like Android", () => {
	assert.deepEqual(encryptedTokenMarginSeconds(100), 30);
	assert.deepEqual(encryptedTokenMarginSeconds(3600), 180);
	assert.deepEqual(encryptedTokenMarginSeconds(86400), 600);
});

test("manager caches inside the refresh window and re-issues after ttl-margin", async () => {
	let now = 0;
	let issued = 0;
	const manager = new EncryptedAccessTokenManager(async () => `3600\x1etok-${++issued}`, {
		now: () => now,
		sleep: async () => {},
	});
	assert.deepEqual(await manager.get(), "tok-1");
	now = (3600 - 180 - 1) * 1000;
	assert.deepEqual(await manager.get(), "tok-1");
	now = (3600 - 180) * 1000;
	assert.deepEqual(await manager.get(), "tok-2");
	assert.deepEqual(issued, 2);
});

test("manager single-flights concurrent requests per featureType", async () => {
	let issued = 0;
	const manager = new EncryptedAccessTokenManager(
		async (featureType) => {
			issued++;
			await new Promise((r) => setTimeout(r, 5));
			return `3600\x1etok-${featureType}-${issued}`;
		},
		{ sleep: async () => {} },
	);
	const [a, b, c] = await Promise.all([manager.get(2), manager.get(2), manager.get(1)]);
	assert.deepEqual(a, b);
	assert.isOk(c !== a);
	assert.deepEqual(issued, 2);
});

test("manager retries up to 3 attempts, then falls back to the stale cache", async () => {
	let now = 0;
	let fail = false;
	let calls = 0;
	const manager = new EncryptedAccessTokenManager(
		async () => {
			calls++;
			if (fail) throw new Error("rpc down");
			return "3600\x1etok-1";
		},
		{ now: () => now, sleep: async () => {} },
	);
	assert.deepEqual(await manager.get(), "tok-1");
	now = 3600 * 1000;
	fail = true;
	assert.deepEqual(await manager.get(), "tok-1");
	assert.deepEqual(calls, 1 + 3);
});

test("manager throws with no cache; renew forces re-issue; clear drops cache", async () => {
	let issued = 0;
	let fail = true;
	const manager = new EncryptedAccessTokenManager(
		async () => {
			if (fail) throw new Error("rpc down");
			return `3600\x1etok-${++issued}`;
		},
		{ sleep: async () => {} },
	);
	await assertRejects(() => manager.get());
	fail = false;
	assert.deepEqual(await manager.get(), "tok-1");
	assert.deepEqual(await manager.renew(), "tok-2");
	manager.clear();
	assert.deepEqual(await manager.get(), "tok-3");
});
