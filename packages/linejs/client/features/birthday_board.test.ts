import { assert, test } from "vite-plus/test";
import { createStruct } from "../../base/thrift/mod.ts";
import { BirthdayBoardRouting, createBirthdayBoardClient } from "./birthday_board.ts";

test("BirthdayBoard — channelAccessToken from struct, 401 re-mint, routing complete", async () => {
	let issued = 0;
	let calls = 0;
	const client = {
		base: {
			profile: { mid: "u-self" },
			request: { endpoint: "legy-jp.line-apps.com", systemType: "ANDROID", userAgent: "Line" },
			channel: {
				approveChannelAndIssueChannelToken: async () => {
					issued++;
					return createStruct("ChannelToken", {
						channelAccessToken: `cat-${issued}`,
					});
				},
			},
			fetch: async () => {
				calls++;
				return new Response(
					JSON.stringify({ code: calls === 1 ? 401 : 200, result: { ok: true } }),
					{ status: calls === 1 ? 401 : 200 },
				);
			},
		},
		authToken: "primary",
	} as never;
	const board = createBirthdayBoardClient(client);
	const r = await board.getBoard("b1");
	assert.equal(r.code, 200);
	assert.equal(issued, 2);
	assert.equal(Object.keys(BirthdayBoardRouting).length, 16);
});
