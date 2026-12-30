import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../../test/assert.ts";
import { createStruct } from "../../../base/thrift/mod.ts";
import { SquareMessage } from "./square.ts";

const squareMessageRaw = (init: Record<string, unknown>) =>
	createStruct("SquareMessage", init) as never;
import type { Client } from "../../client.ts";

// `isMyMessage` is an async *method*, but `unsend()` tested it as a property
// — a function object is always truthy, so the ownership guard never fired.
test("unsend rejects messages that are not mine", async () => {
	const client = {
		base: {
			profile: { mid: "u-self" },
			square: {
				async getSquareChat() {
					return {
						squareChatMember: createStruct("SquareChatMember", {
							squareMemberMid: "u-owner",
						}),
					};
				},
				unsendMessage() {
					throw new Error("must not be called");
				},
			},
		},
	} as never as Client;
	const msg = new SquareMessage({
		client,
		raw: squareMessageRaw({
			message: {
				id: "sq-1",
				to: "sq-chat",
				from: "u-other",
				toType: "SQUARE",
				contentType: "NONE",
				contentMetadata: {},
				text: "hi",
				createdTime: 0,
			},
			fromType: "USER",
		}),
	});

	await assertRejects(
		() => msg.unsend(),
		TypeError,
		"Cannot unsend the message which is not yours.",
	);
});

function captureSquareSend() {
	const sent: Record<string, unknown>[] = [];
	const client = {
		base: {
			square: {
				sendMessage(opts: Record<string, unknown>) {
					sent.push(opts);
					return Promise.resolve({});
				},
			},
		},
	} as never as Client;
	const msg = new SquareMessage({
		client,
		raw: squareMessageRaw({
			message: {
				id: "sq-1",
				to: "sq-chat",
				from: "p-other",
				toType: "SQUARE",
				contentType: "NONE",
				contentMetadata: {},
				text: "hi",
				createdTime: 0,
			},
			fromType: "SQUARE_MEMBER",
		}),
	});
	return { msg, sent };
}

// send() defaulted relatedMessageId to this message, so every send was a
// reply. reply() is the way to quote it.
test("send sends a plain message unless a reply target is given", async () => {
	const { msg, sent } = captureSquareSend();

	await msg.send("hello");
	await msg.send({ text: "hello", relatedMessageId: "sq-0" });
	await msg.reply("hello");

	assert.deepEqual(
		sent.map((opts) => opts.relatedMessageId),
		[undefined, "sq-0", "sq-1"],
	);
	assert.deepEqual(
		sent.map((opts) => opts.squareChatMid),
		["sq-chat", "sq-chat", "sq-chat"],
	);
});

test("SquareMessage partial — ID only, getters return defaults", () => {
	const msg = SquareMessage.partial({} as Client, "sq-1");
	assert.strictEqual(msg.partial, true);
	assert.strictEqual(msg.id, "sq-1");
	assert.strictEqual(msg.text, "");
	assert.strictEqual(msg.contentType, "NONE");
	assert.strictEqual(msg.createdTime, 0);
	assert.strictEqual(msg.contentMetadata.size, 0);
	assert.strictEqual(msg.relatedMessageId, "");
	assert.deepEqual(msg.reactions, []);
	assert.strictEqual(msg.authorMid, "");
	assert.strictEqual(msg.chatMid, "");
	assert.strictEqual(msg.revision, 0);
});

test("SquareMessage._patch — wholesale replace, changed props, completes partial", () => {
	const msg = SquareMessage.partial({} as Client, "sq-1");
	const changed = msg._patch(
		squareMessageRaw({
			fromType: "SQUARE_MEMBER",
			squareMessageRevision: 5,
			message: {
				id: "sq-1",
				from: "p-sender",
				to: "m-chat",
				toType: "SQUARE_CHAT",
				contentType: "NONE",
				contentMetadata: {},
				text: "hi",
				createdTime: 100,
			},
		}),
	);
	assert.strictEqual(msg.partial, false);
	assert.deepEqual([...changed].sort(), [
		"authorMid",
		"chatMid",
		"createdTime",
		"partial",
		"revision",
		"text",
	]);
	assert.strictEqual(msg.authorMid, "p-sender");
	assert.strictEqual(msg.chatMid, "m-chat");

	// Replace: omitted text clears.
	const changed2 = msg._patch(
		squareMessageRaw({
			message: { id: "sq-1", contentType: "NONE", contentMetadata: {} },
		}),
	);
	assert.ok(changed2.has("text"));
	assert.strictEqual(msg.text, "");
});
