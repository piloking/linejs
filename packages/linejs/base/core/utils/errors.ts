/**
 * Classification of LINE server errors.
 *
 * The request layer keeps throwing the existing exception types
 * (`InternalError` for thrift exceptions, plain `Error` for unparsable
 * replies, and whatever `fetch` throws for transport failures). This module
 * only adds a way to classify those errors after the fact, so callers can
 * branch on "re-login needed" / "retryable" / "rate limited" / "upgrade
 * required" without matching error-code strings themselves.
 *
 * Code names come from the thrift `ErrorCode` enum (Talk) plus the
 * chrome_gw error names observed in the Chrome extension
 * (`REQUEST_NEED_LOGIN`, `REQUEST_MUST_UPGRADE`, ...). Square/Channel codes
 * share some names; unknown codes classify as `"unknown"`.
 */

export type ServerErrorCategory =
	/** Authentication failed or the session/device is no longer authorized. */
	| "auth"
	/** The access token must be refreshed (Token V3) before retrying. */
	| "token-refresh"
	/** The client version is too old; the user must upgrade. */
	| "upgrade-required"
	/** Rate limited / quota / congestion; retry after a delay. */
	| "rate-limit"
	/** Transient server-side failure; retrying may succeed. */
	| "retryable"
	/** The sync revision is too old; a full resync is needed. */
	| "revision-expired"
	/** The requested object does not exist. */
	| "not-found"
	/** The operation is not permitted for this account/state. */
	| "permission"
	/** The request itself is invalid; retrying unchanged will fail again. */
	| "invalid-argument"
	/** E2EE key/protocol problem; handled by the E2EE layer, not by retry. */
	| "e2ee"
	/** Transport-level failure (fetch threw, timeout, connection reset). */
	| "network"
	| "unknown";

export interface ClassifiedError {
	category: ServerErrorCategory;
	/** Server error code name, when one could be extracted. */
	code?: string;
	/** HTTP status, when the error carries one. */
	status?: number;
	/** Server-provided retry delay (Retry-After), when present. */
	retryAfterMs?: number;
	/** Retrying the same request after a delay may succeed. */
	retryable: boolean;
	/** The user has to log in again; retrying with the same token will not help. */
	requiresRelogin: boolean;
	/** The client must be upgraded before the request can succeed. */
	requiresUpgrade: boolean;
	/** The failure is a rate limit / quota / congestion signal. */
	rateLimited: boolean;
}

const AUTH_CODES = new Set([
	"AUTHENTICATION_FAILED",
	"AUTHENTICATIONI_FAILED",
	"NOT_AUTHORIZED_DEVICE",
	"NOT_AUTHORIZED_SESSION",
	"NOT_AVAILABLE_SESSION",
	"NOT_AUTHENTICATED",
	"INVALID_IDENTITY_CREDENTIAL",
	"ILLEGAL_IDENTITY_CREDENTIAL",
	"NOT_CERTIFICATED",
	"NOT_ALLOWED_SECONDARY_DEVICE",
	"REQUEST_NEED_LOGIN",
	"NEED_LOGIN",
]);

const UPGRADE_CODES = new Set([
	"MUST_UPGRADE",
	"INCOMPATIBLE_APP_VERSION",
	"INCOMPATIBLE_APP_TYPE",
	"INCOMPATIBLE_VOIP_VERSION",
	"REQUEST_MUST_UPGRADE",
]);

const RATE_LIMIT_CODES = new Set([
	"EXCESSIVE_ACCESS",
	"CONGESTION_CONTROL",
	"EXCEED_DAILY_QUOTA",
	"ABUSE_BLOCK",
	"FRIEND_REQUEST_LIMIT",
	"INCOMING_FRIEND_REQUEST_LIMIT",
	"OUTGOING_FRIEND_REQUEST_LIMIT",
	"OUTGOING_FRIEND_REQUEST_QUOTA",
	"EXCEED_FOLLOW_LIMIT",
	"EXCEED_FOLLOWER_LIMIT",
	"OVER_MAX_CHATS_PER_USER",
]);

const RETRYABLE_CODES = new Set([
	"SHOULD_RETRY",
	"SERVER_BUSY",
	"MAINTENANCE_ERROR",
	"INTERNAL_ERROR",
	"DB_FAILED",
	"SYSTEM_ERROR",
	"NOT_READY",
	"TALK_PROXY_EXCEPTION",
	"EXTERNAL_SERVICE_NOT_AVAILABLE",
	"CONNECTION_ERROR",
	"RETRY_LATER",
]);

const NOT_FOUND_CODES = new Set([
	"NOT_FOUND",
	"NOT_AVAILABLE_USER",
	"NO_SUCH_MESSAGE_BOX",
	"NOT_AVAILABLE_MESSAGE_BOX",
	"MESSAGE_NOT_FOUND",
	"UNKNOWN_CHANNEL",
	"NO_SUCH_IDENTITY_IDENFIER",
	"NOT_AVAILABLE_IDENTITY_IDENTIFIER",
]);

const PERMISSION_CODES = new Set([
	"NOT_A_MEMBER",
	"NOT_FRIEND",
	"BLOCK_FRIEND",
	"NOT_ALLOWED_CALL",
	"NOT_ALLOWED_ADD_CONTACT",
	"NOT_ALLOWED_ADD_FOLLOW",
	"NOT_AN_INVITEE",
	"NOT_AN_OUTSIDER",
	"EMPTY_GROUP",
	"FEATURE_RESTRICTED",
	"AGREEMENT_REQUIRED",
	"NOT_PREMIUM",
	"NEED_PERMISSION_APPROVAL",
	"NOT_AVAILABLE_API",
	"WEBVIEW_NOT_ALLOWED",
	"BANNED",
]);

const INVALID_ARGUMENT_CODES = new Set([
	"ILLEGAL_ARGUMENT",
	"INVALID_STATE",
	"INVALID_LENGTH",
	"INVALID_MID",
	"CHANNEL_DOES_NOT_MATCH",
	"ACCOUNT_NOT_MATCHED",
	"INVALID_PIN_CODE",
	"INVALID_OTP",
	"EXCEED_FILE_MAX_SIZE",
	"NOT_SUPPORT_SEND_FILE",
	"DUPLICATED",
	"ALREADY_EXPIRED",
]);

function categoryForCode(code: string): ServerErrorCategory {
	if (code === "MUST_REFRESH_V3_TOKEN") return "token-refresh";
	if (code === "EXPIRED_REVISION") return "revision-expired";
	if (AUTH_CODES.has(code)) return "auth";
	if (UPGRADE_CODES.has(code)) return "upgrade-required";
	if (RATE_LIMIT_CODES.has(code)) return "rate-limit";
	if (RETRYABLE_CODES.has(code)) return "retryable";
	if (NOT_FOUND_CODES.has(code)) return "not-found";
	if (PERMISSION_CODES.has(code)) return "permission";
	if (INVALID_ARGUMENT_CODES.has(code)) return "invalid-argument";
	if (code.startsWith("E2EE_")) return "e2ee";
	return "unknown";
}

function build(
	category: ServerErrorCategory,
	extra: { code?: string; status?: number; retryAfterMs?: number } = {},
): ClassifiedError {
	return {
		category,
		...extra,
		retryable:
			category === "retryable" ||
			category === "rate-limit" ||
			category === "network" ||
			category === "token-refresh",
		requiresRelogin: category === "auth",
		requiresUpgrade: category === "upgrade-required",
		rateLimited: category === "rate-limit",
	};
}

/** Classify a server error code name (thrift `ErrorCode` or chrome_gw name). */
export function classifyServerErrorCode(code: string): ClassifiedError {
	const normalized = typeof code === "string" ? code.trim().toUpperCase() : "";
	return build(categoryForCode(normalized), { code: normalized });
}

/** Classify an HTTP status from a non-thrift (gateway/error page) reply. */
export function classifyHttpStatus(status: number, retryAfterMs?: number): ClassifiedError {
	if (!Number.isInteger(status) || status < 100 || status > 599) {
		return build("unknown");
	}
	const extra = {
		status,
		...(retryAfterMs === undefined || !Number.isFinite(retryAfterMs) || retryAfterMs < 0
			? {}
			: { retryAfterMs }),
	};
	if (status === 401) return build("auth", extra);
	if (status === 403) return build("permission", extra);
	if (status === 404) return build("not-found", extra);
	if (status === 408) return build("retryable", extra);
	if (status === 429) return build("rate-limit", extra);
	if (status === 502 || status === 503 || status === 504) return build("retryable", extra);
	if (status >= 500) return build("retryable", extra);
	if (status >= 400) return build("invalid-argument", extra);
	return build("unknown", extra);
}

interface ErrorLike {
	code?: unknown;
	errorCode?: unknown;
	status?: unknown;
	retryAfterMs?: unknown;
	data?: unknown;
	e?: unknown;
	name?: unknown;
	message?: unknown;
}

function asRecord(value: unknown): ErrorLike | null {
	return typeof value === "object" && value !== null ? (value as ErrorLike) : null;
}

function codeOf(record: ErrorLike): string | undefined {
	for (const value of [record.code, record.errorCode]) {
		if (typeof value === "string" && value.trim()) return value.trim().toUpperCase();
	}
	return undefined;
}

/**
 * Find a string error code in the shapes the request layer produces:
 * the exception struct itself in `data`, a whole `_result` struct in
 * `data` whose exception field is not named `e` (e.g.
 * `data.liffException.code`), or plain nested objects. Struct fields
 * are non-enumerable accessors, so known exception field names are
 * probed directly as well as enumerable keys. Depth-bounded.
 */
function extractCode(error: unknown, depth = 0): string | undefined {
	if (typeof error === "string") {
		const normalized = error.trim().toUpperCase();
		return /^[A-Z][A-Z0-9_]+$/.test(normalized) ? normalized : undefined;
	}
	const record = asRecord(error);
	if (!record || depth > 4) return undefined;
	const direct = codeOf(record);
	if (direct) return direct;
	const candidates: unknown[] = [record.data, record.e];
	for (const key of Object.keys(record)) candidates.push((record as Record<string, unknown>)[key]);
	for (const key of [
		"liffException",
		"talkException",
		"squareException",
		"channelException",
		"exception",
	]) {
		try {
			candidates.push((record as Record<string, unknown>)[key]);
		} catch {
			// A throwing accessor must not break classification.
		}
	}
	for (const candidate of candidates) {
		if (candidate === error) continue;
		const nested = asRecord(candidate);
		if (!nested) continue;
		const code = codeOf(nested) ?? extractCode(nested, depth + 1);
		if (code) return code;
	}
	return undefined;
}

/**
 * Classify anything the request/push layers throw: an `InternalError` with a
 * thrift exception in `data`, a plain object with `code`/`errorCode`, an
 * error carrying an HTTP `status` (and optionally `retryAfterMs`), a
 * transport failure from `fetch` (`TypeError`, `AbortError`,
 * `TimeoutError`), or a bare code string.
 */
export function classifyError(error: unknown): ClassifiedError {
	const code = extractCode(error);
	const record = asRecord(error);
	const status =
		typeof record?.status === "number" &&
		Number.isInteger(record.status) &&
		record.status >= 100 &&
		record.status <= 599
			? record.status
			: undefined;
	const retryAfterMs =
		typeof record?.retryAfterMs === "number" &&
		Number.isFinite(record.retryAfterMs) &&
		record.retryAfterMs >= 0
			? record.retryAfterMs
			: undefined;
	if (code !== undefined) {
		const classified = classifyServerErrorCode(code);
		if (status !== undefined) classified.status = status;
		if (retryAfterMs !== undefined) classified.retryAfterMs = retryAfterMs;
		return classified;
	}
	if (status !== undefined) {
		return classifyHttpStatus(status, retryAfterMs);
	}
	const name = typeof record?.name === "string" ? record.name : "";
	if (
		error instanceof TypeError ||
		name === "AbortError" ||
		name === "TimeoutError" ||
		name === "NetworkError"
	) {
		return build("network");
	}
	return build("unknown");
}
