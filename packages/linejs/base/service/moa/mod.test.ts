import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../../test/assert.ts";
import { BaseClient, InternalError } from "../../core/mod.ts";
import { buildMoaUrl, MOA_CHANNEL_ID, MoaService } from "./mod.ts";

test("buildMoaUrl prepends LEGY host and /ext/album prefix", () => {
	assert.deepEqual(
		buildMoaUrl("legy.line-apps.com", "/moa/v2/albums", {}),
		"https://legy.line-apps.com/ext/album/moa/v2/albums",
	);
});

test("buildMoaUrl encodes params and joins with ?", () => {
	assert.deepEqual(
		buildMoaUrl("legy.line-apps.com", "/moa/v2/albums", {
			cursor: "",
			orderBy: "createTimeDesc",
			include: "",
		}),
		"https://legy.line-apps.com/ext/album/moa/v2/albums?cursor=&orderBy=createTimeDesc&include=",
	);
});

test("buildMoaUrl drops undefined values", () => {
	assert.deepEqual(
		buildMoaUrl("legy.line-apps.com", "/api/v6/albums/42/photos", {
			cursor: "",
			pageSize: 100,
			filterType: "",
			targetUser: undefined,
		}),
		"https://legy.line-apps.com/ext/album/api/v6/albums/42/photos?cursor=&pageSize=100&filterType=",
	);
});

test("buildMoaUrl percent-encodes special chars in values", () => {
	assert.deepEqual(
		buildMoaUrl("legy.line-apps.com", "/moa/v2/albums", {
			cursor: "abc/def=",
		}),
		"https://legy.line-apps.com/ext/album/moa/v2/albums?cursor=abc%2Fdef%3D",
	);
});

test("buildMoaUrl honours a custom endpoint", () => {
	assert.deepEqual(
		buildMoaUrl("legy-proxy.example.com", "/moa/v2/albums", {}),
		"https://legy-proxy.example.com/ext/album/moa/v2/albums",
	);
});

function setup(
	respond: (request: Request) => Response | Promise<Response> = () =>
		Response.json({ code: 0, result: { albums: [] } }),
) {
	const requests: Request[] = [];
	const base = new BaseClient({
		device: "IOSIPAD",
		endpoint: "album.example.com",
		fetch: (request) => {
			requests.push(request);
			return respond(request);
		},
	});
	base.authToken = "access-token";
	base.profile = { mid: "u-self" } as NonNullable<BaseClient["profile"]>;
	let approvals = 0;
	base.channel.approveChannelAndIssueChannelToken = (options) => {
		assert.deepEqual(options?.channelId, MOA_CHANNEL_ID);
		approvals++;
		return Promise.resolve({ channelAccessToken: `channel-${approvals}` } as Awaited<
			ReturnType<typeof base.channel.approveChannelAndIssueChannelToken>
		>);
	};
	return { base, requests, approvals: () => approvals };
}

test("Moa registers on BaseClient and sends JSON through LEGY", async () => {
	const { base, requests } = setup();
	assert.isOk(base.moa instanceof MoaService);
	assert.deepEqual(await base.moa.getAlbums({ cursor: "a/b=" }), {
		code: 0,
		result: { albums: [] },
	});
	const request = requests[0];
	assert.deepEqual(
		request.url,
		"https://album.example.com/ext/album/moa/v2/albums?cursor=a%2Fb%3D&orderBy=createTimeDesc&include=",
	);
	assert.deepEqual(request.method, "POST");
	for (const [key, value] of Object.entries({
		"x-lhm": "GET",
		accept: "application/json",
		"content-type": "application/json; charset=UTF-8",
		"x-line-access": "access-token",
		"x-line-channeltoken": "channel-1",
		"x-line-mid": "u-self",
	})) {
		assert.deepEqual(request.headers.get(key), value);
	}
	assert.deepEqual((await request.arrayBuffer()).byteLength, 0);
});

test("Moa coalesces channel approvals and resets on session changes or explicit clear", async () => {
	const { base, approvals } = setup();
	assert.deepEqual(
		await Promise.all([base.moa.getAlbumChannelToken(), base.moa.getAlbumChannelToken()]),
		["channel-1", "channel-1"],
	);
	assert.deepEqual(approvals(), 1);
	base.moa.clearAlbumChannelToken();
	assert.deepEqual(await base.moa.getAlbumChannelToken(), "channel-2");
	base.authToken = "rotated";
	assert.deepEqual(await base.moa.getAlbumChannelToken(), "channel-3");
	base.profile!.mid = "u-other";
	assert.deepEqual(await base.moa.getAlbumChannelToken(), "channel-4");
});

test("Moa does not retain a rejected or missing channel token", async () => {
	const { base, requests } = setup();
	const approve = base.channel.approveChannelAndIssueChannelToken;
	base.channel.approveChannelAndIssueChannelToken = () =>
		Promise.reject(new Error("approval failed"));
	await assertRejects(() => base.moa.getAlbums(), Error, "approval failed");
	base.channel.approveChannelAndIssueChannelToken = () =>
		Promise.resolve({} as Awaited<ReturnType<typeof approve>>);
	await assertRejects(() => base.moa.getAlbums(), InternalError, "channelAccessToken missing");
	assert.deepEqual(requests.length, 0);
	base.channel.approveChannelAndIssueChannelToken = approve;
	await base.moa.getAlbums();
});

test("Moa requires login before channel approval or downloads", async () => {
	const { base, requests, approvals } = setup();
	base.authToken = undefined;
	await assertRejects(() => base.moa.getAlbums(), InternalError, "login");
	await assertRejects(
		() => base.moa.downloadPhoto({ chatId: "c-chat", albumId: "1", oid: "photo" }),
		InternalError,
		"login",
	);
	assert.deepEqual(approvals(), 0);
	assert.deepEqual(requests.length, 0);
});

test("Moa photo listing encodes IDs and preserves chat and self MID headers", async () => {
	const { base, requests } = setup(() =>
		Response.json({ code: 0, result: { photos: [], nextCursor: "next" } }),
	);
	await base.moa.getPhotos({
		chatId: "c-chat",
		albumId: "a/b?",
		targetUser: "u-target",
		pageSize: 25,
	});
	const request = requests[0];
	assert.deepEqual(new URL(request.url).pathname, "/ext/album/api/v6/albums/a%2Fb%3F/photos");
	assert.deepEqual(new URL(request.url).searchParams.get("pageSize"), "25");
	assert.deepEqual(new URL(request.url).searchParams.get("targetUser"), "u-target");
	assert.deepEqual(request.headers.get("x-line-mid"), "u-self");
	assert.deepEqual(request.headers.get("x-line-chat-id"), "c-chat");
});

for (const prefix of ["album/a", "album/v"] as const) {
	test(`Moa downloads ${prefix} bytes with OBS headers`, async () => {
		const bytes = new Uint8Array([0, 255, 42, 128]);
		const { base, requests } = setup(() => new Response(bytes));
		assert.deepEqual(
			await base.moa.downloadPhoto({
				chatId: "c-chat",
				albumId: "123",
				oid: "photo/?#",
				prefix,
			}),
			bytes,
		);
		const request = requests[0];
		assert.deepEqual(request.url, `https://album.example.com/oa/r/${prefix}/photo%2F%3F%23`);
		assert.deepEqual(request.headers.get("x-line-mid"), "c-chat");
		assert.deepEqual(request.headers.get("x-line-album"), "123");
		assert.deepEqual(request.headers.get("x-line-channeltoken"), "channel-1");
		assert.deepEqual(request.headers.get("x-lhm"), "GET");
		assert.deepEqual(request.method, "POST");
	});
}

for (const [name, response, message] of [
	["HTTP failure", () => new Response("unavailable", { status: 503 }), "HTTP 503"],
	["application failure", () => Response.json({ code: 102001, message: "error" }), "code=102001"],
	["invalid JSON", () => new Response("not json"), "invalid JSON"],
	["null JSON", () => Response.json(null), "invalid response object"],
	["array JSON", () => Response.json([]), "invalid response object"],
] as const) {
	test(`Moa reports ${name} as MoaError`, async () => {
		const { base } = setup(response);
		const error = await assertRejects(() => base.moa.getAlbums(), InternalError, message);
		assert.deepEqual(error.type, "MoaError");
	});
}

test("Moa reports download HTTP errors", async () => {
	const { base } = setup(() => new Response(null, { status: 403 }));
	await assertRejects(
		() => base.moa.downloadPhoto({ chatId: "c-chat", albumId: 1, oid: "photo" }),
		InternalError,
		"HTTP 403",
	);
});

test("Moa rejects path traversal IDs and unsupported prefixes before fetch", async () => {
	const { base, requests } = setup();
	assert.throws(() => base.moa.getPhotos({ chatId: "c", albumId: ".." }), InternalError);
	await assertRejects(
		() => base.moa.downloadPhoto({ chatId: "c", albumId: 1, oid: ".." }),
		InternalError,
	);
	await assertRejects(
		() =>
			base.moa.downloadPhoto({
				chatId: "c",
				albumId: 1,
				oid: "photo",
				prefix: "../other" as "album/a",
			}),
		InternalError,
	);
	assert.deepEqual(requests.length, 0);
});

for (const download of [false, true]) {
	test(`Moa times out ${download ? "downloads" : "JSON requests"}`, async () => {
		const { base } = setup(
			(request) =>
				new Promise((_resolve, reject) => {
					if (request.signal.aborted) reject(request.signal.reason);
					else {
						request.signal.addEventListener("abort", () => reject(request.signal.reason), {
							once: true,
						});
					}
				}),
		);
		base.config.timeout = 5;
		await assertRejects(
			() =>
				download
					? base.moa.downloadPhoto({ chatId: "c", albumId: 1, oid: "photo" })
					: base.moa.getAlbums(),
			DOMException,
		);
	});
}

test("Moa chat album list and preview send chat id with x-lhm GET", async () => {
	const { base, requests } = setup();
	await base.moa.getChatAlbums({ chatId: "c-chat" });
	await base.moa.getChatAlbumsPreview({ chatId: "c-chat" });
	assert.deepEqual(
		requests[0].url,
		"https://album.example.com/ext/album/api/v6/albums?cursor=&orderBy=createTimeDesc&include=",
	);
	assert.deepEqual(
		requests[1].url,
		"https://album.example.com/ext/album/api/v6/albums/preview?pageSize=2&thumbnailCount=1&viewType=chatMenu",
	);
	for (const request of requests) {
		assert.deepEqual(request.method, "POST");
		assert.deepEqual(request.headers.get("x-lhm"), "GET");
		assert.deepEqual(request.headers.get("x-line-chat-id"), "c-chat");
		assert.deepEqual(request.headers.get("x-line-mid"), "u-self");
		assert.deepEqual(request.headers.get("x-line-channeltoken"), "channel-1");
		assert.deepEqual((await request.arrayBuffer()).byteLength, 0);
	}
});

test("Moa create/update/delete/share send x-lhm POST and JSON bodies", async () => {
	const { base, requests } = setup();
	await base.moa.createAlbum({ chatId: "c-chat", title: "旅行" });
	await base.moa.createAlbum({ chatId: "c-chat", title: "旅行", modifyDuplicateTitle: false });
	await base.moa.updateAlbum({ chatId: "c-chat", albumId: 42, title: "旅行2026" });
	await base.moa.deleteAlbum({ chatId: "c-chat", albumId: 42 });
	await base.moa.shareAlbum({ chatId: "c-chat", albumId: 42 });
	const paths = requests.map((r) => new URL(r.url).pathname + new URL(r.url).search);
	assert.deepEqual(paths, [
		"/ext/album/api/v6/albums/create?modifyDuplicateTitle=true",
		"/ext/album/api/v6/albums/create?modifyDuplicateTitle=false",
		"/ext/album/api/v6/albums/42/update",
		"/ext/album/api/v6/albums/42/delete",
		"/ext/album/api/v6/albums/42/share",
	]);
	for (const request of requests) {
		assert.deepEqual(request.headers.get("x-lhm"), "POST");
		assert.deepEqual(request.headers.get("x-line-chat-id"), "c-chat");
	}
	assert.deepEqual(await requests[0].json(), { title: "旅行" });
	assert.deepEqual(await requests[2].json(), { title: "旅行2026" });
	assert.deepEqual((await requests[3].arrayBuffer()).byteLength, 0);
	assert.deepEqual((await requests[4].arrayBuffer()).byteLength, 0);
});

test("Moa add/delete photos send vyline-observed bodies", async () => {
	const { base, requests } = setup();
	await base.moa.addPhotos({
		chatId: "c-chat",
		albumId: "42",
		photos: [
			{ obsResourceId: { oid: "oid-1" }, width: 800, height: 600, resourceType: "IMAGE" },
			{
				obsResourceId: { oid: "oid-2", sid: "v", svc: "album" },
				width: 1920,
				height: 1080,
				shotTime: 123,
				resourceType: "VIDEO",
			},
		],
	});
	await base.moa.deletePhotos({ chatId: "c-chat", albumId: "42", photoIds: ["p1", 2] });
	assert.deepEqual(new URL(requests[0].url).pathname, "/ext/album/api/v6/albums/42/photos/create");
	assert.deepEqual(requests[0].headers.get("x-lhm"), "POST");
	assert.deepEqual(await requests[0].json(), {
		photos: [
			{
				obsResourceId: { sid: "a", svc: "album", oid: "oid-1" },
				width: 800,
				height: 600,
				resourceType: "IMAGE",
			},
			{
				obsResourceId: { sid: "v", svc: "album", oid: "oid-2" },
				width: 1920,
				height: 1080,
				shotTime: 123,
				resourceType: "VIDEO",
			},
		],
	});
	assert.deepEqual(new URL(requests[1].url).pathname, "/ext/album/api/v6/albums/42/photos/delete");
	assert.deepEqual(await requests[1].json(), { photoIds: ["p1", "2"] });
});

test("Moa rejects empty title/photos/photoIds before fetch", async () => {
	const { base, requests } = setup();
	assert.throws(() => base.moa.createAlbum({ chatId: "c", title: " " }), InternalError);
	assert.throws(() => base.moa.updateAlbum({ chatId: "c", albumId: 1, title: "" }), InternalError);
	assert.throws(() => base.moa.addPhotos({ chatId: "c", albumId: 1, photos: [] }), InternalError);
	assert.throws(
		() => base.moa.deletePhotos({ chatId: "c", albumId: 1, photoIds: [] }),
		InternalError,
	);
	assert.deepEqual(requests.length, 0);
});

test("Moa re-issues the channel token once on HTTP 401 and envelope code 401", async () => {
	let calls = 0;
	const { base, requests, approvals } = setup(() => {
		calls++;
		if (calls === 1) return new Response("", { status: 401 });
		if (calls === 3) return Response.json({ code: 401, message: "expired", result: null });
		return Response.json({ code: 0, result: { albums: [] } });
	});
	await base.moa.getChatAlbums({ chatId: "c-chat" });
	await base.moa.getChatAlbums({ chatId: "c-chat" });
	assert.deepEqual(requests.length, 4);
	assert.deepEqual(approvals(), 3);
	assert.deepEqual(requests[0].headers.get("x-line-channeltoken"), "channel-1");
	assert.deepEqual(requests[1].headers.get("x-line-channeltoken"), "channel-2");
	assert.deepEqual(requests[3].headers.get("x-line-channeltoken"), "channel-3");
});

test("Moa does not retry a second auth failure", async () => {
	const { base, requests, approvals } = setup(() => new Response("", { status: 401 }));
	await assertRejects(
		() => base.moa.getChatAlbums({ chatId: "c-chat" }),
		InternalError,
		"HTTP 401",
	);
	assert.deepEqual(requests.length, 2);
	assert.deepEqual(approvals(), 2);
});

test("Moa uploads media to album OBS with a client-generated oid", async () => {
	const { base, requests } = setup(
		() => new Response("", { headers: { "x-obs-oid": "server-oid" } }),
	);
	const data = new Uint8Array([1, 2, 3]);
	const result = await base.moa.uploadMedia({ chatId: "c-chat", albumId: "42", data });
	assert.deepEqual(result, {
		oid: "server-oid",
		obsResourceId: { oid: "server-oid", sid: "a", svc: "album" },
		resourceType: "IMAGE",
	});
	const request = requests[0];
	const url = new URL(request.url);
	assert.deepEqual(url.host, "obs-jp.line-apps.com");
	assert.match(url.pathname, /^\/r\/album\/a\/[0-9a-f]{32}\.\d{8}$/);
	assert.deepEqual(request.method, "POST");
	assert.deepEqual(request.headers.get("x-line-channeltoken"), "channel-1");
	assert.deepEqual(request.headers.get("x-line-mid"), "c-chat");
	assert.deepEqual(request.headers.get("x-line-album"), "42");
	assert.deepEqual(request.headers.get("upload-draft-interop-version"), "6");
	assert.deepEqual(request.headers.get("upload-complete"), "?1");
	assert.deepEqual(request.headers.get("content-type"), "application/octet-stream");
	const oid = url.pathname.split("/").at(-1);
	const params = JSON.parse(atob(request.headers.get("x-obs-params")!));
	assert.deepEqual(params, { ver: "2.0", type: "image", name: `${oid}.jpeg` });
	assert.deepEqual(new Uint8Array(await request.arrayBuffer()), data);
});

test("Moa uploads video under sid v and keeps the client oid without x-obs-oid", async () => {
	const { base, requests } = setup(() => new Response(""));
	const result = await base.moa.uploadMedia({
		chatId: "c-chat",
		albumId: 42,
		data: new Blob(["movie"], { type: "video/mp4" }),
		oid: "my-oid",
		resourceType: "VIDEO",
		contentType: "video/mp4",
	});
	assert.deepEqual(result.obsResourceId, { oid: "my-oid", sid: "v", svc: "album" });
	assert.deepEqual(new URL(requests[0].url).pathname, "/r/album/v/my-oid");
	const params = JSON.parse(atob(requests[0].headers.get("x-obs-params")!));
	assert.deepEqual(params, { ver: "2.0", type: "video", name: "my-oid.mp4" });
});

test("Moa upload and download re-issue the channel token once on HTTP 401", async () => {
	let calls = 0;
	const { base, requests, approvals } = setup(() => {
		calls++;
		return calls % 2 === 1 ? new Response("", { status: 401 }) : new Response(new Uint8Array([9]));
	});
	await base.moa.uploadMedia({ chatId: "c", albumId: 1, data: new Uint8Array([1]) });
	assert.deepEqual(
		await base.moa.downloadPhoto({ chatId: "c", albumId: 1, oid: "photo" }),
		new Uint8Array([9]),
	);
	assert.deepEqual(requests.length, 4);
	assert.deepEqual(approvals(), 3);
});
