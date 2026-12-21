import { assert, test } from "vite-plus/test";
import { combineAbortSignals, isAbortError, throwIfAborted } from "./abort.ts";

test("combineAbortSignals aborts with the first source's reason", () => {
	const a = new AbortController();
	const b = new AbortController();
	const combined = combineAbortSignals([a.signal, b.signal]);
	assert.equal(combined.aborted, false);
	const reason = new Error("cancelled by caller");
	b.abort(reason);
	assert.equal(combined.aborted, true);
	assert.strictEqual(combined.reason, reason);
});

test("combineAbortSignals returns an already-aborted source as-is", () => {
	const a = new AbortController();
	const reason = new Error("already done");
	a.abort(reason);
	const combined = combineAbortSignals([a.signal, new AbortController().signal]);
	assert.strictEqual(combined, a.signal);
	assert.strictEqual(combined.reason, reason);
});

test("combineAbortSignals falls back when AbortSignal.any is missing", () => {
	const original = AbortSignal.any;
	// Simulate an older browser without AbortSignal.any.
	// @ts-expect-error: intentionally removing the platform API
	delete AbortSignal.any;
	try {
		const a = new AbortController();
		const b = new AbortController();
		const combined = combineAbortSignals([a.signal, b.signal]);
		assert.equal(combined.aborted, false);
		const reason = new Error("fallback cancel");
		a.abort(reason);
		assert.equal(combined.aborted, true);
		assert.strictEqual(combined.reason, reason);
		// The other source firing later must not replace the reason.
		b.abort(new Error("too late"));
		assert.strictEqual(combined.reason, reason);
	} finally {
		AbortSignal.any = original;
	}
});

test("throwIfAborted throws the signal's reason only when aborted", () => {
	throwIfAborted(undefined);
	const controller = new AbortController();
	throwIfAborted(controller.signal);
	const reason = new Error("stop");
	controller.abort(reason);
	let caught: unknown;
	try {
		throwIfAborted(controller.signal);
	} catch (error) {
		caught = error;
	}
	assert.strictEqual(caught, reason);
});

test("isAbortError distinguishes cancellation from timeout", () => {
	assert.equal(isAbortError(new DOMException("aborted", "AbortError")), true);
	assert.equal(isAbortError(new DOMException("timed out", "TimeoutError")), false);
	assert.equal(isAbortError(new Error("AbortError")), false);
	assert.equal(isAbortError(undefined), false);
});
