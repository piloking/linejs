import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import { BaseClient } from "../core/mod.ts";
import { type NestedArray, Protocols } from "../thrift/readwrite/declares.ts";
import { writeThrift } from "../thrift/readwrite/write.ts";

const nextAccess = "NEXT-ACCESS-MARKER";
const bodyText = "<html>BODY-MARKER</html>";
const pathToken = "PATH-MARKER";

/** Every place a logger or error serializer reads an error from. */
function errorText(error: Error): string {
	return [
		error.message,
		error.stack ?? "",
		JSON.stringify({ ...error }),
		String(error.cause ?? ""),
	].join("\n");
}

// A gateway error page is not Thrift, so the parse fails. That error used to
// print every response header, x-line-next-access included, and the body as
// hex, and callers copy the message into logs and tool output. A caller's
// path may carry a query string, so the error leaves the path out too.
test("request — an unparsable response names no headers, body or path", async () => {
	const base = new BaseClient({
		device: "DESKTOPWIN",
		fetch: () =>
			Promise.resolve(
				new Response(bodyText, {
					status: 503,
					headers: { "x-line-next-access": nextAccess },
				}),
			),
	});
	const body = new TextEncoder().encode(bodyText);

	const error = await assertRejects(() =>
		base.request.request([], "getProfile", 3, true, `/S3?token=${pathToken}`),
	);

	assert.strictEqual(Object.getPrototypeOf(error), Error.prototype);
	const text = errorText(error);
	assert.notInclude(text, nextAccess);
	assert.notInclude(text, bodyText);
	assert.notInclude(text, pathToken);
	assert.notInclude(text, [...body].map((byte) => byte.toString(16)).join(" "));
	assert.deepEqual(error.cause, undefined);
	assert.deepEqual(
		error.message,
		`Request internal failed: status=503 method=getProfile bodyLength=${body.length}`,
	);
});

function replyWith(fields: NestedArray, methodName: string): BaseClient {
	const body = writeThrift(fields, methodName, Protocols[4]);
	return new BaseClient({
		device: "DESKTOPWIN",
		fetch: () => Promise.resolve(new Response(new Uint8Array(body))),
	});
}

// Field 0 carries the result, and false, 0 and "" are results like any
// other. Only a reply that lacks field 0 but has other fields (an exception)
// is an error.
test("request — a false, 0 or empty result is returned, not thrown", async () => {
	const cases: [string, NestedArray, unknown][] = [
		["isUseridAvailable", [[2, 0, false]], false],
		["getServerTime", [[10, 0, 0]], 0],
		["issueNonce", [[11, 0, ""]], ""],
	];
	for (const [methodName, fields, expected] of cases) {
		const base = replyWith(fields, methodName);
		assert.strictEqual(
			await base.request.request([], methodName, 4, false, "/S4"),
			expected,
			methodName,
		);
	}
});

test("request — an enum result of 0 is renamed and returned", async () => {
	const base = replyWith([[8, 0, 0]], "getPurchaseEnabledStatus");

	assert.strictEqual(
		await base.request.request([], "getPurchaseEnabledStatus", 4, true, "/S4"),
		"OK",
	);
});

test("request — a void reply returns undefined", async () => {
	const base = replyWith([], "noop");

	assert.strictEqual(await base.request.request([], "noop", 4, false, "/S4"), undefined);
});

test("request — an exception reply still throws", async () => {
	const base = replyWith([[12, 1, [[8, 1, 5]]]], "isUseridAvailable");

	const error = await assertRejects(() =>
		base.request.request([], "isUseridAvailable", 4, false, "/S4"),
	);
	assert.match(error.message, /isUseridAvailable\(\/S4\)/);
});

test("request — headers follow the updated device profile", () => {
	const base = new BaseClient({ device: "ANDROID" });
	const header = base.request.getHeader();
	assert.deepEqual(header["x-line-application"], "ANDROID\t26.18.2\tAndroid OS\t16");
	assert.deepEqual(header["user-agent"], "Line/26.18.2");
	assert.deepEqual(base.request.endpointPool.candidates, [
		"legy.line-apps.com",
		"legy-jp.line-apps.com",
		"legy-backup.line-apps.com",
	]);
});

test("request — idempotent methods retry on connection failure and rotate endpoint", async () => {
	const hosts: string[] = [];
	const body = writeThrift([[11, 0, "ok"]], "getProfile", Protocols[4]);
	const base = new BaseClient({
		device: "DESKTOPWIN",
		fetch: (req) => {
			hosts.push(new URL(req.url).host);
			if (hosts.length === 1) return Promise.reject(new TypeError("fetch failed"));
			return Promise.resolve(new Response(new Uint8Array(body)));
		},
	});
	const result = await base.request.request([], "getProfile", 4, false, "/S4", {}, 30_000, {
		retry: { baseDelayMs: 1, jitter: "none" },
	});
	assert.deepEqual(result, "ok");
	assert.deepEqual(hosts, ["legy.line-apps.com", "legy-jp.line-apps.com"]);
	assert.deepEqual(base.request.endpoint, "legy-jp.line-apps.com");
});

test("request — non-idempotent methods are not retried by default", async () => {
	let calls = 0;
	const base = new BaseClient({
		device: "DESKTOPWIN",
		fetch: () => {
			calls++;
			return Promise.reject(new TypeError("fetch failed"));
		},
	});
	await assertRejects(() =>
		base.request.request([], "sendMessage", 4, false, "/S4", {}, 30_000, {
			retry: { baseDelayMs: 1, jitter: "none" },
		}),
	);
	// Even with a retry policy, a send is not repeated without an explicit
	// idempotent assertion. The endpoint still rotates for later requests.
	assert.deepEqual(calls, 1);
	assert.deepEqual(base.request.endpoint, "legy-jp.line-apps.com");

	// Explicit opt-in does retry.
	calls = 0;
	const body = writeThrift([[11, 0, "sent"]], "sendMessage", Protocols[4]);
	const base2 = new BaseClient({
		device: "DESKTOPWIN",
		fetch: () => {
			calls++;
			if (calls === 1) return Promise.reject(new TypeError("fetch failed"));
			return Promise.resolve(new Response(new Uint8Array(body)));
		},
	});
	assert.deepEqual(
		await base2.request.request([], "sendMessage", 4, false, "/S4", {}, 30_000, {
			retry: { baseDelayMs: 1, jitter: "none" },
			idempotent: true,
		}),
		"sent",
	);
	assert.deepEqual(calls, 2);
});

test("request — retry: false disables retries for idempotent methods", async () => {
	let calls = 0;
	const base = new BaseClient({
		device: "DESKTOPWIN",
		fetch: () => {
			calls++;
			return Promise.reject(new TypeError("fetch failed"));
		},
	});
	await assertRejects(() =>
		base.request.request([], "getProfile", 4, false, "/S4", {}, 30_000, { retry: false }),
	);
	assert.deepEqual(calls, 1);
});

test("request — 503 with Retry-After is retried after the server delay", async () => {
	let calls = 0;
	const body = writeThrift([[11, 0, "ok"]], "getProfile", Protocols[4]);
	const base = new BaseClient({
		device: "DESKTOPWIN",
		fetch: () => {
			calls++;
			if (calls === 1) {
				return Promise.resolve(
					new Response("busy", { status: 503, headers: { "retry-after": "0" } }),
				);
			}
			return Promise.resolve(new Response(new Uint8Array(body)));
		},
	});
	assert.deepEqual(
		await base.request.request([], "getProfile", 4, false, "/S4", {}, 30_000, {
			retry: { baseDelayMs: 1, jitter: "none" },
		}),
		"ok",
	);
	assert.deepEqual(calls, 2);
});

test("request — applyConnInfo replaces fallback candidates", () => {
	const base = new BaseClient({ device: "DESKTOPWIN" });
	base.request.applyConnInfo({
		hosts: { legy: ["legy-jp.line-apps.com", "legy-backup.line-apps.com"] },
		revision: 3,
	});
	assert.deepEqual(base.request.endpointPool.candidates, [
		"legy.line-apps.com",
		"legy-jp.line-apps.com",
		"legy-backup.line-apps.com",
	]);
	assert.deepEqual(base.request.connInfo?.revision, 3);
});

// Measured 2026-12-20: legacy-opaque tokens get an empty 404 from the
// encrypted gateway (gf/enc and legy-host/enc alike); direct is the
// correct path. The first 404 retries direct and disables encryption
// for the rest of the client's life.
test("request — encrypted 404 falls back to direct and stops encrypting", async () => {
	const urls: string[] = [];
	const body = writeThrift([[10, 0, 42]], "getServerTime", Protocols[4]);
	const base = new BaseClient({
		device: "DESKTOPWIN",
		legy: { encrypted: true },
		fetch: (req) => {
			urls.push(req.url);
			return Promise.resolve(
				req.url.endsWith("/enc")
					? new Response("", { status: 404 })
					: new Response(new Uint8Array(body)),
			);
		},
	});
	base.authToken = "opaque-token";
	assert.strictEqual(await base.request.request([], "getServerTime", 4, false, "/S4"), 42);
	assert.deepEqual(urls, [
		"https://legy.line-apps.com/enc",
		"https://legy.line-apps.com/S4",
	]);
	urls.length = 0;
	assert.strictEqual(await base.request.request([], "getServerTime", 4, false, "/S4"), 42);
	assert.deepEqual(urls, ["https://legy.line-apps.com/S4"]);
});
