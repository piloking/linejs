import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { BaseClient } from "../core/mod.ts";
import { HOME_CHANNEL_ID, parseNotePost, SQUARE_NOTE_CHANNEL_ID, Timeline } from "./mod.ts";

interface Captured {
	url: URL;
	method: string;
	headers: Headers;
	body: string;
}

function setup(
	respond: (request: Captured, index: number) => Response | Promise<Response>,
	options: {
		issue?: (channelId: string) => Promise<unknown>;
		approve?: (channelId: string) => Promise<unknown>;
	} = {},
) {
	const requests: Captured[] = [];
	const base = new BaseClient({
		device: "IOSIPAD",
		endpoint: "legy-jp.line-apps.com",
		fetch: async (request) => {
			const captured: Captured = {
				url: new URL(request.url),
				method: request.method,
				headers: request.headers,
				body: await request.clone().text(),
			};
			requests.push(captured);
			return await respond(captured, requests.length - 1);
		},
	});
	base.authToken = "auth-token-value";
	base.profile = {
		mid: "u-self",
		displayName: "Self",
	} as NonNullable<BaseClient["profile"]>;
	const issued: string[] = [];
	const approved: string[] = [];
	base.channel.issueChannelToken = (async (param: { channelId: string }) => {
		issued.push(param.channelId);
		if (options.issue) return await options.issue(param.channelId);
		return {
			token: `legacy-token-${param.channelId}`,
			channelAccessToken: `channel-access-token-${param.channelId}`,
		};
	}) as typeof base.channel.issueChannelToken;
	base.channel.approveChannelAndIssueChannelToken = (async (param: { channelId: string }) => {
		approved.push(param.channelId);
		if (options.approve) return await options.approve(param.channelId);
		return { channelAccessToken: `approved-token-${param.channelId}` };
	}) as typeof base.channel.approveChannelAndIssueChannelToken;
	return { base, requests, issued, approved };
}

const ok = (result: unknown) => Response.json({ code: 0, message: "success", result });

const groupPost = (overrides: Record<string, unknown> = {}) => ({
	post: {
		postInfo: {
			postId: "post-1",
			homeId: "c-group",
			createdTime: 1700000000000,
			updatedTime: 1700000001000,
			authorMid: "u-author",
			authorName: "Author",
			likeCount: 2,
			likedByMe: true,
			commentCount: 1,
			...overrides,
		},
		contents: { text: "Title\n\nBody" },
	},
});

test("Timeline registers on BaseClient", () => {
	const { base } = setup(() => ok({}));
	assert.isOk(base.timeline instanceof Timeline);
});

test("listGroupNotes uses HOME channelAccessToken, homeId and nested posts", async () => {
	const { base, requests, issued, approved } = setup(() =>
		ok({ homeInfo: { homeId: "c-group" }, posts: [groupPost()] }),
	);
	const notes = await base.timeline.listGroupNotes({ homeId: "c-group" });
	assert.deepEqual(issued, [HOME_CHANNEL_ID]);
	assert.deepEqual(approved, []);
	assert.deepEqual(requests.length, 1);
	const req = requests[0];
	assert.deepEqual(req.method, "GET");
	assert.deepEqual(req.url.pathname, "/ext/note/nt/api/v57/post/list.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "c-group");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "GROUPHOME");
	assert.deepEqual(req.url.searchParams.get("likeLimit"), "0");
	assert.deepEqual(req.url.searchParams.get("commentLimit"), "0");
	assert.deepEqual(req.url.searchParams.get("showVideoPostsOnly"), "false");
	assert.deepEqual(req.url.searchParams.get("postLimit"), "20");
	assert.deepEqual(
		req.headers.get("x-line-channeltoken"),
		`channel-access-token-${HOME_CHANNEL_ID}`,
	);
	assert.deepEqual(req.headers.get("x-line-access"), "auth-token-value");
	assert.deepEqual(req.headers.get("x-line-mid"), "u-self");
	assert.deepEqual(req.headers.get("x-lhm"), "GET");
	assert.deepEqual(req.headers.get("x-lsr"), "JP");
	assert.deepEqual(req.headers.get("x-lal"), "ja_JP");
	assert.deepEqual(req.headers.get("x-lpv"), "1");
	assert.deepEqual(req.headers.get("x-line-bdbtemplateversion"), "v1");
	assert.isOk(req.headers.get("x-line-application"));
	assert.isOk(req.headers.get("x-line-global-config")?.includes("discover.enable=true"));
	assert.deepEqual(notes.length, 1);
	assert.deepEqual(notes[0].postId, "post-1");
	assert.deepEqual(notes[0].homeId, "c-group");
	assert.deepEqual(notes[0].text, "Title\n\nBody");
	assert.deepEqual(notes[0].authorMid, "u-author");
	assert.deepEqual(notes[0].likeCount, 2);
	assert.deepEqual(notes[0].likedByMe, true);
	assert.deepEqual(notes[0].commentCount, 1);
});

test("listGroupNotes tolerates the live-verified homeInfo-only empty result", async () => {
	const { base } = setup(() => ok({ homeInfo: { homeId: "c-group" } }));
	assert.deepEqual(await base.timeline.listGroupNotes({ homeId: "c-group" }), []);
});

test("group note create/update/delete/comment/like use the vyline wire form", async () => {
	const { base, requests } = setup((req) => {
		if (req.url.pathname.endsWith("/comment/getList.json")) {
			return ok({
				comments: [
					{
						commentId: "comment-1",
						contentId: "post-1",
						commentText: "hello",
						createdTime: 1700000002000,
						authorMid: "u-author",
						authorName: "Author",
					},
				],
			});
		}
		if (req.url.pathname.endsWith("/comment/create.json")) {
			return ok({
				comment: {
					commentId: "comment-2",
					contentId: "post-1",
					commentText: "new",
					createdTime: 1700000003000,
					authorMid: "u-self",
				},
			});
		}
		if (
			req.url.pathname.endsWith("/post/delete.json") ||
			req.url.pathname.endsWith("/like/create.json") ||
			req.url.pathname.endsWith("/like/cancel.json")
		) {
			return ok(null);
		}
		return ok(groupPost());
	});
	const timeline = base.timeline;
	const created = await timeline.createGroupNote({
		homeId: "c-group",
		text: "Title\n\nBody",
	});
	assert.deepEqual(created.postId, "post-1");
	let req = requests.at(-1)!;
	assert.deepEqual(req.method, "POST");
	assert.deepEqual(req.url.pathname, "/ext/note/nt/api/v57/post/create.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "c-group");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "GROUPHOME");
	assert.isOk(req.url.searchParams.get("ruid"));
	let body = JSON.parse(req.body);
	assert.deepEqual(body.postInfo.readPermission, {
		homeID: "c-group",
		type: "ALL",
		gids: [],
	});
	assert.deepEqual(body.contents.text, "Title\n\nBody");
	assert.deepEqual(body.contents.textMeta, []);
	assert.deepEqual(body.contents.media, []);
	assert.deepEqual(body.sourceType, "GROUPHOME");
	assert.deepEqual(body.relatedContents, {});

	await timeline.updateGroupNote({
		homeId: "c-group",
		postId: "post-1",
		text: "Edited",
	});
	req = requests.at(-1)!;
	assert.deepEqual(req.url.pathname, "/ext/note/nt/api/v57/post/update.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "c-group");
	assert.deepEqual(req.url.searchParams.get("sourceType"), null);
	body = JSON.parse(req.body);
	assert.deepEqual(body.postInfo.postId, "post-1");
	assert.deepEqual(body.postInfo.editableContents, ["ALL"]);
	assert.deepEqual(body.postInfo.readPermission, { homeID: "c-group" });
	assert.deepEqual(body.contents.text, "Edited");

	const comments = await timeline.listGroupNoteComments({
		homeId: "c-group",
		postId: "post-1",
	});
	req = requests.at(-1)!;
	assert.deepEqual(req.url.pathname, "/ext/note/nt/api/v57/comment/getList.json");
	assert.deepEqual(req.url.searchParams.get("contentId"), "post-1");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "GROUPHOME_END");
	assert.deepEqual(comments[0].text, "hello");

	const comment = await timeline.createGroupNoteComment({
		homeId: "c-group",
		postId: "post-1",
		text: "new",
	});
	req = requests.at(-1)!;
	assert.deepEqual(req.url.pathname, "/ext/note/nt/api/v57/comment/create.json");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "GROUPHOME_END");
	assert.deepEqual(JSON.parse(req.body), {
		commentText: "new",
		contentId: "post-1",
		contentsList: [],
	});
	assert.deepEqual(comment.commentId, "comment-2");

	// Empty like result refetches the post.
	await timeline.likeGroupNote({ homeId: "c-group", postId: "post-1" });
	req = requests.at(-2)!;
	assert.deepEqual(req.url.pathname, "/ext/note/nt/api/v57/like/create.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "c-group");
	assert.deepEqual(JSON.parse(req.body), {
		sourceType: "GROUPHOME_END",
		likeType: "1003",
		contentId: "post-1",
	});
	assert.deepEqual(requests.at(-1)!.url.pathname, "/ext/note/nt/api/v57/post/get.json");

	await timeline.unlikeGroupNote({ homeId: "c-group", postId: "post-1" });
	req = requests.at(-2)!;
	assert.deepEqual(req.url.pathname, "/ext/note/nt/api/v57/like/cancel.json");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "GROUPHOME_END");
	assert.deepEqual(req.url.searchParams.get("contentId"), "post-1");
	assert.deepEqual(req.body, "");

	await timeline.deleteGroupNote({ homeId: "c-group", postId: "post-1" });
	req = requests.at(-1)!;
	assert.deepEqual(req.method, "POST");
	assert.deepEqual(req.url.pathname, "/ext/note/nt/api/v57/post/delete.json");
	assert.deepEqual(req.url.searchParams.get("postId"), "post-1");
	assert.deepEqual(req.headers.get("x-lhm"), "GET");
	assert.deepEqual(req.body, "");
});

test("approve fallback when issuance throws or returns no access token", async () => {
	for (const issue of [
		async () => {
			throw new Error("not approved");
		},
		async () => ({ token: "legacy-only" }),
	]) {
		// The legacy-token-only response still yields a token via the
		// compatibility fallback, so only the throwing case approves.
		const { base, requests, approved } = setup(() => ok({ homeInfo: {} }), { issue });
		await base.timeline.listGroupNotes({ homeId: "c-group" });
		if (approved.length) {
			assert.deepEqual(approved, [HOME_CHANNEL_ID]);
			assert.deepEqual(
				requests[0].headers.get("x-line-channeltoken"),
				`approved-token-${HOME_CHANNEL_ID}`,
			);
		} else {
			assert.deepEqual(requests[0].headers.get("x-line-channeltoken"), "legacy-only");
		}
	}
	const { base, requests, approved } = setup(() => ok({ homeInfo: {} }), {
		issue: async () => ({}),
	});
	await base.timeline.listGroupNotes({ homeId: "c-group" });
	assert.deepEqual(approved, [HOME_CHANNEL_ID]);
	assert.deepEqual(
		requests[0].headers.get("x-line-channeltoken"),
		`approved-token-${HOME_CHANNEL_ID}`,
	);
});

test("envelope 401 re-issues the channel token and retries once", async () => {
	let issuedCount = 0;
	const { base, requests } = setup(
		(_req, index) =>
			index === 0
				? Response.json({ code: 401, message: "expired", result: null })
				: ok({ homeInfo: {}, posts: [groupPost()] }),
		{
			issue: async () => ({
				channelAccessToken: `access-${++issuedCount}`,
			}),
		},
	);
	const notes = await base.timeline.listGroupNotes({ homeId: "c-group" });
	assert.deepEqual(notes.length, 1);
	assert.deepEqual(requests.length, 2);
	assert.deepEqual(requests[0].headers.get("x-line-channeltoken"), "access-1");
	assert.deepEqual(requests[1].headers.get("x-line-channeltoken"), "access-2");
});

test("envelope errors surface as NoteError", async () => {
	const { base } = setup(() => Response.json({ code: 500, message: "boom", result: null }));
	const error = await assertRejects(() => base.timeline.listGroupNotes({ homeId: "c-group" }));
	assert.deepEqual(error.name, "NoteError");
	assert.isOk(error.message.includes("boom"));
});

test("Square notes keep the unverified /sn form with shared token extraction", async () => {
	const { base, requests, issued, approved } = setup((req) => {
		if (req.url.pathname.endsWith("/post/list.json")) {
			return ok({
				posts: [
					{
						postId: "sq-1",
						chatMid: "m-square",
						title: "Square title",
						body: "Square body",
						authorMid: "u-author",
						createdAt: 1700000000000,
						likeCount: 1,
						commentCount: 0,
					},
				],
			});
		}
		return ok({
			post: {
				postId: "sq-1",
				chatMid: "m-square",
				title: "Square title",
				body: "Square body",
			},
		});
	});
	const notes = await base.timeline.listSquareNotes({
		squareChatMid: "m-square",
	});
	assert.deepEqual(issued, [SQUARE_NOTE_CHANNEL_ID]);
	assert.deepEqual(approved, []);
	assert.deepEqual(requests[0].url.pathname, "/sn/api/v57/post/list.json");
	assert.deepEqual(requests[0].url.searchParams.get("chatMid"), "m-square");
	assert.deepEqual(
		requests[0].headers.get("x-line-channeltoken"),
		`channel-access-token-${SQUARE_NOTE_CHANNEL_ID}`,
	);
	assert.deepEqual(notes[0].title, "Square title");
	assert.deepEqual(notes[0].body, "Square body");
	assert.deepEqual(notes[0].text, "Square title\n\nSquare body");

	await base.timeline.createSquareNote({
		squareChatMid: "m-square",
		title: "T",
		body: "B",
	});
	const req = requests.at(-1)!;
	assert.deepEqual(req.url.pathname, "/sn/api/v57/post/create.json");
	assert.deepEqual(JSON.parse(req.body), {
		chatMid: "m-square",
		title: "T",
		body: "B",
	});
});

test("parseNotePost unwraps feed nesting and explicit title/body", () => {
	const post = parseNotePost({
		feed: {
			post: {
				postInfo: { postId: "p2", homeId: "c-g", createdTime: 1700000000 },
				contents: { text: "hello" },
			},
		},
	});
	assert.deepEqual(post.postId, "p2");
	assert.deepEqual(post.text, "hello");
	assert.deepEqual(post.createdTime, 1700000000000);
});
