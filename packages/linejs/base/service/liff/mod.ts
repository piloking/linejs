// For Liff (liff, etc)
import {
	createStruct,
	type StructInit,
	type StructOf,
	type NestedArray,
	type ProtocolKey,
} from "../../thrift/mod.ts";
import { InternalError } from "../../core/utils/error.ts";
import type { BaseClient } from "../../core/mod.ts";
import type { BaseService, ServiceRequestOptions } from "../types.ts";
import type { LooseType } from "../../types.ts";

export class LiffService implements BaseService {
	static readonly LINE_LIFF_ENDPOINT = "https://api.line.me/message/v3/share";
	static readonly CONSENT_API_URL = "https://access.line.me/dialog/api/permissions";
	static readonly AUTH_CONSENT_URL = "https://access.line.me/oauth2/v2.1/authorize/consent";
	liffTokenCache: { [key: string]: string } = {};
	requestPath = "/LIFF1";
	protocolType: ProtocolKey = 4;
	liffId = "2006747340-AoraPvdD";
	csrfRegExp = /<input type="hidden" name="__csrf" id="__csrf" value="(.*?)">/;

	client: BaseClient;

	constructor(client: BaseClient) {
		this.client = client;
	}

	/**
	 * @description Gets the LiffToken by liffId and chatMid.
	 */
	public async issueLiffView(options: {
		chatMid?: string;
		liffId: string;
		lang?: string;
	}): Promise<StructOf<"LiffViewResponse">> {
		const { chatMid, liffId } = options;
		const lang = options.lang ?? "ja_JP";

		// LiffContext union fid 1 is LiffNoneContext (empty struct).
		// The writer omits empty struct fields, so [12, 1, []] would
		// emit nothing and leave an empty union (STOP only), which
		// the server rejects with TApplicationException
		// PROTOCOL_ERROR "Unrecognized type 0". [null] is the sentinel
		// that writes the field header + STOP. None is the correct
		// context outside a talk (APK majority); chat/squareChat only
		// when launched from that talk.
		let context: NestedArray[0] = [12, 1, [null]];
		let chatContextFid;
		let chat: NestedArray[0];
		if (chatMid) {
			chat = [11, 1, chatMid];
			if (["u", "c", "r"].includes(chatMid[0])) {
				chatContextFid = 2;
			} else {
				chatContextFid = 3;
			}
			context = [12, chatContextFid, [chat]];
		}
		return await this.client.request.request<StructOf<"LiffViewResponse">>(
			[
				[
					12,
					1,
					[
						[11, 1, liffId],
						[12, 2, [context]],
						[11, 3, lang],
					],
				],
			],
			"issueLiffView",
			this.protocolType,
			true,
			this.requestPath,
		);
	}
	async getLiffViewWithoutUserContext(
		param: StructInit<StructOf<"getLiffViewWithoutUserContext_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getLiffViewWithoutUserContext_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getLiffViewWithoutUserContext_args", param),
			"getLiffViewWithoutUserContext",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async issueSubLiffView(
		param: StructInit<StructOf<"issueSubLiffView_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"issueSubLiffView_result">["success"]>> {
		return await this.client.request.request(
			createStruct("issueSubLiffView_args", param),
			"issueSubLiffView",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}
	/**
	 * @description Gets the LiffToken by liffId and chatMid with consent.
	 */
	public async getLiffToken(options: {
		chatMid?: string;
		liffId: string;
		lang?: string;
		tryConsent?: boolean;
	}): Promise<string> {
		const { chatMid, liffId } = options;
		const lang = options.lang ?? "ja_JP";
		const tryConsent = options.tryConsent ?? true;
		try {
			const liff = await this.issueLiffView({
				liffId,
				chatMid,
				lang,
			});
			if (typeof liff.accessToken !== "string" || !liff.accessToken) {
				throw new InternalError("LiffServiceError", "issueLiffView returned no accessToken");
			}
			if (typeof liff.accessToken !== "string" || !liff.accessToken) {
				throw new InternalError("LiffServiceError", "issueLiffView returned no accessToken");
			}
			return liff.accessToken;
		} catch (e) {
			if (e instanceof InternalError && e.data && Object.keys(e.data).length) {
				const error = e as InternalError;

				this.client.log("liff-error", { error: error.data });
				const liffException = error.data.liffException as StructOf<"LiffException"> | undefined;
				if (liffException?.code === "CONSENT_REQUIRED" && tryConsent) {
					const data = liffException;
					const payload = data.payload;
					const { channelId, consentUrl } = payload?.consentRequired ?? {};
					const toType = chatMid && this.client.getToType(chatMid);
					let hasConsent = false;
					if (channelId && consentUrl) {
						if (toType === 4 || this.client.device.startsWith("DESKTOP")) {
							hasConsent = await this.tryConsentAuthorize(consentUrl, channelId);
						} else {
							hasConsent = await this.tryConsentLiff(channelId);
						}
						if (hasConsent) {
							options.tryConsent = false;
							return this.getLiffToken(options);
						}
					}
				}
			}
			throw new InternalError(
				"LiffServiceError",
				`Failed to get LiffToken: ${liffId}${chatMid ? "@" + chatMid : ""}: ${
					e instanceof Error ? e.message : String(e)
				}`,
				e instanceof InternalError ? e.data : {},
				{ cause: e },
			);
		}
	}

	/**
	 * @description Send the LiffMessages.
	 */
	public async sendLiff(options: {
		to: string;
		messages: { type: string; text?: string }[];
		tryConsent?: boolean;
		forceIssue?: boolean;
	}): Promise<LooseType> {
		let token: string;
		const { to, messages } = options;
		const tryConsent = options.tryConsent ?? true;
		const forceIssue = options.forceIssue ?? false;
		if (!this.liffTokenCache[to] || forceIssue) {
			token = await this.getLiffToken({
				chatMid: to,
				liffId: this.liffId,
				tryConsent,
			});
		} else {
			token = this.liffTokenCache[to];
		}

		const liffHeaders = {
			Accept: "application/json, text/plain, */*",
			"User-Agent":
				"Mozilla/5.0 (Linux; Android 4.4.2; G730-U00 Build/JLS36C) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/30.0.0.0 Mobile Safari/537.36 Line/9.8.0",
			"Accept-Encoding": "gzip, deflate",
			"Accept-Language": "zh-TW,zh;q=0.9",
			Authorization: `Bearer ${token}`,
			"content-type": "application/json",
		};
		const payload = JSON.stringify({ messages });
		const response = await this.client.fetch("https://api.line.me/message/v3/share", {
			method: "POST",
			body: payload,
			headers: liffHeaders,
			signal: AbortSignal.timeout(this.client.config.timeout),
		});

		let responseBody: LooseType;
		try {
			responseBody = await response.json();
		} catch {
			responseBody = undefined;
		}
		if (!response.ok) {
			// A cached token may have expired; drop it so the next
			// call re-issues instead of failing forever.
			delete this.liffTokenCache[to];
			throw new InternalError(
				"LiffServiceError",
				`Failed to send Liff message: HTTP ${response.status} ${response.statusText}`,
				responseBody ?? { status: response.status },
			);
		}
		return responseBody;
	}

	private async tryConsentLiff(channelId: string, referer?: string): Promise<boolean> {
		const payload = JSON.stringify({ on: ["P", "CM"], off: [] });
		const headers: Record<string, string> = {
			"X-LINE-ChannelId": channelId,
			"X-LINE-Access": this.client.authToken as string,
			"User-Agent":
				"Mozilla/5.0 (Linux; Android 8.0.1; SAMSUNG Realise/DeachSword; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/56.0.2924.87 Mobile Safari/537.36",
			"Content-Type": "application/json",
			"X-Line-Application": this.client.request.systemType as string,
			"X-Requested-With": "XMLHttpRequest",
			"Accept-Language": "ja-JP,en-US;q=0.8",
			...(referer ? { referer } : {}),
		};
		const response = await this.client.fetch(LiffService.CONSENT_API_URL, {
			method: "POST",
			body: payload,
			headers,
			signal: AbortSignal.timeout(this.client.config.timeout),
		});
		return response.ok;
	}

	private async tryConsentAuthorize(
		consentUrl: string,
		channelId: string,
		allPermission: string[] = ["P", "CM", "OC"],
		approvedPermission: string[] = ["P", "CM", "OC"],
	): Promise<boolean> {
		const headers: Record<string, string> = {
			"X-Line-Access": this.client?.authToken as string,
			"User-Agent": this.client.request.userAgent,
			"X-Line-Application": this.client.request.systemType as string,
		};

		// consentUrl is server-supplied and the request carries the
		// auth token: only send it to LINE's own hosts over https.
		let consentHost: string;
		try {
			const url = new URL(consentUrl);
			if (url.protocol !== "https:") return false;
			consentHost = url.hostname;
		} catch {
			return false;
		}
		if (!/(^|\.)line\.me$/.test(consentHost) && !/(^|\.)line-apps\.com$/.test(consentHost)) {
			return false;
		}
		const response = await this.client.fetch(consentUrl, {
			method: "GET",
			headers,
			signal: AbortSignal.timeout(this.client.config.timeout),
		});

		if (response.ok) {
			const cookies: string[] = [];
			response.headers.forEach((v, k) => {
				if (k === "set-cookie") {
					cookies.push(v.split(";")[0]);
				}
			});
			const text = await response.text();

			const csrfToken = (this.csrfRegExp.exec(text) || [null, null])[1];
			if (channelId && csrfToken) {
				headers["cookie"] = cookies.join("; ");
				headers["referer"] = consentUrl;
				const authResponse = await this.client.fetch(LiffService.AUTH_CONSENT_URL, {
					method: "POST",
					signal: AbortSignal.timeout(this.client.config.timeout),
					body: `${allPermission.map((e) => "allPermission=" + e).join("&")}&${approvedPermission
						.map((e) => "approvedPermission=" + e)
						.join("&")}&__WLS=&channelId=${channelId}&__csrf=${csrfToken}&allow=true`,
					headers,
				});
				return authResponse.ok;
			}
		}
		return false;
	}
}
