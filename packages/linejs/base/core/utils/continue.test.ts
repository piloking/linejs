import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../../test/assert.ts";
import { continueRequest } from "./continue.ts";

test("continueRequest merges pages in order without mutating inputs", async () => {
	const pages = [
		{ items: ["a"], meta: { total: 3 }, map: new Map([["x", 1]]), continuationToken: "t1" },
		{ items: ["b", "c"], meta: { total: 3 }, map: new Map([["y", 2]]) },
	];
	const arg: { limit: number; continuationToken?: string } = { limit: 2 };
	const result = await continueRequest({
		handler: async (param) => pages[param.continuationToken ? 1 : 0],
		arg,
	});
	assert.deepEqual(result.items, ["a", "b", "c"]);
	assert.deepEqual(
		[...result.map],
		[
			["x", 1],
			["y", 2],
		],
	);
	assert.deepEqual(result.continuationToken, undefined);
	assert.deepEqual(arg, { limit: 2 });
	assert.deepEqual(pages[0].items, ["a"]);
});

test("continueRequest rejects repeated tokens and page overflow", async () => {
	await assertRejects(
		() =>
			continueRequest({
				handler: async () => ({ items: [], continuationToken: "same" }),
				arg: {},
			}),
		/repeated a continuationToken/,
	);
	await assertRejects(
		() =>
			continueRequest({
				handler: async (param: { continuationToken?: string }) => ({
					items: [],
					continuationToken: `${param.continuationToken ?? ""}x`,
				}),
				arg: {},
				maxPages: 3,
			}),
		/exceeded maxPages/,
	);
});

test("continueRequest merges ThriftStruct pages in order", async () => {
	const { createStruct } = await import("../../thrift/mod.ts");
	const pages = [
		createStruct("GetSquareChatMembersResponse", {
			squareChatMembers: [{ squareMemberMid: "p1" }],
			continuationToken: "tok1",
		}),
		createStruct("GetSquareChatMembersResponse", {
			squareChatMembers: [{ squareMemberMid: "p2" }],
		}),
	];
	let call = 0;
	const result = await continueRequest({
		handler: async () => pages[call++],
		arg: {},
	});
	assert.deepEqual(
		result.squareChatMembers?.map((m) => m.squareMemberMid),
		["p1", "p2"],
	);
	assert.equal(result.continuationToken, undefined);
	assert.equal(pages[0].continuationToken, "tok1");
});
