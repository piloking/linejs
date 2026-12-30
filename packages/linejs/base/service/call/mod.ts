// For Call (call, etc)

import {
	createStruct,
	type StructInit,
	type StructOf,
	type ProtocolKey,
} from "../../thrift/mod.ts";
import type { BaseClient } from "../../core/mod.ts";
import type { BaseService, ServiceRequestOptions } from "../types.ts";

export class CallService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/V4";
	constructor(client: BaseClient) {
		this.client = client;
	}
	async acquireCallRoute(
		param: StructInit<StructOf<"acquireCallRoute_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"acquireCallRoute_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acquireCallRoute_args", param),
			"acquireCallRoute",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acquireOACallRoute(
		param: StructInit<StructOf<"acquireOACallRoute_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"acquireOACallRoute_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acquireOACallRoute_args", param),
			"acquireOACallRoute",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async lookupPaidCall(
		param: StructInit<StructOf<"lookupPaidCall_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"lookupPaidCall_result">["success"]>> {
		return await this.client.request.request(
			createStruct("lookupPaidCall_args", param),
			"lookupPaidCall",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acquirePaidCallRoute(
		param: StructInit<StructOf<"acquirePaidCallRoute_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"acquirePaidCallRoute_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acquirePaidCallRoute_args", param),
			"acquirePaidCallRoute",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async acquireGroupCallRoute(
		param: StructInit<StructOf<"acquireGroupCallRoute_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"acquireGroupCallRoute_result">["success"]>> {
		return await this.client.request.request(
			createStruct("acquireGroupCallRoute_args", param),
			"acquireGroupCallRoute",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getGroupCall(
		param: StructInit<StructOf<"getGroupCall_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getGroupCall_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getGroupCall_args", param),
			"getGroupCall",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async inviteIntoGroupCall(
		param: StructInit<StructOf<"inviteIntoGroupCall_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("inviteIntoGroupCall_args", param),
			"inviteIntoGroupCall",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: false },
		);
	}

	async getGroupCallUrls(
		param: StructInit<StructOf<"getGroupCallUrls_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getGroupCallUrls_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getGroupCallUrls_args", param),
			"getGroupCallUrls",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async createGroupCallUrl(
		param: StructInit<StructOf<"createGroupCallUrl_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"createGroupCallUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("createGroupCallUrl_args", param),
			"createGroupCallUrl",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async deleteGroupCallUrl(
		param: StructInit<StructOf<"deleteGroupCallUrl_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"deleteGroupCallUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("deleteGroupCallUrl_args", param),
			"deleteGroupCallUrl",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async updateGroupCallUrl(
		param: StructInit<StructOf<"updateGroupCallUrl_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"updateGroupCallUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("updateGroupCallUrl_args", param),
			"updateGroupCallUrl",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getGroupCallUrlInfo(
		param: StructInit<StructOf<"getGroupCallUrlInfo_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getGroupCallUrlInfo_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getGroupCallUrlInfo_args", param),
			"getGroupCallUrlInfo",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async joinChatByCallUrl(
		param: StructInit<StructOf<"joinChatByCallUrl_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"joinChatByCallUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("joinChatByCallUrl_args", param),
			"joinChatByCallUrl",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async kickoutFromGroupCall(
		param: StructInit<StructOf<"kickoutFromGroupCall_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"kickoutFromGroupCall_result">["success"]>> {
		return await this.client.request.request(
			createStruct("kickoutFromGroupCall_args", param),
			"kickoutFromGroupCall",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async startPhotobooth(
		param: StructInit<StructOf<"startPhotobooth_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"startPhotobooth_result">["success"]>> {
		return await this.client.request.request(
			createStruct("startPhotobooth_args", param),
			"startPhotobooth",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async usePhotoboothTicket(
		param: StructInit<StructOf<"usePhotoboothTicket_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"usePhotoboothTicket_result">["success"]>> {
		return await this.client.request.request(
			createStruct("usePhotoboothTicket_args", param),
			"usePhotoboothTicket",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getPhotoboothBalance(
		param: StructInit<StructOf<"getPhotoboothBalance_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getPhotoboothBalance_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getPhotoboothBalance_args", param),
			"getPhotoboothBalance",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getCallStatus(
		param: StructInit<StructOf<"getCallStatus_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getCallStatus_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getCallStatus_args", param),
			"getCallStatus",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}
}
