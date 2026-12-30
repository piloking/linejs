import { type BaseClient, InternalError } from "../../core/mod.ts";
import {
	createStruct,
	type ProtocolKey,
	type StructInit,
	type StructOf,
	thriftEnumValue,
} from "../../thrift/mod.ts";
import type { BaseService, ServiceRequestOptions } from "../types.ts";
import type * as LINETypes from "@evex-dev/linejs-types/plain";
import type { ContentType } from "@evex-dev/linejs-types/struct_types";
import {
	COMPACT_E2EE_MESSAGE_ENDPOINT,
	COMPACT_PLAIN_MESSAGE_ENDPOINT,
	CompactMessageProtocolError,
	type CompactMessageResponse,
	decodeCompactMessageResponse,
	packCompactE2EEMessage,
	packCompactPlainMessage,
	type SendCompactMessageOptions,
} from "./compact.ts";

export type { CompactMessageResponse, SendCompactMessageOptions };

export class TalkService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/S4";
	constructor(client: BaseClient) {
		this.client = client;
	}

	/**
	 * Retrieves LINE events from the server.
	 *
	 * @param options - Optional parameters for retrieving events.
	 * @param options.limit - The maximum number of events to retrieve. Default is 100.
	 * @param options.revision - The last known revision number. Default is 0.
	 * @param options.globalRev - The last known global revision number. Default is 0.
	 * @param options.individualRev - The last known individual revision number. Default is 0.
	 * @param options.timeout - The timeout for the request in milliseconds. Default is the client's long timeout configuration.
	 * @returns A promise that resolves to the success result of the event retrieval.
	 */
	async sync(
		options: {
			limit?: number;
			revision?: number | bigint;
			globalRev?: number | bigint;
			individualRev?: number | bigint;
			timeout?: number;
		} = {},
	): Promise<NonNullable<StructOf<"sync_result">["success"]>> {
		const limit = options.limit ?? 100;
		const revision = options.revision ?? 0;
		const globalRev = options.globalRev ?? 0;
		const individualRev = options.individualRev ?? 0;
		const timeout = options.timeout ?? this.client.config.longTimeout;
		return await this.client.request.request(
			createStruct("sync_args", {
				request: {
					lastRevision: revision,
					lastGlobalRevision: globalRev,
					lastIndividualRevision: individualRev,
					count: limit,
				},
			}),
			"sync",
			4,
			true,
			"/SYNC4",
			{},
			timeout,
		);
	}

	/**
	 * Sends a message to a specified recipient with various options.
	 *
	 * @param options - The options for sending the message.
	 * @param options.to - The recipient's ID.
	 * @param options.text - The text content of the message (optional).
	 * @param options.contentType - The type of content being sent (optional).
	 * @param options.contentMetadata - Additional metadata for the content (optional).
	 * @param options.relatedMessageId - The ID of a related message, if any (optional).
	 * @param options.location - The location information to be sent (optional).
	 * @param options.chunks - The message content in chunks, either as strings or buffers (optional).
	 * @param options.e2ee - Flag indicating whether to use end-to-end encryption (optional).
	 * @returns A promise that resolves to the sent message.
	 * @throws Will throw an error if the message sending fails.
	 */
	async sendMessage(options: {
		to: string;
		text?: string;
		contentType?: ContentType;
		contentMetadata?: Record<string, string>;
		relatedMessageId?: string;
		location?: StructInit<StructOf<"Location">> | StructOf<"Location">;
		chunks?: string[] | Uint8Array[];
		e2ee?: boolean;
	}): Promise<StructOf<"Message">> {
		const { to, text, relatedMessageId, location, e2ee, chunks } = options;
		// Callers routinely forward an unset option as `undefined` (the CLI does
		// this for `--content-type`), and spreading `...options` over a default
		// object let that overwrite the default. On the wire the writer then
		// drops the field entirely, so an E2EE message could advertise
		// `contentMetadata.contentType = "0"` while carrying no `contentType` at
		// all; /S4 answers that with
		// `E2EE_INVALID_VERSION: not allowed contentType`.
		const contentType = options.contentType ?? ("NONE" as ContentType);
		const contentMetadata = options.contentMetadata ?? {};
		if ((e2ee && !chunks && location) || (e2ee && !chunks && text)) {
			const chunks = await this.client.e2ee.encryptE2EEMessage(
				to,
				text || location || "invalid",
				contentType,
			);
			const specVersion = (await this.client.e2ee.getE2EEUsableInfo?.(to).catch(() => undefined))
				?.specVersion;
			const _contentMetadata = {
				...contentMetadata,
				e2eeVersion: String(specVersion ?? 2),
				contentType: (thriftEnumValue("ContentType", contentType) || 0).toString(),
				e2eeMark: "2",
			};
			const options = {
				to,
				contentType,
				contentMetadata: _contentMetadata,
				relatedMessageId,
				e2ee,
				chunks,
			};
			return this.sendMessage(options);
		}

		const message = createStruct("sendMessage_args", {
			seq: await this.client.getReqseq(),
			message: {
				reactions: undefined,
				to,
				createdTime: 0,
				deliveredTime: 0,
				hasContent: false,
				contentType,
				contentMetadata,
				sessionId: 0,
				text,
				location,
				chunks,
				relatedMessageId,
				...(relatedMessageId
					? {
							messageRelationType: "REPLY",
							relatedMessageServiceCode: "TALK",
						}
					: {}),
			},
		});
		try {
			return await this.client.request.request(
				message,
				"sendMessage",
				this.protocolType,
				true,
				this.requestPath,
			);
		} catch (error) {
			if (
				error instanceof InternalError &&
				// `data` defaults to `{}` and only some throw sites fill in a
				// code, so reading `.toString()` off it threw a TypeError from
				// inside this handler and buried the error it was inspecting.
				String(error.data?.code ?? "").includes("E2EE") &&
				typeof e2ee === "undefined"
			) {
				return this.sendMessage({ ...options, e2ee: true });
			} else {
				throw error;
			}
		}
	}

	async sendCompactMessage(options: SendCompactMessageOptions): Promise<CompactMessageResponse> {
		if (options.chunks || options.e2ee === true) {
			return this.sendCompactE2EEMessage(options);
		}
		if (options.text === undefined) {
			throw new TypeError("sendCompactMessage requires text or chunks");
		}
		try {
			return await this.sendCompactPlainMessage({
				to: options.to,
				text: options.text,
			});
		} catch (error) {
			const code = compactMessageErrorCode(error);
			if (options.e2ee === undefined && (code === 82 || code === 99)) {
				return this.sendCompactE2EEMessage({
					to: options.to,
					text: options.text,
				});
			}
			throw error;
		}
	}

	async sendCompactPlainMessage(options: {
		to: string;
		text: string;
	}): Promise<CompactMessageResponse> {
		const seqId = await this.client.getReqseq();
		const body = packCompactPlainMessage(seqId, options.to, options.text);
		return await this.#requestCompactMessage(COMPACT_PLAIN_MESSAGE_ENDPOINT, seqId, body);
	}

	async sendCompactE2EEMessage(options: {
		to: string;
		text?: string;
		chunks?: readonly Uint8Array[];
	}): Promise<CompactMessageResponse> {
		let chunks = options.chunks;
		if (!chunks) {
			if (options.text === undefined) {
				throw new TypeError("sendCompactE2EEMessage requires text or chunks");
			}
			chunks = await this.client.e2ee.encryptE2EEMessage(options.to, options.text);
		}
		const seqId = await this.client.getReqseq();
		const body = packCompactE2EEMessage(seqId, options.to, chunks);
		return await this.#requestCompactMessage(COMPACT_E2EE_MESSAGE_ENDPOINT, seqId, body);
	}

	async #requestCompactMessage(
		path: string,
		seqId: number,
		body: Uint8Array,
		isRetry = false,
	): Promise<CompactMessageResponse> {
		if (this.client?.disabled) {
			throw new InternalError(
				"ClientClosed",
				"Request aborted: client has been disabled (logged out)",
			);
		}
		const headers = {
			...this.client.request.getHeader("POST"),
			"x-lai": String(seqId),
		};
		this.client.log("compactMessageRequest", {
			path: `https://${this.client.request.endpoint}${path}`,
			headers,
			body,
		});
		const requestBody = Uint8Array.from(body).buffer as ArrayBuffer;
		const response = await this.client.fetch(`https://${this.client.request.endpoint}${path}`, {
			method: "POST",
			headers,
			signal: AbortSignal.timeout(this.client.config.timeout),
			body: requestBody,
		});
		const nextToken = response.headers.get("x-line-next-access");
		if (nextToken) {
			this.client.emit("update:authtoken", nextToken);
		}
		const parsedBody = new Uint8Array(await response.arrayBuffer());
		this.client.log("compactMessageResponse", {
			path,
			status: response.status,
			body: parsedBody,
		});
		if (!response.ok) {
			throw new InternalError(
				"CompactMessageRequestError",
				`Compact message request failed: status=${response.status}`,
				{ status: response.status },
			);
		}
		try {
			return decodeCompactMessageResponse(parsedBody);
		} catch (error) {
			const code = compactMessageErrorCode(error);
			if (code === 119 && !isRetry && (await this.client.storage.get("refreshToken"))) {
				await this.client.auth.tryRefreshToken();
				return await this.#requestCompactMessage(path, seqId, body, true);
			}
			throw error;
		}
	}

	async getProfile(
		param: StructInit<StructOf<"getProfile_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getProfile_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getProfile_args", param),
			"getProfile",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSettings(
		param: StructInit<StructOf<"getSettings_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getSettings_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getSettings_args", param),
			"getSettings",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async sendChatChecked(
		param: StructInit<StructOf<"sendChatChecked_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("sendChatChecked_args", param),
			"sendChatChecked",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async unsendMessage(
		param: StructInit<StructOf<"unsendMessage_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("unsendMessage_args", param),
			"unsendMessage",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async deleteOtherFromChat(
		param: StructInit<StructOf<"deleteOtherFromChat_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"deleteOtherFromChat_result">["success"]>> {
		return await this.client.request.request(
			createStruct("deleteOtherFromChat_args", param),
			"deleteOtherFromChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async inviteIntoChat(options: {
		chatMid: string;
		targetUserMids: string[];
	}): Promise<NonNullable<StructOf<"inviteIntoChat_result">["success"]>> {
		return await this.client.request.request(
			createStruct("inviteIntoChat_args", {
				request: {
					targetUserMids: options.targetUserMids,
					chatMid: options.chatMid,
				},
			}),
			"inviteIntoChat",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async cancelChatInvitation(
		param: StructInit<StructOf<"cancelChatInvitation_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"cancelChatInvitation_result">["success"]>> {
		return await this.client.request.request(
			createStruct("cancelChatInvitation_args", param),
			"cancelChatInvitation",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async deleteSelfFromChat(
		param: StructInit<StructOf<"deleteSelfFromChat_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"deleteSelfFromChat_result">["success"]>> {
		return await this.client.request.request(
			createStruct("deleteSelfFromChat_args", param),
			"deleteSelfFromChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acceptChatInvitation(
		param: StructInit<StructOf<"acceptChatInvitation_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"acceptChatInvitation_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acceptChatInvitation_args", param),
			"acceptChatInvitation",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reissueChatTicket(
		param: StructInit<StructOf<"reissueChatTicket_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"reissueChatTicket_result">["success"]>> {
		return await this.client.request.request(
			createStruct("reissueChatTicket_args", param),
			"reissueChatTicket",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async findChatByTicket(
		param: StructInit<StructOf<"findChatByTicket_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"findChatByTicket_result">["success"]>> {
		return await this.client.request.request(
			createStruct("findChatByTicket_args", param),
			"findChatByTicket",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acceptChatInvitationByTicket(
		param: StructInit<StructOf<"acceptChatInvitationByTicket_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"acceptChatInvitationByTicket_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acceptChatInvitationByTicket_args", param),
			"acceptChatInvitationByTicket",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateChat(
		param: StructInit<StructOf<"updateChat_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"updateChat_result">["success"]>> {
		return await this.client.request.request(
			createStruct("updateChat_args", param),
			"updateChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getAllContactIds(
		param: StructInit<StructOf<"getAllContactIds_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getAllContactIds_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getAllContactIds_args", param),
			"getAllContactIds",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getBlockedContactIds(
		param: StructInit<StructOf<"getBlockedContactIds_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getBlockedContactIds_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getBlockedContactIds_args", param),
			"getBlockedContactIds",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getBlockedRecommendationIds(
		param: StructInit<StructOf<"getBlockedRecommendationIds_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getBlockedRecommendationIds_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getBlockedRecommendationIds_args", param),
			"getBlockedRecommendationIds",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async sendPostback(
		param: StructInit<StructOf<"sendPostback_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("sendPostback_args", param),
			"sendPostback",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getMessageBoxes(
		param: StructInit<StructOf<"getMessageBoxes_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getMessageBoxes_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getMessageBoxes_args", param),
			"getMessageBoxes",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getChatRoomAnnouncementsBulk(
		param: StructInit<StructOf<"getChatRoomAnnouncementsBulk_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("getChatRoomAnnouncementsBulk_args", param),
			"getChatRoomAnnouncementsBulk",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getChatRoomAnnouncements(
		param: StructInit<StructOf<"getChatRoomAnnouncements_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getChatRoomAnnouncements_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getChatRoomAnnouncements_args", param),
			"getChatRoomAnnouncements",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async removeChatRoomAnnouncement(
		param: StructInit<StructOf<"removeChatRoomAnnouncement_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("removeChatRoomAnnouncement_args", param),
			"removeChatRoomAnnouncement",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async createChatRoomAnnouncement(
		param: StructInit<StructOf<"createChatRoomAnnouncement_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"createChatRoomAnnouncement_result">["success"]>> {
		return await this.client.request.request(
			createStruct("createChatRoomAnnouncement_args", param),
			"createChatRoomAnnouncement",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async leaveRoom(
		param: StructInit<StructOf<"leaveRoom_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("leaveRoom_args", param),
			"leaveRoom",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getRoomsV2(
		param: StructInit<StructOf<"getRoomsV2_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getRoomsV2_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getRoomsV2_args", param),
			"getRoomsV2",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async createRoomV2(
		param: StructInit<StructOf<"createRoomV2_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"createRoomV2_result">["success"]>> {
		return await this.client.request.request(
			createStruct("createRoomV2_args", param),
			"createRoomV2",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getCountries(
		param: StructInit<StructOf<"getCountries_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getCountries_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getCountries_args", param),
			"getCountries",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acquireEncryptedAccessToken(
		param: StructInit<StructOf<"acquireEncryptedAccessToken_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"acquireEncryptedAccessToken_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acquireEncryptedAccessToken_args", param),
			"acquireEncryptedAccessToken",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async blockContact(
		param: StructInit<StructOf<"blockContact_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("blockContact_args", param),
			"blockContact",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async unblockContact(
		param: StructInit<StructOf<"unblockContact_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("unblockContact_args", param),
			"unblockContact",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getConfigurations(
		param: StructInit<StructOf<"getConfigurations_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getConfigurations_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getConfigurations_args", param),
			"getConfigurations",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	/**
	 * Returns the LIFF/WebView scheme for the Square "recently left
	 * members" screen, read from the server-delivered configuration
	 * (`function.square.left_square_members_webview.scheme` in
	 * `getConfigurations`' `configMap`). The official app appends
	 * `?to=leftSquareMember&squareEmid=<squareEmid>` (see
	 * `square.getSquareEmid`) and opens it as a scheme URL.
	 *
	 * Returns `null` when the key is absent or empty (the app then
	 * does nothing). The scheme value itself is server-delivered, so
	 * its exact form (e.g. `line://app/<liffId>`) is unverified.
	 */
	async getLeftSquareMembersWebviewScheme(
		options: {
			revision?: number;
		} = {},
	): Promise<string | null> {
		const configurations = await this.getConfigurations({
			revision: options.revision ?? 0,
			syncReason: "INTERNAL",
		});
		const scheme = configurations?.configMap?.get(
			"function.square.left_square_members_webview.scheme",
		);
		return scheme ? scheme : null;
	}

	async fetchOperations(
		param: StructInit<StructOf<"fetchOperations_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"fetchOperations_result">["success"]>> {
		return await this.client.request.request(
			createStruct("fetchOperations_args", param),
			"fetchOperations",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getRepairElements(
		param: StructInit<StructOf<"getRepairElements_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getRepairElements_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getRepairElements_args", param),
			"getRepairElements",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSettingsAttributes2(
		param: StructInit<StructOf<"getSettingsAttributes2_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getSettingsAttributes2_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getSettingsAttributes2_args", param),
			"getSettingsAttributes2",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateSettingsAttributes2(
		param: StructInit<StructOf<"updateSettingsAttributes2_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"updateSettingsAttributes2_result">["success"]>> {
		return await this.client.request.request(
			createStruct("updateSettingsAttributes2_args", param),
			"updateSettingsAttributes2",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async rejectChatInvitation(
		param: StructInit<StructOf<"rejectChatInvitation_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"rejectChatInvitation_result">["success"]>> {
		return await this.client.request.request(
			createStruct("rejectChatInvitation_args", param),
			"rejectChatInvitation",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getE2EEPublicKey(
		param: StructInit<StructOf<"getE2EEPublicKey_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getE2EEPublicKey_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getE2EEPublicKey_args", param),
			"getE2EEPublicKey",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}
	public async getE2EEPublicKeys(): Promise<
		NonNullable<StructOf<"getE2EEPublicKeys_result">["success"]>
	> {
		return await this.client.request.request(
			[],
			"getE2EEPublicKeys",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async registerE2EEPublicKey(
		param: StructInit<StructOf<"registerE2EEPublicKey_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"registerE2EEPublicKey_result">["success"]>> {
		return await this.client.request.request(
			createStruct("registerE2EEPublicKey_args", param),
			"registerE2EEPublicKey",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async registerE2EEGroupKey(
		param: StructInit<StructOf<"registerE2EEGroupKey_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"registerE2EEGroupKey_result">["success"]>> {
		return await this.client.request.request(
			createStruct("registerE2EEGroupKey_args", param),
			"registerE2EEGroupKey",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getE2EEGroupSharedKey(
		param: StructInit<StructOf<"getE2EEGroupSharedKey_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getE2EEGroupSharedKey_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getE2EEGroupSharedKey_args", param),
			"getE2EEGroupSharedKey",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getLastE2EEGroupSharedKey(
		param: StructInit<StructOf<"getLastE2EEGroupSharedKey_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getLastE2EEGroupSharedKey_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getLastE2EEGroupSharedKey_args", param),
			"getLastE2EEGroupSharedKey",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getLastE2EEPublicKeys(
		param: StructInit<StructOf<"getLastE2EEPublicKeys_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getLastE2EEPublicKeys_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getLastE2EEPublicKeys_args", param),
			"getLastE2EEPublicKeys",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async negotiateE2EEPublicKey(
		param: StructInit<StructOf<"negotiateE2EEPublicKey_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"negotiateE2EEPublicKey_result">["success"]>> {
		return await this.client.request.request(
			createStruct("negotiateE2EEPublicKey_args", param),
			"negotiateE2EEPublicKey",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	/**
	 * Reacts to a message.
	 *
	 * @param options - The options for the reaction.
	 * @param options.id - The id of the message to react to.
	 * @param options.reaction - The reaction to send.
	 * @param options.reqSeq - The request sequence number. Defaults to the
	 * client's next talk sequence number.
	 */
	async react(options: {
		id: bigint | number;
		/** Predefined reaction; mutually exclusive with paidReaction. */
		reaction?: LINETypes.MessageReactionType;
		/** Paid (LINE emoji / sticon) reaction, Talk only. */
		paidReaction?: StructInit<StructOf<"PaidReactionType">> | StructOf<"PaidReactionType">;
		reqSeq?: number;
	}): Promise<void> {
		// Every other talk request carries the client's monotonic sequence
		// number; a hardcoded 0 made every reaction of a session look to the
		// server like the same request being retried.
		const reqSeq = options.reqSeq ?? (await this.client.getReqseq());
		return await this.client.request.request(
			createStruct("react_args", {
				reactRequest: {
					reqSeq,
					messageId: options.id,
					reactionType: options.paidReaction
						? { paidReactionType: options.paidReaction }
						: { predefinedReactionType: options.reaction },
				},
			}),
			"react",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async createChat(
		param: StructInit<StructOf<"createChat_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"createChat_result">["success"]>> {
		return await this.client.request.request(
			createStruct("createChat_args", param),
			"createChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async setChatHiddenStatus(
		param: StructInit<StructOf<"setChatHiddenStatus_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("setChatHiddenStatus_args", param),
			"setChatHiddenStatus",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getFollowers(
		param: StructInit<StructOf<"getFollowers_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getFollowers_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getFollowers_args", param),
			"getFollowers",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getFollowings(
		param: StructInit<StructOf<"getFollowings_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getFollowings_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getFollowings_args", param),
			"getFollowings",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async removeFollower(
		param: StructInit<StructOf<"removeFollower_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("removeFollower_args", param),
			"removeFollower",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async follow(
		param: StructInit<StructOf<"follow_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("follow_args", param),
			"follow",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async unfollow(
		param: StructInit<StructOf<"unfollow_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("unfollow_args", param),
			"unfollow",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async bulkFollow(
		param: StructInit<StructOf<"bulkFollow_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"bulkFollow_result">["success"]>> {
		return await this.client.request.request(
			createStruct("bulkFollow_args", param),
			"bulkFollow",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async decryptFollowEMid(
		param: StructInit<StructOf<"decryptFollowEMid_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"decryptFollowEMid_result">["success"]>> {
		return await this.client.request.request(
			createStruct("decryptFollowEMid_args", param),
			"decryptFollowEMid",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getMessageReadRange(
		param: StructInit<StructOf<"getMessageReadRange_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getMessageReadRange_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getMessageReadRange_args", param),
			"getMessageReadRange",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getChatRoomBGMs(
		param: StructInit<StructOf<"getChatRoomBGMs_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getChatRoomBGMs_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getChatRoomBGMs_args", param),
			"getChatRoomBGMs",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateChatRoomBGM(
		param: StructInit<StructOf<"updateChatRoomBGM_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"updateChatRoomBGM_result">["success"]>> {
		return await this.client.request.request(
			createStruct("updateChatRoomBGM_args", param),
			"updateChatRoomBGM",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async blockRecommendation(
		param: StructInit<StructOf<"blockRecommendation_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("blockRecommendation_args", param),
			"blockRecommendation",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async unblockRecommendation(
		param: StructInit<StructOf<"unblockRecommendation_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("unblockRecommendation_args", param),
			"unblockRecommendation",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getRecommendationIds(
		param: StructInit<StructOf<"getRecommendationIds_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getRecommendationIds_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getRecommendationIds_args", param),
			"getRecommendationIds",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getExtendedProfile(
		param: StructInit<StructOf<"getExtendedProfile_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getExtendedProfile_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getExtendedProfile_args", param),
			"getExtendedProfile",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateExtendedProfileAttribute(
		param: StructInit<StructOf<"updateExtendedProfileAttribute_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("updateExtendedProfileAttribute_args", param),
			"updateExtendedProfileAttribute",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async setNotificationsEnabled(
		param: StructInit<StructOf<"setNotificationsEnabled_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("setNotificationsEnabled_args", param),
			"setNotificationsEnabled",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async syncContacts(
		param: StructInit<StructOf<"syncContacts_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"syncContacts_result">["success"]>> {
		return await this.client.request.request(
			createStruct("syncContacts_args", param),
			"syncContacts",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async findContactsByPhone(
		param: StructInit<StructOf<"findContactsByPhone_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"findContactsByPhone_result">["success"]>> {
		return await this.client.request.request(
			createStruct("findContactsByPhone_args", param),
			"findContactsByPhone",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async findContactByUserid(
		param: StructInit<StructOf<"findContactByUserid_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"findContactByUserid_result">["success"]>> {
		return await this.client.request.request(
			createStruct("findContactByUserid_args", param),
			"findContactByUserid",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateContactSetting(
		param: StructInit<StructOf<"updateContactSetting_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("updateContactSetting_args", param),
			"updateContactSetting",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async findContactByUserTicket(
		param: StructInit<StructOf<"findContactByUserTicket_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"findContactByUserTicket_result">["success"]>> {
		return await this.client.request.request(
			createStruct("findContactByUserTicket_args", param),
			"findContactByUserTicket",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async verifyQrcode(
		param: StructInit<StructOf<"verifyQrcode_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"verifyQrcode_result">["success"]>> {
		return await this.client.request.request(
			createStruct("verifyQrcode_args", param),
			"verifyQrcode",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reportAbuseEx(
		param: StructInit<StructOf<"reportAbuseEx_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"reportAbuseEx_result">["success"]>> {
		return await this.client.request.request(
			createStruct("reportAbuseEx_args", param),
			"reportAbuseEx",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateProfileAttributes(
		param: StructInit<StructOf<"updateProfileAttributes_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("updateProfileAttributes_args", param),
			"updateProfileAttributes",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async updateNotificationToken(
		param: StructInit<StructOf<"updateNotificationToken_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("updateNotificationToken_args", param),
			"updateNotificationToken",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async tryFriendRequest(
		param: StructInit<StructOf<"tryFriendRequest_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("tryFriendRequest_args", param),
			"tryFriendRequest",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async generateUserTicket(
		param: StructInit<StructOf<"generateUserTicket_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"generateUserTicket_result">["success"]>> {
		return await this.client.request.request(
			createStruct("generateUserTicket_args", param),
			"generateUserTicket",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getRecentFriendRequests(
		param: StructInit<StructOf<"getRecentFriendRequests_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getRecentFriendRequests_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getRecentFriendRequests_args", param),
			"getRecentFriendRequests",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async resendPinCode(
		param: StructInit<StructOf<"resendPinCode_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("resendPinCode_args", param),
			"resendPinCode",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async notifyRegistrationComplete(
		param: StructInit<StructOf<"notifyRegistrationComplete_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("notifyRegistrationComplete_args", param),
			"notifyRegistrationComplete",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getInstantNews(
		param: StructInit<StructOf<"getInstantNews_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getInstantNews_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getInstantNews_args", param),
			"getInstantNews",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async changeVerificationMethod(
		param: StructInit<StructOf<"changeVerificationMethod_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"changeVerificationMethod_result">["success"]>> {
		return await this.client.request.request(
			createStruct("changeVerificationMethod_args", param),
			"changeVerificationMethod",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getChatEffectMetaList(
		param: StructInit<StructOf<"getChatEffectMetaList_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getChatEffectMetaList_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getChatEffectMetaList_args", param),
			"getChatEffectMetaList",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async notifyInstalled(
		param: StructInit<StructOf<"notifyInstalled_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("notifyInstalled_args", param),
			"notifyInstalled",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async reportDeviceState(
		param: StructInit<StructOf<"reportDeviceState_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("reportDeviceState_args", param),
			"reportDeviceState",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async sendChatRemoved(
		param: StructInit<StructOf<"sendChatRemoved_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("sendChatRemoved_args", param),
			"sendChatRemoved",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async startUpdateVerification(
		param: StructInit<StructOf<"startUpdateVerification_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"startUpdateVerification_result">["success"]>> {
		return await this.client.request.request(
			createStruct("startUpdateVerification_args", param),
			"startUpdateVerification",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async inviteIntoRoom(
		param: StructInit<StructOf<"inviteIntoRoom_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("inviteIntoRoom_args", param),
			"inviteIntoRoom",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async removeFriendRequest(
		param: StructInit<StructOf<"removeFriendRequest_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("removeFriendRequest_args", param),
			"removeFriendRequest",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async reportProfile(
		param: StructInit<StructOf<"reportProfile_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("reportProfile_args", param),
			"reportProfile",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async wakeUpLongPolling(
		param: StructInit<StructOf<"wakeUpLongPolling_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"wakeUpLongPolling_result">["success"]>> {
		return await this.client.request.request(
			createStruct("wakeUpLongPolling_args", param),
			"wakeUpLongPolling",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateAndGetNearby(
		param: StructInit<StructOf<"updateAndGetNearby_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"updateAndGetNearby_result">["success"]>> {
		return await this.client.request.request(
			createStruct("updateAndGetNearby_args", param),
			"updateAndGetNearby",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reportSettings(
		param: StructInit<StructOf<"reportSettings_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("reportSettings_args", param),
			"reportSettings",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async verifyPhoneNumber(
		param: StructInit<StructOf<"verifyPhoneNumber_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"verifyPhoneNumber_result">["success"]>> {
		return await this.client.request.request(
			createStruct("verifyPhoneNumber_args", param),
			"verifyPhoneNumber",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async isUseridAvailable(
		param: StructInit<StructOf<"isUseridAvailable_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"isUseridAvailable_result">["success"]>> {
		return await this.client.request.request(
			createStruct("isUseridAvailable_args", param),
			"isUseridAvailable",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async registerUserid(
		param: StructInit<StructOf<"registerUserid_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"registerUserid_result">["success"]>> {
		return await this.client.request.request(
			createStruct("registerUserid_args", param),
			"registerUserid",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async finishUpdateVerification(
		param: StructInit<StructOf<"finishUpdateVerification_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("finishUpdateVerification_args", param),
			"finishUpdateVerification",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async clearRingtone(
		param: StructInit<StructOf<"clearRingtone_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("clearRingtone_args", param),
			"clearRingtone",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async notifyUpdated(
		param: StructInit<StructOf<"notifyUpdated_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("notifyUpdated_args", param),
			"notifyUpdated",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async reportPushRecvReports(
		param: StructInit<StructOf<"reportPushRecvReports_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("reportPushRecvReports_args", param),
			"reportPushRecvReports",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getFriendRequests(
		param: StructInit<StructOf<"getFriendRequests_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getFriendRequests_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getFriendRequests_args", param),
			"getFriendRequests",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async addToFollowBlacklist(
		param: StructInit<StructOf<"addToFollowBlacklist_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("addToFollowBlacklist_args", param),
			"addToFollowBlacklist",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async removeFromFollowBlacklist(
		param: StructInit<StructOf<"removeFromFollowBlacklist_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("removeFromFollowBlacklist_args", param),
			"removeFromFollowBlacklist",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getFollowBlacklist(
		param: StructInit<StructOf<"getFollowBlacklist_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getFollowBlacklist_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getFollowBlacklist_args", param),
			"getFollowBlacklist",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async determineMediaMessageFlow(
		param: StructInit<StructOf<"determineMediaMessageFlow_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"determineMediaMessageFlow_result">["success"]>> {
		return await this.client.request.request(
			createStruct("determineMediaMessageFlow_args", param),
			"determineMediaMessageFlow",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async createSession(
		param: StructInit<StructOf<"createSession_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"createSession_result">["success"]>> {
		return await this.client.request.request(
			createStruct("createSession_args", param),
			"createSession",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async cancelReaction(
		param: StructInit<StructOf<"cancelReaction_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("cancelReaction_args", param),
			"cancelReaction",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getNotificationSettings(
		param: StructInit<StructOf<"getNotificationSettings_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getNotificationSettings_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getNotificationSettings_args", param),
			"getNotificationSettings",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getChats(options: {
		chatMids: string[];
		withInvitees?: boolean;
		withMembers?: boolean;
	}): Promise<NonNullable<StructOf<"getChats_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getChats_args", {
				request: {
					...options,
					withInvitees: options.withInvitees ?? true,
					withMembers: options.withMembers ?? true,
				},
				syncReason: "INTERNAL",
			}),
			"getChats",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getChat(options: {
		chatMid: string;
		withInvitees?: boolean;
		withMembers?: boolean;
	}): Promise<StructOf<"Chat"> | undefined> {
		const res = await this.getChats({
			chatMids: [options.chatMid],
			withInvitees: options.withInvitees,
			withMembers: options.withMembers,
		});
		return res.chats?.[0];
	}

	async getAllChatMids(
		param: StructInit<StructOf<"getAllChatMids_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getAllChatMids_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getAllChatMids_args", param),
			"getAllChatMids",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getPreviousMessagesV2WithRequest(
		param: StructInit<StructOf<"getPreviousMessagesV2WithRequest_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getPreviousMessagesV2WithRequest_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getPreviousMessagesV2WithRequest_args", param),
			"getPreviousMessagesV2WithRequest",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	/**
	 * Fetches the N most recent messages in a message box.
	 *
	 * Single-call convenience for "give me the last N messages", skipping the
	 * `getMessageBoxes` → `lastDeliveredMessageId` lookup that
	 * `getPreviousMessagesV2WithRequest` needs. Handy for periodic polling or
	 * initial-fetch tools.
	 */
	async getRecentMessagesV2(
		param: StructInit<StructOf<"getRecentMessagesV2_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getRecentMessagesV2_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getRecentMessagesV2_args", param),
			"getRecentMessagesV2",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	/**
	 * @description Gets the server time
	 */
	public async getServerTime(): Promise<number> {
		// success is i64 (bigint in ThriftStruct form); server time
		// in milliseconds fits a number, as the plain path returned.
		const serverTime = await this.client.request.request<bigint>(
			[],
			"getServerTime",
			this.protocolType,
			true,
			this.requestPath,
		);
		return Number(serverTime);
	}
	/**
	 * @description Get user information from mid.
	 */
	async getContact(options: { mid: string }): Promise<StructOf<"Contact">> {
		const { mid } = { ...options };
		return await this.client.request.request(
			[[11, 2, mid]],
			"getContact",
			this.protocolType,
			true,
			this.requestPath,
		);
	}
	/**
	 * @description Get users information from mids.
	 */
	public async getContacts(options: { mids: string[] }): Promise<StructOf<"Contact">[]> {
		const { mids } = { ...options };
		// getContacts_result success is list<Contact>: decoded as a
		// ThriftList of Contact structs.
		return await this.client.request.request(
			[[15, 2, [11, mids]]],
			"getContacts",
			this.protocolType,
			true,
			this.requestPath,
		);
	}
	public async getContactsV2(options: {
		mids: string[];
	}): Promise<StructOf<"GetContactsV2Response">> {
		const { mids } = { ...options };

		return await this.client.request.request(
			[[12, 1, [[15, 1, [11, mids]]]]],
			"getContactsV2",
			this.protocolType,
			"GetContactsV2Response",
			this.requestPath,
		);
	}

	async noop(): Promise<void> {
		return await this.client.request.request([], "noop", this.protocolType, true, this.requestPath);
	}
}

function compactMessageErrorCode(error: unknown): number | undefined {
	if (error instanceof CompactMessageProtocolError) {
		return error.code;
	}
	return undefined;
}
