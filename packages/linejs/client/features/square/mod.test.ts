import { assert, test } from "vite-plus/test";
import { createStruct } from "../../../base/thrift/mod.ts";
import { Square, SquareChat } from "./mod.ts";

const squareRaw = (init: Record<string, unknown>) => createStruct("Square", init) as never;
const squareChatRaw = (init: Record<string, unknown>) => createStruct("SquareChat", init) as never;

function received(id: string, contentType: string, text?: string) {
	return createStruct("SquareEvent", {
		type: "RECEIVE_MESSAGE",
		payload: {
			receiveMessage: {
				squareMessage: {
					fromType: "SQUARE_MEMBER",
					message: {
						id,
						from: "p-sender",
						to: "m-chat",
						contentType,
						contentMetadata: {},
						text,
					},
				},
			},
		},
	});
}

/**
 * A SquareChat whose first fetch returns `events`. listen() moves syncToken
 * past a batch before dispatching it, so the test aborts after that batch.
 */
function listenTo(events: unknown[]) {
	const controller = new AbortController();
	const syncTokens: (string | undefined)[] = [];
	const client = {
		base: {
			authToken: "token",
			profile: { mid: "u-me" },
			square: {
				fetchSquareChatEvents(request: { syncToken?: string }) {
					syncTokens.push(request.syncToken);
					controller.abort();
					return Promise.resolve({ syncToken: "S1", events });
				},
			},
		},
	};
	const chat = new SquareChat({
		client: client as never,
		raw: squareChatRaw({ squareChatMid: "m-chat" }),
	});
	return { chat, controller, syncTokens };
}

// getTextDecorations() throws for anything but text. It ran for every
// received message, and the throw dropped the rest of the batch while
// syncToken had already moved past it, so those events never came back.
test("SquareChat.listen — a sticker does not drop the rest of the batch", async () => {
	const { chat, controller, syncTokens } = listenTo([
		received("1", "STICKER"),
		received("2", "NONE", "hello"),
	]);
	const ids: string[] = [];
	const errors: unknown[] = [];
	chat.on("message", (message) => {
		ids.push(message.id);
	});

	await chat.listen({
		syncToken: "S0",
		signal: controller.signal,
		onError: (error) => errors.push(error),
	});

	assert.deepEqual(ids, ["1", "2"]);
	assert.deepEqual(errors, []);
	assert.deepEqual(syncTokens, ["S0"]);
});

test("SquareChat.listen — a throwing listener is reported and the batch goes on", async () => {
	const { chat, controller } = listenTo([
		received("1", "NONE", "first"),
		received("2", "NONE", "second"),
	]);
	const ids: string[] = [];
	const errors: unknown[] = [];
	chat.on("message", (message) => {
		ids.push(message.id);
		if (message.id === "1") throw new Error("listener failed");
	});

	await chat.listen({
		syncToken: "S0",
		signal: controller.signal,
		onError: (error) => errors.push(error),
	});

	assert.deepEqual(ids, ["1", "2"]);
	assert.strictEqual(errors.length, 1);
	assert.strictEqual((errors[0] as Error).message, "listener failed");
});

test("Square partial — defaults, _patch merge + changed, fetch completes", async () => {
	const client = {
		base: {
			square: {
				getSquare: () =>
					Promise.resolve({
						square: squareRaw({ mid: "s1", name: "Fetched", desc: "d", revision: 3 }),
					}),
			},
		},
	} as never;
	const square = Square.partial(client, "s1");
	assert.strictEqual(square.partial, true);
	assert.strictEqual(square.mid, "s1");
	assert.strictEqual(square.name, "");
	assert.strictEqual(square.desc, "");
	assert.strictEqual(square.searchable, false);
	assert.strictEqual(square.categoryId, 0);
	assert.strictEqual(square.revision, 0);

	const changed = square._patch(squareRaw({ mid: "s1", name: "Room" }));
	assert.strictEqual(square.partial, false);
	assert.deepEqual([...changed].sort(), ["name", "partial"]);

	// Merge: absent name survives.
	assert.deepEqual([...square._patch(squareRaw({ mid: "s1", desc: "x" }))], ["desc"]);
	assert.strictEqual(square.name, "Room");

	const out = await square.fetch();
	assert.strictEqual(out, square);
	assert.strictEqual(square.name, "Fetched");
	assert.strictEqual(square.revision, 3n);
});

test("SquareChat partial — defaults and _patch", () => {
	const chat = SquareChat.partial({} as never, "m1");
	assert.strictEqual(chat.partial, true);
	assert.strictEqual(chat.mid, "m1");
	assert.strictEqual(chat.name, "");
	assert.strictEqual(chat.squareMid, "");
	assert.strictEqual(chat.maxMemberCount, 0);
	assert.strictEqual(chat.revision, 0);
	assert.strictEqual(chat.lastMessageAt, 0);
	assert.strictEqual(chat.unreadCount, 0);
	assert.strictEqual(chat.syncToken, undefined);
	assert.strictEqual(chat.isOpen, false);

	const changed = chat._patch(
		squareChatRaw({
			squareChatMid: "m1",
			squareMid: "s1",
			name: "chat",
			maxMemberCount: 100,
		}),
	);
	assert.strictEqual(chat.partial, false);
	assert.deepEqual([...changed].sort(), ["maxMemberCount", "name", "partial", "squareMid"]);
	assert.strictEqual(chat.squareMid, "s1");
});

/** SquareChat whose fetchSquareChatEvents serves queued batches. */
function openableChat(batches: { syncToken: string; events: unknown[] }[]) {
	const syncTokens: (string | undefined)[] = [];
	const client = {
		base: {
			authToken: "token",
			profile: { mid: "u-me" },
			square: {
				fetchSquareChatEvents(request: { syncToken?: string }) {
					syncTokens.push(request.syncToken);
					const batch = batches.shift() ?? { syncToken: "S-end", events: [] };
					return Promise.resolve(batch);
				},
			},
		},
	};
	const chat = new SquareChat({
		client: client as never,
		raw: squareChatRaw({ squareChatMid: "m-chat", name: "chat" }),
	});
	return { chat, syncTokens };
}

test("SquareChat.open — differential fetch from stored token, continues, close stops", async () => {
	const { chat, syncTokens } = openableChat([
		{ syncToken: "S1", events: [received("1", "NONE", "backlog")] },
		{ syncToken: "S2", events: [] },
		{ syncToken: "S3", events: [received("2", "NONE", "live")] },
		{ syncToken: "S4", events: [] },
	]);
	chat.syncToken = "S0";
	const ids: string[] = [];
	chat.on("message", (message) => ids.push(message.raw.message!.id!));

	// Resolves after catch-up (empty batch), backlog dispatched.
	await chat.open({ pollIntervalMs: 1, errorRetryMs: 1 });
	assert.strictEqual(chat.isOpen, true);
	assert.deepEqual(ids, ["1"]);
	assert.strictEqual(chat.syncToken, "S2");

	// Keeps fetching while open.
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.deepEqual(ids, ["1", "2"]);

	chat.close();
	assert.strictEqual(chat.isOpen, false);
	const callsAtClose = syncTokens.length;
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.strictEqual(syncTokens.length, callsAtClose);
	// Token kept for differential resume; first fetch used stored S0.
	assert.strictEqual(syncTokens[0], "S0");
	assert.ok(chat.syncToken);
});

test("SquareChat.open — idempotent while open, reopen resumes from token", async () => {
	const { chat, syncTokens } = openableChat([
		{ syncToken: "S1", events: [] },
		{ syncToken: "S2", events: [] },
		{ syncToken: "S3", events: [] },
	]);
	const first = chat.open({ pollIntervalMs: 1 });
	assert.strictEqual(chat.open({ pollIntervalMs: 1 }), first);
	await first;
	chat.close();
	await chat.open({ pollIntervalMs: 1 });
	chat.close();
	// Reopen started from the token stored by the first session.
	assert.strictEqual(syncTokens[0], undefined);
	assert.ok(syncTokens.slice(1).every((t) => t !== undefined));
});

test("SquareChat.open — fetch errors go to onError and retry", async () => {
	let attempts = 0;
	const client = {
		base: {
			authToken: "token",
			profile: { mid: "u-me" },
			square: {
				fetchSquareChatEvents() {
					attempts++;
					if (attempts === 1) return Promise.reject(new Error("boom"));
					return Promise.resolve({ syncToken: "S1", events: [] });
				},
			},
		},
	};
	const chat = new SquareChat({
		client: client as never,
		raw: squareChatRaw({ squareChatMid: "m-chat" }),
	});
	const errors: unknown[] = [];
	await chat.open({ pollIntervalMs: 1, errorRetryMs: 1, onError: (e) => errors.push(e) });
	assert.strictEqual(errors.length, 1);
	assert.strictEqual(chat.syncToken, "S1");
	chat.close();
});
