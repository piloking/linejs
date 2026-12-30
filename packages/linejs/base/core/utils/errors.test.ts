import { assert, test } from "vite-plus/test";
import { InternalError } from "./error.ts";
import { classifyError, classifyHttpStatus, classifyServerErrorCode } from "./errors.ts";

test("classifyServerErrorCode maps known codes to categories", () => {
	assert.deepEqual(classifyServerErrorCode("NOT_AUTHORIZED_DEVICE").category, "auth");
	assert.isTrue(classifyServerErrorCode("NOT_AUTHORIZED_DEVICE").requiresRelogin);
	assert.deepEqual(classifyServerErrorCode("REQUEST_NEED_LOGIN").category, "auth");
	assert.deepEqual(classifyServerErrorCode("MUST_REFRESH_V3_TOKEN").category, "token-refresh");
	assert.deepEqual(classifyServerErrorCode("MUST_UPGRADE").category, "upgrade-required");
	assert.isTrue(classifyServerErrorCode("MUST_UPGRADE").requiresUpgrade);
	assert.deepEqual(classifyServerErrorCode("EXCESSIVE_ACCESS").category, "rate-limit");
	assert.isTrue(classifyServerErrorCode("EXCESSIVE_ACCESS").rateLimited);
	assert.isTrue(classifyServerErrorCode("EXCESSIVE_ACCESS").retryable);
	assert.deepEqual(classifyServerErrorCode("SHOULD_RETRY").category, "retryable");
	assert.deepEqual(classifyServerErrorCode("SERVER_BUSY").category, "retryable");
	assert.deepEqual(classifyServerErrorCode("EXPIRED_REVISION").category, "revision-expired");
	assert.deepEqual(classifyServerErrorCode("NOT_FOUND").category, "not-found");
	assert.deepEqual(classifyServerErrorCode("NOT_A_MEMBER").category, "permission");
	assert.deepEqual(classifyServerErrorCode("ILLEGAL_ARGUMENT").category, "invalid-argument");
	assert.deepEqual(classifyServerErrorCode("E2EE_RETRY_ENCRYPT").category, "e2ee");
	assert.deepEqual(classifyServerErrorCode("SOMETHING_NEW").category, "unknown");
	assert.isFalse(classifyServerErrorCode("ILLEGAL_ARGUMENT").retryable);
});

test("classifyHttpStatus maps statuses", () => {
	assert.deepEqual(classifyHttpStatus(401).category, "auth");
	assert.deepEqual(classifyHttpStatus(429, 5000), {
		category: "rate-limit",
		status: 429,
		retryAfterMs: 5000,
		retryable: true,
		requiresRelogin: false,
		requiresUpgrade: false,
		rateLimited: true,
	});
	assert.deepEqual(classifyHttpStatus(503).category, "retryable");
	assert.deepEqual(classifyHttpStatus(404).category, "not-found");
	assert.deepEqual(classifyHttpStatus(400).category, "invalid-argument");
});

test("classifyError reads InternalError data without changing the error", () => {
	const error = new InternalError("RequestError", "failed", { code: "EXCESSIVE_ACCESS" });
	const classified = classifyError(error);
	assert.deepEqual(classified.category, "rate-limit");
	assert.deepEqual(classified.code, "EXCESSIVE_ACCESS");
	// Existing exception shape is untouched.
	assert.deepEqual(error.type, "RequestError");
	assert.deepEqual(error.data, { code: "EXCESSIVE_ACCESS" });
});

test("classifyError handles status-carrying and transport errors", () => {
	const httpError = Object.assign(new Error("gateway"), { status: 503, retryAfterMs: 2000 });
	assert.deepEqual(classifyError(httpError).category, "retryable");
	assert.deepEqual(classifyError(httpError).retryAfterMs, 2000);

	assert.deepEqual(classifyError(new TypeError("fetch failed")).category, "network");
	assert.isTrue(classifyError(new TypeError("fetch failed")).retryable);
	assert.deepEqual(
		classifyError(new DOMException("timed out", "TimeoutError")).category,
		"network",
	);
	assert.deepEqual(classifyError("MUST_UPGRADE").category, "upgrade-required");
	assert.deepEqual(classifyError(new Error("???")).category, "unknown");
	assert.deepEqual(classifyError(null).category, "unknown");
	assert.deepEqual(classifyError({ errorCode: "NOT_FOUND" }).category, "not-found");
	assert.deepEqual(classifyError({ data: { e: { code: "SERVER_BUSY" } } }).category, "retryable");
});

test("classifyError finds codes in result-wrapped exceptions and normalizes", () => {
	assert.deepEqual(
		classifyError({ data: { liffException: { code: "CONSENT_REQUIRED" } } }).category,
		"unknown",
	);
	assert.deepEqual(
		classifyError({ data: { liffException: { code: " must_upgrade " } } }).category,
		"upgrade-required",
	);
	assert.deepEqual(classifyHttpStatus(403).category, "permission");
	assert.deepEqual(classifyHttpStatus(408).category, "retryable");
	assert.deepEqual(classifyHttpStatus(Number.NaN).category, "unknown");
	assert.deepEqual(classifyError({ status: 503.5 }).category, "unknown");
});
