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
