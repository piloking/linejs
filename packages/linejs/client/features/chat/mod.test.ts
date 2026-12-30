import { assert, test } from "vite-plus/test";
import { createStruct } from "../../../base/thrift/mod.ts";
import { Chat } from "./mod.ts";

const chatRaw = (init: Record<string, unknown>) => createStruct("Chat", init) as never;

function chatClient(getChat?: (opts: unknown) => Promise<unknown>) {
	const calls: unknown[] = [];
	const client = {
		base: {
			talk: {
				getChat(opts: unknown) {
					calls.push(opts);
					return getChat ? getChat(opts) : Promise.resolve({});
				},
			},
		},
	};
	return { client: client as never, calls };
}

test("Chat partial — ID only, getters return defaults", () => {
	const { client } = chatClient();
	const chat = Chat.partial(client, "c1");
	assert.strictEqual(chat.partial, true);
	assert.strictEqual(chat.mid, "c1");
	assert.strictEqual(chat.name, "");
	assert.strictEqual(chat.picturePath, "");
	assert.strictEqual(chat.createdTime, 0);
	assert.strictEqual(chat.notificationDisabled, false);
	assert.strictEqual(chat.favoriteTimestamp, 0);
	assert.deepEqual(chat.memberMids, []);
	assert.deepEqual(chat.inviteeMids, []);
	assert.strictEqual(chat.creatorMid, "");
	assert.strictEqual(chat.lastMessageAt, 0);
	assert.strictEqual(chat.unreadCount, 0);
});

test("Chat._patch — field merge keeps absent fields, reports changed props", () => {
	const { client } = chatClient();
	const chat = new Chat({
		client,
		raw: chatRaw({
			chatMid: "c1",
			chatName: "old",
			picturePath: "/p",
			extra: { groupExtra: { memberMids: { u1: 1, u2: 2 }, creator: "u1" } },
		}),
	});
	assert.strictEqual(chat.partial, false);
	assert.deepEqual(chat.memberMids, ["u1", "u2"]);

	// getChats-style raw without member list must not drop members.
	const changed = chat._patch(chatRaw({ chatMid: "c1", chatName: "new" }));
	assert.deepEqual([...changed].sort(), ["name"]);
	assert.strictEqual(chat.name, "new");
	assert.strictEqual(chat.picturePath, "/p");
	assert.deepEqual(chat.memberMids, ["u1", "u2"]);
	assert.strictEqual(chat.creatorMid, "u1");

	// Nested struct merge: memberMids map replaces wholesale (departed
	// members do not linger), creator survives.
	const changedMembers = chat._patch(
		chatRaw({
			chatMid: "c1",
			extra: { groupExtra: { memberMids: { u2: 2, u3: 3 } } },
		}),
	);
	assert.deepEqual([...changedMembers], ["memberMids"]);
	assert.deepEqual(chat.memberMids, ["u2", "u3"]);
	assert.strictEqual(chat.creatorMid, "u1");

	// Same values again: nothing changed.
	assert.deepEqual([...chat._patch(chatRaw({ chatMid: "c1", chatName: "new" }))], []);
});

test("Chat._patch — completes a partial, merge:false replaces", () => {
	const { client } = chatClient();
	const chat = Chat.partial(client, "c1");
	const changed = chat._patch(chatRaw({ chatMid: "c1", chatName: "room" }));
	assert.strictEqual(chat.partial, false);
	assert.deepEqual([...changed].sort(), ["name", "partial"]);

	chat._patch(chatRaw({ chatMid: "c1" }), { merge: false });
	assert.strictEqual(chat.name, "");
	// ID-only patch does not re-mark partial unless forced.
	assert.strictEqual(chat.partial, false);
	chat._patch(chatRaw({ chatMid: "c1" }), { partial: true });
	assert.strictEqual(chat.partial, true);
});

test("Chat.fetch — patches the same instance via getChat", async () => {
	const { client, calls } = chatClient(() =>
		Promise.resolve(chatRaw({ chatMid: "c1", chatName: "fetched" })),
	);
	const chat = Chat.partial(client, "c1");
	const out = await chat.fetch();
	assert.strictEqual(out, chat);
	assert.strictEqual(chat.partial, false);
	assert.strictEqual(chat.name, "fetched");
	assert.deepEqual(calls, [{ chatMid: "c1", withInvitees: true, withMembers: true }]);
});

test("Chat name setter writes through to raw (compat)", () => {
	const { client } = chatClient();
	const chat = new Chat({ client, raw: chatRaw({ chatMid: "c1", chatName: "a" }) });
	chat.name = "b";
	assert.strictEqual(chat.name, "b");
	assert.strictEqual(chat.raw.chatName, "b");
});
