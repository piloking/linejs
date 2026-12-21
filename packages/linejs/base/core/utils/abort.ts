/**
 * AbortSignal helpers that do not assume the newest platform APIs.
 *
 * The library is vendored into browsers, where `AbortSignal.any`
 * (Chrome 116+, Safari 17.4+) and `signal.reason` / `throwIfAborted`
 * (Safari 15.4+) may be missing even though `fetch` accepts a signal.
 * These helpers feature-detect and fall back to an `AbortController`
 * that forwards the first source signal's reason.
 */

/** The rejection reason for an aborted signal, synthesizing one if needed. */
export function abortReason(signal: AbortSignal): unknown {
	if (signal.reason !== undefined) return signal.reason;
	if (typeof DOMException === "function") {
		return new DOMException("This operation was aborted", "AbortError");
	}
	const error = new Error("This operation was aborted");
	error.name = "AbortError";
	return error;
}

/** `signal.throwIfAborted()` equivalent for environments without it. */
export function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw abortReason(signal);
}

/** Whether `error` is a cancellation (`AbortError`), not a timeout. */
export function isAbortError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		(error as { name?: unknown }).name === "AbortError"
	);
}

/**
 * A signal that aborts when any of `signals` aborts, carrying that
 * signal's reason. Uses `AbortSignal.any` when available; otherwise
 * forwards through an `AbortController` and detaches its listeners as
 * soon as one source fires. Callers combine a caller signal with an
 * `AbortSignal.timeout`, so the fallback listeners are always released
 * by the timeout at the latest.
 */
export function combineAbortSignals(signals: readonly (AbortSignal | undefined)[]): AbortSignal {
	const present = signals.filter((signal): signal is AbortSignal => signal !== undefined);
	if (present.length === 1) return present[0];
	const alreadyAborted = present.find((signal) => signal.aborted);
	if (alreadyAborted) return alreadyAborted;
	if (typeof AbortSignal.any === "function") return AbortSignal.any(present);
	const controller = new AbortController();
	const detach: (() => void)[] = [];
	for (const signal of present) {
		const onAbort = () => {
			for (const remove of detach) remove();
			controller.abort(abortReason(signal));
		};
		signal.addEventListener("abort", onAbort, { once: true });
		detach.push(() => signal.removeEventListener("abort", onAbort));
	}
	return controller.signal;
}
