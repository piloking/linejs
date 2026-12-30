// For Square (chat, etc)

import { LINEStruct, type ProtocolKey } from "../../thrift/mod.ts";
import type * as LINETypes from "@evex-dev/linejs-types";
import type { BaseClient } from "../../core/mod.ts";
import type { BaseService, ServiceRequestOptions } from "../types.ts";

export class SquareService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/SQ1";
	constructor(client: BaseClient) {
		this.client = client;
	}
	async inviteIntoSquareChat(
		param: Parameters<
			typeof LINEStruct.SquareService_inviteIntoSquareChat_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_inviteIntoSquareChat_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_inviteIntoSquareChat_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_inviteIntoSquareChat_args(param),
			"inviteIntoSquareChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async inviteToSquare(
		param: Parameters<typeof LINEStruct.SquareService_inviteToSquare_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_inviteToSquare_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_inviteToSquare_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_inviteToSquare_args(param),
			"inviteToSquare",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getJoinedSquares(
		options: {
			limit?: number;
			continuationToken?: string;
		} = {},
	): Promise<LINETypes.SquareService_getJoinedSquares_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getJoinedSquares_args({
				request: { ...options, limit: options.limit ?? 100 },
			}),
			"getJoinedSquares",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async markAsRead(
		param: Parameters<typeof LINEStruct.SquareService_markAsRead_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_markAsRead_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_markAsRead_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_markAsRead_args(param),
			"markAsRead",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reactToMessage(
		param: Parameters<typeof LINEStruct.SquareService_reactToMessage_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_reactToMessage_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_reactToMessage_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_reactToMessage_args(param),
			"reactToMessage",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async findSquareByInvitationTicket(
		param: Parameters<
			typeof LINEStruct.SquareService_findSquareByInvitationTicket_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_findSquareByInvitationTicket_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_findSquareByInvitationTicket_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_findSquareByInvitationTicket_args(param),
			"findSquareByInvitationTicket",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async fetchMyEvents(options: {
		syncToken?: string;
		continuationToken?: string;
		limit?: number;
		subscriptionId?: number;
	}): Promise<LINETypes.SquareService_fetchMyEvents_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_fetchMyEvents_args({
				request: {
					...options,
					limit: options.limit ?? 100,
				},
			}),
			"fetchMyEvents",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	/**
	 * Measured against the real server (2026-12-21):
	 * - No `direction` and no `syncToken`: the latest `limit` events in
	 *   ascending order, plus `syncToken` and `continuationToken`.
	 * - `direction: "BACKWARD"` without a `syncToken`: zero events,
	 *   `syncToken` only (not usable as the initial history fetch).
	 * - `direction: "BACKWARD"` with the oldest fetched event's
	 *   `syncToken`: the next older page, in descending order.
	 */
	async fetchSquareChatEvents(options: {
		squareChatMid: string;
		threadMid?: string;
		syncToken?: string;
		limit?: number;
		direction?: LINETypes.FetchDirection;
		inclusive?: LINETypes.BooleanState;
		continuationToken?: string;
		fetchType?: LINETypes.FetchType;
	}): Promise<LINETypes.SquareService_fetchSquareChatEvents_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_fetchSquareChatEvents_args({
				request: { ...options, limit: options.limit ?? 100 },
			}),
			"fetchSquareChatEvents",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async sendMessage(options: {
		squareChatMid: string;
		text?: string;
		contentType?: LINETypes.ContentType;
		contentMetadata?: Record<string, string>;
		relatedMessageId?: string;
		location?: LINETypes.Location;
	}): Promise<LINETypes.SquareService_sendMessage_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_sendMessage_args({
				request: {
					reqSeq: await this.client.getReqseq("sq"),
					squareChatMid: options.squareChatMid,
					squareMessage: {
						squareMessageRevision: 4,
						message: {
							to: options.squareChatMid,
							text: options.text,
							contentType: options.contentType ?? 0,
							contentMetadata: options.contentMetadata ?? {},
							location: options.location,
							...(options.relatedMessageId
								? {
										relatedMessageId: options.relatedMessageId,
										relatedMessageServiceCode: "SQUARE",
										messageRelationType: "REPLY",
									}
								: {}),
						},
					},
				},
			}),
			"sendMessage",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getSquare(options: {
		squareMid: string;
	}): Promise<LINETypes.SquareService_getSquare_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquare_args({
				request: { mid: options.squareMid },
			}),
			"getSquare",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getJoinableSquareChats(
		param: Parameters<
			typeof LINEStruct.SquareService_getJoinableSquareChats_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getJoinableSquareChats_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getJoinableSquareChats_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getJoinableSquareChats_args(param),
			"getJoinableSquareChats",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	defaultSquareCoverImageObsHash =
		"0h6tJfahRYaVt3H0eLAsAWDFheczgHd3wTCTx2eApNKSoefHNVGRdwfgxbdgUMLi8MSngnPFMeNmpbLi8MSngnPFMeNmpbLi8MSngnPQ";

	/**
	 * Create an OPEN square (categoryId 1, invitation ticket usable);
	 * those fields are fixed by this helper — use the raw
	 * createSquare RPC via request for other shapes.
	 */
	async createSquare(options: {
		squareName: string;
		displayName: string;
		profileImageObsHash?: string;
		description?: string;
		searchable?: boolean;
		squareJoinMethodType?: LINETypes.SquareJoinMethodType;
	}): Promise<LINETypes.SquareService_createSquare_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_createSquare_args({
				request: {
					reqSeq: await this.client.getReqseq("sq"),
					square: {
						name: options.squareName,
						profileImageObsHash: options.profileImageObsHash || this.defaultSquareCoverImageObsHash,
						desc: options.description,
						searchable: options.searchable,
						type: "OPEN",
						categoryId: 1,
						revision: 0,
						ableToUseInvitationTicket: true,
						joinMethod: options.squareJoinMethodType
							? { type: options.squareJoinMethodType }
							: undefined,
						adultOnly: "NONE",
						svcTags: [],
					},
					creator: {
						displayName: options.displayName,
						ableToReceiveMessage: true,
						revision: 0,
					},
				},
			}),
			"createSquare",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getSquareChatAnnouncements(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareChatAnnouncements_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareChatAnnouncements_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareChatAnnouncements_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareChatAnnouncements_args(param),
			"getSquareChatAnnouncements",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async leaveSquareChat(
		param: Parameters<typeof LINEStruct.SquareService_leaveSquareChat_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_leaveSquareChat_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_leaveSquareChat_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_leaveSquareChat_args(param),
			"leaveSquareChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareChatMember(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareChatMember_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareChatMember_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareChatMember_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareChatMember_args(param),
			"getSquareChatMember",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async searchSquares(
		param: Parameters<typeof LINEStruct.SquareService_searchSquares_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_searchSquares_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_searchSquares_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_searchSquares_args(param),
			"searchSquares",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateSquareFeatureSet(
		param: Parameters<
			typeof LINEStruct.SquareService_updateSquareFeatureSet_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_updateSquareFeatureSet_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateSquareFeatureSet_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateSquareFeatureSet_args(param),
			"updateSquareFeatureSet",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async joinSquare(options: {
		squareMid: string;
		displayName: string;
		/** Chat to enter (invitation tickets resolve to Square+Chat). */
		squareChatMid?: string;
		ableToReceiveMessage?: boolean;
		/** CODE join method: joinToken from checkJoinCode. */
		passCode?: string | undefined;
		/** APPROVAL join method: answer stored as member.joinMessage. */
		joinMessage?: string;
	}): Promise<LINETypes.SquareService_joinSquare_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_joinSquare_args({
				request: {
					squareMid: options.squareMid,
					squareChatMid: options.squareChatMid,
					joinValue: {
						approvalValue: { message: options.joinMessage },
						codeValue: { code: options.passCode },
					},
					member: {
						squareMid: options.squareMid,
						displayName: options.displayName,
						ableToReceiveMessage: options.ableToReceiveMessage,
						revision: 0,
					},
				},
			}),
			"joinSquare",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getPopularKeywords(
		param: Parameters<
			typeof LINEStruct.SquareService_getPopularKeywords_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getPopularKeywords_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getPopularKeywords_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getPopularKeywords_args(param),
			"getPopularKeywords",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reportSquareMessage(
		param: Parameters<
			typeof LINEStruct.SquareService_reportSquareMessage_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_reportSquareMessage_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_reportSquareMessage_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_reportSquareMessage_args(param),
			"reportSquareMessage",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateSquareMemberRelation(
		param: Parameters<
			typeof LINEStruct.SquareService_updateSquareMemberRelation_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_updateSquareMemberRelation_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateSquareMemberRelation_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateSquareMemberRelation_args(param),
			"updateSquareMemberRelation",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async leaveSquare(
		param: Parameters<typeof LINEStruct.SquareService_leaveSquare_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_leaveSquare_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_leaveSquare_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_leaveSquare_args(param),
			"leaveSquare",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareMemberRelations(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareMemberRelations_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareMemberRelations_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareMemberRelations_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareMemberRelations_args(param),
			"getSquareMemberRelations",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async removeSubscriptions(
		param: Parameters<
			typeof LINEStruct.SquareService_removeSubscriptions_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_removeSubscriptions_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_removeSubscriptions_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_removeSubscriptions_args(param),
			"removeSubscriptions",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareMembers(
		param: Parameters<typeof LINEStruct.SquareService_getSquareMembers_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_getSquareMembers_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareMembers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareMembers_args(param),
			"getSquareMembers",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateSquareChat(
		param: Parameters<typeof LINEStruct.SquareService_updateSquareChat_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_updateSquareChat_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateSquareChat_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateSquareChat_args(param),
			"updateSquareChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async destroyMessage(options: {
		messageId: string;
		squareChatMid: string;
		threadMid?: string;
	}): Promise<LINETypes.SquareService_destroyMessage_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_destroyMessage_args({
				request: {
					messageId: options.messageId,
					squareChatMid: options.squareChatMid,
					threadMid: options.threadMid,
				},
			}),
			"destroyMessage",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async reportSquareChat(
		param: Parameters<typeof LINEStruct.SquareService_reportSquareChat_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_reportSquareChat_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_reportSquareChat_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_reportSquareChat_args(param),
			"reportSquareChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async unsendMessage(options: {
		messageId: string;
		squareChatMid: string;
		threadMid?: string;
	}): Promise<LINETypes.SquareService_unsendMessage_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_unsendMessage_args({
				request: {
					messageId: options.messageId,
					squareChatMid: options.squareChatMid,
					threadMid: options.threadMid,
				},
			}),
			"unsendMessage",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async deleteSquareChatAnnouncement(
		param: Parameters<
			typeof LINEStruct.SquareService_deleteSquareChatAnnouncement_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_deleteSquareChatAnnouncement_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_deleteSquareChatAnnouncement_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_deleteSquareChatAnnouncement_args(param),
			"deleteSquareChatAnnouncement",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async createSquareChat(
		param: Parameters<typeof LINEStruct.SquareService_createSquareChat_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_createSquareChat_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_createSquareChat_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_createSquareChat_args(param),
			"createSquareChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async deleteSquareChat(
		param: Parameters<typeof LINEStruct.SquareService_deleteSquareChat_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_deleteSquareChat_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_deleteSquareChat_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_deleteSquareChat_args(param),
			"deleteSquareChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareChatMembers(options: {
		continuationToken?: string;
		squareChatMid: string;
		limit?: number;
	}): Promise<LINETypes.SquareService_getSquareChatMembers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareChatMembers_args({
				request: {
					continuationToken: options.continuationToken,
					squareChatMid: options.squareChatMid,
					limit: options.limit ?? 100,
				},
			}),
			"getSquareChatMembers",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getSquareFeatureSet(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareFeatureSet_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareFeatureSet_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareFeatureSet_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareFeatureSet_args(param),
			"getSquareFeatureSet",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateSquareAuthority(
		param: Parameters<
			typeof LINEStruct.SquareService_updateSquareAuthority_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_updateSquareAuthority_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateSquareAuthority_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateSquareAuthority_args(param),
			"updateSquareAuthority",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async rejectSquareMembers(
		param: Parameters<
			typeof LINEStruct.SquareService_rejectSquareMembers_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_rejectSquareMembers_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_rejectSquareMembers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_rejectSquareMembers_args(param),
			"rejectSquareMembers",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async deleteSquare(
		param: Parameters<typeof LINEStruct.SquareService_deleteSquare_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_deleteSquare_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_deleteSquare_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_deleteSquare_args(param),
			"deleteSquare",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reportSquare(
		param: Parameters<typeof LINEStruct.SquareService_reportSquare_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_reportSquare_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_reportSquare_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_reportSquare_args(param),
			"reportSquare",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getInvitationTicketUrl(
		param: Parameters<
			typeof LINEStruct.SquareService_getInvitationTicketUrl_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getInvitationTicketUrl_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getInvitationTicketUrl_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getInvitationTicketUrl_args(param),
			"getInvitationTicketUrl",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateSquareChatMember(
		param: Parameters<
			typeof LINEStruct.SquareService_updateSquareChatMember_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_updateSquareChatMember_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateSquareChatMember_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateSquareChatMember_args(param),
			"updateSquareChatMember",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateSquareMember(
		param: Parameters<
			typeof LINEStruct.SquareService_updateSquareMember_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_updateSquareMember_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateSquareMember_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateSquareMember_args(param),
			"updateSquareMember",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateSquare(
		param: Parameters<typeof LINEStruct.SquareService_updateSquare_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_updateSquare_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateSquare_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateSquare_args(param),
			"updateSquare",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareAuthorities(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareAuthorities_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareAuthorities_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareAuthorities_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareAuthorities_args(param),
			"getSquareAuthorities",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateSquareMembers(
		param: Parameters<
			typeof LINEStruct.SquareService_updateSquareMembers_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_updateSquareMembers_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateSquareMembers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateSquareMembers_args(param),
			"updateSquareMembers",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareChatStatus(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareChatStatus_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareChatStatus_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareChatStatus_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareChatStatus_args(param),
			"getSquareChatStatus",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async approveSquareMembers(
		param: Parameters<
			typeof LINEStruct.SquareService_approveSquareMembers_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_approveSquareMembers_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_approveSquareMembers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_approveSquareMembers_args(param),
			"approveSquareMembers",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareStatus(
		param: Parameters<typeof LINEStruct.SquareService_getSquareStatus_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_getSquareStatus_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareStatus_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareStatus_args(param),
			"getSquareStatus",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async searchSquareMembers(
		param: Parameters<
			typeof LINEStruct.SquareService_searchSquareMembers_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_searchSquareMembers_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_searchSquareMembers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_searchSquareMembers_args(param),
			"searchSquareMembers",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async checkJoinCode(
		param: Parameters<typeof LINEStruct.SquareService_checkJoinCode_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_checkJoinCode_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_checkJoinCode_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_checkJoinCode_args(param),
			"checkJoinCode",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async createSquareChatAnnouncement(options: {
		squareChatMid: string;
		senderMid: string;
		messageId: string;
		text: string;
		createdAt: bigint | number;
	}): Promise<LINETypes.SquareService_createSquareChatAnnouncement_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_createSquareChatAnnouncement_args({
				createSquareChatAnnouncementRequest: {
					reqSeq: 0,
					squareChatMid: options.squareChatMid,
					squareChatAnnouncement: {
						announcementSeq: 0,
						contents: {
							textMessageAnnouncementContents: {
								senderSquareMemberMid: options.senderMid,
								messageId: options.messageId,
								text: options.text,
							},
						},
						createdAt: options.createdAt,
						type: 0,
					},
				},
			}),
			"createSquareChatAnnouncement",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getSquareAuthority(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareAuthority_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareAuthority_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareAuthority_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareAuthority_args(param),
			"getSquareAuthority",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareChat(options: {
		squareChatMid: string;
	}): Promise<LINETypes.SquareService_getSquareChat_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareChat_args({
				request: { squareChatMid: options.squareChatMid },
			}),
			"getSquareChat",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async refreshSubscriptions(
		param: Parameters<
			typeof LINEStruct.SquareService_refreshSubscriptions_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_refreshSubscriptions_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_refreshSubscriptions_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_refreshSubscriptions_args(param),
			"refreshSubscriptions",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getJoinedSquareChats(
		param: Parameters<
			typeof LINEStruct.SquareService_getJoinedSquareChats_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getJoinedSquareChats_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getJoinedSquareChats_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getJoinedSquareChats_args(param),
			"getJoinedSquareChats",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async joinSquareChat(
		param: Parameters<typeof LINEStruct.SquareService_joinSquareChat_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_joinSquareChat_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_joinSquareChat_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_joinSquareChat_args(param),
			"joinSquareChat",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async findSquareByEmid(
		param: Parameters<typeof LINEStruct.SquareService_findSquareByEmid_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_findSquareByEmid_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_findSquareByEmid_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_findSquareByEmid_args(param),
			"findSquareByEmid",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareMemberRelation(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareMemberRelation_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareMemberRelation_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareMemberRelation_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareMemberRelation_args(param),
			"getSquareMemberRelation",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareMember(options: {
		squareMemberMid: string;
	}): Promise<LINETypes.SquareService_getSquareMember_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareMember_args({
				request: options,
			}),
			"getSquareMember",
			this.protocolType,
			true,
			this.requestPath,
		);
	}
	async deleteOtherFromSquare(
		squareMemberMid: string,
	): Promise<LINETypes.SquareService_updateSquareMember_result["success"]> {
		if (typeof squareMemberMid !== "string" || !squareMemberMid.startsWith("p")) {
			throw new Error("Invalid value: squareMemberMid");
		}
		const response = await this.getSquareMember({ squareMemberMid });
		const squareMember = response.squareMember;
		return await this.updateSquareMember({
			request: {
				updatedAttrs: ["MEMBERSHIP_STATE"],
				updatedPreferenceAttrs: [],
				squareMember: {
					...squareMember,
					membershipState: "KICK_OUT",
				},
			},
		});
	}
	/**
	 * Searches Square members in one membership state (e.g. `BANNED` for
	 * the rejoin-ban list, `JOIN_REQUESTED` for pending join requests).
	 * Mirrors the official app: `limit` defaults to 200 and the next page
	 * is fetched by passing the response `continuationToken` back in.
	 */
	async searchSquareMembersByState(
		squareMid: string,
		membershipState: LINETypes.SquareMembershipState,
		options: {
			memberRoles?: LINETypes.SquareMemberRole[];
			continuationToken?: string;
			limit?: number;
		} = {},
	): Promise<LINETypes.SquareService_searchSquareMembers_result["success"]> {
		return await this.searchSquareMembers({
			request: {
				squareMid,
				searchOption: {
					membershipState,
					memberRoles: options.memberRoles,
				},
				continuationToken: options.continuationToken,
				limit: options.limit ?? 200,
			},
		});
	}

	/**
	 * Lists the Square's co-admins (`JOINED` + `memberRoles: [CO_ADMIN]`,
	 * limit 200), as the official member-management screen does.
	 */
	async searchSquareCoAdmins(
		squareMid: string,
		options: {
			continuationToken?: string;
			limit?: number;
		} = {},
	): Promise<LINETypes.SquareService_searchSquareMembers_result["success"]> {
		return await this.searchSquareMembersByState(squareMid, "JOINED", {
			memberRoles: ["CO_ADMIN"],
			continuationToken: options.continuationToken,
			limit: options.limit,
		});
	}

	async #resolveSquareMember(
		member: string | LINETypes.SquareMember,
	): Promise<LINETypes.SquareMember> {
		if (typeof member !== "string") return member;
		if (!member.startsWith("p")) {
			throw new Error("Invalid value: squareMemberMid");
		}
		const response = await this.getSquareMember({ squareMemberMid: member });
		return response.squareMember;
	}

	async #setSquareMembershipState(
		member: string | LINETypes.SquareMember,
		membershipState: LINETypes.SquareMembershipState,
	): Promise<LINETypes.SquareService_updateSquareMember_result["success"]> {
		const squareMember = await this.#resolveSquareMember(member);
		return await this.updateSquareMember({
			request: {
				updatedAttrs: ["MEMBERSHIP_STATE"],
				updatedPreferenceAttrs: [],
				squareMember: {
					...squareMember,
					membershipState,
				},
			},
		});
	}

	/**
	 * Bans a member from rejoining the Square (`membershipState: BANNED`).
	 * This is what the official app's forced-removal action sends; there
	 * is no dedicated ban RPC. Accepts a `squareMemberMid` or an already
	 * fetched `SquareMember` (its current `revision` is sent back).
	 */
	async banSquareMember(
		member: string | LINETypes.SquareMember,
	): Promise<LINETypes.SquareService_updateSquareMember_result["success"]> {
		return await this.#setSquareMembershipState(member, "BANNED");
	}

	/**
	 * Lifts a rejoin ban by moving the member back to `KICK_OUT`
	 * (forced-removed but allowed to rejoin), matching the official
	 * banned-list unban action.
	 */
	async unbanSquareMember(
		member: string | LINETypes.SquareMember,
	): Promise<LINETypes.SquareService_updateSquareMember_result["success"]> {
		return await this.#setSquareMembershipState(member, "KICK_OUT");
	}

	/**
	 * Force-removes a member while still allowing rejoin
	 * (`membershipState: KICK_OUT`, same transition as
	 * {@link deleteOtherFromSquare}).
	 *
	 * Unverified against the real server: the official app only sends
	 * `BANNED` for forced removal and has no rejoinable-kick UI, so
	 * whether the server accepts `KICK_OUT` for a joined member is
	 * unconfirmed.
	 */
	async kickSquareMember(
		member: string | LINETypes.SquareMember,
	): Promise<LINETypes.SquareService_updateSquareMember_result["success"]> {
		return await this.#setSquareMembershipState(member, "KICK_OUT");
	}

	/**
	 * Changes one member's role via the singular `updateSquareMember`
	 * (full member copy with `role` replaced, `updatedAttrs: [ROLE]`).
	 * The official app uses this form for co-admin removal and for
	 * member-popup role changes in both directions.
	 */
	async setSquareMemberRole(
		member: string | LINETypes.SquareMember,
		role: LINETypes.SquareMemberRole,
	): Promise<LINETypes.SquareService_updateSquareMember_result["success"]> {
		const squareMember = await this.#resolveSquareMember(member);
		return await this.updateSquareMember({
			request: {
				updatedAttrs: ["ROLE"],
				updatedPreferenceAttrs: [],
				squareMember: {
					...squareMember,
					role,
				},
			},
		});
	}

	/**
	 * Changes several members' roles via the plural
	 * `updateSquareMembers`, sending the minimal member objects the
	 * official co-admin picker sends (empty display name / profile
	 * image hash / join message, `membershipState: JOINED`, current
	 * `revision`; fields outside `updatedAttrs: [ROLE]` are ignored).
	 */
	async updateSquareMembersRole(
		members: {
			squareMemberMid: string;
			squareMid: string;
			revision: LINETypes.SquareMember["revision"];
			role: LINETypes.SquareMemberRole;
		}[],
	): Promise<LINETypes.SquareService_updateSquareMembers_result["success"]> {
		return await this.updateSquareMembers({
			request: {
				updatedAttrs: ["ROLE"],
				members: members.map((member) => ({
					squareMemberMid: member.squareMemberMid,
					squareMid: member.squareMid,
					displayName: "",
					profileImageObsHash: "",
					membershipState: "JOINED" as const,
					role: member.role,
					revision: member.revision,
					joinMessage: "",
				})),
			},
		});
	}

	/**
	 * Updates my own profile within one Square (Square-scoped, so it
	 * applies to every chat in that Square).
	 *
	 * - `displayName`: `updateSquareMember` with
	 *   `updatedAttrs: [DISPLAY_NAME]` and a copy of my current member.
	 * - `profileImage`: OBS upload only (`g2/member/<squareMemberMid>`),
	 *   matching the official app — no `PROFILE_IMAGE` RPC is sent; the
	 *   OBS edge updates the member's image by `squareMemberMid`.
	 */
	async updateMySquareProfile(
		squareMemberMid: string,
		update: {
			displayName?: string;
			profileImage?: Blob;
		},
	): Promise<{
		squareMember?: LINETypes.SquareMember;
		profileImageObsHash?: string;
	}> {
		if (typeof squareMemberMid !== "string" || !squareMemberMid.startsWith("p")) {
			throw new Error("Invalid value: squareMemberMid");
		}
		const result: {
			squareMember?: LINETypes.SquareMember;
			profileImageObsHash?: string;
		} = {};
		if (update.displayName !== undefined) {
			const current = await this.#resolveSquareMember(squareMemberMid);
			const response = await this.updateSquareMember({
				request: {
					updatedAttrs: ["DISPLAY_NAME"],
					updatedPreferenceAttrs: [],
					squareMember: {
						...current,
						displayName: update.displayName,
					},
				},
			});
			result.squareMember = response.squareMember;
		}
		if (update.profileImage !== undefined) {
			const uploaded = await this.client.obs.uploadObjectForService({
				data: update.profileImage,
				oType: "image",
				obsPath: `g2/member/${squareMemberMid}`,
			});
			result.profileImageObsHash = uploaded.objHash;
		}
		return result;
	}

	async destroyMessages(
		param: Parameters<typeof LINEStruct.SquareService_destroyMessages_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_destroyMessages_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_destroyMessages_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_destroyMessages_args(param),
			"destroyMessages",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getCategories(
		param: Parameters<typeof LINEStruct.SquareService_getCategories_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_getCategories_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getCategories_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getCategories_args(param),
			"getCategories",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reportSquareMember(
		param: Parameters<
			typeof LINEStruct.SquareService_reportSquareMember_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_reportSquareMember_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_reportSquareMember_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_reportSquareMember_args(param),
			"reportSquareMember",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getNoteStatus(
		param: Parameters<typeof LINEStruct.SquareService_getNoteStatus_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_getNoteStatus_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getNoteStatus_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getNoteStatus_args(param),
			"getNoteStatus",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async searchSquareChatMembers(options: {
		searchOption?: LINETypes.SquareChatMemberSearchOption;
		continuationToken?: string;
		squareChatMid: string;
		limit?: number;
	}): Promise<LINETypes.SquareService_searchSquareChatMembers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_searchSquareChatMembers_args({
				request: {
					searchOption: options.searchOption,
					continuationToken: options.continuationToken,
					squareChatMid: options.squareChatMid,
					limit: options.limit ?? 100,
				},
			}),
			"searchSquareChatMembers",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getSquareChatFeatureSet(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareChatFeatureSet_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareChatFeatureSet_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareChatFeatureSet_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareChatFeatureSet_args(param),
			"getSquareChatFeatureSet",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareEmid(
		param: Parameters<typeof LINEStruct.SquareService_getSquareEmid_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_getSquareEmid_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareEmid_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareEmid_args(param),
			"getSquareEmid",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareMembersBySquare(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareMembersBySquare_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareMembersBySquare_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareMembersBySquare_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareMembersBySquare_args(param),
			"getSquareMembersBySquare",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async manualRepair(
		param: Parameters<typeof LINEStruct.SquareService_manualRepair_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_manualRepair_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_manualRepair_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_manualRepair_args(param),
			"manualRepair",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async syncSquareMembers(
		param: Parameters<typeof LINEStruct.SquareService_syncSquareMembers_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_syncSquareMembers_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_syncSquareMembers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_syncSquareMembers_args(param),
			"syncSquareMembers",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async hideSquareMemberContents(
		param: Parameters<
			typeof LINEStruct.SquareService_hideSquareMemberContents_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_hideSquareMemberContents_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_hideSquareMemberContents_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_hideSquareMemberContents_args(param),
			"hideSquareMemberContents",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async markChatsAsRead(
		param: Parameters<typeof LINEStruct.SquareService_markChatsAsRead_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_markChatsAsRead_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_markChatsAsRead_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_markChatsAsRead_args(param),
			"markChatsAsRead",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reportMessageSummary(
		param: Parameters<
			typeof LINEStruct.SquareService_reportMessageSummary_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_reportMessageSummary_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_reportMessageSummary_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_reportMessageSummary_args(param),
			"reportMessageSummary",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getGoogleAdOptions(
		param: Parameters<
			typeof LINEStruct.SquareService_getGoogleAdOptions_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getGoogleAdOptions_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getGoogleAdOptions_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getGoogleAdOptions_args(param),
			"getGoogleAdOptions",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async unhideSquareMemberContents(
		param: Parameters<
			typeof LINEStruct.SquareService_unhideSquareMemberContents_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_unhideSquareMemberContents_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_unhideSquareMemberContents_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_unhideSquareMemberContents_args(param),
			"unhideSquareMemberContents",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareChatEmid(
		param: Parameters<typeof LINEStruct.SquareService_getSquareChatEmid_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_getSquareChatEmid_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareChatEmid_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareChatEmid_args(param),
			"getSquareChatEmid",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareThread(
		param: Parameters<typeof LINEStruct.SquareService_getSquareThread_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_getSquareThread_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareThread_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareThread_args(param),
			"getSquareThread",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareThreadMid(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareThreadMid_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareThreadMid_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareThreadMid_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareThreadMid_args(param),
			"getSquareThreadMid",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getUserSettings(
		param: Parameters<typeof LINEStruct.SquareService_getUserSettings_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_getUserSettings_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getUserSettings_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getUserSettings_args(param),
			"getUserSettings",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async markThreadsAsRead(
		param: Parameters<typeof LINEStruct.SquareService_markThreadsAsRead_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_markThreadsAsRead_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_markThreadsAsRead_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_markThreadsAsRead_args(param),
			"markThreadsAsRead",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async sendSquareThreadMessage(
		param: Parameters<
			typeof LINEStruct.SquareService_sendSquareThreadMessage_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_sendSquareThreadMessage_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_sendSquareThreadMessage_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_sendSquareThreadMessage_args(param),
			"sendSquareThreadMessage",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async findSquareByInvitationTicketV2(
		param: Parameters<
			typeof LINEStruct.SquareService_findSquareByInvitationTicketV2_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_findSquareByInvitationTicketV2_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_findSquareByInvitationTicketV2_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_findSquareByInvitationTicketV2_args(param),
			"findSquareByInvitationTicketV2",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async leaveSquareThread(
		param: Parameters<typeof LINEStruct.SquareService_leaveSquareThread_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_leaveSquareThread_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_leaveSquareThread_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_leaveSquareThread_args(param),
			"leaveSquareThread",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async joinSquareThread(
		param: Parameters<typeof LINEStruct.SquareService_joinSquareThread_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_joinSquareThread_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_joinSquareThread_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_joinSquareThread_args(param),
			"joinSquareThread",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateUserSettings(
		param: Parameters<
			typeof LINEStruct.SquareService_updateUserSettings_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_updateUserSettings_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateUserSettings_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateUserSettings_args(param),
			"updateUserSettings",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}
}
