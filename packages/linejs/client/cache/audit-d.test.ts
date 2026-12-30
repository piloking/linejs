import { assert, test } from "vite-plus/test";
import { MemoryCacheStorage } from "../../base/storage/cache.ts";
import { createStruct } from "../../base/thrift/mod.ts";
import { Client } from "../client.ts";
import { ClientCache } from "./client-cache.ts";
import { CachedManager } from "./manager.ts";

async function assertRejects(promise: Promise<unknown>): Promise<void> {
	let threw = false;
	try {
		await promise;
	} catch {
		threw = true;
	}
	assert.equal(threw, true);
}

const op = (init: Record<string, unknown>) => createStruct("Pb1_C13154r6", init) as never;
const msg = (init: Record<string, unknown>) => createStruct("Message", init) as never;
const squareEvent = (init: Record<string, unknown>) => createStruct("SquareEvent", init) as never;

function fakeClient(overrides: Record<string, unknown> = {}) {
	return {
		base: {
			profile: { mid: "u-self" },
			e2ee: { decryptE2EEMessage: async (m: unknown) => m },
			square: {
				fetchMyEvents: async () => ({ events: [], continuationToken: "tok" }),
			},
			...overrides,
		},
		emit: () => {},
		fetchJoinedChats: async () => [],
		fetchUsers: async () => [],
		fetchJoinedSquares: async () => [],
	} as never;
}

test("DM receive: chatMid key, unread and lastMessageAt on the counterpart chat", async () => {
	const cache = new ClientCache(fakeClient(), {});
	await cache.init({ skipBootstrap: true });
	await cache.applyTalkOperation(
		op({
			type: "RECEIVE_MESSAGE",
			revision: 1n,
			message: msg({
				id: "10",
				to: "u-self",
				toType: "USER",
				from: "u-other",
				createdTime: 500,
				contentType: "NONE",
				text: "hi",
			}),
		}),
	);
	assert.equal(cache.messages.has("u-other:10"), true);
	assert.equal(cache.chats.get("u-other")?.unreadCount, 1);
	assert.equal(cache.chats.get("u-other")?.lastMessageAt, 500);
	// Own read sync resets unread.
	await cache.applyTalkOperation(
		op({ type: "SEND_CHAT_CHECKED", revision: 2n, param1: "u-other" }),
	);
	assert.equal(cache.chats.get("u-other")?.unreadCount, 0);
});

test("revision does not advance when decrypt fails", async () => {
	let fail = true;
	const client = fakeClient({
		e2ee: {
			decryptE2EEMessage: async (m: unknown) => {
				if (fail) throw new Error("decrypt failed");
				return m;
			},
		},
	});
	const cache = new ClientCache(client, {});
	await cache.init({ skipBootstrap: true });
	const operation = op({
		type: "RECEIVE_MESSAGE",
		revision: 5n,
		message: msg({
			id: "1",
			to: "c1",
			toType: "GROUP",
			from: "u-other",
			createdTime: 100,
			contentType: "NONE",
			text: "hi",
		}),
	});
	await assertRejects(cache.applyTalkOperation(operation));
	assert.equal(cache.talkRevision, undefined);
	fail = false;
	await cache.applyTalkOperation(operation);
	assert.equal(cache.talkRevision, 5n);
});

test("square chatEvents backlog does not count unread; destroy removes", async () => {
	const cache = new ClientCache(fakeClient(), {});
	await cache.init({ skipBootstrap: true });
	cache.squareChats._add(
		createStruct("SquareChat", { squareChatMid: "m1", name: "oc", squareMid: "s1" }) as never,
	);
	const squareMessage = {
		message: {
			id: "1",
			to: "m1",
			from: "p1",
			createdTime: 1000,
			contentType: "NONE",
			text: "hi",
		},
		fromType: "SQUARE_MEMBER",
	};
	cache.applySquareEvents(
		[squareEvent({ type: "RECEIVE_MESSAGE", payload: { receiveMessage: { squareMessage } } })],
		"chatEvents",
	);
	assert.equal(cache.squareChats.get("m1")?.unreadCount, 0);
	assert.equal(cache.squareMessages.size ?? cache.squareMessages.cache.size, 1);
	cache.applySquareEvents(
		[
			squareEvent({
				type: "NOTIFIED_DESTROY_MESSAGE",
				payload: { notifiedDestroyMessage: { squareChatMid: "m1", messageId: "1" } },
			}),
		],
		"chatEvents",
	);
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(cache.squareMessages.cache.size, 0);
});

test("storage without a logged-in profile throws before restore", async () => {
	const storage = new MemoryCacheStorage();
	await storage.set("cache:accountMid", "u-someone");
	const client = fakeClient({ profile: undefined });
	const cache = new ClientCache(client, { storage });
	await assertRejects(cache.init({ skipBootstrap: true }));
	assert.equal(await storage.get("cache:accountMid"), "u-someone");
});

test("enableCache concurrent calls share one cache and one bootstrap", async () => {
	let bootstraps = 0;
	const base = {
		profile: { mid: "u-self" },
		talk: {
			getAllChatMids: async () => {
				bootstraps++;
				await new Promise((r) => setTimeout(r, 20));
				return { memberChatMids: [] };
			},
			getMessageBoxes: async () => ({ messageBoxes: [] }),
		},
		relation: { getUserFriendIds: async () => ({ userFriendMids: [] }) },
		square: {
			getJoinedSquares: async () => ({ squares: [] }),
			fetchMyEvents: async () => ({ events: [] }),
		},
	};
	const client = new Client(base as never);
	const [a, b] = await Promise.all([client.enableCache(), client.enableCache()]);
	assert.strictEqual(a, b);
	assert.equal(bootstraps, 1);
	await assertRejects(client.enableCache({ messageLimitPerChat: 3 }));
});

test("manager persist/delete are serialized per id; cache:false touches nothing", async () => {
	const order: string[] = [];
	let releaseFirst!: () => void;
	const firstGate = new Promise<void>((r) => (releaseFirst = r));
	let persists = 0;
	const manager = new CachedManager({
		idOf: (raw: never) => (raw as { mid: string }).mid,
		idOfEntity: (e: { id: string }) => e.id,
		create: (raw: never) => ({ id: (raw as { mid: string }).mid, raw }),
		patch: () => new Set(["name"]),
		onPersist: async () => {
			persists++;
			if (persists === 1) await firstGate;
			order.push(`persist${persists}`);
		},
		onDeletePersist: async () => {
			order.push("delete");
		},
	} as never);
	const raw = () => createStruct("Profile", { mid: "u1" }) as never;
	manager._add(raw());
	manager._add(raw());
	const removed = manager._remove("u1");
	// Re-add while delete is queued: fresh instance, persist after delete.
	const recreated = manager._add(raw());
	assert.ok(recreated);
	releaseFirst();
	await removed;
	await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(order, ["persist1", "persist2", "delete", "persist3"]);
	assert.equal(manager.has("u1"), true);

	const before = manager.get("u1");
	const detached = manager._add(raw(), { cache: false });
	assert.notStrictEqual(detached, before);
	assert.strictEqual(manager.get("u1"), before);
});

test("manager fetch validates id and dedupes concurrent fetches", async () => {
	let calls = 0;
	const manager = new CachedManager({
		idOf: (raw: never) => (raw as { mid: string }).mid,
		create: (raw: never) => ({ id: (raw as { mid: string }).mid, raw }),
		patch: () => new Set(),
		fetchOne: async (id: string) => {
			calls++;
			await new Promise((r) => setTimeout(r, 10));
			return createStruct("Profile", { mid: id === "bad" ? "other" : id });
		},
	} as never);
	const [a, b] = await Promise.all([manager.fetch("u1"), manager.fetch("u1")]);
	assert.strictEqual(a, b);
	assert.equal(calls, 1);
	await assertRejects(manager.fetch("bad"));
});

test("old snapshot getters do not throw for real entities", async () => {
	const cache = new ClientCache(fakeClient(), {});
	await cache.init({ skipBootstrap: true });
	cache.chats._add(createStruct("Chat", { chatMid: "c1", chatName: "old" }) as never);
	let oldName: string | undefined;
	let oldUnread: number | undefined;
	cache.chats.on("update", (oldChat) => {
		oldName = oldChat.name;
		oldUnread = oldChat.unreadCount;
		assert.equal(oldChat.partial, false);
	});
	cache.chats._add(createStruct("Chat", { chatMid: "c1", chatName: "new" }) as never);
	assert.equal(oldName, "old");
	assert.equal(oldUnread, 0);
});

test("sparse square member profile event does not complete the member", async () => {
	const cache = new ClientCache(fakeClient(), {});
	await cache.init({ skipBootstrap: true });
	cache.squareMembers._add(
		createStruct("SquareChatMember", {
			squareMemberMid: "p1",
			squareChatMid: "m1",
			membershipState: "JOINED",
		}) as never,
		{ partial: true },
	);
	cache.applySquareEvents(
		[
			squareEvent({
				type: "NOTIFIED_UPDATE_SQUARE_MEMBER_PROFILE",
				payload: {
					notifiedUpdateSquareMemberProfile: {
						squareMember: { squareMemberMid: "p1", displayName: "Renamed" },
					},
				},
			}),
		],
		"myEvents",
	);
	const member = cache.squareMembers.get("p1");
	assert.equal(member?.displayName, "Renamed");
	assert.equal(member?.partial, true);
	assert.equal(member?.membershipState, undefined);
});

test("_patch with a different id throws", async () => {
	const cache = new ClientCache(fakeClient(), {});
	await cache.init({ skipBootstrap: true });
	const chat = cache.chats._add(createStruct("Chat", { chatMid: "c1", chatName: "a" }) as never);
	assert.throws(() => chat._patch(createStruct("Chat", { chatMid: "c2", chatName: "b" }) as never));
	assert.equal(chat.mid, "c1");
});
