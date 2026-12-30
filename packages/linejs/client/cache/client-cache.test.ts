import { assert, test } from "vite-plus/test";
import { MemoryCacheStorage } from "../../base/storage/cache.ts";
import { createStruct } from "../../base/thrift/mod.ts";
import { ClientCache } from "./client-cache.ts";

const chatRaw = (init: Record<string, unknown>) => createStruct("Chat", init) as never;
const operationRaw = (init: Record<string, unknown>) => createStruct("Pb1_C13154r6", init) as never;
const squareEventRaw = (init: Record<string, unknown>) =>
	createStruct("SquareEvent", init) as never;

function fakeClient(mid = "u-self") {
	return {
		base: {
			profile: { mid },
			e2ee: { decryptE2EEMessage: async (m: unknown) => m },
			square: {
				fetchMyEvents: async () => ({
					events: [],
					continuationToken: "tok",
					syncToken: "s",
					subscription: {},
				}),
			},
		},
		emit: () => {},
		fetchJoinedChats: async () => [],
		fetchUsers: async () => [],
	} as never;
}

const talkMessage = (id: string, to = "c1", createdTime = 1000) =>
	createStruct("Message", {
		id,
		to,
		toType: "GROUP",
		from: "u-other",
		createdTime,
		contentType: "NONE",
		text: `m${id}`,
	}) as never;

test("account mismatch throws and leaves storage untouched", async () => {
	const storage = new MemoryCacheStorage();
	await storage.set("cache:accountMid", "u-other-account");
	await storage.putRecord("chats", {
		key: "c1",
		raw: createStruct("Chat", { chatMid: "c1" }).$serialize(),
	});
	const cache = new ClientCache(fakeClient(), { storage });
	let threw = false;
	try {
		await cache.init({ skipBootstrap: true });
	} catch {
		threw = true;
	}
	assert.equal(threw, true);
	assert.equal(await storage.get("cache:accountMid"), "u-other-account");
	assert.ok(await storage.getRecord("chats", "c1"));
});

test("restore from storage without bootstrap", async () => {
	const storage = new MemoryCacheStorage();
	const first = new ClientCache(fakeClient(), { storage });
	await first.init({ skipBootstrap: true });
	first.chats._add(chatRaw({ chatMid: "c1", chatName: "room" }));
	first.messages._add(talkMessage("1"));
	// onPersist is fire-and-forget; let it settle.
	await new Promise((r) => setTimeout(r, 10));

	const second = new ClientCache(fakeClient(), { storage });
	await second.init({ skipBootstrap: true });
	assert.equal(second.chats.get("c1")?.name, "room");
	assert.equal(second.messages.get("c1:1")?.text, "m1");
	// identity within the restored cache
	assert.equal(second.chats._add(chatRaw({ chatMid: "c1" })), second.chats.get("c1"));
});

test("talk sync is idempotent for unread; unsend deletes after event", async () => {
	const storage = new MemoryCacheStorage();
	const cache = new ClientCache(fakeClient(), { storage });
	await cache.init({ skipBootstrap: true });
	cache.chats._add(chatRaw({ chatMid: "c1", chatName: "room" }));

	const op = operationRaw({
		type: "RECEIVE_MESSAGE",
		revision: 10n,
		message: talkMessage("1"),
	});
	await cache.applyTalkOperation(op);
	await cache.applyTalkOperation(op); // duplicate delivery
	assert.equal(cache.chats.get("c1")?.unreadCount, 1);
	assert.equal(cache.messages.cache.size, 1);

	let storagePresentAtDelete: boolean | undefined;
	cache.messages.on("delete", () => {
		void storage
			.getRecord("messages", "c1:1")
			.then((r) => (storagePresentAtDelete = r !== undefined));
	});
	await new Promise((r) => setTimeout(r, 10)); // persist settle
	await cache.applyTalkOperation(
		operationRaw({
			type: "NOTIFIED_DESTROY_MESSAGE",
			revision: 11n,
			message: talkMessage("1"),
		}),
	);
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(storagePresentAtDelete, true);
	assert.equal(cache.messages.cache.size, 0);
	assert.equal(await storage.getRecord("messages", "c1:1"), undefined);
});

test("fetchMyEvents list-level vs chatEvents history share one cache", async () => {
	const cache = new ClientCache(fakeClient(), {});
	await cache.init({ skipBootstrap: true });
	cache.squareChats._add(createStruct("SquareChat", { squareChatMid: "m1", name: "oc" }) as never);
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
	// NOTIFICATED latest from fetchMyEvents
	cache.applySquareEvents(
		[
			squareEventRaw({
				type: "NOTIFICATION_MESSAGE",
				payload: { notificationMessage: { squareMessage } },
			}),
		],
		"myEvents",
	);
	// Same message again as detailed history on open: no double unread.
	cache.applySquareEvents(
		[
			squareEventRaw({
				type: "RECEIVE_MESSAGE",
				payload: { receiveMessage: { squareMessage } },
			}),
		],
		"chatEvents",
	);
	assert.equal(cache.squareChats.get("m1")?.unreadCount, 1);
	assert.equal(cache.squareMessages.cache.size, 1);
	assert.equal(cache.squareMessages.get("m1:1")?.text, "hi");
});

test("message eviction keeps per-chat limit", async () => {
	const cache = new ClientCache(fakeClient(), { messageLimitPerChat: 2 });
	await cache.init({ skipBootstrap: true });
	for (const id of ["1", "2", "3"]) {
		await cache.applyTalkOperation(
			operationRaw({
				type: "RECEIVE_MESSAGE",
				message: talkMessage(id, "c1", Number(id)),
			}),
		);
	}
	assert.equal(cache.messages.cache.size, 2);
	assert.equal(cache.messages.has("c1:1"), false);
});
