import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../test/assert.ts";
import {
	computeRetryDelay,
	DEFAULT_RETRY_POLICY,
	isIdempotentMethodName,
	parseRetryAfter,
	resolveRetryPolicy,
	withRetry,
} from "./retry.ts";

test("parseRetryAfter handles seconds, dates and junk", () => {
	assert.deepEqual(parseRetryAfter("2"), 2000);
	assert.deepEqual(parseRetryAfter("0"), 0);
	const now = Date.parse("Wed, 01 Jan 2025 00:00:00 GMT");
	assert.deepEqual(parseRetryAfter("Wed, 01 Jan 2025 00:00:05 GMT", now), 5000);
	assert.deepEqual(parseRetryAfter("Wed, 01 Jan 2024 00:00:05 GMT", now), 0);
	assert.deepEqual(parseRetryAfter(null), undefined);
	assert.deepEqual(parseRetryAfter("soon"), undefined);
});

test("computeRetryDelay backs off, caps, jitters and honors Retry-After", () => {
	const policy = { ...DEFAULT_RETRY_POLICY, jitter: "none" as const };
	assert.deepEqual(computeRetryDelay(1, policy), 300);
	assert.deepEqual(computeRetryDelay(2, policy), 600);
	assert.deepEqual(computeRetryDelay(3, policy), 1200);
	assert.deepEqual(computeRetryDelay(10, policy), 10_000);
	// Server delay wins when longer, and is capped.
	assert.deepEqual(computeRetryDelay(1, policy, 5000), 5000);
	assert.deepEqual(computeRetryDelay(1, policy, 60_000), 10_000);
	assert.deepEqual(computeRetryDelay(3, policy, 100), 1200);
	// Full jitter stays within [0, backoff] and never undercuts Retry-After.
	const jittery = { ...DEFAULT_RETRY_POLICY, jitter: "full" as const };
	assert.deepEqual(
		computeRetryDelay(1, jittery, undefined, () => 0),
		0,
	);
	assert.deepEqual(
		computeRetryDelay(1, jittery, undefined, () => 1),
		300,
	);
	assert.deepEqual(
		computeRetryDelay(1, jittery, 2000, () => 0),
		2000,
	);
});

test("isIdempotentMethodName is conservative", () => {
	for (const name of [
		"getProfile",
		"fetchMyEvents",
		"sync",
		"noop",
		"searchContacts",
		"isUseridAvailable",
		"acquireEncryptedAccessToken",
	]) {
		assert.isTrue(isIdempotentMethodName(name), name);
	}
	for (const name of [
		"sendMessage",
		"createChat",
		"deleteMessage",
		"updateProfile",
		"loginV2",
		"logout",
		"inviteIntoChat",
		"getOrCreateChat",
		"issueChannelToken",
		"refreshToken",
		"unknownMethod",
	]) {
		assert.isFalse(isIdempotentMethodName(name), name);
	}
});

test("resolveRetryPolicy merges defaults and honors false", () => {
	assert.deepEqual(resolveRetryPolicy(false), null);
	assert.deepEqual(resolveRetryPolicy(), DEFAULT_RETRY_POLICY);
	assert.deepEqual(resolveRetryPolicy({ maxAttempts: 5 })?.maxAttempts, 5);
	assert.deepEqual(resolveRetryPolicy({ maxAttempts: 5 })?.baseDelayMs, 300);
});

test("withRetry retries retryable failures and returns the result", async () => {
	let calls = 0;
	const delays: number[] = [];
	const result = await withRetry(
		() => {
			calls++;
			if (calls < 3) return Promise.reject(new TypeError("fetch failed"));
			return Promise.resolve("ok");
		},
		{
			policy: { ...DEFAULT_RETRY_POLICY, jitter: "none" },
			sleep: (ms) => {
				delays.push(ms);
				return Promise.resolve();
			},
		},
	);
	assert.deepEqual(result, "ok");
	assert.deepEqual(calls, 3);
	assert.deepEqual(delays, [300, 600]);
});

test("withRetry does not retry non-retryable failures", async () => {
	let calls = 0;
	const failure = Object.assign(new Error("bad"), { data: { code: "ILLEGAL_ARGUMENT" } });
	const error = await assertRejects(() =>
		withRetry(
			() => {
				calls++;
				return Promise.reject(failure);
			},
			{ policy: DEFAULT_RETRY_POLICY, sleep: () => Promise.resolve() },
		),
	);
	assert.strictEqual(error, failure);
	assert.deepEqual(calls, 1);
});

test("withRetry stops at maxAttempts and honors Retry-After", async () => {
	let calls = 0;
	const delays: number[] = [];
	const failure = Object.assign(new Error("busy"), { status: 429, retryAfterMs: 4000 });
	const error = await assertRejects(() =>
		withRetry(
			() => {
				calls++;
				return Promise.reject(failure);
			},
			{
				policy: { ...DEFAULT_RETRY_POLICY, maxAttempts: 2, jitter: "none" },
				sleep: (ms) => {
					delays.push(ms);
					return Promise.resolve();
				},
			},
		),
	);
	assert.strictEqual(error, failure);
	assert.deepEqual(calls, 2);
	assert.deepEqual(delays, [4000]);
});

test("withRetry never retries an AbortError, but still retries a TimeoutError", async () => {
	let calls = 0;
	const aborted = new DOMException("aborted", "AbortError");
	const error = await assertRejects(() =>
		withRetry(
			() => {
				calls++;
				return Promise.reject(aborted);
			},
			{ policy: DEFAULT_RETRY_POLICY, sleep: () => Promise.resolve() },
		),
	);
	assert.strictEqual(error, aborted);
	assert.deepEqual(calls, 1);

	calls = 0;
	const result = await withRetry(
		() => {
			calls++;
			return calls === 1
				? Promise.reject(new DOMException("timed out", "TimeoutError"))
				: Promise.resolve("ok");
		},
		{ policy: DEFAULT_RETRY_POLICY, sleep: () => Promise.resolve() },
	);
	assert.deepEqual(result, "ok");
	assert.deepEqual(calls, 2);
});

test("withRetry abort during backoff rejects with the reason and stops", async () => {
	const controller = new AbortController();
	const reason = new Error("cancel during backoff");
	let calls = 0;
	const started = Date.now();
	const error = await assertRejects(() =>
		withRetry(
			() => {
				calls++;
				queueMicrotask(() => controller.abort(reason));
				return Promise.reject(new TypeError("fetch failed"));
			},
			{
				policy: { ...DEFAULT_RETRY_POLICY, baseDelayMs: 60_000, maxDelayMs: 60_000 },
				signal: controller.signal,
			},
		),
	);
	assert.strictEqual(error, reason);
	assert.deepEqual(calls, 1);
	assert.isBelow(Date.now() - started, 5_000);
});

test("retry policy validation rejects infinite-loop policies", async () => {
	assert.throws(() => resolveRetryPolicy({ maxAttempts: Number.NaN }), /maxAttempts/);
	assert.throws(() => resolveRetryPolicy({ maxAttempts: 0 }), /maxAttempts/);
	assert.throws(() => resolveRetryPolicy({ baseDelayMs: -1 }), /baseDelayMs/);
	assert.deepEqual(parseRetryAfter("  "), undefined);
	assert.deepEqual(parseRetryAfter("0x10"), undefined);
	assert.isFalse(isIdempotentMethodName("get1"));
});
