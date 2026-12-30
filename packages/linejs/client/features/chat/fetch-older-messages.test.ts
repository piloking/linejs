import { assert, test } from "vite-plus/test";
import { createStruct } from "../../../base/thrift/mod.ts";
import { ClientCache } from "../../cache/client-cache.ts";
import type { Client } from "../../client.ts";
import { Chat } from "./mod.ts";

// Message ids are 64-bit values; parseInt silently rounds them beyond
// 2^53, corrupting the pagination cursor. Also, an empty page (end of
// history) previously crashed on `messages.at(-1)!`.
test("fetchOlderMessages without cache uses a lossless bigint cursor from the message box", async () => {
	const requests: unknown[] = [];
	const client = {
		base: {
			talk: {
				async getMessageBoxes() {
					return {
						messageBoxes: [
							createStruct("ExtendedMessageBox", {
								id: "c-chat",
								lastDeliveredMessageId: {
									deliveredTime: 100,
									messageId: 9007199254740993n,
								},
							}),
						],
					};
				},
				async getPreviousMessagesV2WithRequest({
					request,
				}: {
					request: { endMessageId: { messageId: bigint | number } };
				}) {
					requests.push(request.endMessageId.messageId);
					if (requests.length === 1) {
						return [
							createStruct("Message", {
								id: "9007199254740993", // 2^53 + 1
								to: "c-chat",
								toType: "GROUP",
								from: "u-other",
								deliveredTime: 100,
								contentType: "NONE",
								contentMetadata: {},
								text: "hi",
							}),
						];
					}
					return [];
				},
			},
		},
	} as never as Client;

	const chat = new Chat({ client, mid: "c-chat" });
	const page1 = await chat.fetchOlderMessages(10);
	assert.deepEqual(page1.length, 1);

	// No cursor is kept without the cache: a second call starts from
	// the message box again (here the mock then returns an empty page).
	const page2 = await chat.fetchOlderMessages(10);
	assert.deepEqual(page2.length, 0);

	assert.deepEqual(requests[0], 9007199254740993n);
	assert.deepEqual(requests[1], 9007199254740993n);
});

test("fetchOlderMessages with cache pages from the oldest cached message and adds to the Manager", async () => {
	const requests: unknown[] = [];
	let boxesCalls = 0;
	const client = {
		base: {
			profile: { mid: "u-self" },
			e2ee: { decryptE2EEMessage: async (m: unknown) => m },
			talk: {
				async getMessageBoxes() {
					boxesCalls++;
					throw new Error("message box must not be consulted when cache has messages");
				},
				async getPreviousMessagesV2WithRequest({
					request,
				}: {
					request: { endMessageId: { messageId: bigint | number } };
				}) {
					requests.push(request.endMessageId.messageId);
					if (requests.length === 1) {
						return [
							createStruct("Message", {
								id: "9007199254740992",
								to: "c-chat",
								toType: "GROUP",
								from: "u-other",
								deliveredTime: 90,
								contentType: "NONE",
								contentMetadata: {},
								text: "older",
							}),
						];
					}
					return [];
				},
			},
		},
		emit: () => {},
	} as never as Client & { cache?: ClientCache };
	const cache = new ClientCache(client, {});
	await cache.init({ skipBootstrap: true });
	client.cache = cache;

	// Seed the cache with the oldest known message of the chat.
	const seeded = cache.messages._add(
		createStruct("Message", {
			id: "9007199254740993", // 2^53 + 1
			to: "c-chat",
			toType: "GROUP",
			from: "u-other",
			deliveredTime: 100,
			contentType: "NONE",
			contentMetadata: {},
			text: "hi",
		}) as never,
	);

	const chat = new Chat({ client, mid: "c-chat" });
	const page1 = await chat.fetchOlderMessages(10);
	assert.deepEqual(page1.length, 1);
	assert.deepEqual(page1[0].text, "older");
	// Fetched page went through the Manager (identity preserved).
	assert.equal(cache.messages.get("c-chat:9007199254740992"), page1[0]);
	assert.equal(cache.messages.get("c-chat:9007199254740993"), seeded);

	// Next call continues from the new oldest cached message.
	const page2 = await chat.fetchOlderMessages(10);
	assert.deepEqual(page2.length, 0);

	assert.deepEqual(requests[0], 9007199254740993n);
	assert.deepEqual(requests[1], 9007199254740992n);
	assert.deepEqual(boxesCalls, 0);
});
