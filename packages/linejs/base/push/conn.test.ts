import { assert, test } from "vite-plus/test";
import { Conn } from "./conn.ts";

// `Conn.new` races the connect against a 300 ms fallback timer that stays
// armed even once the connect has settled. Waiting it out keeps the default
// op sanitizer from reporting it as a leak.
const CONNECT_FALLBACK_MS = 350;

function stubManager(fetch: () => Promise<Response>, onLog?: () => void) {
	const logs: { type: string; data: Record<string, unknown> }[] = [];
	const manager = {
		client: {
			fetch,
			log(type: string, data: Record<string, unknown>) {
				logs.push({ type, data });
				onLog?.();
			},
		},
		log() {},
	};
	return { manager, logs };
}

function settleFallbackTimer(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, CONNECT_FALLBACK_MS));
}

// A transport failure used to reject the floating IIFE inside `new`, which
// nobody awaited: Deno tore the whole process down with "Uncaught (in
// promise) TypeError: fetch failed". test's default sanitizers turn
// that same unhandled rejection into a test failure.
test("Conn.new reports a transport failure instead of crashing", async () => {
	const { manager, logs } = stubManager(() => Promise.reject(new TypeError("fetch failed")));
	const conn = new Conn(manager as never);

	await conn.new("example.invalid", 443, "/PUSH/1/subs?m=1");

	assert.deepEqual(conn.resStream, undefined);
	assert.deepEqual(
		logs.map((entry) => entry.type),
		["LegyPusherError"],
	);
	assert.instanceOf(logs[0].data.error, TypeError);
	// `reqStream` is still handed back so the caller can shut the conn down.
	assert.isOk(conn.reqStream);
	await conn.close();
	await settleFallbackTimer();
});

// `log` is a user-supplied listener, so it can throw. Reporting the error
// before resolving, and outside any guard, would let that throw reject the
// very handler that exists to stop an unhandled rejection.
test("Conn.new survives a log listener that throws", async () => {
	const { manager, logs } = stubManager(
		() => Promise.reject(new TypeError("fetch failed")),
		() => {
			throw new Error("log listener failed");
		},
	);
	const conn = new Conn(manager as never);

	await conn.new("example.invalid", 443, "/PUSH/1/subs?m=1");

	assert.deepEqual(conn.resStream, undefined);
	// The listener was still called; only its own failure was swallowed.
	assert.deepEqual(
		logs.map((entry) => entry.type),
		["LegyPusherError"],
	);
	assert.instanceOf(logs[0].data.error, TypeError);
	assert.isOk(conn.reqStream);
	await conn.close();
	await settleFallbackTimer();
});

test("Conn.new reports a response without a body", async () => {
	const { manager, logs } = stubManager(() => Promise.resolve(new Response(null, { status: 204 })));
	const conn = new Conn(manager as never);

	await conn.new("example.invalid", 443, "/PUSH/1/subs?m=1");

	assert.deepEqual(conn.resStream, undefined);
	assert.deepEqual(
		logs.map((entry) => entry.type),
		["LegyPusherError"],
	);
	assert.instanceOf(logs[0].data.error, Error);
	assert.deepEqual((logs[0].data.error as Error).message, "no body");
	await conn.close();
	await settleFallbackTimer();
});

test("Conn.new keeps the response stream on success", async () => {
	const { manager, logs } = stubManager(() =>
		Promise.resolve(new Response(new Uint8Array([1, 2, 3]))),
	);
	const conn = new Conn(manager as never);

	await conn.new("example.invalid", 443, "/PUSH/1/subs?m=1");

	assert.isOk(conn.resStream);
	assert.deepEqual(logs, []);
	await conn.resStream.cancel();
	await conn.close();
	await settleFallbackTimer();
});

// Regression: response headers taking longer than the old fixed
// 300+500 ms grace period used to make read() throw "no resStream"
// while the fetch stayed pending (never aborted), and the reconnect
// loop then issued another /PUSH/1/subs on top of the pending one.
test("Conn.read waits for slow response headers instead of abandoning the fetch", async () => {
	let fetchCalls = 0;
	const { manager } = stubManager(() => {
		fetchCalls++;
		return new Promise<Response>((resolve) => {
			setTimeout(() => resolve(new Response(new Uint8Array(0))), 900);
		});
	});
	const conn = new Conn(manager as never);
	await conn.new("example.invalid", 443, "/PUSH/1/subs?m=132");
	const started = Date.now();
	await conn.read();
	assert.isOk(Date.now() - started >= 500, "read gave up before headers arrived");
	assert.deepEqual(fetchCalls, 1);
	assert.isTrue(conn.closed);
});

// Regression: closing during the connect window must abort the
// in-flight fetch. Previously the abort handle was only published
// after a 300 ms race, so the request stayed pending in the browser.
test("Conn.close aborts a still-pending connect fetch", async () => {
	let signal: AbortSignal | undefined;
	const { manager } = stubManager((...args: unknown[]) => {
		signal = (args[1] as RequestInit).signal ?? undefined;
		return new Promise<Response>(() => {});
	});
	const conn = new Conn(manager as never);
	const connecting = conn.new("example.invalid", 443, "/PUSH/1/subs?m=132");
	await new Promise((resolve) => setTimeout(resolve, 50));
	await conn.close();
	assert.isTrue(signal?.aborted);
	await connecting;
});

// Audit #4: a chunk ending inside the 3-byte header used to produce
// NaN lengths and kill the connection; unknown frame types threw.
test("Conn.onDataReceived buffers header fragments and drops unknown frames", () => {
	const pings: number[] = [];
	const { manager } = stubManager(() => Promise.reject(new Error("unused")));
	(manager as Record<string, unknown>).onPingCallback = (id: number) => pings.push(id);
	(manager as Record<string, unknown>).onPushResponse = () => {};
	(manager as Record<string, unknown>).onSignOnResponse = () => {};
	const conn = new Conn(manager as never);
	// ping frame: len 3, type 1, pingType ACK_REQUIRED(2), pingId 7
	const frame = Uint8Array.from([0, 3, 1, 2, 0, 7]);
	conn.onDataReceived(frame.subarray(0, 1));
	conn.onDataReceived(frame.subarray(1, 4));
	assert.deepEqual(pings, []);
	conn.onDataReceived(frame.subarray(4));
	assert.deepEqual(pings, [7]);
	// Unknown frame type 99 and a short ping: dropped, not thrown,
	// and the following valid frame still parses.
	conn.onDataReceived(Uint8Array.from([0, 2, 99, 1, 2, 0, 1, 1, 2, 0, 3, 1, 2, 0, 8]));
	assert.deepEqual(pings, [7, 8]);
});

// Audit #16: queued chunks must not be overtaken; close drains;
// enqueue after close is dropped; renew replaces the stream.
test("Conn.createAsyncReadableStream keeps order across backpressure and renew", async () => {
	const { manager } = stubManager(() => Promise.reject(new Error("unused")));
	const conn = new Conn(manager as never);
	const writer = conn.createAsyncReadableStream();
	for (let i = 0; i < 250; i++) writer.enqueue(Uint8Array.of(i % 256));
	writer.close();
	writer.enqueue(Uint8Array.of(99));
	const reader = writer.stream.getReader();
	const got: number[] = [];
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		got.push(...value);
	}
	assert.deepEqual(
		got,
		Array.from({ length: 250 }, (_, i) => i % 256),
	);

	const before = writer.stream;
	writer.renew();
	assert.notStrictEqual(writer.stream, before);
	writer.enqueue(Uint8Array.of(42));
	writer.close();
	const renewed = await new Response(writer.stream).arrayBuffer();
	assert.deepEqual([...new Uint8Array(renewed)], [42]);
});
