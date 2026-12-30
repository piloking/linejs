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

import { LINEStruct, type ProtocolKey, Protocols } from "../../thrift/mod.ts";
import type * as LINETypes from "@evex-dev/linejs-types";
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
			await this.client.storage.set(
				"expire",
				((RATR.tokenIssueTimeEpochSec as number) +
					(RATR.durationUntilRefreshInSec as number)) as number,
			);
		} else {
			throw new InternalError("RefreshError", "refreshToken not found");
		}
	}

	async refresh(
		param: Parameters<typeof LINEStruct.refresh_args>[0] = {} as Parameters<
			typeof LINEStruct.refresh_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.refresh_result["success"]> {
		return await this.client.request.request(
			LINEStruct.refresh_args(param),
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
		param: Parameters<typeof LINEStruct.reportRefreshedAccessToken_args>[0] = {} as Parameters<
			typeof LINEStruct.reportRefreshedAccessToken_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.reportRefreshedAccessToken_result["success"]> {
		return await this.client.request.request(
			LINEStruct.reportRefreshedAccessToken_args(param),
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
		param: Parameters<typeof LINEStruct.connectEapAccount_args>[0] = {} as Parameters<
			typeof LINEStruct.connectEapAccount_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.connectEapAccount_result["success"]> {
		return await this.client.request.request(
			LINEStruct.connectEapAccount_args(param),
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
		param: Parameters<typeof LINEStruct.disconnectEapAccount_args>[0] = {} as Parameters<
			typeof LINEStruct.disconnectEapAccount_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.disconnectEapAccount_result["success"]> {
		return await this.client.request.request(
			LINEStruct.disconnectEapAccount_args(param),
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
		param: Parameters<typeof LINEStruct.openSession_args>[0] = {} as Parameters<
			typeof LINEStruct.openSession_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.openSession_result["success"]> {
		return await this.client.request.request(
			LINEStruct.openSession_args(param),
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
		param: Parameters<typeof LINEStruct.verifyEapLogin_args>[0] = {} as Parameters<
			typeof LINEStruct.verifyEapLogin_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.verifyEapLogin_result["success"]> {
		return await this.client.request.request(
			LINEStruct.verifyEapLogin_args(param),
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
		param: Parameters<typeof LINEStruct.updatePassword_args>[0] = {} as Parameters<
			typeof LINEStruct.updatePassword_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.updatePassword_result["success"]> {
		return await this.client.request.request(
			LINEStruct.updatePassword_args(param),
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
		param: Parameters<typeof LINEStruct.establishE2EESession_args>[0] = {} as Parameters<
			typeof LINEStruct.establishE2EESession_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.establishE2EESession_result["success"]> {
		return await this.client.request.request(
			LINEStruct.establishE2EESession_args(param),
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
		param: Parameters<
			typeof LINEStruct.issueTokenForAccountMigrationSettings_args
		>[0] = {} as Parameters<typeof LINEStruct.issueTokenForAccountMigrationSettings_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.issueTokenForAccountMigrationSettings_result["success"]> {
		return await this.client.request.request(
			LINEStruct.issueTokenForAccountMigrationSettings_args(param),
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
		param: Parameters<typeof LINEStruct.openAuthSession_args>[0] = {} as Parameters<
			typeof LINEStruct.openAuthSession_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.openAuthSession_result["success"]> {
		return await this.client.request.request(
			LINEStruct.openAuthSession_args(param),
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
		param: Parameters<typeof LINEStruct.getAuthRSAKey_args>[0] = {} as Parameters<
			typeof LINEStruct.getAuthRSAKey_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.getAuthRSAKey_result["success"]> {
		return await this.client.request.request(
			LINEStruct.getAuthRSAKey_args(param),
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
		param: Parameters<typeof LINEStruct.setIdentifier_args>[0] = {} as Parameters<
			typeof LINEStruct.setIdentifier_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.setIdentifier_result["success"]> {
		return await this.client.request.request(
			LINEStruct.setIdentifier_args(param),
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
		param: Parameters<typeof LINEStruct.updateIdentifier_args>[0] = {} as Parameters<
			typeof LINEStruct.updateIdentifier_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.updateIdentifier_result["success"]> {
		return await this.client.request.request(
			LINEStruct.updateIdentifier_args(param),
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
		param: Parameters<typeof LINEStruct.resendIdentifierConfirmation_args>[0] = {} as Parameters<
			typeof LINEStruct.resendIdentifierConfirmation_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.resendIdentifierConfirmation_result["success"]> {
		return await this.client.request.request(
			LINEStruct.resendIdentifierConfirmation_args(param),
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
		param: Parameters<typeof LINEStruct.confirmIdentifier_args>[0] = {} as Parameters<
			typeof LINEStruct.confirmIdentifier_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.confirmIdentifier_result["success"]> {
		return await this.client.request.request(
			LINEStruct.confirmIdentifier_args(param),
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
		param: Parameters<typeof LINEStruct.removeIdentifier_args>[0] = {} as Parameters<
			typeof LINEStruct.removeIdentifier_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.removeIdentifier_result["success"]> {
		return await this.client.request.request(
			LINEStruct.removeIdentifier_args(param),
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
		param: Parameters<typeof LINEStruct.issueV3TokenForPrimary_args>[0] = {} as Parameters<
			typeof LINEStruct.issueV3TokenForPrimary_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.issueV3TokenForPrimary_result["success"]> {
		return await this.client.request.request(
			LINEStruct.issueV3TokenForPrimary_args(param),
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
		let res: any;
		try {
			const protocol = Protocols[this.protocolType];
			res = this.client.thrift.readThrift(parsedBody, protocol);
		} catch (_) {
			throw new InternalError(
				"RequestError",
				`Invalid response buffer for logoutZ: <${[...parsedBody]
					.map((v) => v.toString(16))
					.join(" ")}>`,
			);
		}
		this.client.thrift.rename_data(res, false);
		const isRefresh = Boolean(
			res.data.e &&
			res.data.e.code === "MUST_REFRESH_V3_TOKEN" &&
			(await this.client.storage.get("refreshToken")),
		);
		if (res.data.e && !isRefresh) {
			throw new InternalError(
				"RequestError",
				`logoutZ(${path}) -> ` + JSON.stringify(res.data.e),
				res.data.e,
			);
		}
		if (isRefresh) {
			if (isReRequest) {
				throw new InternalError(
					"RequestError",
					"logoutZ -> MUST_REFRESH_V3_TOKEN after refresh",
					res.data.e,
				);
			}
			await this.tryRefreshToken();
			return this.logoutZ(true);
		}
		const result = typeof res.data.success !== "undefined" ? res.data.success : true;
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
