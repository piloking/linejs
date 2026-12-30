import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { BaseClient } from "../core/mod.ts";
import { Polling } from "./mod.ts";

// A response without `operationResponse.operations` used to hit an early
// `continue`, skipping the sleep AND the abort check — a hot spin that
// hammered talk.sync and ignored the AbortSignal.
test("_listenTalkEvents sleeps between polls and honors abort", async () => {
	let syncCalls = 0;
	const client = {
		authToken: "token",
		talk: {
			sync() {
				syncCalls++;
				return Promise.resolve({});
			},
		},
		log() {},
	};
	const polling = new Polling(client as never);

	const controller = new AbortController();
	setTimeout(() => controller.abort(), 150);

	const start = Date.now();
	for await (const _ of polling._listenTalkEvents({
		signal: controller.signal,
		pollingInterval: 50,
	})) {
		// no events expected
	}
	const elapsed = Date.now() - start;

	assert.isOk(syncCalls <= 8, `expected a bounded number of polls, got ${syncCalls}`);
	assert.isOk(elapsed >= 100, `loop ended too early (${elapsed}ms)`);
});

test("failed pusher initialization resets listening state for retry", async () => {
	const failure = new Error("connection failed");
	const base = new BaseClient({ device: "IOSIPAD" });
	base.authToken = "token";
	let attempts = 0;
	base.push.initializeConn = () => {
		attempts++;
		return Promise.reject(failure);
	};
	const polling = new Polling(base);
	await assertRejects(() => polling.initLegyPusher());
	assert.deepEqual(polling.islisten, false);
	await assertRejects(() => polling.initLegyPusher());
	assert.deepEqual(attempts, 2);
});

test("pusher failure reaches the stream reader instead of hanging", async () => {
	const failure = new Error("connection failed");
	const base = new BaseClient({ device: "IOSIPAD" });
	base.authToken = "token";
	base.push.initializeConn = () => Promise.reject(failure);
	const polling = new Polling(base);
	const reader = polling.listenTalkEvents().getReader();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const error = await assertRejects(() =>
			Promise.race([
				reader.read(),
				new Promise((_, reject) => {
					timer = setTimeout(() => reject(new Error("reader hung")), 100);
				}),
			]),
		);
		assert.strictEqual(error, failure);
	} finally {
		clearTimeout(timer);
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
});

// `listenTalkEvents` starts the pusher loop and hands back a stream without
// awaiting the loop. A first connect that fails makes `initLegyPusher` rethrow,
// and that rejection used to escape as "Uncaught (in promise)" — fatal to the
// host process, and a test failure under test's default sanitizers.
test("listenTalkEvents reports a pusher that cannot connect", async () => {
	const logs: string[] = [];
	let settle!: () => void;
	const reported = new Promise<void>((resolve) => {
		settle = resolve;
	});
	const stream = new ReadableStream();
	const client = {
		authToken: "token",
		push: {
			opStream: { renew() {}, stream },
			initializeConn: () => Promise.reject(new TypeError("connect failed")),
		},
		log(type: string) {
			logs.push(type);
			// The rethrow is reported after `_cannot_init`, so wait for both.
			if (logs.length === 2) settle();
		},
	};
	const polling = new Polling(client as never);

	// The caller still gets its stream; only the loop behind it gave up.
	assert.deepEqual(polling.listenTalkEvents(), stream);
	await reported;

	assert.deepEqual(logs, ["LegyPusherError_cannot_init", "LegyPusherError"]);
});

// `log` fans out to user-supplied listeners, so reporting outside a guard would
// let one of those throws reject the very handler that stops the crash.
test("listenSquareEvents survives a log listener that throws", async () => {
	const logs: string[] = [];
	let settle!: () => void;
	const reported = new Promise<void>((resolve) => {
		settle = resolve;
	});
	const client = {
		authToken: "token",
		push: {
			sqStream: { renew() {}, stream: new ReadableStream() },
			initializeConn: () => Promise.reject(new TypeError("connect failed")),
		},
		log(type: string) {
			logs.push(type);
			if (logs.length === 2) settle();
			if (type === "LegyPusherError") {
				throw new Error("log listener failed");
			}
		},
	};
	const polling = new Polling(client as never);

	polling.listenSquareEvents();
	await reported;

	assert.deepEqual(logs, ["LegyPusherError_cannot_init", "LegyPusherError"]);
});

test("shared pusher failure rejects both streams even when logging throws", async () => {
	const failure = new Error("original connect failure");
	const base = new BaseClient({ device: "IOSIPAD" });
	base.authToken = "token";
	base.on("log", () => {
		throw new Error("log failure");
	});
	let attempts = 0;
	base.push.initializeConn = () => {
		attempts++;
		return Promise.reject(failure);
	};
	const polling = new Polling(base);
	const talk = polling.listenTalkEvents().getReader();
	const square = polling.listenSquareEvents().getReader();
	try {
		const errors = await Promise.all([
			assertRejects(() => talk.read()),
			assertRejects(() => square.read()),
		]);
		for (const error of errors) assert.strictEqual(error, failure);
		assert.deepEqual(polling.islisten, false);
		assert.deepEqual(attempts, 1);
	} finally {
		talk.releaseLock();
		square.releaseLock();
	}
});

// `listen --duration` printed its summary but never exited: the abort closed
// the event streams, while the pusher kept its connection and reconnected
// forever (#266).
test("stopLegyPusher ends the reconnect loop and closes the connection", async () => {
	let inits = 0;
	let closes = 0;
	let releaseRead!: () => void;
	const client = {
		authToken: "token",
		push: {
			initializeConn() {
				inits++;
				return Promise.resolve();
			},
			InitAndRead() {
				return new Promise<void>((resolve) => {
					releaseRead = resolve;
				});
			},
			closeAll() {
				closes++;
				// Closing the connection ends the pending read.
				releaseRead?.();
			},
		},
		log() {},
	};
	const polling = new Polling(client as never);

	const loop = polling.initLegyPusher();
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(inits, 1);
	assert.isTrue(polling.islisten);

	polling.stopLegyPusher();
	const start = Date.now();
	await loop;

	assert.isOk(Date.now() - start < 1000, "loop waited for the reconnect delay");
	assert.deepEqual(inits, 1);
	assert.isOk(closes >= 1);
	assert.isFalse(polling.islisten);
});

test("sync cursors persist through storage and restore on a new Polling", async () => {
	const base = new BaseClient({ device: "IOSIPAD" });
	const polling = new Polling(base);
	polling.updateSyncData({ square: "sq-token", talk: { revision: 9007199254740993n } });
	await polling.persistSyncData();

	const restored = new Polling(base);
	await restored.loadSyncData();
	assert.deepEqual(restored.sync.square, "sq-token");
	assert.deepEqual(restored.sync.talk.revision, 9007199254740993n);

	// Caller-set cursors are not overwritten by stored ones.
	const preset = new Polling(base);
	preset.sync.talk.revision = 5;
	await preset.loadSyncData();
	assert.deepEqual(preset.sync.talk.revision, 5);

	// Opting out disables both directions.
	const optedOut = new Polling(base, { persistSync: false });
	await optedOut.loadSyncData();
	assert.deepEqual(optedOut.sync.talk.revision, 0);
});

test("resyncTalk polls until caught up and reports revision gaps", async () => {
	const gaps: unknown[] = [];
	const batches = [
		{ operationResponse: { operations: [{ revision: 11 }, { revision: 14 }] } },
		{ operationResponse: { operations: [{ revision: 15 }] } },
		{},
	];
	const client = {
		authToken: "token",
		talk: { sync: () => Promise.resolve(batches.shift() ?? {}) },
		log() {},
		emit() {},
	};
	const polling = new Polling(client as never, {
		onSyncGap: (gap) => gaps.push(gap),
	});
	polling.sync.talk.revision = 10;
	const received = await polling.resyncTalk();
	assert.deepEqual(
		received.map((op) => op.revision),
		[11, 14, 15] as unknown as bigint[],
	);
	assert.deepEqual(polling.sync.talk.revision, 15);
	assert.deepEqual(gaps, [{ expected: 12n, received: 14n, missing: 2n }]);
});

test("expired revision resets cursors and retries sync once", async () => {
	const seenRevisions: unknown[] = [];
	let calls = 0;
	const client = {
		authToken: "token",
		talk: {
			sync(options: { revision?: unknown }) {
				calls++;
				seenRevisions.push(options.revision);
				if (calls === 1) {
					return Promise.reject(
						Object.assign(new Error("expired"), { data: { code: "EXPIRED_REVISION" } }),
					);
				}
				return Promise.resolve({
					fullSyncResponse: { nextRevision: 100 },
					operationResponse: { operations: [] },
				});
			},
		},
		log() {},
		emit() {},
	};
	const polling = new Polling(client as never);
	polling.sync.talk.revision = 10;
	await polling.resyncTalk();
	assert.deepEqual(seenRevisions, [10, 0]);
	assert.deepEqual(polling.sync.talk.revision, 100);
});

test("polling fallback feeds the talk stream when push cannot connect", async () => {
	const base = new BaseClient({ device: "IOSIPAD" });
	base.authToken = "token";
	base.push.initializeConn = () => Promise.reject(new TypeError("streaming unsupported"));
	base.square.fetchMyEvents = (() =>
		Promise.resolve({ events: [], syncToken: "sq", subscription: {} })) as never;
	let syncCalls = 0;
	base.talk.sync = (() => {
		syncCalls++;
		if (syncCalls === 1) {
			return Promise.resolve({
				operationResponse: { operations: [{ revision: 1, type: "RECEIVE_MESSAGE" }] },
			});
		}
		return Promise.resolve({});
	}) as never;
	const polling = new Polling(base, { reconnectDelayMs: 10 });
	const reader = polling.listenTalkEvents({ fallbackToPolling: true }).getReader();
	try {
		const first = await Promise.race([
			reader.read(),
			new Promise((_, reject) =>
				setTimeout(() => reject(new Error("fallback delivered nothing")), 1000),
			),
		]);
		assert.deepEqual((first as { value: { revision: number } }).value.revision, 1);
	} finally {
		polling.stopLegyPusher();
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
	// Give the loop a turn to observe the stop flag.
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.isFalse(polling.islisten);
});

// A push connection that dies immediately (browser fetch streaming
// unsupported) must not reconnect every few seconds forever: the
// reconnect delay doubles per short-lived attempt up to the cap.
test("pusher reconnect backs off exponentially on short-lived connections", async () => {
	let inits = 0;
	const client = {
		authToken: "token",
		push: {
			initializeConn() {
				inits++;
				return Promise.resolve();
			},
			InitAndRead() {
				return Promise.reject(new Error("stream died"));
			},
			closeAll() {},
		},
		log() {},
	};
	const polling = new Polling(client as never, {
		reconnectDelayMs: 20,
		reconnectMaxDelayMs: 80,
	});
	const loop = polling.initLegyPusher();
	try {
		await new Promise((resolve) => setTimeout(resolve, 300));
		// Delays 20+40+80+80... => about 4 attempts in 300ms, not ~15
		// at a fixed 20ms cadence.
		assert.isOk(inits >= 2 && inits <= 6, `expected backed-off attempts, got ${inits}`);
	} finally {
		polling.stopLegyPusher();
		await loop;
	}
});

// Regression: stop + immediate restart while the old loop was parked
// in the reconnect backoff. The old loop must not issue another
// subscription, and exactly one (new) loop must end up running.
test("stop then restart during reconnect backoff keeps a single pusher loop", async () => {
	let inits = 0;
	let releaseRead!: () => void;
	const client = {
		authToken: "token",
		push: {
			initializeConn() {
				inits++;
				return Promise.resolve();
			},
			InitAndRead() {
				if (inits === 1) return Promise.reject(new Error("stream died"));
				return new Promise<void>((resolve) => {
					releaseRead = resolve;
				});
			},
			closeAll() {
				releaseRead?.();
			},
		},
		log() {},
	};
	const polling = new Polling(client as never, { reconnectDelayMs: 5000 });
	const first = polling.initLegyPusher();
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.deepEqual(inits, 1);

	polling.stopLegyPusher();
	const second = polling.initLegyPusher();
	await new Promise((resolve) => setTimeout(resolve, 50));
	// The restart took over immediately (backoff sleep interrupted)
	// and the stopped loop did not fire another subscription.
	assert.deepEqual(inits, 2);
	assert.isTrue(polling.islisten);

	polling.stopLegyPusher();
	await Promise.all([first, second]);
	assert.deepEqual(inits, 2);
	assert.isFalse(polling.islisten);
});

// listenTalkEvents + listenSquareEvents (and repeat calls) share one
// pusher loop: a pending subscription must not be duplicated.
test("repeat listen calls share one pending pusher loop", async () => {
	let inits = 0;
	let releaseRead!: () => void;
	const client = {
		authToken: "token",
		push: {
			opStream: { renew() {}, stream: new ReadableStream() },
			sqStream: { renew() {}, stream: new ReadableStream() },
			initializeConn() {
				inits++;
				return Promise.resolve();
			},
			InitAndRead() {
				return new Promise<void>((resolve) => {
					releaseRead = resolve;
				});
			},
			closeAll() {
				releaseRead?.();
			},
		},
		log() {},
	};
	const polling = new Polling(client as never);
	polling.listenTalkEvents();
	polling.listenSquareEvents();
	polling.listenTalkEvents();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.deepEqual(inits, 1);
	polling.stopLegyPusher();
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.isFalse(polling.islisten);
});

// Fallback polling is not a constant background poll: it starts only
// after a push failure is detected and stops once push connects.
test("fallback polling runs only while push is down", async () => {
	let pushDown = true;
	let syncCalls = 0;
	let releaseRead!: () => void;
	const client = {
		authToken: "token",
		push: {
			opStream: { renew() {}, stream: new ReadableStream(), enqueue() {} },
			sqStream: { renew() {}, stream: new ReadableStream(), enqueue() {} },
			initializeConn() {
				return pushDown ? Promise.reject(new Error("push down")) : Promise.resolve();
			},
			InitAndRead() {
				return new Promise<void>((resolve) => {
					releaseRead = resolve;
				});
			},
			closeAll() {
				releaseRead?.();
			},
		},
		talk: {
			sync() {
				syncCalls++;
				return Promise.resolve({});
			},
		},
		square: {
			fetchMyEvents() {
				return Promise.resolve({ events: [], syncToken: "sq" });
			},
		},
		log() {},
		emit() {},
	};
	const polling = new Polling(client as never, {
		reconnectDelayMs: 30,
		fallbackToPolling: true,
		fallbackPollIntervalMs: 20,
	});
	polling.listenTarget = [8];
	const loop = polling.initLegyPusher();
	// Push down: fallback polls repeatedly (not just once per reconnect).
	await new Promise((resolve) => setTimeout(resolve, 150));
	const whileDown = syncCalls;
	assert.isOk(whileDown >= 3, `expected repeated fallback polls, got ${whileDown}`);

	// Push recovers on a reconnect attempt: polling must stop.
	pushDown = false;
	await new Promise((resolve) => setTimeout(resolve, 100));
	const afterRecovery = syncCalls;
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.deepEqual(syncCalls, afterRecovery);

	polling.stopLegyPusher();
	await loop;
});

test("listen without authToken errors the stream instead of hanging", async () => {
	const base = new BaseClient({ device: "IOSIPAD" });
	const polling = new Polling(base);
	const stream = polling.listenTalkEvents();
	const reader = stream.getReader();
	await assertRejects(() => reader.read(), /no authToken/);
});

test("updateSyncData never rewinds talk cursors", () => {
	const base = new BaseClient({ device: "IOSIPAD" });
	const polling = new Polling(base);
	polling.updateSyncData({ talk: { revision: 20n } });
	polling.updateSyncData({ talk: { revision: 15n } });
	polling.updateSyncData({ talk: { revision: undefined } });
	assert.deepEqual(polling.sync.talk.revision, 20n);
	polling.updateSyncData({ talk: { revision: 0 } }, { force: true });
	assert.deepEqual(polling.sync.talk.revision, 0);
});

test("loadSyncData is single-flight", async () => {
	const base = new BaseClient({ device: "IOSIPAD" });
	let reads = 0;
	base.storage.get = async () => {
		reads++;
		await new Promise((resolve) => setTimeout(resolve, 20));
		return { v: 1, square: "sq", talk: { revision: "42" } };
	};
	const polling = new Polling(base);
	const [a, b] = await Promise.all([polling.loadSyncData(), polling.loadSyncData()]);
	assert.deepEqual(reads, 1);
	assert.deepEqual(a.talk.revision, 42n);
	assert.deepEqual(b.square, "sq");
});
