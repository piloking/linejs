// For Call (call, etc)

import {
	createStruct,
	type StructInit,
	type StructOf,
	type ProtocolKey,
} from "../../thrift/mod.ts";
import type { BaseClient } from "../../core/mod.ts";
import type { BaseService } from "../types.ts";

export class CallService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/V4";
	errorName = "CallServiceError";
	constructor(client: BaseClient) {
		this.client = client;
	}
	async acquireCallRoute(
		param: StructInit<StructOf<"acquireCallRoute_args">> = {},
	): Promise<NonNullable<StructOf<"acquireCallRoute_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acquireCallRoute_args", param),
			"acquireCallRoute",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async acquireOACallRoute(
		param: StructInit<StructOf<"acquireOACallRoute_args">> = {},
	): Promise<NonNullable<StructOf<"acquireOACallRoute_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acquireOACallRoute_args", param),
			"acquireOACallRoute",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async lookupPaidCall(
		param: StructInit<StructOf<"lookupPaidCall_args">> = {},
	): Promise<NonNullable<StructOf<"lookupPaidCall_result">["success"]>> {
		return await this.client.request.request(
			createStruct("lookupPaidCall_args", param),
			"lookupPaidCall",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async acquirePaidCallRoute(
		param: StructInit<StructOf<"acquirePaidCallRoute_args">> = {},
	): Promise<NonNullable<StructOf<"acquirePaidCallRoute_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acquirePaidCallRoute_args", param),
			"acquirePaidCallRoute",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async acquireGroupCallRoute(
		param: StructInit<StructOf<"acquireGroupCallRoute_args">> = {},
	): Promise<NonNullable<StructOf<"acquireGroupCallRoute_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acquireGroupCallRoute_args", param),
			"acquireGroupCallRoute",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getGroupCall(
		param: StructInit<StructOf<"getGroupCall_args">> = {},
	): Promise<NonNullable<StructOf<"getGroupCall_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getGroupCall_args", param),
			"getGroupCall",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async inviteIntoGroupCall(
		param: StructInit<StructOf<"inviteIntoGroupCall_args">> = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("inviteIntoGroupCall_args", param),
			"inviteIntoGroupCall",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getGroupCallUrls(
		param: StructInit<StructOf<"getGroupCallUrls_args">> = {},
	): Promise<NonNullable<StructOf<"getGroupCallUrls_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getGroupCallUrls_args", param),
			"getGroupCallUrls",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async createGroupCallUrl(
		param: StructInit<StructOf<"createGroupCallUrl_args">> = {},
	): Promise<NonNullable<StructOf<"createGroupCallUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("createGroupCallUrl_args", param),
			"createGroupCallUrl",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async deleteGroupCallUrl(
		param: StructInit<StructOf<"deleteGroupCallUrl_args">> = {},
	): Promise<NonNullable<StructOf<"deleteGroupCallUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("deleteGroupCallUrl_args", param),
			"deleteGroupCallUrl",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async updateGroupCallUrl(
		param: StructInit<StructOf<"updateGroupCallUrl_args">> = {},
	): Promise<NonNullable<StructOf<"updateGroupCallUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("updateGroupCallUrl_args", param),
			"updateGroupCallUrl",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getGroupCallUrlInfo(
		param: StructInit<StructOf<"getGroupCallUrlInfo_args">> = {},
	): Promise<NonNullable<StructOf<"getGroupCallUrlInfo_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getGroupCallUrlInfo_args", param),
			"getGroupCallUrlInfo",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async joinChatByCallUrl(
		param: StructInit<StructOf<"joinChatByCallUrl_args">> = {},
	): Promise<NonNullable<StructOf<"joinChatByCallUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("joinChatByCallUrl_args", param),
			"joinChatByCallUrl",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async kickoutFromGroupCall(
		param: StructInit<StructOf<"kickoutFromGroupCall_args">> = {},
	): Promise<NonNullable<StructOf<"kickoutFromGroupCall_result">["success"]>> {
		return await this.client.request.request(
			createStruct("kickoutFromGroupCall_args", param),
			"kickoutFromGroupCall",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async startPhotobooth(
		param: StructInit<StructOf<"startPhotobooth_args">> = {},
	): Promise<NonNullable<StructOf<"startPhotobooth_result">["success"]>> {
		return await this.client.request.request(
			createStruct("startPhotobooth_args", param),
			"startPhotobooth",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async usePhotoboothTicket(
		param: StructInit<StructOf<"usePhotoboothTicket_args">> = {},
	): Promise<NonNullable<StructOf<"usePhotoboothTicket_result">["success"]>> {
		return await this.client.request.request(
			createStruct("usePhotoboothTicket_args", param),
			"usePhotoboothTicket",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getPhotoboothBalance(
		param: StructInit<StructOf<"getPhotoboothBalance_args">> = {},
	): Promise<NonNullable<StructOf<"getPhotoboothBalance_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getPhotoboothBalance_args", param),
			"getPhotoboothBalance",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getCallStatus(
		param: StructInit<StructOf<"getCallStatus_args">> = {},
	): Promise<NonNullable<StructOf<"getCallStatus_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getCallStatus_args", param),
			"getCallStatus",
			this.protocolType,
			true,
			this.requestPath,
		);
	}
}
