// For Call (call, etc)

import { LINEStruct, type ProtocolKey } from "../../thrift/mod.ts";
import type * as LINETypes from "@evex-dev/linejs-types";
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
		param: Parameters<typeof LINEStruct.acquireCallRoute_args>[0] = {} as Parameters<
			typeof LINEStruct.acquireCallRoute_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.acquireCallRoute_result["success"]> {
		return await this.client.request.request(
			LINEStruct.acquireCallRoute_args(param),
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
		param: Parameters<typeof LINEStruct.acquireOACallRoute_args>[0] = {} as Parameters<
			typeof LINEStruct.acquireOACallRoute_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.acquireOACallRoute_result["success"]> {
		return await this.client.request.request(
			LINEStruct.acquireOACallRoute_args(param),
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
		param: Parameters<typeof LINEStruct.lookupPaidCall_args>[0] = {} as Parameters<
			typeof LINEStruct.lookupPaidCall_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.lookupPaidCall_result["success"]> {
		return await this.client.request.request(
			LINEStruct.lookupPaidCall_args(param),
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
		param: Parameters<typeof LINEStruct.acquirePaidCallRoute_args>[0] = {} as Parameters<
			typeof LINEStruct.acquirePaidCallRoute_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.acquirePaidCallRoute_result["success"]> {
		return await this.client.request.request(
			LINEStruct.acquirePaidCallRoute_args(param),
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
		param: Parameters<typeof LINEStruct.acquireGroupCallRoute_args>[0] = {} as Parameters<
			typeof LINEStruct.acquireGroupCallRoute_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.acquireGroupCallRoute_result["success"]> {
		return await this.client.request.request(
			LINEStruct.acquireGroupCallRoute_args(param),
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
		param: Parameters<typeof LINEStruct.getGroupCall_args>[0] = {} as Parameters<
			typeof LINEStruct.getGroupCall_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.getGroupCall_result["success"]> {
		return await this.client.request.request(
			LINEStruct.getGroupCall_args(param),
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
		param: Parameters<typeof LINEStruct.inviteIntoGroupCall_args>[0] = {} as Parameters<
			typeof LINEStruct.inviteIntoGroupCall_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<void> {
		return await this.client.request.request(
			LINEStruct.inviteIntoGroupCall_args(param),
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
		param: Parameters<typeof LINEStruct.getGroupCallUrls_args>[0] = {} as Parameters<
			typeof LINEStruct.getGroupCallUrls_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.getGroupCallUrls_result["success"]> {
		return await this.client.request.request(
			LINEStruct.getGroupCallUrls_args(param),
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
		param: Parameters<typeof LINEStruct.createGroupCallUrl_args>[0] = {} as Parameters<
			typeof LINEStruct.createGroupCallUrl_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.createGroupCallUrl_result["success"]> {
		return await this.client.request.request(
			LINEStruct.createGroupCallUrl_args(param),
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
		param: Parameters<typeof LINEStruct.deleteGroupCallUrl_args>[0] = {} as Parameters<
			typeof LINEStruct.deleteGroupCallUrl_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.deleteGroupCallUrl_result["success"]> {
		return await this.client.request.request(
			LINEStruct.deleteGroupCallUrl_args(param),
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
		param: Parameters<typeof LINEStruct.updateGroupCallUrl_args>[0] = {} as Parameters<
			typeof LINEStruct.updateGroupCallUrl_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.updateGroupCallUrl_result["success"]> {
		return await this.client.request.request(
			LINEStruct.updateGroupCallUrl_args(param),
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
		param: Parameters<typeof LINEStruct.getGroupCallUrlInfo_args>[0] = {} as Parameters<
			typeof LINEStruct.getGroupCallUrlInfo_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.getGroupCallUrlInfo_result["success"]> {
		return await this.client.request.request(
			LINEStruct.getGroupCallUrlInfo_args(param),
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
		param: Parameters<typeof LINEStruct.joinChatByCallUrl_args>[0] = {} as Parameters<
			typeof LINEStruct.joinChatByCallUrl_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.joinChatByCallUrl_result["success"]> {
		return await this.client.request.request(
			LINEStruct.joinChatByCallUrl_args(param),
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
		param: Parameters<typeof LINEStruct.kickoutFromGroupCall_args>[0] = {} as Parameters<
			typeof LINEStruct.kickoutFromGroupCall_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.kickoutFromGroupCall_result["success"]> {
		return await this.client.request.request(
			LINEStruct.kickoutFromGroupCall_args(param),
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
		param: Parameters<typeof LINEStruct.startPhotobooth_args>[0] = {} as Parameters<
			typeof LINEStruct.startPhotobooth_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.startPhotobooth_result["success"]> {
		return await this.client.request.request(
			LINEStruct.startPhotobooth_args(param),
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
		param: Parameters<typeof LINEStruct.usePhotoboothTicket_args>[0] = {} as Parameters<
			typeof LINEStruct.usePhotoboothTicket_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.usePhotoboothTicket_result["success"]> {
		return await this.client.request.request(
			LINEStruct.usePhotoboothTicket_args(param),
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
		param: Parameters<typeof LINEStruct.getPhotoboothBalance_args>[0] = {} as Parameters<
			typeof LINEStruct.getPhotoboothBalance_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.getPhotoboothBalance_result["success"]> {
		return await this.client.request.request(
			LINEStruct.getPhotoboothBalance_args(param),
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
		param: Parameters<typeof LINEStruct.getCallStatus_args>[0] = {} as Parameters<
			typeof LINEStruct.getCallStatus_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<LINETypes.getCallStatus_result["success"]> {
		return await this.client.request.request(
			LINEStruct.getCallStatus_args(param),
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
