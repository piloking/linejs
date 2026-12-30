// For SquareLiveTalk (live, etc)

import {
	createStruct,
	type StructInit,
	type StructOf,
	type ProtocolKey,
} from "../../thrift/mod.ts";
import type { BaseClient } from "../../core/mod.ts";
import type { BaseService } from "../types.ts";
export class SquareLiveTalkService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/SQLV1";
	errorName = "SquareLiveTalkServiceError";
	constructor(client: BaseClient) {
		this.client = client;
	}
	async acceptSpeakers(
		param: StructInit<StructOf<"SquareService_acceptSpeakers_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_acceptSpeakers_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acceptSpeakers_args", param),
			"acceptSpeakers",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async acceptToChangeRole(
		param: StructInit<StructOf<"SquareService_acceptToChangeRole_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_acceptToChangeRole_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acceptToChangeRole_args", param),
			"acceptToChangeRole",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async acceptToListen(
		param: StructInit<StructOf<"SquareService_acceptToListen_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_acceptToListen_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acceptToListen_args", param),
			"acceptToListen",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async acceptToSpeak(
		param: StructInit<StructOf<"SquareService_acceptToSpeak_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_acceptToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acceptToSpeak_args", param),
			"acceptToSpeak",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async cancelToSpeak(
		param: StructInit<StructOf<"SquareService_cancelToSpeak_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_cancelToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_cancelToSpeak_args", param),
			"cancelToSpeak",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async fetchLiveTalkEvents(
		param: StructInit<StructOf<"SquareService_fetchLiveTalkEvents_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_fetchLiveTalkEvents_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_fetchLiveTalkEvents_args", param),
			"fetchLiveTalkEvents",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async findLiveTalkByInvitationTicket(
		param: StructInit<StructOf<"SquareService_findLiveTalkByInvitationTicket_args">> = {},
	): Promise<
		NonNullable<StructOf<"SquareService_findLiveTalkByInvitationTicket_result">["success"]>
	> {
		return await this.client.request.request(
			createStruct("SquareService_findLiveTalkByInvitationTicket_args", param),
			"findLiveTalkByInvitationTicket",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async forceEndLiveTalk(
		param: StructInit<StructOf<"SquareService_forceEndLiveTalk_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_forceEndLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_forceEndLiveTalk_args", param),
			"forceEndLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getLiveTalkInfoForNonMember(
		param: StructInit<StructOf<"SquareService_getLiveTalkInfoForNonMember_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_getLiveTalkInfoForNonMember_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_getLiveTalkInfoForNonMember_args", param),
			"getLiveTalkInfoForNonMember",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getLiveTalkInvitationUrl(
		param: StructInit<StructOf<"SquareService_getLiveTalkInvitationUrl_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_getLiveTalkInvitationUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_getLiveTalkInvitationUrl_args", param),
			"getLiveTalkInvitationUrl",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getLiveTalkSpeakersForNonMember(
		param: StructInit<StructOf<"SquareService_getLiveTalkSpeakersForNonMember_args">> = {},
	): Promise<
		NonNullable<StructOf<"SquareService_getLiveTalkSpeakersForNonMember_result">["success"]>
	> {
		return await this.client.request.request(
			createStruct("SquareService_getLiveTalkSpeakersForNonMember_args", param),
			"getLiveTalkSpeakersForNonMember",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getSquareInfoByChatMid(
		param: StructInit<StructOf<"SquareService_getSquareInfoByChatMid_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_getSquareInfoByChatMid_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_getSquareInfoByChatMid_args", param),
			"getSquareInfoByChatMid",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async inviteToChangeRole(
		param: StructInit<StructOf<"SquareService_inviteToChangeRole_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_inviteToChangeRole_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_inviteToChangeRole_args", param),
			"inviteToChangeRole",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async inviteToListen(
		param: StructInit<StructOf<"SquareService_inviteToListen_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_inviteToListen_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_inviteToListen_args", param),
			"inviteToListen",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async inviteToLiveTalk(
		param: StructInit<StructOf<"SquareService_inviteToLiveTalk_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_inviteToLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_inviteToLiveTalk_args", param),
			"inviteToLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async inviteToSpeak(
		param: StructInit<StructOf<"SquareService_inviteToSpeak_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_inviteToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_inviteToSpeak_args", param),
			"inviteToSpeak",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async joinLiveTalk(
		param: StructInit<StructOf<"SquareService_joinLiveTalk_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_joinLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_joinLiveTalk_args", param),
			"joinLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async kickOutLiveTalkParticipants(
		param: StructInit<StructOf<"SquareService_kickOutLiveTalkParticipants_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_kickOutLiveTalkParticipants_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_kickOutLiveTalkParticipants_args", param),
			"kickOutLiveTalkParticipants",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async rejectSpeakers(
		param: StructInit<StructOf<"SquareService_rejectSpeakers_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_rejectSpeakers_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_rejectSpeakers_args", param),
			"rejectSpeakers",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async rejectToSpeak(
		param: StructInit<StructOf<"SquareService_rejectToSpeak_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_rejectToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_rejectToSpeak_args", param),
			"rejectToSpeak",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async reportLiveTalk(
		param: StructInit<StructOf<"SquareService_reportLiveTalk_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_reportLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_reportLiveTalk_args", param),
			"reportLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async reportLiveTalkSpeaker(
		param: StructInit<StructOf<"SquareService_reportLiveTalkSpeaker_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_reportLiveTalkSpeaker_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_reportLiveTalkSpeaker_args", param),
			"reportLiveTalkSpeaker",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async requestToListen(
		param: StructInit<StructOf<"SquareService_requestToListen_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_requestToListen_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_requestToListen_args", param),
			"requestToListen",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async requestToSpeak(
		param: StructInit<StructOf<"SquareService_requestToSpeak_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_requestToSpeak_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_requestToSpeak_args", param),
			"requestToSpeak",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async updateLiveTalkAttrs(
		param: StructInit<StructOf<"SquareService_updateLiveTalkAttrs_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_updateLiveTalkAttrs_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_updateLiveTalkAttrs_args", param),
			"updateLiveTalkAttrs",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async acquireLiveTalk(
		param: StructInit<StructOf<"SquareService_acquireLiveTalk_args">> = {},
	): Promise<NonNullable<StructOf<"SquareService_acquireLiveTalk_result">["success"]>> {
		return await this.client.request.request(
			createStruct("SquareService_acquireLiveTalk_args", param),
			"acquireLiveTalk",
			this.protocolType,
			true,
			this.requestPath,
		);
	}
}
