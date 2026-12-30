import { assert, test } from "vite-plus/test";
import { createStruct } from "../../../base/thrift/mod.ts";
import type { Client } from "../../client.ts";
import { TalkMessage } from "./talk.ts";
import { buildTextDecorations } from "./utils.ts";

test("TalkMessage.getTextDecorations reads REPLACE from the ThriftMap", () => {
	const replace = JSON.stringify({
		sticon: {
			resources: [
				{ S: 0, E: 1, productId: "p1", sticonId: "s1", version: 1, resourceType: "STATIC" },
			],
		},
	});
	const msg = new TalkMessage({
		client: {} as Client,
		raw: createStruct("Message", {
			id: "1",
			to: "c1",
			toType: "GROUP",
			from: "u-other",
			contentType: "NONE",
			createdTime: 100,
			text: "x hi",
			contentMetadata: { REPLACE: replace },
		}) as never,
	});
	const decorations = msg.getTextDecorations();
	assert.equal(decorations[0].emoji?.productId, "p1");
	assert.equal(msg.collectEmojiURLs().length, 1);
});

test("buildTextDecorations does not mutate input and round-trips metadata", () => {
	const input = [{ text: "", emoji: { productId: "p1", sticonId: "s1" } }, { text: " hi" }];
	const [text, metadata] = buildTextDecorations(input as never);
	assert.equal(input[0].text, "");
	assert.equal(text, "(linejs) hi");
	assert.ok(metadata.REPLACE?.includes("p1"));
});

test("getFlex parses FLEX_JSON into an object", () => {
	const msg = new TalkMessage({
		client: {} as Client,
		raw: createStruct("Message", {
			id: "1",
			contentType: "FLEX",
			contentMetadata: { FLEX_JSON: '{"type":"bubble"}', ALT_TEXT: "alt" },
		}) as never,
	});
	assert.deepEqual(msg.getFlex().flexJson, { type: "bubble" });
});
