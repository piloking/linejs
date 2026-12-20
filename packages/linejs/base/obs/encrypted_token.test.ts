import { assert, test } from "vite-plus/test";
import { BaseClient } from "../core/mod.ts";
import { EncryptedAccessTokenManager } from "./token.ts";

interface Captured {
	url: string;
	method: string;
	headers: Headers;
	body: string;
}

function setup(
	respond: (request: Captured, index: number) => Response | Promise<Response>,
	acquire: (featureType: number) => Promise<string> = async (featureType) =>
		`3600\x1eenc-${featureType}-1`,
) {
	const requests: Captured[] = [];
	const base = new BaseClient({
		device: "IOSIPAD",
		endpoint: "legy-jp.line-apps.com",
		fetch: async (request) => {
			const captured: Captured = {
				url: request.url,
				method: request.method,
				headers: request.headers,
				body: await request.clone().text(),
			};
			requests.push(captured);
			return await respond(captured, requests.length - 1);
		},
	});
	base.authToken = "normal-token";
	base.profile = { mid: "u-self" } as NonNullable<BaseClient["profile"]>;
	const acquired: number[] = [];
	base.talk.acquireEncryptedAccessToken = (async (param: { featureType: number }) => {
		acquired.push(param.featureType);
		return await acquire(param.featureType);
	}) as typeof base.talk.acquireEncryptedAccessToken;
	// No backoff sleeps in tests.
	(base.obs as { encryptedTokens: EncryptedAccessTokenManager }).encryptedTokens =
		new EncryptedAccessTokenManager(
			async (featureType) => {
				acquired.push(featureType);
				return await acquire(featureType);
			},
			{ sleep: async () => {} },
		);
	return { base, requests, acquired };
}

test("OBS requests carry the OBS_GENERAL encrypted token, not the normal token", async () => {
	const { base, requests, acquired } = setup(() => new Response("data"));
	const blob = await base.obs.downloadObjectForService({
		obsPath: "talk/m",
		oid: "1",
	});
	assert.deepEqual(await blob.text(), "data");
	assert.deepEqual(acquired, [2]);
	assert.deepEqual(requests[0].headers.get("x-line-access"), "enc-2-1");
	// Cached: a second OBS request does not re-issue.
	await base.obs.downloadObjectForService({ obsPath: "talk/m", oid: "2" });
	assert.deepEqual(acquired, [2]);
	assert.deepEqual(requests[1].headers.get("x-line-access"), "enc-2-1");
});

test("OBS 401 renews the encrypted token and retries once (upload body replayed)", async () => {
	let issued = 0;
	const { base, requests, acquired } = setup(
		(_req, index) =>
			new Response(index === 0 ? "" : "ok", {
				status: index === 0 ? 401 : 200,
				headers: { "x-obs-oid": "42", "x-obs-hash": "hash" },
			}),
		async (featureType) => `3600\x1eenc-${featureType}-${++issued}`,
	);
	const result = await base.obs.uploadObjectForService({
		data: new Blob(["ciphertext"]),
		obsPath: "talk/emi/reqid-x",
	});
	assert.deepEqual(result.objId, "42");
	assert.deepEqual(acquired, [2, 2]);
	assert.deepEqual(requests.length, 2);
	assert.deepEqual(requests[0].headers.get("x-line-access"), "enc-2-1");
	assert.deepEqual(requests[1].headers.get("x-line-access"), "enc-2-2");
	assert.deepEqual(requests[0].body, "ciphertext");
	assert.deepEqual(requests[1].body, "ciphertext");
});

test("playback.obs uses OBS_VIDEO and Cookie: la=", async () => {
	const { base, requests, acquired } = setup(() => new Response("video"));
	await base.obs.downloadObjectForService({
		obsPath: "talk/m/{oid}/playback.obs",
		oid: "1",
	});
	assert.deepEqual(acquired, [1]);
	assert.deepEqual(requests[0].headers.get("x-line-access"), "enc-1-1");
	assert.deepEqual(requests[0].headers.get("cookie"), "la=enc-1-1");
});

test("channel-token OBS requests carry no x-line-access and skip issuance", async () => {
	const { base, requests, acquired } = setup(
		() => new Response("ok", { headers: { "x-obs-oid": "7" } }),
	);
	await base.obs.uploadObjectForService({
		data: new Blob(["image"]),
		obsPath: "myhome/h",
		addHeaders: { "x-line-channeltoken": "channel-token" },
	});
	assert.deepEqual(acquired, []);
	assert.deepEqual(requests[0].headers.get("x-line-access"), null);
	assert.deepEqual(requests[0].headers.get("x-line-channeltoken"), "channel-token");
});

test("issuance failure falls through with the original headers", async () => {
	const { base, requests } = setup(
		() => new Response("data"),
		async () => {
			throw new Error("rpc down");
		},
	);
	const blob = await base.obs.downloadObjectForService({
		obsPath: "talk/m",
		oid: "1",
	});
	assert.deepEqual(await blob.text(), "data");
	// getHeader put the normal token there; it is left untouched.
	assert.deepEqual(requests[0].headers.get("x-line-access"), "normal-token");
});

test("message metadata also uses the encrypted token", async () => {
	const { base, requests, acquired } = setup(() => Response.json({ name: "photo.jpg" }));
	const metadata = await base.obs.getMessageObsMetadata({ messageId: "123" });
	assert.deepEqual(metadata.name, "photo.jpg");
	assert.deepEqual(acquired, [2]);
	assert.deepEqual(requests[0].headers.get("x-line-access"), "enc-2-1");
});
