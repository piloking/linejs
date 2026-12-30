// For Auth (login, refresh, etc)
//
// NOTE (path drift, unverified against the real server): several
// methods here duplicate generated services at different paths
// (reportRefreshedAccessToken, connectEapAccount, disconnectEapAccount,
// verifyEapLogin, openSession, updatePassword, establishE2EESession).
// AuthService uses /AS4 (refresh alone uses the tokenrefresh path);
// the generated counterparts use their manifest endpoints. Which path
// the server accepts for each is not established — do not "fix" one
// side from the other without measuring.

import {
	createStruct,
	decodeMessage,
	type ProtocolKey,
	Protocols,
	reinterpretStruct,
	type StructInit,
	type StructOf,
	ThriftStruct,
} from "../../thrift/mod.ts";
import { type BaseClient, InternalError } from "../../core/mod.ts";
import type { BaseService, ServiceRequestOptions } from "../types.ts";

export class AuthService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/AS4";
	#refreshPromise: Promise<void> | null = null;
	constructor(client: BaseClient) {
		this.client = client;
	}

	/**
	 * @description Try to refresh token.
	 */
	public async tryRefreshToken(): Promise<void> {
		// Single-flight: concurrent MUST_REFRESH responses share one
		// refresh; parallel refreshes with a rotating token can fail
		// or overwrite the newer token with an older result.
		this.#refreshPromise ??= this.#tryRefreshToken().finally(() => {
			this.#refreshPromise = null;
		});
		return this.#refreshPromise;
	}

	async #tryRefreshToken(): Promise<void> {
		const refreshToken = await this.client.storage.get("refreshToken");
		if (typeof refreshToken === "string") {
			const RATR = await this.refresh({ request: { refreshToken } });
			if (typeof RATR.accessToken !== "string" || !RATR.accessToken) {
				throw new InternalError("RefreshError", "refresh response has no accessToken");
			}
			this.client.authToken = RATR.accessToken;
			this.client.emit("update:authtoken", RATR.accessToken);
			// The server may rotate the refresh token; persisting it is
			// required, otherwise the next refresh reuses a stale token and
			// fails.
			if (RATR.refreshToken) {
				await this.client.storage.set("refreshToken", RATR.refreshToken);
			}
			// i64 fields decode as bigint; epoch seconds fit a number.
			await this.client.storage.set(
				"expire",
				Number(RATR.tokenIssueTimeEpochSec ?? 0n) + Number(RATR.durationUntilRefreshInSec ?? 0n),
			);
		} else {
			throw new InternalError("RefreshError", "refreshToken not found");
		}
	}

	async refresh(
		param: StructInit<StructOf<"refresh_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"refresh_result">["success"]>> {
		return await this.client.request.request(
			createStruct("refresh_args", param),
			"refresh",
			this.protocolType,
			true,
			"/EXT/auth/tokenrefresh/v1",
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reportRefreshedAccessToken(
		param: StructInit<StructOf<"reportRefreshedAccessToken_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"reportRefreshedAccessToken_result">["success"]>> {
		return await this.client.request.request(
			createStruct("reportRefreshedAccessToken_args", param),
			"reportRefreshedAccessToken",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}
	//
	async connectEapAccount(
		param: StructInit<StructOf<"connectEapAccount_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"connectEapAccount_result">["success"]>> {
		return await this.client.request.request(
			createStruct("connectEapAccount_args", param),
			"connectEapAccount",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async disconnectEapAccount(
		param: StructInit<StructOf<"disconnectEapAccount_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"disconnectEapAccount_result">["success"]>> {
		return await this.client.request.request(
			createStruct("disconnectEapAccount_args", param),
			"disconnectEapAccount",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async openSession(
		param: StructInit<StructOf<"openSession_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"openSession_result">["success"]>> {
		return await this.client.request.request(
			createStruct("openSession_args", param),
			"openSession",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async verifyEapLogin(
		param: StructInit<StructOf<"verifyEapLogin_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"verifyEapLogin_result">["success"]>> {
		return await this.client.request.request(
			createStruct("verifyEapLogin_args", param),
			"verifyEapLogin",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}
	//
	async updatePassword(
		param: StructInit<StructOf<"updatePassword_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"updatePassword_result">["success"]>> {
		return await this.client.request.request(
			createStruct("updatePassword_args", param),
			"updatePassword",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async establishE2EESession(
		param: StructInit<StructOf<"establishE2EESession_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"establishE2EESession_result">["success"]>> {
		return await this.client.request.request(
			createStruct("establishE2EESession_args", param),
			"establishE2EESession",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async issueTokenForAccountMigrationSettings(
		param: StructInit<StructOf<"issueTokenForAccountMigrationSettings_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"issueTokenForAccountMigrationSettings_result">["success"]>> {
		return await this.client.request.request(
			createStruct("issueTokenForAccountMigrationSettings_args", param),
			"issueTokenForAccountMigrationSettings",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async openAuthSession(
		param: StructInit<StructOf<"openAuthSession_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"openAuthSession_result">["success"]>> {
		return await this.client.request.request(
			createStruct("openAuthSession_args", param),
			"openAuthSession",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getAuthRSAKey(
		param: StructInit<StructOf<"getAuthRSAKey_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getAuthRSAKey_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getAuthRSAKey_args", param),
			"getAuthRSAKey",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async setIdentifier(
		param: StructInit<StructOf<"setIdentifier_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"setIdentifier_result">["success"]>> {
		return await this.client.request.request(
			createStruct("setIdentifier_args", param),
			"setIdentifier",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateIdentifier(
		param: StructInit<StructOf<"updateIdentifier_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"updateIdentifier_result">["success"]>> {
		return await this.client.request.request(
			createStruct("updateIdentifier_args", param),
			"updateIdentifier",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async resendIdentifierConfirmation(
		param: StructInit<StructOf<"resendIdentifierConfirmation_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"resendIdentifierConfirmation_result">["success"]>> {
		return await this.client.request.request(
			createStruct("resendIdentifierConfirmation_args", param),
			"resendIdentifierConfirmation",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async confirmIdentifier(
		param: StructInit<StructOf<"confirmIdentifier_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"confirmIdentifier_result">["success"]>> {
		return await this.client.request.request(
			createStruct("confirmIdentifier_args", param),
			"confirmIdentifier",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async removeIdentifier(
		param: StructInit<StructOf<"removeIdentifier_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"removeIdentifier_result">["success"]>> {
		return await this.client.request.request(
			createStruct("removeIdentifier_args", param),
			"removeIdentifier",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async issueV3TokenForPrimary(
		param: StructInit<StructOf<"issueV3TokenForPrimary_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"issueV3TokenForPrimary_result">["success"]>> {
		return await this.client.request.request(
			createStruct("issueV3TokenForPrimary_args", param),
			"issueV3TokenForPrimary",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async logoutZ(isReRequest = false): Promise<unknown> {
		const payload = Uint8Array.from([
			0x82, 0x21, 0x00, 0x07, 0x6c, 0x6f, 0x67, 0x6f, 0x75, 0x74, 0x5a, 0x00,
		]);
		const reqClient = this.client.request;
		const path = "/RS4";
		const response = await this.client.fetch(`https://${reqClient.endpoint}${path}`, {
			method: "POST",
			headers: reqClient.getHeader("POST"),
			body: payload,
			signal: AbortSignal.timeout(this.client.config.timeout),
		});
		const nextToken = response.headers.get("x-line-next-access");
		if (nextToken) this.client.emit("update:authtoken", nextToken);
		const buf = await response.arrayBuffer();
		const parsedBody = new Uint8Array(buf);
		// logoutZ_result is not in the schema: decode unnamed, then
		// name the fid-1 exception as TalkException for `code` access.
		let success: unknown;
		let e: unknown;
		try {
			const protocol = Protocols[this.protocolType];
			const result = decodeMessage(parsedBody, undefined, protocol).data;
			success = result.$get(0);
			e = result.$get(1);
			if (e instanceof ThriftStruct && e.$structName === undefined) {
				e = reinterpretStruct(e, "TalkException");
			}
		} catch (_) {
			throw new InternalError(
				"RequestError",
				`Invalid response buffer for logoutZ: <${[...parsedBody]
					.map((v) => v.toString(16))
					.join(" ")}>`,
			);
		}
		const exceptionCode = (e as { code?: unknown } | undefined)?.code;
		const isRefresh = Boolean(
			e &&
			exceptionCode === "MUST_REFRESH_V3_TOKEN" &&
			(await this.client.storage.get("refreshToken")),
		);
		if (e && !isRefresh) {
			throw new InternalError(
				"RequestError",
				`logoutZ(${path}) -> ` + JSON.stringify(e instanceof ThriftStruct ? e.$toPlain() : e),
				e,
			);
		}
		if (isRefresh) {
			if (isReRequest) {
				throw new InternalError(
					"RequestError",
					"logoutZ -> MUST_REFRESH_V3_TOKEN after refresh",
					e,
				);
			}
			await this.tryRefreshToken();
			return this.logoutZ(true);
		}
		const result = typeof success !== "undefined" ? success : true;
		const base = this.client;
		if (base) {
			base.disabled = true;
			try {
				base.push?.opStream?.close?.();
			} catch (_) {}
			try {
				base.push?.sqStream?.close?.();
			} catch (_) {}
			try {
				if (Array.isArray(base.push?.conns)) {
					for (const c of base.push.conns) {
						try {
							c?.close?.();
						} catch (_) {}
					}
				}
			} catch (_) {}
			try {
				if (base.profile) base.emit?.("end", base.profile);
			} catch (_) {}
			try {
				delete base.authToken;
			} catch (_) {}
		}
		// Stop the reconnect/fallback loops, not just the streams.
		try {
			base.poll?.stopLegyPusher?.();
		} catch (_) {}
		return result;
	}
}
