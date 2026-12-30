import {
	decodeMessage,
	isStructSchema,
	type NestedArray,
	type ProtocolKey,
	Protocols,
	reinterpretStruct,
	ThriftStruct,
	type ThriftStructLike,
} from "../thrift/mod.ts";
import { type BaseClient, InternalError } from "../core/mod.ts";
import { abortReason, combineAbortSignals, throwIfAborted } from "../core/utils/abort.ts";
import { formatUserAgent, formatXLineApplication } from "../core/utils/devices.ts";
import { shouldUseLegyEncryptedAccess } from "./auth_token.ts";
import {
	type ConnInfo,
	DEFAULT_CONN_INFO,
	EndpointPool,
	type FetchConnInfoOptions,
	fetchConnInfo,
} from "./conn_info.ts";
import { LegyEncryptedTransport } from "./legy.ts";
import {
	isIdempotentMethodName,
	parseRetryAfter,
	type RetryPolicy,
	resolveRetryPolicy,
	withRetry,
} from "./retry.ts";

/**
 * Paths whose result structs carry the `SquareService_` prefix in
 * the thrift schema. Every other service's `_result` structs are
 * unprefixed (`getProfile_result`, `getTargetProfiles_result`, ...);
 * Square is the only prefixed family in the schema (113 structs).
 */
const square = ["/SQ1", "/SQLV1"];

/** Schema name of the `_result` struct for a method on a path. */
export function resultStructName(path: string, methodName: string): string {
	return (square.includes(path.split("?")[0]) ? "SquareService_" : "") + methodName + "_result";
}

/**
 * How a response is decoded (v4: always as `ThriftStruct`; the
 * plain-object path and its rename step are deleted):
 *
 * - `true` (default): decode as the `_result` struct derived from
 *   path + method name (see {@link resultStructName}). When that
 *   struct is not in the schema, fields stay unnamed (fid access
 *   via `$get(fid)`) and a fid-1 exception is reinterpreted using
 *   {@link RequestClient.EXCEPTION_TYPES}.
 * - a string: the schema has no `_result` struct for the method,
 *   but the success value is a struct of this name (e.g.
 *   `"GetContactsV2Response"`); the exception at fid 1 is
 *   reinterpreted using `EXCEPTION_TYPES` as above.
 *
 * The old `false` form (unrenamed plain success) is abolished;
 * `true` gives strictly more (named struct, fname + fid access).
 */
export type RequestParse = true | string;

/** Decoded request outcome: success value, `e` exception, result. */
interface RequestResult {
	success: unknown;
	/** The declared `e` exception field (or fid 1 when unnamed). */
	e: unknown;
	/** The whole `_result` struct, for error reporting. */
	result: ThriftStruct;
}

export interface RequestOptions {
	/**
	 * Retry policy overrides, or `false` to disable retries.
	 *
	 * Retries are on by default only for idempotent (read-only) methods.
	 * For other methods a policy alone does not enable retries; the caller
	 * must also pass `idempotent: true` to assert repeating is safe.
	 */
	retry?: Partial<RetryPolicy> | false;
	/** Override the method-name idempotency heuristic. */
	idempotent?: boolean;
	/**
	 * Cancels the request. Combined with the per-request timeout for
	 * the underlying fetch (including the LEGY-encrypted and
	 * encrypted-404 fallback paths). Aborting rejects with the
	 * signal's reason unchanged, is never retried, and does not count
	 * as an endpoint failure.
	 */
	signal?: AbortSignal;
	/**
	 * Internal: the method's result struct declares a success field,
	 * so an empty (void) reply is an error, not `undefined` success.
	 */
	expectSuccess?: boolean;
}

/**
 * @class RequestClient
 * @description A client for making requests to the LINE API.
 *
 * @property {BaseClient} client - The base client instance.
 * @property {string} endpoint - The endpoint for the API requests.
 * @property {string} userAgent - The user agent string for the requests.
 * @property {string} systemType - The system type string for the requests.
 * @property {Record<string, string | undefined>} EXCEPTION_TYPES - A static record of exception types based on request paths.
 *
 * @constructor
 * @param {BaseClient} client - The base client instance.
 */
export class RequestClient {
	readonly client: BaseClient;
	endpoint: string;
	userAgent: string;
	/**
	 * Endpoint candidates for connection-failure fallback: the configured
	 * endpoint first, then the connInfo fallback hosts (legy-jp,
	 * legy-backup). `endpoint` always mirrors the pool's current host, so
	 * push/login/timeline code reading `request.endpoint` follows a switch.
	 */
	readonly endpointPool: EndpointPool;
	/** Last connInfo applied via {@link RequestClient.applyConnInfo}, if any. */
	connInfo?: ConnInfo;
	#legyTransport?: LegyEncryptedTransport;
	// Set when the encrypted gateway answers 404 (measured 2026-12-20:
	// legacy-opaque tokens get empty 404 from both gf/enc and
	// legy-host/enc; direct is correct for them). Later requests skip
	// encryption instead of failing one by one.
	#legyEncryptedRejected = false;
	/**
	 * x-line-application
	 */
	systemType: string;
	static readonly EXCEPTION_TYPES: Record<string, string | undefined> = {
		"/S3": "TalkException",
		"/S4": "TalkException",
		"/SYNC4": "TalkException",
		"/SYNC3": "TalkException",
		"/CH3": "ChannelException",
		"/CH4": "ChannelException",
		"/SQ1": "SquareException",
		"/SQLV1": "SquareException",
		"/LIFF1": "LiffException",
		"/AS4": "AuthException",
		"/EXT/auth/tokenrefresh/v1": "AccessTokenRefreshException",
		"/ACCT/authfactor/eap/v1": "AccountEapConnectException",
		"/EXT/auth/feature-user/api/primary/password/update": "PasswordUpdateException",
		"/SHOPA": "ShopException",
		"/BP1": "BotException",
		"/RE4": "TalkException",
		"/V4": "OaChatException",
		"/api/v3p/rs": "TalkException",
		"/api/v4p/rs": "TalkException",
		"/api/v3/TalkService.do": "TalkException",
	};

	constructor(client: BaseClient) {
		const deviceDetails = client.deviceDetails;
		this.endpoint = client.endpoint ?? "legy.line-apps.com";
		this.endpointPool = new EndpointPool([this.endpoint, ...DEFAULT_CONN_INFO.hosts.legy]);
		this.systemType = formatXLineApplication(deviceDetails);
		this.userAgent = formatUserAgent(deviceDetails);
		this.client = client;
	}

	/**
	 * Apply connInfo hosts: the LEGY candidates become the connInfo list
	 * (the configured endpoint stays first if it is not in the list, so an
	 * explicit endpoint choice is not silently dropped).
	 */
	applyConnInfo(info: ConnInfo): void {
		this.connInfo = info;
		const configured = this.endpointPool.candidates[0];
		const candidates = info.hosts.legy.includes(configured)
			? info.hosts.legy
			: [configured, ...info.hosts.legy];
		this.endpointPool.setCandidates(candidates);
		this.endpoint = this.endpointPool.current;
	}

	/**
	 * Best-effort connInfo refresh (see conn_info.ts for what is established
	 * vs. estimated). Returns the applied connInfo, or null when the fetch
	 * failed and the current candidates were kept. Never called implicitly.
	 */
	async refreshConnInfo(
		options: Omit<FetchConnInfoOptions, "fetch" | "type" | "version"> = {},
	): Promise<ConnInfo | null> {
		const info = await fetchConnInfo({
			...options,
			fetch: (info, init) => this.client.fetch(info, init),
			type: this.client.device,
			version: this.client.deviceDetails.appVersion,
		});
		if (info) this.applyConnInfo(info);
		return info;
	}

	// A caller assigning `request.endpoint` directly overrides the pool.
	#syncEndpointFromField(): void {
		if (this.endpoint === this.endpointPool.current) return;
		if (this.endpointPool.candidates.includes(this.endpoint)) {
			this.endpointPool.markSuccess(this.endpoint);
		} else {
			this.endpointPool.setCandidates([this.endpoint, ...this.endpointPool.candidates]);
		}
	}

	#noteEndpointFailure(host: string): void {
		const next = this.endpointPool.markFailure(host);
		if (next) {
			this.endpoint = next;
			this.client.log("endpointFallback", { from: host, to: next });
		}
	}

	/**
	 * @description Request to LINE API.
	 *
	 * @param value - The thrift value(argument) to request.
	 * @param methodName - The method name of the request.
	 * @param protocolType - The protocol type of the request.
	 * @param parse - Result decoding form; see {@link RequestParse}.
	 * @param path - The path of the request.
	 * @param headers - The headers of the request.
	 * @param timeout - The timeout milliseconds of the request.
	 * @returns The response.
	 */
	public async request<T = unknown>(
		value: NestedArray | ThriftStructLike,
		methodName: string,
		protocolType: ProtocolKey = 3,
		parse: RequestParse = true,
		path: string = "/S3",
		headers: Record<string, string | undefined> = {},
		timeout = this.client.config.timeout,
		options: RequestOptions = {},
	): Promise<T> {
		throwIfAborted(options.signal);
		if (this.client?.disabled) {
			throw new InternalError(
				"ClientClosed",
				"Request aborted: client has been disabled (logged out)",
			);
		}
		const nested = Array.isArray(value) ? value : (value.$toNestedArray() as NestedArray);
		const run = () =>
			this.requestCore(
				path,
				nested,
				methodName,
				protocolType,
				headers,
				undefined,
				parse,
				undefined,
				timeout,
				options.signal,
				options.expectSuccess ?? false,
			);
		// Retry only idempotent operations by default: repeating a send
		// could deliver it twice, which is worse than failing once. A
		// caller that knows an operation is safe to repeat opts in with
		// `idempotent: true`; `retry: false` disables retries entirely.
		const idempotent = options.idempotent ?? isIdempotentMethodName(methodName);
		const policy = idempotent ? resolveRetryPolicy(options.retry) : null;
		const res = policy
			? await withRetry(run, {
					policy,
					signal: options.signal,
					onRetry: (error, attempt, delayMs) => {
						this.client.log("requestRetry", { methodName, attempt, delayMs, error });
					},
				})
			: await run();
		return res.success as T;
	}

	/**
	 * @description Request to LINE API by raw.
	 *
	 * @param {string} [path] - The path of the request.
	 * @param {NestedArray} [value] - The value to request.
	 * @param {string} [methodName] - The method name of the request.
	 * @param {ProtocolKey} [protocolType] - The protocol type of the request.
	 * @param {object} [appendHeaders={}] - The headers to append to the request.
	 * @param {string} [overrideMethod="POST"] - The method of the request.
	 * @param {RequestParse} [parse=true] - Result decoding form.
	 * @param {boolean} [isReRequest=false] - Is Re-Request.
	 * @param {number} [timeout]  - The timeout milliseconds of the request.
	 * @returns {Promise<RequestResult>} The decoded result.
	 * @throws {InternalError} If the request fails or timeout.
	 */
	private async requestCore(
		path: string,
		value: NestedArray,
		methodName: string,
		protocolType: ProtocolKey,
		appendHeaders: object = {},
		overrideMethod: string = "POST",
		parse: RequestParse = true,
		isReRequest: boolean = false,
		timeout: number = this.client.config.timeout,
		signal?: AbortSignal,
		expectSuccess: boolean = false,
	): Promise<RequestResult> {
		throwIfAborted(signal);
		const pathKey = path.split("?")[0];
		const protocol = Protocols[protocolType];
		this.#syncEndpointFromField();
		const host = this.endpoint;

		const headers = {
			...this.getHeader(overrideMethod),
			...appendHeaders,
		};

		// The argument value is not logged: login/refresh arguments
		// carry secrets and log listeners are user code.
		this.client.log("writeThrift", {
			methodName,
			protocolType,
		});

		const Trequest = this.client.thrift.writeThrift(value, methodName, protocol);

		this.client.log("request", {
			methodName,
			path: `https://${this.endpoint}${path}`,
			method: overrideMethod,
			headers: redactHeaders(headers),
			timeout,
			body: Trequest,
		});

		// Fresh combined signal per fetch attempt, so the encrypted-404
		// fallback below gets its own full timeout budget. The LEGY
		// transport forwards request.signal to its outer request.
		const fetchSignal = () => combineAbortSignals([signal, AbortSignal.timeout(timeout)]);
		const request = new Request(`https://${this.endpoint}${path}`, {
			method: overrideMethod,
			headers,
			signal: fetchSignal(),
			body: Trequest as BodyInit,
		});
		let response: Response;
		const useEncrypted = this.shouldUseLegyEncryptedRequest(path, headers);
		try {
			response = useEncrypted
				? await this.legyTransport.fetch(request, this.client.fetch, {
						application: this.systemType,
						userAgent: this.userAgent,
						endpoint: this.client.legy.endpoint,
					})
				: await this.client.fetch(request);
			if (useEncrypted && response.status === 404) {
				// Encrypted gateway rejected the request unprocessed
				// (empty 404). Retry once direct and stop encrypting
				// for this client; the 404 means nothing was executed,
				// so even non-idempotent calls are safe to repeat.
				throwIfAborted(signal);
				this.#legyEncryptedRejected = true;
				this.client.log("legyEncryptedRejected", { methodName, path });
				response = await this.client.fetch(
					new Request(`https://${this.endpoint}${path}`, {
						method: overrideMethod,
						headers,
						signal: fetchSignal(),
						body: Trequest as BodyInit,
					}),
				);
			}
		} catch (error) {
			// Caller cancellation is not an endpoint failure: propagate
			// the signal's reason unchanged and leave the pool alone.
			if (signal?.aborted) throw abortReason(signal);
			// Connection-level failure: rotate to the next endpoint
			// candidate so the retry (idempotent only) and later requests
			// use the backup host. The original error is rethrown as-is.
			// LEGY-encrypted requests go to a different gateway, so their
			// failures do not rotate the LEGY endpoint.
			if (!this.shouldUseLegyEncryptedRequest(path, headers)) {
				this.#noteEndpointFailure(host);
			}
			throw error;
		}
		// Aborted while the response was in flight: do not apply its
		// side effects (endpoint rotation, next-access token) below.
		throwIfAborted(signal);
		const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
		if (response.status === 502 || response.status === 503 || response.status === 504) {
			this.#noteEndpointFailure(host);
		}
		const nextToken = response.headers.get("x-line-next-access");
		if (nextToken) {
			this.client.emit("update:authtoken", nextToken);
		}
		const body = await response.arrayBuffer();
		const parsedBody = new Uint8Array(body);
		this.client.log("response", {
			status: response.status,
			statusText: response.statusText,
			headers: redactHeaders(Object.fromEntries(response.headers)),
			parsedBody,
			methodName,
		});
		const resultName = parse === true ? resultStructName(pathKey, methodName) : undefined;
		const knownResult = resultName !== undefined && isStructSchema(resultName);
		let result: ThriftStruct;
		let mtype: number | undefined;
		try {
			// Peek at the message type first: a TApplicationException
			// body (mtype 3) must not be decoded with the _result
			// schema, whose field specs would mislabel its
			// message/type fields (e.g. issueLiffView none-context
			// PROTOCOL_ERROR showed as liffException/talkException).
			mtype = new protocol(parsedBody).readMessageBegin().mtype;
			result = decodeMessage(parsedBody, mtype === 3 ? undefined : resultName, protocol).data;
		} catch {
			// Callers log and print this message, so it names no response
			// headers (x-line-next-access carries the next access token), no
			// body bytes and no path, which a caller may give a query string.
			throw attachHttpInfo(
				new Error(
					`Request internal failed: status=${response.status} ` +
						`method=${methodName} bodyLength=${parsedBody.length}`,
				),
				response.status,
				retryAfterMs,
			);
		}
		if (mtype === 3) {
			// TApplicationException {1: message, 2: type}. Unnamed
			// decode keeps the message string as bytes.
			const message = result.$field(1)?.asString();
			const type = result.$get(2);
			const appError = {
				name: "TApplicationException",
				message: typeof message === "string" ? message : undefined,
				type: typeof type === "number" ? type : undefined,
			};
			throw attachHttpInfo(
				new InternalError(
					"RequestError",
					`Request internal failed, ${methodName}(${path}) -> ` +
						`TApplicationException: ${JSON.stringify(appError)}`,
					appError,
				),
				response.status,
				retryAfterMs,
			);
		}
		// Field 0 is the result. A result of false, 0 or "" is still a
		// result, so only a missing field 0 next to other fields (an
		// exception) is an error; a void method replies with no fields
		// at all. Success and exception circulate as ThriftStruct
		// (or scalar/list/map values for non-struct success types).
		const fields = result.$fields();
		let success = result.$get(0);
		if (
			typeof parse === "string" &&
			success instanceof ThriftStruct &&
			success.$structName === undefined
		) {
			success = reinterpretStruct(success, parse);
		}
		// The declared exception field is named `e` in schema-known
		// results; other exception fields (liffException,
		// talkException, ...) are reported through the whole result
		// struct below, as before. Without a schema-known result the
		// exception is fid 1 and is named via EXCEPTION_TYPES.
		const eField = knownResult
			? fields.find((f) => f.name === "e")
			: fields.find((f) => f.fid === 1);
		let e = eField?.value;
		if (e instanceof ThriftStruct && e.$structName === undefined) {
			const exceptionName = RequestClient.EXCEPTION_TYPES[pathKey] ?? "TalkException";
			if (isStructSchema(exceptionName)) {
				e = reinterpretStruct(e, exceptionName);
			}
		}
		const hasError = success === undefined && fields.length > 0;
		const res: RequestResult = { success, e, result };

		this.client.log("readThrift", {
			res: result,
		});

		// fname access on the exception struct (`code` is an enum
		// field; decoded values are the enum name strings).
		const exceptionCode = (e as { code?: unknown } | undefined)?.code;
		const isRefresh = Boolean(
			e &&
			exceptionCode === "MUST_REFRESH_V3_TOKEN" &&
			(await this.client.storage.get("refreshToken")),
		);

		if (exceptionCode === "NOT_AUTHORIZED_DEVICE" && !isRefresh) {
			delete this.client.authToken;
			this.client.emit("end", this.client.profile);
		}
		if (e && !isRefresh) {
			throw attachHttpInfo(
				new InternalError(
					"RequestError",
					`Request internal failed, ${methodName}(${path}) -> ` + stringifyThrift(e),
					e,
				),
				response.status,
				retryAfterMs,
			);
		}
		if (hasError && !isRefresh) {
			throw attachHttpInfo(
				new InternalError(
					"RequestError",
					`Request internal failed, ${methodName}(${path}) -> ` + stringifyThrift(result),
					result,
				),
				response.status,
				retryAfterMs,
			);
		}

		if (isRefresh && isReRequest) {
			// Refreshed once and the server still demands a refresh:
			// fail explicitly instead of returning undefined success.
			throw attachHttpInfo(
				new InternalError(
					"RequestError",
					`Request internal failed, ${methodName}(${path}) -> MUST_REFRESH_V3_TOKEN after refresh`,
					e,
				),
				response.status,
				retryAfterMs,
			);
		}
		if (isRefresh && !isReRequest) {
			throwIfAborted(signal);
			await this.client.auth.tryRefreshToken();
			return this.requestCore(
				path,
				value,
				methodName,
				protocolType,
				appendHeaders,
				overrideMethod,
				parse,
				true,
				timeout,
				signal,
				expectSuccess,
			);
		}
		if (expectSuccess && res.success === undefined) {
			throw attachHttpInfo(
				new InternalError(
					"RequestError",
					`Request internal failed, ${methodName}(${path}) -> empty response (no success field)`,
					{},
				),
				response.status,
				retryAfterMs,
			);
		}
		return res;
	}

	/**
	 * Get HTTP headers for a request.
	 * @param {string} [overrideMethod="POST"] The HTTP method to use in the `x-lhm` header.
	 * @returns {Record<string, string>} An object with the headers as key-value pairs.
	 */
	public getHeader(overrideMethod: string = "POST"): Record<string, string> {
		const header = {
			Host: this.endpoint,
			accept: "application/x-thrift",
			"user-agent": this.userAgent,
			"x-line-application": this.systemType,
			"content-type": "application/x-thrift",
			"x-lal": "ja_JP",
			"x-lpv": "1",
			"x-lhm": overrideMethod,
			"accept-encoding": "gzip",
		} as Record<string, string>;

		if (this.client.authToken) {
			header["x-line-access"] = this.client.authToken;
		}

		return header;
	}

	private get legyTransport(): LegyEncryptedTransport {
		return (this.#legyTransport ??= new LegyEncryptedTransport(this.client.legy.endpoint));
	}

	private shouldUseLegyEncryptedRequest(path: string, headers: Record<string, string>): boolean {
		if (this.#legyEncryptedRejected) return false;
		const mode = this.client.legy.encrypted;
		if (mode === false) return false;
		if (!headers["x-line-access"]) return false;
		if (mode === true) return true;
		return isLegyTalkPath(path) && shouldUseLegyEncryptedAccess(headers["x-line-access"]);
	}
}

/** Plain-view JSON for error messages (struct data stays struct). */
function stringifyThrift(value: unknown): string {
	const plain = value instanceof ThriftStruct ? value.$toPlain() : value;
	return JSON.stringify(plain, (_key, v) => (typeof v === "bigint" ? `${v}n` : v));
}

/**
 * Attach HTTP status / Retry-After to a thrown error as non-enumerable
 * properties, so error classification and the retry policy can read them
 * without changing the error's message, type, or serialized shape.
 */
function attachHttpInfo<T extends Error>(error: T, status: number, retryAfterMs?: number): T {
	Object.defineProperty(error, "status", { value: status });
	if (retryAfterMs !== undefined) {
		Object.defineProperty(error, "retryAfterMs", { value: retryAfterMs });
	}
	return error;
}

function isLegyTalkPath(path: string): boolean {
	return (
		path === "/S3" ||
		path === "/S4" ||
		path === "/V4" ||
		path === "/SYNC3" ||
		path === "/SYNC4" ||
		path === "/P4" ||
		path === "/P5" ||
		path === "/NP4" ||
		path === "/NP5" ||
		path === "/C5" ||
		path === "/CA5" ||
		path === "/ECA5"
	);
}

/** Copy of headers with credential values replaced, for logging. */
function redactHeaders(headers: Record<string, string | undefined>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		if (value === undefined) continue;
		out[key] = /^(x-line-access|x-line-next-access|x-lt|x-lcs|authorization)$/i.test(key)
			? "[AuthToken]"
			: value;
	}
	return out;
}
