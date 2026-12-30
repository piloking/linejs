import { assert, test } from "vite-plus/test";
import {
	buildE2EEV2Nonce,
	clampX25519,
	E2EE,
	e2eeSpecVersionFromMetadata,
	validateE2EEPlaintextJson,
} from "./mod.ts";
import { bytesToBase64, concatBytes, randomBytes, utf8Encode } from "../core/bytes.ts";
import { aesCbcEncrypt } from "../crypto/aes.ts";
import { x25519PublicKey } from "../crypto/x25519.ts";

// Letter Sealing behaviour aligned with the LINE Android 26.18.2 spec
// extraction: V2 sequence-number nonces, fixed 82-byte AAD, V1 signature
// verification, UNKNOWN e2eeVersion handling, usable-info driven
// spec/contentType selection, no silent plaintext fallback, and strict
// plaintext JSON validation.

const SELF_MID = "u" + "a".repeat(32);
const PEER_MID = "u" + "b".repeat(32);
const GROUP_MID = "c" + "c".repeat(32);

async function keyPair(): Promise<{ privKey: Uint8Array; pubKey: Uint8Array }> {
	const privKey = clampX25519(randomBytes(32));
	return { privKey, pubKey: await x25519PublicKey(privKey) };
}

function memoryStorage(store = new Map<string, any>()) {
	return {
		store,
		get: (key: string) => Promise.resolve(store.get(key) ?? null),
		set: (key: string, value: string) => {
			store.set(key, value);
			return Promise.resolve();
		},
	};
}

async function assertRejectsWith(run: () => Promise<unknown>, pattern?: RegExp): Promise<void> {
	try {
		await run();
	} catch (error) {
		if (pattern) assert.match(String(error), pattern);
		return;
	}
	assert.fail("expected rejection");
}

function nonceSequence(nonce: Uint8Array): bigint {
	return new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength).getBigInt64(0);
}

test("V2 nonce is int64BE sequenceNumber || 4 random bytes (#26)", async () => {
	const nonce = buildE2EEV2Nonce(1n);
	assert.equal(nonce.length, 12);
	assert.deepEqual([...nonce.subarray(0, 8)], [0, 0, 0, 0, 0, 0, 0, 1]);
	assert.equal(nonceSequence(buildE2EEV2Nonce((1n << 63n) - 1n)), (1n << 63n) - 1n);
	assert.throws(() => buildE2EEV2Nonce(1n << 63n));
	assert.throws(() => buildE2EEV2Nonce(-1n));
});

test("V2 encrypt bumps a per-destination sequence number (#26)", async () => {
	const e2ee = new E2EE({ log: () => {} } as never);
	const alice = await keyPair();
	const bob = await keyPair();
	const shared = await e2ee.generateSharedSecret(alice.privKey, bob.pubKey);
	const first = await e2ee.encryptE2EETextMessage(3, 7, shared, 2, "one", PEER_MID, SELF_MID);
	const second = await e2ee.encryptE2EETextMessage(3, 7, shared, 2, "two", PEER_MID, SELF_MID);
	const other = await e2ee.encryptE2EETextMessage(3, 7, shared, 2, "x", GROUP_MID, SELF_MID);
	assert.equal(nonceSequence(first[2]), 1n);
	assert.equal(nonceSequence(second[2]), 2n);
	assert.equal(nonceSequence(other[2]), 1n);
});

test("sequence number persists via storage, pre-increments and wraps (#26)", async () => {
	const storage = memoryStorage();
	const make = () => new E2EE({ log: () => {}, storage } as never);
	assert.equal(await make().nextE2EESequenceNumber(PEER_MID), 1n);
	assert.equal(storage.store.get(`e2eeSequenceNumbers:${PEER_MID}`), "1");
	// A new instance (restart) continues from the persisted value.
	assert.equal(await make().nextE2EESequenceNumber(PEER_MID), 2n);

	storage.store.set(`e2eeSequenceNumbers:${PEER_MID}`, ((1n << 63n) - 1n).toString());
	assert.equal(await make().nextE2EESequenceNumber(PEER_MID), 0n);
	assert.equal(storage.store.get(`e2eeSequenceNumbers:${PEER_MID}`), "0");

	storage.store.set(`e2eeSequenceNumbers:${PEER_MID}`, "not-a-number");
	await assertRejectsWith(() => make().nextE2EESequenceNumber(PEER_MID), /corrupt/);

	const e2ee = make();
	storage.store.delete(`e2eeSequenceNumbers:${GROUP_MID}`);
	const concurrent = await Promise.all(
		Array.from({ length: 5 }, () => e2ee.nextE2EESequenceNumber(GROUP_MID)),
	);
	assert.deepEqual([...concurrent].sort(), [1n, 2n, 3n, 4n, 5n]);
});

test("generateAAD builds the fixed 82-byte buffer (#27)", async () => {
	const e2ee = new E2EE({ log: () => {} } as never);
	// Real 33-byte MIDs: identical to the old variable-length concatenation.
	const aad = e2ee.generateAAD(PEER_MID, SELF_MID, 3, 7, 2, 0);
	assert.equal(aad.length, 82);
	assert.deepEqual(
		aad,
		concatBytes([
			utf8Encode(PEER_MID),
			utf8Encode(SELF_MID),
			e2ee.getIntBytes(3),
			e2ee.getIntBytes(7),
			e2ee.getIntBytes(2),
			e2ee.getIntBytes(0),
		]),
	);
	// Short MIDs: ints follow the MIDs immediately, zeros pad the tail.
	const short = e2ee.generateAAD("u-bob", "u-alice", 3, 7, 2, 0);
	assert.equal(short.length, 82);
	assert.deepEqual(short.subarray(0, 12), utf8Encode("u-bob" + "u-alice"));
	assert.deepEqual(short.subarray(12, 16), e2ee.getIntBytes(3));
	assert.isTrue(short.subarray(28).every((byte) => byte === 0));
	// Overlong MIDs overflow the apps' ByteBuffer; we throw instead of
	// emitting an AAD no official client can reproduce.
	assert.throws(() => e2ee.generateAAD("u" + "x".repeat(40), SELF_MID, 3, 7, 2, 0));
});

test("V2 decrypt still reads legacy variable-length AAD messages (#27)", async () => {
	const e2ee = new E2EE({ log: () => {} } as never);
	const alice = await keyPair();
	const bob = await keyPair();
	const shared = await e2ee.generateSharedSecret(alice.privKey, bob.pubKey);
	// Craft a message the pre-82-byte linejs way, with short MIDs.
	const salt = randomBytes(16);
	const gcmKey = await e2ee.getSHA256Sum(shared, salt, "Key");
	const nonce = randomBytes(12);
	const legacyAad = concatBytes([
		utf8Encode("u-bob"),
		utf8Encode("u-alice"),
		e2ee.getIntBytes(3),
		e2ee.getIntBytes(7),
		e2ee.getIntBytes(2),
		e2ee.getIntBytes(0),
	]);
	const body = await e2ee.encryptE2EEMessageV2(
		utf8Encode(JSON.stringify({ text: "legacy aad" })),
		gcmKey,
		nonce,
		legacyAad,
	);
	const chunks = [salt, body, nonce, e2ee.getIntBytes(3), e2ee.getIntBytes(7)];
	const decrypted = await e2ee.decryptE2EEMessageV2(
		"u-bob",
		"u-alice",
		chunks,
		bob.privKey,
		alice.pubKey,
		2,
		0,
	);
	assert.equal(decrypted.text, "legacy aad");
});

test("V1 decrypt verifies the ECB signature before decrypting (#28)", async () => {
	const e2ee = new E2EE({ log: () => {} } as never);
	const alice = await keyPair();
	const bob = await keyPair();
	const shared = await e2ee.generateSharedSecret(alice.privKey, bob.pubKey);
	const chunks = await e2ee.encryptE2EETextMessageV1(3, 7, shared, "signed");

	const badSign = chunks.map((chunk) => Uint8Array.from(chunk));
	badSign[2][0] ^= 1;
	await assertRejectsWith(
		() => e2ee.decryptE2EEMessageV1(badSign, bob.privKey, alice.pubKey),
		/signature verification failed/,
	);

	const badBody = chunks.map((chunk) => Uint8Array.from(chunk));
	badBody[1][0] ^= 1;
	await assertRejectsWith(
		() => e2ee.decryptE2EEMessageV1(badBody, bob.privKey, alice.pubKey),
		/signature verification failed/,
	);

	const shortSign = [...chunks];
	shortSign[2] = new Uint8Array(8);
	await assertRejectsWith(() => e2ee.decryptE2EEMessageV1(shortSign, bob.privKey, alice.pubKey));

	assert.equal((await e2ee.decryptE2EEMessageV1(chunks, bob.privKey, alice.pubKey)).text, "signed");
});

test("e2eeVersion parsing: only decimal 1/2 are known (#29)", async () => {
	assert.equal(e2eeSpecVersionFromMetadata({ e2eeVersion: "1" }), 1);
	assert.equal(e2eeSpecVersionFromMetadata({ e2eeVersion: "2" }), 2);
	assert.equal(e2eeSpecVersionFromMetadata({ e2eeVersion: "02" }), 2);
	assert.equal(e2eeSpecVersionFromMetadata({}), undefined);
	assert.equal(e2eeSpecVersionFromMetadata({ e2eeVersion: "" }), undefined);
	assert.equal(e2eeSpecVersionFromMetadata({ e2eeVersion: "3" }), undefined);
	assert.equal(e2eeSpecVersionFromMetadata({ e2eeVersion: "-1" }), undefined);
	assert.equal(e2eeSpecVersionFromMetadata({ e2eeVersion: "2x" }), undefined);
	assert.equal(e2eeSpecVersionFromMetadata(undefined), undefined);
});

test("UNKNOWN e2eeVersion is not decrypted and not assumed to be 2 (#29)", async () => {
	const e2ee = new E2EE({ profile: { mid: SELF_MID }, log: () => {} } as never);
	const chunks = [
		randomBytes(16),
		randomBytes(32),
		randomBytes(12),
		randomBytes(4),
		randomBytes(4),
	];
	for (const contentMetadata of [{}, { e2eeVersion: "3" }]) {
		const message = {
			from: PEER_MID,
			to: SELF_MID,
			toType: 0,
			contentType: 0,
			contentMetadata,
			chunks,
		} as never;
		// Top-level decrypt leaves the message untouched, like the apps.
		const out = await e2ee.decryptE2EEMessage(message);
		assert.equal(out, message);
		assert.equal((out as { text?: string }).text, undefined);
		// Explicit decrypt entry points throw instead of guessing V2/V1.
		await assertRejectsWith(() => e2ee.decryptE2EETextMessage(message), /e2eeVersion/);
		await assertRejectsWith(() => e2ee.decryptE2EEDataMessage(message), /e2eeVersion/);
	}
	// Fewer than 5 chunks is likewise left alone.
	const short = {
		from: PEER_MID,
		to: SELF_MID,
		toType: 0,
		contentType: 0,
		contentMetadata: { e2eeVersion: "2" },
		chunks: chunks.slice(0, 4),
	} as never;
	assert.equal(await e2ee.decryptE2EEMessage(short), short);
});

interface StubOptions {
	negotiation?: unknown;
	groupSharedKey?: unknown;
}

async function makeClientE2EE(options: StubOptions = {}) {
	const alice = await keyPair();
	const bob = await keyPair();
	const storage = memoryStorage();
	storage.store.set(`e2eeKeys:${SELF_MID}`, {
		keyId: 3,
		privKey: bytesToBase64(alice.privKey),
		pubKey: bytesToBase64(alice.pubKey),
	});
	storage.store.set("e2eeKeys:3", {
		keyId: 3,
		privKey: bytesToBase64(alice.privKey),
		pubKey: bytesToBase64(alice.pubKey),
	});
	const e2ee = new E2EE({
		profile: { mid: SELF_MID },
		storage,
		getToType: (mid: string) => (mid.startsWith("u") ? 0 : 2),
		talk: {
			negotiateE2EEPublicKey: () =>
				Promise.resolve(
					options.negotiation ?? {
						allowedTypes: [0, 1, 2, 14, 15],
						publicKey: { keyId: 7, keyData: bob.pubKey },
						specVersion: 2,
					},
				),
			getLastE2EEGroupSharedKey: () => Promise.resolve(options.groupSharedKey),
			getE2EEPublicKeys: () => Promise.resolve([]),
		},
		log: () => {},
	} as never);
	return { e2ee, alice, bob, storage };
}

test("encryptE2EEMessage 1:1 uses negotiated spec, persists sequence + usable info (#26/#30)", async () => {
	const { e2ee, alice, bob, storage } = await makeClientE2EE();
	const chunks = await e2ee.encryptE2EEMessage(PEER_MID, "hello");
	assert.equal(nonceSequence(chunks[2]), 1n);
	assert.equal(storage.store.get(`e2eeSequenceNumbers:${PEER_MID}`), "1");
	assert.deepEqual(await e2ee.getE2EEUsableInfo(PEER_MID), {
		currentKeyId: 7,
		specVersion: 2,
		allowedTypes: [0, 1, 2, 14, 15],
	});
	const second = await e2ee.encryptE2EEMessage(PEER_MID, "again");
	assert.equal(nonceSequence(second[2]), 2n);
	const decrypted = await e2ee.decryptE2EEMessageV2(
		PEER_MID,
		SELF_MID,
		chunks,
		bob.privKey,
		alice.pubKey,
		2,
		0,
	);
	assert.equal(decrypted.text, "hello");
});

test("negotiated V1 produces V1 chunks for 1:1 text (#30)", async () => {
	const bob = await keyPair();
	const { e2ee, alice } = await makeClientE2EE({
		negotiation: {
			allowedTypes: [0],
			publicKey: { keyId: 7, keyData: bob.pubKey },
			specVersion: 1,
		},
	});
	const chunks = await e2ee.encryptE2EEMessage(PEER_MID, "v1 peer");
	assert.equal(chunks[0].length, 8);
	assert.equal(chunks[2].length, 16);
	assert.equal(
		(await e2ee.decryptE2EEMessageV1(chunks, bob.privKey, alice.pubKey)).text,
		"v1 peer",
	);
});

test("unusable negotiation throws instead of plaintext fallback (#30/#31)", async () => {
	const bob = await keyPair();
	for (const negotiation of [
		{ allowedTypes: [], specVersion: -1 },
		{ allowedTypes: [0], publicKey: { keyId: 7, keyData: bob.pubKey }, specVersion: 3 },
		{ allowedTypes: [0], specVersion: 2 },
		// Text (NONE) not in the allowed set.
		{ allowedTypes: [1], publicKey: { keyId: 7, keyData: bob.pubKey }, specVersion: 2 },
	]) {
		const { e2ee } = await makeClientE2EE({ negotiation });
		await assertRejectsWith(() => e2ee.encryptE2EEMessage(PEER_MID, "secret"));
	}
	// Empty allowedTypes means "not recorded" (mocks/old storages), not
	// "nothing allowed", and does not block encryption.
	const { e2ee } = await makeClientE2EE({
		negotiation: {
			allowedTypes: [],
			publicKey: { keyId: 7, keyData: bob.pubKey },
			specVersion: 2,
		},
	});
	assert.equal((await e2ee.encryptE2EEMessage(PEER_MID, "ok")).length, 5);
});

async function groupSharedKeyFixture(
	e2ee: E2EE,
	alice: { privKey: Uint8Array; pubKey: Uint8Array },
	specVersion: number,
	allowedTypes: number[],
) {
	const groupPrivKey = clampX25519(randomBytes(32));
	const wrapSecret = await e2ee.generateSharedSecret(alice.privKey, alice.pubKey);
	const encryptedSharedKey = await aesCbcEncrypt(
		await e2ee.getSHA256Sum(wrapSecret, "Key"),
		e2ee.xor(await e2ee.getSHA256Sum(wrapSecret, "IV")),
		groupPrivKey,
	);
	return {
		groupPrivKey,
		response: {
			keyVersion: 2,
			groupKeyId: 9,
			creator: SELF_MID,
			creatorKeyId: 3,
			receiver: SELF_MID,
			receiverKeyId: 3,
			encryptedSharedKey,
			allowedTypes,
			specVersion,
		},
	};
}

test("group spec/allowedTypes come from the shared-key response (#30)", async () => {
	// The creator public key lookup is served from the local cache.
	const seedCreatorCache = (storage: ReturnType<typeof memoryStorage>, alicePub: Uint8Array) =>
		storage.store.set(`e2eePublicKeys:${SELF_MID}:3`, bytesToBase64(alicePub));

	const v1 = await makeClientE2EE();
	const fixture = await groupSharedKeyFixture(v1.e2ee, v1.alice, 1, [0]);
	seedCreatorCache(v1.storage, v1.alice.pubKey);
	(v1.e2ee.client.talk as { getLastE2EEGroupSharedKey: unknown }).getLastE2EEGroupSharedKey = () =>
		Promise.resolve(fixture.response);
	// Default caller specVersion is 2, but the group usable info says 1.
	const chunks = await v1.e2ee.encryptE2EEMessage(GROUP_MID, "group v1");
	assert.equal(chunks[0].length, 8);
	assert.equal(chunks[2].length, 16);
	assert.equal(
		(await v1.e2ee.decryptE2EEMessageV1(chunks, fixture.groupPrivKey, v1.alice.pubKey, true)).text,
		"group v1",
	);
	assert.deepEqual(await v1.e2ee.getE2EEUsableInfo(GROUP_MID), {
		currentKeyId: 9,
		specVersion: 1,
		allowedTypes: [0],
	});

	for (const [specVersion, allowedTypes] of [
		[-1, [0]],
		[2, [1]],
	] as const) {
		const ctx = await makeClientE2EE();
		const bad = await groupSharedKeyFixture(ctx.e2ee, ctx.alice, specVersion, [...allowedTypes]);
		seedCreatorCache(ctx.storage, ctx.alice.pubKey);
		(ctx.e2ee.client.talk as { getLastE2EEGroupSharedKey: unknown }).getLastE2EEGroupSharedKey =
			() => Promise.resolve(bad.response);
		await assertRejectsWith(() => ctx.e2ee.encryptE2EEMessage(GROUP_MID, "secret"));
	}
});

test("helpers dispatch on specVersion and reject unknown specs (#30/#31)", async () => {
	const e2ee = new E2EE({ log: () => {} } as never);
	const alice = await keyPair();
	const bob = await keyPair();
	const shared = await e2ee.generateSharedSecret(alice.privKey, bob.pubKey);

	const dataChunks = await e2ee.encryptE2EEMessageByData(
		3,
		7,
		shared,
		1,
		{ keyMaterial: "km" },
		PEER_MID,
		SELF_MID,
		1,
	);
	assert.equal(dataChunks[0].length, 8);
	assert.equal(
		(await e2ee.decryptE2EEMessageV1(dataChunks, bob.privKey, alice.pubKey)).keyMaterial,
		"km",
	);

	const locationChunks = await e2ee.encryptE2EELocationMessage(
		3,
		7,
		shared,
		1,
		{ latitude: 35, longitude: 139 } as never,
		PEER_MID,
		SELF_MID,
	);
	assert.equal(
		(await e2ee.decryptE2EEMessageV1(locationChunks, bob.privKey, alice.pubKey)).location.latitude,
		35,
	);

	await assertRejectsWith(() =>
		e2ee.encryptE2EETextMessage(3, 7, shared, 3, "x", PEER_MID, SELF_MID),
	);
	await assertRejectsWith(() =>
		e2ee.encryptE2EEMessageByData(3, 7, shared, -1, {}, PEER_MID, SELF_MID, 0),
	);
});

test("strict plaintext JSON validation (#32)", async () => {
	// Ordinary plaintext, including /, # and ' inside strings, is fine.
	validateE2EEPlaintextJson(JSON.stringify({ text: 'a/b # it\'s "fine" \\ ok' }));
	validateE2EEPlaintextJson('{"a": "b", "c": [1, {"d": "e"}], "f": null}');
	validateE2EEPlaintextJson("[".repeat(64) + "]".repeat(64));

	assert.throws(() => validateE2EEPlaintextJson("[".repeat(65) + "]".repeat(65)), /depth/);
	assert.throws(() => validateE2EEPlaintextJson("{'text': 'x'}"), /non-standard/);
	assert.throws(() => validateE2EEPlaintextJson('{"text": "x"} # comment'), /non-standard/);
	assert.throws(() => validateE2EEPlaintextJson('{"text": "x"} // comment'), /non-standard/);
	assert.throws(() => validateE2EEPlaintextJson('{"a": "b" "c"}'), /quote outside/);
	assert.throws(() => validateE2EEPlaintextJson('{"a": 1 "b"}'), /quote outside/);
});

test("decrypt rejects non-standard plaintext JSON before parsing (#32)", async () => {
	const e2ee = new E2EE({ log: () => {} } as never);
	const alice = await keyPair();
	const bob = await keyPair();
	const shared = await e2ee.generateSharedSecret(alice.privKey, bob.pubKey);
	const salt = randomBytes(16);
	const gcmKey = await e2ee.getSHA256Sum(shared, salt, "Key");
	const nonce = buildE2EEV2Nonce(1n);
	const aad = e2ee.generateAAD(PEER_MID, SELF_MID, 3, 7, 2, 0);
	// Valid GCM, but the plaintext uses single quotes org.json would accept.
	const body = await e2ee.encryptE2EEMessageV2(utf8Encode("{'text': 'x'}"), gcmKey, nonce, aad);
	const chunks = [salt, body, nonce, e2ee.getIntBytes(3), e2ee.getIntBytes(7)];
	await assertRejectsWith(
		() => e2ee.decryptE2EEMessageV2(PEER_MID, SELF_MID, chunks, bob.privKey, alice.pubKey, 2, 0),
		/non-standard JSON/,
	);

	// The same characters inside a proper JSON string round-trip fine.
	const ok = await e2ee.encryptE2EETextMessage(3, 7, shared, 2, "a/b # 'x'", PEER_MID, SELF_MID);
	assert.equal(
		(await e2ee.decryptE2EEMessageV2(PEER_MID, SELF_MID, ok, bob.privKey, alice.pubKey, 2, 0)).text,
		"a/b # 'x'",
	);
});
