import { abortReason, isAbortError, throwIfAborted } from "../core/utils/abort.ts";
import { classifyError } from "../core/utils/errors.ts";

/**
 * Shared retry policy for the request layer: exponential backoff with
 * jitter, honoring server-provided delays (Retry-After).
 *
 * Safety rule: retrying is only safe for idempotent operations. Sending a
 * message twice is worse than failing once, so the request layer enables
 * retries by default only for method names that are known read-only
 * ({@link isIdempotentMethodName}); everything else needs an explicit
 * opt-in from the caller who knows the operation is safe to repeat.
 */

export interface RetryPolicy {
	/** Total attempts including the first one. Default 3. */
	maxAttempts: number;
	/** Delay before the first retry; doubled per attempt. Default 300ms. */
	baseDelayMs: number;
	/** Upper bound for a single delay (Retry-After included). Default 10s. */
	maxDelayMs: number;
	/** `"full"` randomizes each delay in [0, computed]. Default `"full"`. */
	jitter: "full" | "none";
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
	maxAttempts: 3,
	baseDelayMs: 300,
	maxDelayMs: 10_000,
	jitter: "full",
};

export function resolveRetryPolicy(policy?: Partial<RetryPolicy> | false): RetryPolicy | null {
	if (policy === false) return null;
	const resolved = { ...DEFAULT_RETRY_POLICY, ...policy };
	validateRetryPolicy(resolved);
	return resolved;
}

/** Reject policies that would loop forever or sleep nonsensically. */
export function validateRetryPolicy(policy: RetryPolicy): void {
	if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) {
		throw new RangeError("retry maxAttempts must be a positive integer");
	}
	for (const [name, value] of [
		["baseDelayMs", policy.baseDelayMs],
		["maxDelayMs", policy.maxDelayMs],
	] as const) {
		if (!Number.isFinite(value) || value < 0) {
			throw new RangeError(`retry ${name} must be a finite non-negative number`);
		}
	}
	if (policy.jitter !== "full" && policy.jitter !== "none") {
		throw new RangeError('retry jitter must be "full" or "none"');
	}
}

/**
 * Parse a `Retry-After` header value (delta-seconds or HTTP-date) into
 * milliseconds from `now`. Returns undefined for missing/invalid values.
 */
export function parseRetryAfter(
	value: string | null | undefined,
	now: number = Date.now(),
): number | undefined {
	if (!value) return undefined;
	if (/^\d+$/.test(value.trim())) {
		return Number(value.trim()) * 1000;
	}
	const date = Date.parse(value);
	if (!Number.isNaN(date)) {
		return Math.max(0, date - now);
	}
	return undefined;
}

/**
 * Delay before retry number `attempt` (1 for the first retry).
 * A server-provided delay wins over the computed backoff when it is longer;
 * both are capped at `maxDelayMs`. Jitter never shortens a server-provided
 * delay below what the server asked for.
 */
export function computeRetryDelay(
	attempt: number,
	policy: RetryPolicy,
	retryAfterMs?: number,
	random: () => number = Math.random,
): number {
	validateRetryPolicy(policy);
	const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.trunc(attempt)) : 1;
	const backoff = Math.min(
		policy.maxDelayMs,
		policy.baseDelayMs * 2 ** Math.max(0, safeAttempt - 1),
	);
	const jittered = policy.jitter === "full" ? backoff * random() : backoff;
	if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
		return Math.min(policy.maxDelayMs, Math.max(jittered, retryAfterMs));
	}
	return jittered;
}

const IDEMPOTENT_PREFIXES = [
	"get",
	"fetch",
	"find",
	"search",
	"list",
	"check",
	"is",
	"has",
	"can",
	"sync",
	"noop",
	"ping",
	"acquire", // acquiring a token does not mutate user-visible state
];

const NON_IDEMPOTENT_OVERRIDES = new Set([
	// "getOrCreate*" style names create state despite the prefix.
	"getOrCreateChat",
]);

/**
 * Whether a thrift method name is known read-only (safe to retry).
 * This is a conservative name heuristic: unknown names are treated as
 * non-idempotent, so send/create/delete/update style operations are never
 * retried by default.
 */
export function isIdempotentMethodName(methodName: string): boolean {
	if (NON_IDEMPOTENT_OVERRIDES.has(methodName)) return false;
	return IDEMPOTENT_PREFIXES.some(
		(prefix) =>
			methodName === prefix ||
			(methodName.startsWith(prefix) &&
				methodName.length > prefix.length &&
				/^[A-Z]$/.test(methodName[prefix.length])),
	);
}

export interface WithRetryOptions {
	policy: RetryPolicy;
	/** Decide whether this failure may be retried. Defaults to error classification. */
	shouldRetry?: (error: unknown, attempt: number) => boolean;
	sleep?: (ms: number) => Promise<void>;
	random?: () => number;
	onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
	/**
	 * Cancels the whole operation: no further attempts are made and a
	 * backoff sleep in progress is cut short. The signal's reason is
	 * thrown unchanged. Cancellation is never retried, even when the
	 * aborted attempt's error would otherwise be retryable.
	 */
	signal?: AbortSignal;
}

function defaultShouldRetry(error: unknown): boolean {
	// A caller cancellation surfaces as AbortError and must not be
	// retried; a timeout (TimeoutError) stays retryable.
	if (isAbortError(error)) return false;
	return classifyError(error).retryable;
}

async function sleepWithSignal(
	ms: number,
	signal: AbortSignal | undefined,
	sleep: (ms: number) => Promise<void>,
): Promise<void> {
	if (!signal) return sleep(ms);
	throwIfAborted(signal);
	let onAbort: () => void = () => {};
	try {
		await Promise.race([
			sleep(ms),
			new Promise<never>((_resolve, reject) => {
				onAbort = () => reject(abortReason(signal));
				signal.addEventListener("abort", onAbort, { once: true });
			}),
		]);
	} finally {
		signal.removeEventListener("abort", onAbort);
	}
}

/**
 * Run `fn`, retrying retryable failures with backoff. The last failure is
 * rethrown unchanged. Callers are responsible for only using this on
 * idempotent operations (see the module comment).
 */
export async function withRetry<T>(
	fn: (attempt: number) => Promise<T>,
	options: WithRetryOptions,
): Promise<T> {
	const { policy } = options;
	validateRetryPolicy(policy);
	const shouldRetry = options.shouldRetry ?? defaultShouldRetry;
	const sleep =
		options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	let attempt = 0;
	for (;;) {
		throwIfAborted(options.signal);
		attempt++;
		try {
			return await fn(attempt);
		} catch (error) {
			// Cancellation wins over the attempt's own error and is
			// never retried, whatever shouldRetry would say.
			if (options.signal?.aborted) throw abortReason(options.signal);
			if (attempt >= policy.maxAttempts || !shouldRetry(error, attempt)) {
				throw error;
			}
			const retryAfterMs = classifyError(error).retryAfterMs;
			const delayMs = computeRetryDelay(attempt, policy, retryAfterMs, options.random);
			options.onRetry?.(error, attempt, delayMs);
			await sleepWithSignal(delayMs, options.signal, sleep);
		}
	}
}
