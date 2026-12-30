// For SquareLiveTalk (live, etc)

import { LINEStruct, type ProtocolKey } from "../../thrift/mod.ts";
import type * as LINETypes from "@evex-dev/linejs-types";
import type { BaseClient } from "../../core/mod.ts";
import type { BaseService, ServiceRequestOptions } from "../types.ts";
export class SquareLiveTalkService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/SQLV1";
	constructor(client: BaseClient) {
		this.client = client;
	}
	async acceptSpeakers(
		param: Parameters<typeof LINEStruct.SquareService_acceptSpeakers_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_acceptSpeakers_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_acceptSpeakers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_acceptSpeakers_args(param),
			"acceptSpeakers",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acceptToChangeRole(
		param: Parameters<
			typeof LINEStruct.SquareService_acceptToChangeRole_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_acceptToChangeRole_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_acceptToChangeRole_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_acceptToChangeRole_args(param),
			"acceptToChangeRole",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acceptToListen(
		param: Parameters<typeof LINEStruct.SquareService_acceptToListen_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_acceptToListen_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_acceptToListen_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_acceptToListen_args(param),
			"acceptToListen",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acceptToSpeak(
		param: Parameters<typeof LINEStruct.SquareService_acceptToSpeak_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_acceptToSpeak_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_acceptToSpeak_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_acceptToSpeak_args(param),
			"acceptToSpeak",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async cancelToSpeak(
		param: Parameters<typeof LINEStruct.SquareService_cancelToSpeak_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_cancelToSpeak_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_cancelToSpeak_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_cancelToSpeak_args(param),
			"cancelToSpeak",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async fetchLiveTalkEvents(
		param: Parameters<
			typeof LINEStruct.SquareService_fetchLiveTalkEvents_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_fetchLiveTalkEvents_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_fetchLiveTalkEvents_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_fetchLiveTalkEvents_args(param),
			"fetchLiveTalkEvents",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async findLiveTalkByInvitationTicket(
		param: Parameters<
			typeof LINEStruct.SquareService_findLiveTalkByInvitationTicket_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_findLiveTalkByInvitationTicket_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_findLiveTalkByInvitationTicket_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_findLiveTalkByInvitationTicket_args(param),
			"findLiveTalkByInvitationTicket",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async forceEndLiveTalk(
		param: Parameters<typeof LINEStruct.SquareService_forceEndLiveTalk_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_forceEndLiveTalk_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_forceEndLiveTalk_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_forceEndLiveTalk_args(param),
			"forceEndLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getLiveTalkInfoForNonMember(
		param: Parameters<
			typeof LINEStruct.SquareService_getLiveTalkInfoForNonMember_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getLiveTalkInfoForNonMember_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getLiveTalkInfoForNonMember_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getLiveTalkInfoForNonMember_args(param),
			"getLiveTalkInfoForNonMember",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getLiveTalkInvitationUrl(
		param: Parameters<
			typeof LINEStruct.SquareService_getLiveTalkInvitationUrl_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getLiveTalkInvitationUrl_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getLiveTalkInvitationUrl_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getLiveTalkInvitationUrl_args(param),
			"getLiveTalkInvitationUrl",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getLiveTalkSpeakersForNonMember(
		param: Parameters<
			typeof LINEStruct.SquareService_getLiveTalkSpeakersForNonMember_args
		>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_getLiveTalkSpeakersForNonMember_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getLiveTalkSpeakersForNonMember_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getLiveTalkSpeakersForNonMember_args(param),
			"getLiveTalkSpeakersForNonMember",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getSquareInfoByChatMid(
		param: Parameters<
			typeof LINEStruct.SquareService_getSquareInfoByChatMid_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_getSquareInfoByChatMid_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_getSquareInfoByChatMid_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_getSquareInfoByChatMid_args(param),
			"getSquareInfoByChatMid",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async inviteToChangeRole(
		param: Parameters<
			typeof LINEStruct.SquareService_inviteToChangeRole_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_inviteToChangeRole_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_inviteToChangeRole_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_inviteToChangeRole_args(param),
			"inviteToChangeRole",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async inviteToListen(
		param: Parameters<typeof LINEStruct.SquareService_inviteToListen_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_inviteToListen_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_inviteToListen_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_inviteToListen_args(param),
			"inviteToListen",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async inviteToLiveTalk(
		param: Parameters<typeof LINEStruct.SquareService_inviteToLiveTalk_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_inviteToLiveTalk_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_inviteToLiveTalk_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_inviteToLiveTalk_args(param),
			"inviteToLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async inviteToSpeak(
		param: Parameters<typeof LINEStruct.SquareService_inviteToSpeak_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_inviteToSpeak_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_inviteToSpeak_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_inviteToSpeak_args(param),
			"inviteToSpeak",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async joinLiveTalk(
		param: Parameters<typeof LINEStruct.SquareService_joinLiveTalk_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_joinLiveTalk_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_joinLiveTalk_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_joinLiveTalk_args(param),
			"joinLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async kickOutLiveTalkParticipants(
		param: Parameters<
			typeof LINEStruct.SquareService_kickOutLiveTalkParticipants_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_kickOutLiveTalkParticipants_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_kickOutLiveTalkParticipants_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_kickOutLiveTalkParticipants_args(param),
			"kickOutLiveTalkParticipants",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async rejectSpeakers(
		param: Parameters<typeof LINEStruct.SquareService_rejectSpeakers_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_rejectSpeakers_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_rejectSpeakers_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_rejectSpeakers_args(param),
			"rejectSpeakers",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async rejectToSpeak(
		param: Parameters<typeof LINEStruct.SquareService_rejectToSpeak_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_rejectToSpeak_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_rejectToSpeak_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_rejectToSpeak_args(param),
			"rejectToSpeak",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reportLiveTalk(
		param: Parameters<typeof LINEStruct.SquareService_reportLiveTalk_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_reportLiveTalk_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_reportLiveTalk_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_reportLiveTalk_args(param),
			"reportLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async reportLiveTalkSpeaker(
		param: Parameters<
			typeof LINEStruct.SquareService_reportLiveTalkSpeaker_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_reportLiveTalkSpeaker_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_reportLiveTalkSpeaker_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_reportLiveTalkSpeaker_args(param),
			"reportLiveTalkSpeaker",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async requestToListen(
		param: Parameters<typeof LINEStruct.SquareService_requestToListen_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_requestToListen_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_requestToListen_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_requestToListen_args(param),
			"requestToListen",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async requestToSpeak(
		param: Parameters<typeof LINEStruct.SquareService_requestToSpeak_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_requestToSpeak_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_requestToSpeak_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_requestToSpeak_args(param),
			"requestToSpeak",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateLiveTalkAttrs(
		param: Parameters<
			typeof LINEStruct.SquareService_updateLiveTalkAttrs_args
		>[0] = {} as Parameters<typeof LINEStruct.SquareService_updateLiveTalkAttrs_args>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_updateLiveTalkAttrs_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_updateLiveTalkAttrs_args(param),
			"updateLiveTalkAttrs",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acquireLiveTalk(
		param: Parameters<typeof LINEStruct.SquareService_acquireLiveTalk_args>[0] = {} as Parameters<
			typeof LINEStruct.SquareService_acquireLiveTalk_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.SquareService_acquireLiveTalk_result["success"]> {
		return await this.client.request.request(
			LINEStruct.SquareService_acquireLiveTalk_args(param),
			"acquireLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}
}
