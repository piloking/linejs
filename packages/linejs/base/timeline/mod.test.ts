import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { BaseClient } from "../core/mod.ts";
import {
	HOME_CHANNEL_ID,
	parseHomeCover,
	parseNoteComment,
	parseNotePost,
	SQUARE_NOTE_CHANNEL_ID,
	TIMELINE_CHANNEL_ID,
	Timeline,
} from "./mod.ts";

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

test("listGroupNotes puts the paging cursor on the query", async () => {
	const { base, requests } = setup(() => ok({ homeInfo: {}, posts: [groupPost()] }));
	// No cursor: first-page query carries no paging params.
	await base.timeline.listGroupNotes({ homeId: "c-group" });
	assert.deepEqual(requests[0].url.searchParams.get("postId"), null);
	assert.deepEqual(requests[0].url.searchParams.get("updatedTime"), null);
	assert.deepEqual(requests[0].url.searchParams.get("createdTime"), null);
	// Cursor = last note of the previous page (postId + updatedTime).
	const notes = await base.timeline.listGroupNotes({
		homeId: "c-group",
		postLimit: 20,
		postId: "post-1",
		updatedTime: 1700000001000,
	});
	const req = requests[1];
	assert.deepEqual(req.url.pathname, "/ext/note/nt/api/v57/post/list.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "c-group");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "GROUPHOME");
	assert.deepEqual(req.url.searchParams.get("postLimit"), "20");
	assert.deepEqual(req.url.searchParams.get("postId"), "post-1");
	assert.deepEqual(req.url.searchParams.get("updatedTime"), "1700000001000");
	assert.deepEqual(req.url.searchParams.get("createdTime"), null);
	assert.deepEqual(notes.length, 1);
	// createdTime cursor variant.
	await base.timeline.listGroupNotes({
		homeId: "c-group",
		postId: "post-1",
		createdTime: 1700000000000,
	});
	assert.deepEqual(requests[2].url.searchParams.get("postId"), "post-1");
	assert.deepEqual(requests[2].url.searchParams.get("createdTime"), "1700000000000");
	assert.deepEqual(requests[2].url.searchParams.get("updatedTime"), null);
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

const squarePost = (overrides: Record<string, unknown> = {}) => ({
	post: {
		userInfo: { mid: "p-author", nickname: "Square Author" },
		postInfo: {
			postId: "sq-1",
			homeId: "s-square",
			createdTime: 1700000000000,
			updatedTime: 1700000001000,
			likeCount: 1,
			liked: false,
			commentCount: 1,
			...overrides,
		},
		contents: { text: "Square note text" },
	},
});

test("Square notes use the APK form: /sn, homeId=s..., SQUARE_POST_LIST, feeds", async () => {
	const { base, requests, issued, approved } = setup((req) => {
		if (req.url.pathname.endsWith("/post/list.json")) {
			// APK list shape: result.feeds[] of { post: {...} }.
			return ok({ feeds: [squarePost()] });
		}
		if (req.url.pathname.endsWith("/comment/getList.json")) {
			return ok({
				comments: [
					{
						commentId: "sq-comment-1",
						postId: "sq-1",
						commentText: "hello",
						createdTime: 1700000002000,
						userInfo: { mid: "p-author", nickname: "Square Author" },
					},
				],
			});
		}
		if (req.url.pathname.endsWith("/comment/create.json")) {
			return ok({
				comment: {
					commentId: "sq-comment-2",
					postId: "sq-1",
					commentText: "new",
					createdTime: 1700000003000,
					userInfo: { mid: "p-self", nickname: "Self" },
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
		if (req.url.pathname.endsWith("/post/get.json")) {
			return ok({ feed: squarePost() });
		}
		return ok(squarePost());
	});
	const timeline = base.timeline;
	const notes = await timeline.listSquareNotes({ homeId: "s-square" });
	assert.deepEqual(issued, [SQUARE_NOTE_CHANNEL_ID]);
	assert.deepEqual(approved, []);
	let req = requests[0];
	assert.deepEqual(req.method, "GET");
	assert.deepEqual(req.url.pathname, "/sn/api/v57/post/list.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("chatMid"), null);
	assert.deepEqual(req.url.searchParams.get("sourceType"), "SQUARE_POST_LIST");
	assert.deepEqual(req.url.searchParams.get("likeLimit"), "0");
	assert.deepEqual(req.url.searchParams.get("commentLimit"), "0");
	assert.deepEqual(req.url.searchParams.get("postLimit"), "20");
	// Same header set as group notes, incl. x-lhm.
	assert.deepEqual(
		req.headers.get("x-line-channeltoken"),
		`channel-access-token-${SQUARE_NOTE_CHANNEL_ID}`,
	);
	assert.deepEqual(req.headers.get("x-line-mid"), "u-self");
	assert.deepEqual(req.headers.get("x-lhm"), "GET");
	assert.deepEqual(req.headers.get("x-lsr"), "JP");
	assert.deepEqual(req.headers.get("x-lal"), "ja_JP");
	assert.deepEqual(notes.length, 1);
	assert.deepEqual(notes[0].postId, "sq-1");
	assert.deepEqual(notes[0].homeId, "s-square");
	assert.deepEqual(notes[0].text, "Square note text");
	assert.deepEqual(notes[0].authorMid, "p-author");
	assert.deepEqual(notes[0].authorName, "Square Author");

	const got = await timeline.getSquareNote({ homeId: "s-square", postId: "sq-1" });
	req = requests.at(-1)!;
	assert.deepEqual(req.url.pathname, "/sn/api/v57/post/get.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("postId"), "sq-1");
	assert.deepEqual(req.url.searchParams.get("likeLimit"), "-1");
	assert.deepEqual(req.url.searchParams.get("commentLimit"), "-1");
	assert.deepEqual(got.postId, "sq-1");

	const created = await timeline.createSquareNote({ homeId: "s-square", text: "New note" });
	req = requests.at(-1)!;
	assert.deepEqual(req.method, "POST");
	assert.deepEqual(req.url.pathname, "/sn/api/v57/post/create.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "SQUARE_POST_LIST");
	assert.isOk(req.url.searchParams.get("ruid"));
	assert.isOk(Number(req.headers.get("x-line-app-request-time")) > 0);
	assert.deepEqual(req.headers.get("x-lhm"), "POST");
	let body = JSON.parse(req.body);
	assert.deepEqual(body.chatMid, undefined);
	assert.deepEqual(body.title, undefined);
	assert.deepEqual(body.postInfo.readPermission, {
		homeID: "s-square",
		type: "ALL",
		gids: [],
	});
	assert.deepEqual(body.contents.text, "New note");
	assert.deepEqual(body.sourceType, "SQUARE_POST_LIST");
	assert.deepEqual(created.postId, "sq-1");

	await timeline.updateSquareNote({ homeId: "s-square", postId: "sq-1", text: "Edited" });
	req = requests.at(-1)!;
	assert.deepEqual(req.url.pathname, "/sn/api/v57/post/update.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "SQUARE_POST_LIST");
	assert.isOk(Number(req.headers.get("x-line-app-request-time")) > 0);
	body = JSON.parse(req.body);
	assert.deepEqual(body.postInfo.postId, "sq-1");
	assert.deepEqual(body.contents.text, "Edited");

	const comments = await timeline.listSquareNoteComments({
		homeId: "s-square",
		postId: "sq-1",
	});
	req = requests.at(-1)!;
	assert.deepEqual(req.method, "GET");
	assert.deepEqual(req.url.pathname, "/sn/api/v57/comment/getList.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("contentId"), "sq-1");
	assert.deepEqual(req.url.searchParams.get("sourceType"), null);
	assert.deepEqual(req.url.searchParams.get("actorId"), null);
	assert.deepEqual(comments[0].text, "hello");
	assert.deepEqual(comments[0].authorMid, "p-author");

	const comment = await timeline.createSquareNoteComment({
		homeId: "s-square",
		postId: "sq-1",
		text: "new",
		actorId: "p-self",
	});
	req = requests.at(-1)!;
	assert.deepEqual(req.url.pathname, "/sn/api/v57/comment/create.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "POST_END");
	assert.isOk(req.url.searchParams.get("ruid"));
	assert.deepEqual(JSON.parse(req.body), {
		commentText: "new",
		contentId: "sq-1",
		contentsList: [],
		actorId: "p-self",
	});
	assert.deepEqual(comment.commentId, "sq-comment-2");

	// Empty like result refetches the post.
	await timeline.likeSquareNote({ homeId: "s-square", postId: "sq-1" });
	req = requests.at(-2)!;
	assert.deepEqual(req.url.pathname, "/sn/api/v57/like/create.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "POST_END");
	assert.isOk(req.url.searchParams.get("ruid"));
	assert.deepEqual(JSON.parse(req.body), { contentId: "sq-1", likeType: "1003" });
	assert.deepEqual(requests.at(-1)!.url.pathname, "/sn/api/v57/post/get.json");

	// APK GET + query, sent as the group gateway form POST + x-lhm.
	await timeline.unlikeSquareNote({ homeId: "s-square", postId: "sq-1" });
	req = requests.at(-2)!;
	assert.deepEqual(req.method, "POST");
	assert.deepEqual(req.url.pathname, "/sn/api/v57/like/cancel.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "POST_END");
	assert.deepEqual(req.url.searchParams.get("contentId"), "sq-1");
	assert.deepEqual(req.headers.get("x-lhm"), "POST");
	assert.deepEqual(req.body, "");

	await timeline.deleteSquareNote({ homeId: "s-square", postId: "sq-1" });
	req = requests.at(-1)!;
	assert.deepEqual(req.method, "POST");
	assert.deepEqual(req.url.pathname, "/sn/api/v57/post/delete.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("postId"), "sq-1");
	assert.deepEqual(req.headers.get("x-lhm"), "GET");
	assert.deepEqual(req.body, "");
});

test("Square note issuance falls back to approve like the group channel", async () => {
	const { base, requests, approved } = setup(() => ok({ feeds: [] }), {
		issue: async () => {
			throw new Error("not approved");
		},
	});
	assert.deepEqual(await base.timeline.listSquareNotes({ homeId: "s-square" }), []);
	assert.deepEqual(approved, [SQUARE_NOTE_CHANNEL_ID]);
	assert.deepEqual(
		requests[0].headers.get("x-line-channeltoken"),
		`approved-token-${SQUARE_NOTE_CHANNEL_ID}`,
	);
});

test("Square note list still tolerates posts/items shapes", async () => {
	for (const result of [{ posts: [squarePost()] }, { items: [squarePost()] }]) {
		const { base } = setup(() => ok(result));
		const notes = await base.timeline.listSquareNotes({ homeId: "s-square" });
		assert.deepEqual(notes.length, 1);
		assert.deepEqual(notes[0].text, "Square note text");
	}
});

test("listSquareNotes puts the paging cursor on the query", async () => {
	const { base, requests } = setup(() => ok({ feeds: [squarePost()] }));
	// No cursor: first-page query carries no paging params.
	await base.timeline.listSquareNotes({ homeId: "s-square" });
	assert.deepEqual(requests[0].url.searchParams.get("postId"), null);
	assert.deepEqual(requests[0].url.searchParams.get("updatedTime"), null);
	assert.deepEqual(requests[0].url.searchParams.get("createdTime"), null);
	// Cursor = last note of the previous page (postId + updatedTime).
	const notes = await base.timeline.listSquareNotes({
		homeId: "s-square",
		postLimit: 20,
		postId: "sq-1",
		updatedTime: 1700000001000,
	});
	const req = requests[1];
	assert.deepEqual(req.url.pathname, "/sn/api/v57/post/list.json");
	assert.deepEqual(req.url.searchParams.get("homeId"), "s-square");
	assert.deepEqual(req.url.searchParams.get("sourceType"), "SQUARE_POST_LIST");
	assert.deepEqual(req.url.searchParams.get("postLimit"), "20");
	assert.deepEqual(req.url.searchParams.get("postId"), "sq-1");
	assert.deepEqual(req.url.searchParams.get("updatedTime"), "1700000001000");
	assert.deepEqual(req.url.searchParams.get("createdTime"), null);
	assert.deepEqual(notes.length, 1);
	// createdTime cursor variant.
	await base.timeline.listSquareNotes({
		homeId: "s-square",
		postId: "sq-1",
		createdTime: 1700000000000,
	});
	assert.deepEqual(requests[2].url.searchParams.get("postId"), "sq-1");
	assert.deepEqual(requests[2].url.searchParams.get("createdTime"), "1700000000000");
	assert.deepEqual(requests[2].url.searchParams.get("updatedTime"), null);
});

test("parseNotePost unwraps feed nesting", () => {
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

// Anonymised fixture mirroring the real wire structure (dummy values only):
// author under userInfo, comments embedded in post.comments, media-only
// contents with no text.
const realShapeEnvelope = () => ({
	code: 0,
	message: "success",
	result: {
		feed: {
			post: {
				userInfo: {
					mid: "u-dummy-author",
					nickname: "Dummy Author",
					pictureUrl: "https://example.invalid/author.png",
					userValid: true,
					writerMid: "u-dummy-author",
				},
				postInfo: {
					appSn: "dummy",
					homeId: "c-dummy-group",
					postId: "post-dummy-1",
					status: "NORMAL",
					likeCount: 3,
					commentCount: 2,
					liked: true,
					url: "https://example.invalid/post-dummy-1",
					readPermission: { type: "ALL", gids: [] },
					allowComment: true,
					allowLike: true,
					groupHome: {
						groupId: "c-dummy-group",
						name: "Dummy Group",
						pictureUrl: "https://example.invalid/group.png",
						groupType: "GROUP",
					},
					editableContents: ["ALL"],
					allowEdit: true,
					createdTime: 1700000000000,
					updatedTime: 1700000005000,
				},
				contents: {
					contentsStyle: { mediaStyle: { displayType: "GRID_1_A" } },
					media: [
						{
							width: 100,
							height: 100,
							preferCdn: true,
							type: "PHOTO",
							size: 12345,
							objectId: "dummy-object-id",
							postId: "post-dummy-1",
							serviceName: "myhome",
							obsNamespace: "h",
						},
					],
				},
				comments: [
					{
						commentText: "second",
						contentsList: [],
						userInfo: {
							mid: "u-dummy-commenter-2",
							nickname: "Dummy Commenter Two",
							pictureUrl: "https://example.invalid/c2.png",
							userValid: true,
							writerMid: "u-dummy-commenter-2",
						},
						postId: "post-dummy-1",
						liked: false,
						likedType: null,
						likeCount: 0,
						createdTime: 1700000003000,
						updatedTime: 1700000003000,
						statisticInfo: {},
						cpInfo: {},
						commentId: "comment-dummy-2",
					},
					{
						commentText: "first",
						contentsList: [],
						userInfo: {
							mid: "u-dummy-commenter-1",
							nickname: "Dummy Commenter One",
							pictureUrl: "https://example.invalid/c1.png",
							userValid: true,
							writerMid: "u-dummy-commenter-1",
						},
						postId: "post-dummy-1",
						liked: false,
						likedType: null,
						likeCount: 1,
						createdTime: 1700000002000,
						updatedTime: 1700000002000,
						statisticInfo: {},
						cpInfo: {},
						commentId: "comment-dummy-1",
					},
				],
				statisticInfo: { contentType: "POST" },
			},
		},
	},
});

test("parseNotePost reads userInfo author, embedded comments and media-only contents", () => {
	const post = parseNotePost(realShapeEnvelope());
	assert.deepEqual(post.postId, "post-dummy-1");
	assert.deepEqual(post.homeId, "c-dummy-group");
	assert.deepEqual(post.authorMid, "u-dummy-author");
	assert.deepEqual(post.authorName, "Dummy Author");
	assert.deepEqual(post.authorPictureUrl, "https://example.invalid/author.png");
	assert.deepEqual(post.text, "");
	assert.deepEqual(post.hasMedia, true);
	assert.deepEqual("media" in post, false);
	assert.deepEqual(post.likeCount, 3);
	assert.deepEqual(post.likedByMe, true);
	assert.deepEqual(post.commentCount, 2);
	assert.deepEqual(post.createdTime, 1700000000000);
	assert.deepEqual(post.updatedTime, 1700000005000);
	// Embedded comments come out in createdTime ascending order.
	assert.deepEqual(
		post.comments.map((comment) => comment.commentId),
		["comment-dummy-1", "comment-dummy-2"],
	);
	assert.deepEqual(post.comments[0].text, "first");
	assert.deepEqual(post.comments[0].postId, "post-dummy-1");
	assert.deepEqual(post.comments[0].authorMid, "u-dummy-commenter-1");
	assert.deepEqual(post.comments[0].authorName, "Dummy Commenter One");
	assert.deepEqual(post.comments[0].authorPictureUrl, "https://example.invalid/c1.png");
	assert.deepEqual(post.comments[0].createdTime, 1700000002000);
	assert.deepEqual(post.comments[1].authorMid, "u-dummy-commenter-2");
	assert.deepEqual(post.comments[1].authorName, "Dummy Commenter Two");
});

test("parseNotePost defaults comments to [] and hasMedia to false without them", () => {
	const post = parseNotePost({
		post: {
			userInfo: { mid: "u-dummy-author", nickname: "Dummy Author" },
			postInfo: {
				postId: "post-dummy-2",
				homeId: "c-dummy-group",
				createdTime: 1700000000000,
				updatedTime: 1700000000000,
				likeCount: 0,
				commentCount: 0,
				liked: false,
			},
			contents: { text: "hello", media: [] },
		},
	});
	assert.deepEqual(post.text, "hello");
	assert.deepEqual(post.authorMid, "u-dummy-author");
	assert.deepEqual(post.authorName, "Dummy Author");
	assert.deepEqual(post.comments, []);
	assert.deepEqual(post.hasMedia, false);
});

test("parseNoteComment reads the author from userInfo", () => {
	const comment = parseNoteComment({
		commentText: "hi",
		contentsList: [],
		userInfo: {
			mid: "u-dummy-commenter",
			nickname: "Dummy Commenter",
			userValid: true,
			writerMid: "u-dummy-commenter",
		},
		postId: "post-dummy-1",
		createdTime: 1700000002000,
		commentId: "comment-dummy-1",
	});
	assert.deepEqual(comment.commentId, "comment-dummy-1");
	assert.deepEqual(comment.postId, "post-dummy-1");
	assert.deepEqual(comment.text, "hi");
	assert.deepEqual(comment.authorMid, "u-dummy-commenter");
	assert.deepEqual(comment.authorName, "Dummy Commenter");
	assert.deepEqual(comment.createdTime, 1700000002000);
});

// Anonymised fixture mirroring the real wire structure (dummy values
// only): the URL preview lives in post.additionalContents as
// { title, main, sub, url: { type: "WEB", targetUrl, marketUrl } }
// with no thumbnail field.
test("parseNotePost extracts the URL preview from additionalContents", () => {
	const post = parseNotePost({
		code: 0,
		message: "success",
		result: {
			feed: {
				post: {
					userInfo: { mid: "u-dummy-author", nickname: "Dummy Author" },
					postInfo: {
						postId: "post-dummy-link",
						homeId: "c-dummy-group",
						createdTime: 1700000000000,
						updatedTime: 1700000000000,
					},
					contents: { text: "https://example.invalid/page" },
					additionalContents: {
						title: "Dummy Page Title",
						main: "Dummy page description.",
						sub: "example.invalid",
						url: {
							type: "WEB",
							targetUrl: "https://example.invalid/page",
							marketUrl: "https://example.invalid/market",
						},
					},
				},
			},
		},
	});
	assert.deepEqual(post.text, "https://example.invalid/page");
	assert.deepEqual(post.linkPreview, {
		url: "https://example.invalid/page",
		title: "Dummy Page Title",
		description: "Dummy page description.",
		siteName: "example.invalid",
	});
});

test("parseNotePost omits linkPreview without additionalContents or targetUrl", () => {
	const base = {
		post: {
			postInfo: {
				postId: "post-dummy-nolink",
				homeId: "c-dummy-group",
				createdTime: 1700000000000,
				updatedTime: 1700000000000,
			},
			contents: { text: "plain note" },
		},
	};
	assert.deepEqual("linkPreview" in parseNotePost(base), false);
	// additionalContents present but targetUrl missing/empty: no preview.
	for (const url of [
		{ type: "WEB", marketUrl: "https://example.invalid/market" },
		{ type: "WEB", targetUrl: "" },
	]) {
		const post = parseNotePost({
			post: {
				...base.post,
				additionalContents: { title: "Dummy", main: "Dummy", sub: "example.invalid", url },
			},
		});
		assert.deepEqual("linkPreview" in post, false);
	}
	// A fallback preview is kept when the raw post has none.
	const fallbackPreview = { url: "https://example.invalid/fallback", title: "Fallback" };
	assert.deepEqual(
		parseNotePost(base, { linkPreview: fallbackPreview }).linkPreview,
		fallbackPreview,
	);
});

// ---------------------------------------------------------------------
// Home covers (user/group 背景画像)
// ---------------------------------------------------------------------

const coverResult = (overrides: Record<string, unknown> = {}) => ({
	homeId: "u-target",
	coverObsInfo: {
		type: "PHOTO",
		objectId: "cover-obj-1",
		serviceName: "myhome",
		obsNamespace: "c",
		hash: "cover-hash",
		width: 1080,
		height: 878,
	},
	isDefaultCover: false,
	...overrides,
});

test("getHomeCover uses HOME channel on gw /hm cover.json and builds the OBS url", async () => {
	const { base, requests, issued } = setup(() => ok(coverResult()));
	const cover = await base.timeline.getHomeCover("u-target");
	assert.deepEqual(issued, [HOME_CHANNEL_ID]);
	assert.deepEqual(requests.length, 1);
	assert.deepEqual(requests[0].method, "GET");
	assert.deepEqual(requests[0].url.origin, "https://gw.line.naver.jp");
	assert.deepEqual(requests[0].url.pathname, "/hm/api/v1/home/cover.json");
	assert.deepEqual(requests[0].url.searchParams.get("homeId"), "u-target");
	assert.deepEqual(requests[0].url.searchParams.get("profileId"), null);
	assert.deepEqual(
		requests[0].headers.get("x-line-channeltoken"),
		`channel-access-token-${HOME_CHANNEL_ID}`,
	);
	assert.isOk(cover);
	assert.deepEqual(cover!.url, "https://obs.line-apps.com/r/myhome/c/cover-obj-1");
	assert.deepEqual(cover!.objectId, "cover-obj-1");
	assert.deepEqual(cover!.serviceName, "myhome");
	assert.deepEqual(cover!.obsNamespace, "c");
	assert.deepEqual(cover!.type, "PHOTO");
	assert.deepEqual(cover!.width, 1080);
	assert.deepEqual(cover!.height, 878);
	assert.deepEqual(cover!.homeId, "u-target");
});

test("getHomeCover sends profileId only when given", async () => {
	const { base, requests } = setup(() => ok(coverResult({ profileId: "p-1" })));
	const cover = await base.timeline.getHomeCover("u-target", { profileId: "p-1" });
	assert.deepEqual(requests[0].url.searchParams.get("profileId"), "p-1");
	assert.deepEqual(cover!.profileId, "p-1");
});

test("getGroupCover uses groupprofile.json with homeId=groupMid", async () => {
	const { base, requests, issued } = setup(() => ok(coverResult({ homeId: "c-group" })));
	const cover = await base.timeline.getGroupCover("c-group");
	assert.deepEqual(issued, [HOME_CHANNEL_ID]);
	assert.deepEqual(requests[0].url.pathname, "/hm/api/v1/home/groupprofile.json");
	assert.deepEqual(requests[0].url.searchParams.get("homeId"), "c-group");
	assert.deepEqual(cover!.url, "https://obs.line-apps.com/r/myhome/c/cover-obj-1");
	assert.deepEqual(cover!.homeId, "c-group");
});

test("cover getters return null for a default/unset cover", async () => {
	for (const result of [
		coverResult({ isDefaultCover: true }),
		{ homeId: "u-target", isDefaultCover: false },
		coverResult({ coverObsInfo: { serviceName: "myhome", obsNamespace: "c" } }),
	]) {
		const { base } = setup(() => ok(result));
		assert.deepEqual(await base.timeline.getHomeCover("u-target"), null);
	}
	const { base } = setup(() => ok(coverResult({ isDefaultCover: true })));
	assert.deepEqual(await base.timeline.getGroupCover("c-group"), null);
});

test("getHomeCover retries once with TIMELINE on a HOME auth failure", async () => {
	// Sources disagree on the /hm channel (APK: TIMELINE, vyline/
	// Chrome extension: HOME); an envelope 401 on HOME must probe
	// TIMELINE exactly once, with the TIMELINE channel token.
	const { base, requests, issued } = setup((req) =>
		req.headers.get("x-line-channeltoken") === `channel-access-token-${HOME_CHANNEL_ID}`
			? Response.json({ code: 401, message: "unauthorized", result: null })
			: ok(coverResult()),
	);
	const cover = await base.timeline.getHomeCover("u-target");
	assert.deepEqual(issued, [HOME_CHANNEL_ID, TIMELINE_CHANNEL_ID]);
	assert.deepEqual(requests.length, 2);
	assert.deepEqual(
		requests[1].headers.get("x-line-channeltoken"),
		`channel-access-token-${TIMELINE_CHANNEL_ID}`,
	);
	assert.deepEqual(cover!.url, "https://obs.line-apps.com/r/myhome/c/cover-obj-1");
});

test("getHomeCover retries with TIMELINE when HOME token issuance fails", async () => {
	const { base, issued } = setup(() => ok(coverResult()), {
		issue: (channelId) =>
			channelId === HOME_CHANNEL_ID
				? Promise.reject(new Error("issue failed"))
				: Promise.resolve({
						channelAccessToken: `channel-access-token-${channelId}`,
					}),
		approve: () => Promise.reject(new Error("approve failed")),
	});
	const cover = await base.timeline.getHomeCover("u-target");
	assert.deepEqual(issued, [HOME_CHANNEL_ID, TIMELINE_CHANNEL_ID]);
	assert.isOk(cover);
});

test("getHomeCover does not retry TIMELINE on a non-auth error", async () => {
	const { base, requests, issued } = setup(() =>
		Response.json({ code: 500, message: "boom", result: null }, { status: 500 }),
	);
	await assertRejects(() => base.timeline.getHomeCover("u-target"), /Cover API error/);
	assert.deepEqual(issued, [HOME_CHANNEL_ID]);
	assert.deepEqual(requests.length, 1);
});

test("getHomeCover surfaces the TIMELINE error when both channels fail auth", async () => {
	const { base, requests } = setup(() =>
		Response.json({ code: 403, message: "forbidden", result: null }, { status: 403 }),
	);
	await assertRejects(() => base.timeline.getHomeCover("u-target"), /HTTP 403, code 403/);
	assert.deepEqual(requests.length, 2);
});

test("parseHomeCover defaults serviceName/obsNamespace and unwraps data envelope", () => {
	const cover = parseHomeCover(
		{ message: "OK", data: { coverObsInfo: { objectId: "obj-2" } } },
		"u-target",
	);
	assert.deepEqual(cover!.url, "https://obs.line-apps.com/r/myhome/c/obj-2");
	assert.deepEqual(cover!.homeId, "u-target");
	assert.deepEqual(parseHomeCover(null), null);
	assert.deepEqual(parseHomeCover({ isDefaultCover: true }), null);
});

test("parseHomeCover exposes videoCoverObsInfo as videoUrl", () => {
	const cover = parseHomeCover(
		coverResult({
			videoCoverObsInfo: {
				objectId: "video-obj",
				serviceName: "myhome",
				obsNamespace: "vc",
			},
		}),
	);
	assert.deepEqual(cover!.videoUrl, "https://obs.line-apps.com/r/myhome/vc/video-obj");
});
