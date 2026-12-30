import { assert, test } from "vite-plus/test";
import { Protocols } from "../thrift/readwrite/declares.ts";
import { writeStruct } from "../thrift/readwrite/write.ts";
import { ConnManager } from "./connManager.ts";

interface LogEntry {
	type: string;
	data: Record<string, unknown>;
}

function timeoutError(): DOMException {
	return new DOMException("The operation was aborted due to timeout", "TimeoutError");
}

function stubClient(options: {
	noop?: () => Promise<unknown>;
	fetchMyEvents?: () => Promise<unknown>;
	onLog?: (type: string) => void;
}) {
	const logs: LogEntry[] = [];
	const emitted: string[] = [];
	let settle!: () => void;
	// The handlers report asynchronously, so tests wait for the report rather
	// than guessing at a number of microtask turns.
	const logged = new Promise<void>((resolve) => {
		settle = resolve;
	});
	const client = {
		authToken: null,
		talk: {
			noop: options.noop ?? (() => Promise.resolve()),
		},
		square: {
			fetchMyEvents:
				options.fetchMyEvents ?? (() => Promise.reject(new Error("unexpected fetchMyEvents"))),
		},
		poll: {
			sync: { square: "before" } as Record<string, unknown>,
		},
		emit(event: string) {
			emitted.push(event);
		},
		log(type: string, data: Record<string, unknown>) {
			logs.push({ type, data });
			if (type.endsWith(" failed") || type.endsWith("SQ_fetchMyEvents")) {
				settle();
			}
			options.onLog?.(type);
		},
	};
	return { client, logs, emitted, logged };
}

// A listener that breaks only on the failure report, the log call the fix
// guards.
function throwOnFailureReport(type: string): void {
	if (type.endsWith(" failed")) {
		throw new Error("log listener failed");
	}
}

// Gives a stray rejection a macrotask turn to surface, so test's
// sanitizers can report it as "Uncaught (in promise)" before the test ends.
function nextTask(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

const squarePush = {
	serviceType: 3,
	// Compact struct {1: i64 1} — the subscription id.
	pushPayload: writeStruct([[10, 1, 1]], Protocols[4]),
} as never;

// `_OnPingCallback` fires `talk.noop()` every third ping and nothing awaits
// it. A timed-out noop used to reject with nobody watching, which Deno
// reports as "Uncaught (in promise) TimeoutError" and which takes the host
// process down.
test("_OnPingCallback reports a failed noop instead of crashing", async () => {
	const error = timeoutError();
	const stub = stubClient({ noop: () => Promise.reject(error) });
	const manager = new ConnManager(stub.client as never);

	manager._OnPingCallback(3);
	await stub.logged;
	await nextTask();

	assert.deepEqual(
		stub.logs.map((entry) => entry.type),
		["[LEGY/PUSH] noop failed"],
	);
	assert.strictEqual(stub.logs[0].data.error, error);
});

// `log` fans out to user-supplied listeners, so it can throw. That throw must
// not reject the handler that exists to stop an unhandled rejection.
test("_OnPingCallback survives a log listener that throws", async () => {
	const stub = stubClient({
		noop: () => Promise.reject(timeoutError()),
		onLog: throwOnFailureReport,
	});
	const manager = new ConnManager(stub.client as never);

	manager._OnPingCallback(3);
	await stub.logged;
	await nextTask();

	assert.deepEqual(
		stub.logs.map((entry) => entry.type),
		["[LEGY/PUSH] noop failed"],
	);
});

// Conn calls `_OnPushResponse` without awaiting it, so a failed
// fetchMyEvents used to become an unhandled rejection as well.
test("_OnPushResponse reports a failed fetchMyEvents instead of crashing", async () => {
	const error = timeoutError();
	const stub = stubClient({ fetchMyEvents: () => Promise.reject(error) });
	const manager = new ConnManager(stub.client as never);

	manager._OnPushResponse(squarePush);
	await stub.logged;
	await nextTask();

	assert.deepEqual(
		stub.logs.map((entry) => entry.type),
		["[LEGY/PUSH] _OnPushResponse", "[LEGY/PUSH] fetchMyEvents failed"],
	);
	assert.strictEqual(stub.logs[1].data.error, error);
	// The sync state is left as it was, so the next push retries from there.
	assert.deepEqual(stub.client.poll.sync.square, "before");
	assert.deepEqual(manager.subscriptionId, 1);
	assert.deepEqual(stub.emitted, []);
});

test("_OnPushResponse survives a log listener that throws", async () => {
	const stub = stubClient({
		fetchMyEvents: () => Promise.reject(timeoutError()),
		onLog: throwOnFailureReport,
	});
	const manager = new ConnManager(stub.client as never);

	manager._OnPushResponse(squarePush);
	await stub.logged;
	await nextTask();

	assert.deepEqual(
		stub.logs.map((entry) => entry.type),
		["[LEGY/PUSH] _OnPushResponse", "[LEGY/PUSH] fetchMyEvents failed"],
	);
});

test("_OnPushResponse still delivers events when fetchMyEvents succeeds", async () => {
	const event = { type: "NOTIFICATION_MESSAGE" };
	const stub = stubClient({
		fetchMyEvents: () =>
			Promise.resolve({
				events: [event],
				syncToken: "after",
				subscription: { subscriptionId: 42 },
			}),
	});
	const manager = new ConnManager(stub.client as never);
	const reader = manager.sqStream.stream.getReader();

	manager._OnPushResponse(squarePush);
	await stub.logged;

	assert.deepEqual(await reader.read(), { value: event as never, done: false });
	reader.releaseLock();
	assert.deepEqual(stub.client.poll.sync.square, "after");
	assert.deepEqual(manager.subscriptionId, 42);
	assert.deepEqual(stub.emitted, ["update:syncdata"]);
	assert.deepEqual(
		stub.logs.map((entry) => entry.type),
		["[LEGY/PUSH] _OnPushResponse", "[LEGY/PUSH] SQ_fetchMyEvents"],
	);
});

// Restored talk sync cursors are bigints. The diagnostic log used to
// `JSON.stringify` the sign-on request, which throws on bigint and kept the
// talk fetcher from ever starting.
test("InitAndRead sends bigint talk sync cursors without throwing", async () => {
	const sync = {
		revision: 9007199254740993n,
		globalRev: 2n,
		individualRev: 3n,
	};
	const stub = stubClient({});
	stub.client.poll.sync.talk = sync;
	const manager = new ConnManager(stub.client as never);
	const requests: { service: number; args: unknown }[] = [];
	let reads = 0;
	manager.conns = [
		{
			writeRequest: async () => {},
			read: async () => {
				reads++;
			},
		},
	] as never;
	manager.buildAndSendSignOnRequest = (async (_conn: unknown, service: number, args: unknown) => {
		requests.push({ service, args });
		return { payload: new Uint8Array(0), id: 1 };
	}) as never;

	await manager.InitAndRead([3, 8]);

	assert.equal(reads, 1);
	assert.deepEqual(
		requests.map((r) => r.service),
		[3, 8],
	);
	assert.deepEqual(requests[1].args, {
		request: {
			lastRevision: sync.revision,
			count: 100,
			lastGlobalRevision: sync.globalRev,
			lastIndividualRevision: sync.individualRev,
		},
	});
});

// Regression: pending /PUSH/1/subs requests stacked up in Chrome
// DevTools. initializeConn overwrote conns[0] without closing the
// previous connection, and concurrent callers each issued their own
// subscription fetch.
test("initializeConn is single-flight and aborts the previous pending subscription", async () => {
	const signals: AbortSignal[] = [];
	let fetchCalls = 0;
	const fetchPush = (_info: unknown, init?: RequestInit) => {
		fetchCalls++;
		if (init?.signal) signals.push(init.signal);
		return new Promise<Response>(() => {});
	};
	const manager = new ConnManager({
		authToken: "token",
		fetchPush,
		fetch: fetchPush,
		request: {
			endpoint: "example.invalid",
			getHeader: () => ({}),
		},
		poll: {
			sync: { talk: { revision: 0, globalRev: 0, individualRev: 0 } },
			loadSyncData: () => Promise.resolve(),
			updateSyncData() {},
			noteOperations() {},
		},
		log() {},
		emit() {},
	} as never);

	const [a, b] = await Promise.all([
		manager.initializeConn(1, [3, 8]),
		manager.initializeConn(1, [3, 8]),
	]);
	assert.strictEqual(a, b);
	assert.deepEqual(fetchCalls, 1);
	assert.deepEqual(manager.conns.length, 1);

	// A reconnect must terminate the still-pending previous fetch
	// before sending the next subscription: at most one pending.
	const c = await manager.initializeConn(1, [3, 8]);
	assert.deepEqual(fetchCalls, 2);
	assert.isTrue(signals[0].aborted);
	assert.isFalse(signals[1].aborted);
	assert.deepEqual(manager.conns, [c]);

	manager.closeAll();
	assert.isTrue(signals[1].aborted);
});

// Talk sync sign-on responses are TMoreCompact-encoded. The decoder
// now emits the raw field tree (wire ttypes from the Huffman header)
// and decodeTmcStruct applies the schema, so unknown fids inside an
// operation survive instead of being dropped by the old fid-object
// conversion. Fixture: sync_result{0: success{1: operationResponse{
// 1: operations[{1: revision=111, 3: type=5, 99: "x"}], 2: false}}}.
test("_OnSignOnResponse decodes a TMC sync response, unknown fid kept", async () => {
	const stub = stubClient({});
	stub.client.poll.sync.talk = {
		revision: 0n,
		globalRev: 0n,
		individualRev: 0n,
	} as never;
	const manager = new ConnManager(stub.client as never);
	manager.conns = [{}] as never;
	manager.signOnRequests = { 7: [8, "sync", null] } as never;
	const followUps: unknown[] = [];
	manager.buildAndSendSignOnRequest = (async (_conn: unknown, service: number, args: unknown) => {
		followUps.push({ service, args });
		return { payload: new Uint8Array(0), id: 8 };
	}) as never;

	const hex = "00000004ddc1a580000102061c8a8080808080808080808080808002de010a017800";
	const data = Uint8Array.from(hex.match(/../g)!.map((pair) => parseInt(pair, 16)));
	await manager._OnSignOnResponse(7, true, data);

	const talk = stub.client.poll.sync.talk as unknown as {
		revision: bigint;
	};
	assert.strictEqual(talk.revision, 111n);
	const reader = manager.opStream.stream.getReader();
	const { value: operation } = await reader.read();
	assert.strictEqual(operation?.revision, 111n);
	assert.strictEqual(operation?.type, "NOTIFIED_ADD_CONTACT");
	assert.strictEqual(operation?.$ttype(99), 11);
	assert.strictEqual(operation?.$field(99)?.asString(), "x");
	assert.deepEqual(followUps, [
		{
			service: 8,
			args: {
				request: {
					lastRevision: 111n,
					count: 100,
					lastGlobalRevision: 0n,
					lastIndividualRevision: 0n,
				},
			},
		},
	]);
});

test("createAsyncReadableStream preserves order across renew and close", async () => {
	const stub = stubClient({});
	const manager = new ConnManager(stub.client as never);
	const writer = manager.createAsyncReadableStream<number>();
	for (let i = 0; i < 205; i++) writer.enqueue(i);
	const reader = writer.stream.getReader();
	const first: number[] = [];
	for (let i = 0; i < 205; i++) first.push((await reader.read()).value!);
	assert.deepEqual(
		first,
		Array.from({ length: 205 }, (_, i) => i),
	);
	writer.enqueue(999);
	writer.close();
	assert.deepEqual((await reader.read()).value, 999);
	assert.deepEqual((await reader.read()).done, true);
});

test("sign-on request ids are freed on response and stay within 15 bits", async () => {
	const stub = stubClient({});
	const manager = new ConnManager(stub.client as never);
	const sent: Uint8Array[] = [];
	const conn = {
		writeRequest: (_type: number, data: Uint8Array) => {
			sent.push(data);
			return Promise.resolve();
		},
	};
	manager.conns = [conn as never];
	(manager as never as { thrift: unknown }).thrift = undefined;
	(stub.client as never as { thrift: unknown }).thrift = {
		writeThrift: () => new Uint8Array([0]),
	};
	for (let i = 0; i < 3; i++) {
		const { id } = await manager.buildAndSendSignOnRequest(conn as never, 3, {});
		assert.isOk(id >= 1 && id <= 0x7fff);
		// Unknown service response path still frees the entry via
		// the stale/unknown handling; simulate by direct response
		// to a service-3 frame with garbage (logged, entry freed).
		await manager._OnSignOnResponse(id, true, new Uint8Array([0]));
		assert.deepEqual(id in manager.signOnRequests, false);
	}
	assert.throws(() => manager.buildRequest(3, new Uint8Array(70_000)), /u16/);
});

test("_OnPushResponse serializes square fetches", async () => {
	let active = 0;
	let maxActive = 0;
	const tokens: unknown[] = [];
	const stub = stubClient({
		fetchMyEvents: async () => {
			active++;
			maxActive = Math.max(maxActive, active);
			tokens.push((stub.client.poll.sync as Record<string, unknown>).square);
			await new Promise((resolve) => setTimeout(resolve, 20));
			active--;
			return {
				events: [{ id: tokens.length }],
				syncToken: `tok${tokens.length}`,
				subscription: { subscriptionId: 1 },
			};
		},
	});
	const manager = new ConnManager(stub.client as never);
	await Promise.all([manager._OnPushResponse(squarePush), manager._OnPushResponse(squarePush)]);
	assert.deepEqual(maxActive, 1);
	assert.deepEqual(tokens, ["before", "tok1"]);
});
