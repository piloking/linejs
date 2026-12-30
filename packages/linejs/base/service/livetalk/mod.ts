// For SquareLiveTalk (live, etc)

import {
	createStruct,
	type StructInit,
	type StructOf,
	type ProtocolKey,
} from "../../thrift/mod.ts";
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
		param: StructInit<StructOf<"SquareService_acceptSpeakers_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_acceptSpeakers_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acceptSpeakers_args", param),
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
		param: StructInit<StructOf<"SquareService_acceptToChangeRole_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_acceptToChangeRole_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acceptToChangeRole_args", param),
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
		param: StructInit<StructOf<"SquareService_acceptToListen_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_acceptToListen_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acceptToListen_args", param),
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
		param: StructInit<StructOf<"SquareService_acceptToSpeak_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_acceptToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acceptToSpeak_args", param),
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
		param: StructInit<StructOf<"SquareService_cancelToSpeak_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_cancelToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_cancelToSpeak_args", param),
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
		param: StructInit<StructOf<"SquareService_fetchLiveTalkEvents_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_fetchLiveTalkEvents_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_fetchLiveTalkEvents_args", param),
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
		param: StructInit<StructOf<"SquareService_findLiveTalkByInvitationTicket_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<
		NonNullable<StructOf<"SquareService_findLiveTalkByInvitationTicket_result">["success"]>
	> {
		return await this.client.request.request(
			createStruct("SquareService_findLiveTalkByInvitationTicket_args", param),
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
		param: StructInit<StructOf<"SquareService_forceEndLiveTalk_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_forceEndLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_forceEndLiveTalk_args", param),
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
		param: StructInit<StructOf<"SquareService_getLiveTalkInfoForNonMember_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_getLiveTalkInfoForNonMember_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_getLiveTalkInfoForNonMember_args", param),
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
		param: StructInit<StructOf<"SquareService_getLiveTalkInvitationUrl_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_getLiveTalkInvitationUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_getLiveTalkInvitationUrl_args", param),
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
		param: StructInit<StructOf<"SquareService_getLiveTalkSpeakersForNonMember_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<
		NonNullable<StructOf<"SquareService_getLiveTalkSpeakersForNonMember_result">["success"]>
	> {
		return await this.client.request.request(
			createStruct("SquareService_getLiveTalkSpeakersForNonMember_args", param),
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
		param: StructInit<StructOf<"SquareService_getSquareInfoByChatMid_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_getSquareInfoByChatMid_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_getSquareInfoByChatMid_args", param),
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
		param: StructInit<StructOf<"SquareService_inviteToChangeRole_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_inviteToChangeRole_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_inviteToChangeRole_args", param),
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
		param: StructInit<StructOf<"SquareService_inviteToListen_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_inviteToListen_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_inviteToListen_args", param),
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
		param: StructInit<StructOf<"SquareService_inviteToLiveTalk_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_inviteToLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_inviteToLiveTalk_args", param),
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
		param: StructInit<StructOf<"SquareService_inviteToSpeak_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_inviteToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_inviteToSpeak_args", param),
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
		param: StructInit<StructOf<"SquareService_joinLiveTalk_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_joinLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_joinLiveTalk_args", param),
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
		param: StructInit<StructOf<"SquareService_kickOutLiveTalkParticipants_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_kickOutLiveTalkParticipants_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_kickOutLiveTalkParticipants_args", param),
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
		param: StructInit<StructOf<"SquareService_rejectSpeakers_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_rejectSpeakers_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_rejectSpeakers_args", param),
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
		param: StructInit<StructOf<"SquareService_rejectToSpeak_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_rejectToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_rejectToSpeak_args", param),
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
		param: StructInit<StructOf<"SquareService_reportLiveTalk_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_reportLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_reportLiveTalk_args", param),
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
		param: StructInit<StructOf<"SquareService_reportLiveTalkSpeaker_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_reportLiveTalkSpeaker_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_reportLiveTalkSpeaker_args", param),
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
		param: StructInit<StructOf<"SquareService_requestToListen_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_requestToListen_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_requestToListen_args", param),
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
		param: StructInit<StructOf<"SquareService_requestToSpeak_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_requestToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_requestToSpeak_args", param),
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
		param: StructInit<StructOf<"SquareService_updateLiveTalkAttrs_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_updateLiveTalkAttrs_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_updateLiveTalkAttrs_args", param),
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
		param: StructInit<StructOf<"SquareService_acquireLiveTalk_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"SquareService_acquireLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acquireLiveTalk_args", param),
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
