import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { LineObs } from "./mod.ts";
import { MimeType } from "./mime.ts";
import { EncryptedAccessTokenManager, parseEncryptedAccessToken } from "./token.ts";

function stubObs(responses: Response[]) {
	const urls: string[] = [];
	const client = {
		authToken: "token",
		request: { systemType: "TEST", getHeader: () => ({ "x-line-access": "normal" }) },
		talk: { acquireEncryptedAccessToken: async () => "3600\x1eenc-token" },
		log() {},
		fetch(url: string) {
			urls.push(url);
			return Promise.resolve(responses.shift() ?? new Response(null, { status: 500 }));
		},
	};
	return { obs: new LineObs(client as never), urls };
}

test("C-01 upload HTTP error / missing oid is not success", async () => {
	const { obs } = stubObs([new Response("err", { status: 500 })]);
	await assertRejects(() =>
		obs.uploadObjectForService({ data: new Blob(["x"]), obsPath: "talk/emi/1" }),
	);
	const { obs: obs2 } = stubObs([new Response("ok", { status: 200 })]);
	await assertRejects(() =>
		obs2.uploadObjectForService({ data: new Blob(["x"]), obsPath: "talk/emi/1" }),
	);
});

test("C-21 messageId is path-encoded", () => {
	const { obs } = stubObs([]);
	assert.isOk(obs.getMessageDataUrl("../evil?x=1").includes("..%2Fevil%3Fx%3D1"));
});

test("C-25 uploadObjTalk validates duration and does not consume reqseq with oid", async () => {
	const { obs } = stubObs([new Response("ok", { headers: { "x-obs-oid": "1" } })]);
	await assertRejects(() =>
		obs.uploadObjTalk(
			"u1",
			"audio",
			new Blob(["x"], { type: "audio/mpeg" }),
			undefined,
			undefined,
			Number.NaN,
		),
	);
});

test("obs token: clear supersedes in-flight, ttl strict, maxAttempts validated", async () => {
	assert.throws(() => parseEncryptedAccessToken("1.5\x1etok"));
	assert.throws(() => new EncryptedAccessTokenManager(async () => "1\x1et", { maxAttempts: 0 }));
	let release!: (v: string) => void;
	const mgr = new EncryptedAccessTokenManager(
		() =>
			new Promise<string>((r) => {
				release = r;
			}),
		{ sleep: async () => {} },
	);
	const pending = mgr.get(2);
	mgr.clear();
	release("3600\x1estale");
	await assertRejects(() => pending);
});

test("mime corrections and modern types", () => {
	assert.equal(MimeType["application/octet-stream"], "bin");
	assert.equal(MimeType["image/svg+xml"], "svg");
	assert.equal(MimeType["audio/mpeg"], "mp3");
	assert.equal(MimeType["image/webp"], "webp");
	assert.equal(MimeType["video/x-matroska"], "mkv");
});
