// For Channel (channel, voom, etc)

import {
	createStruct,
	type StructInit,
	type StructOf,
	type ProtocolKey,
} from "../../thrift/mod.ts";
import type { BaseClient } from "../../core/mod.ts";
import type { BaseService } from "../types.ts";
export class ChannelService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/CH4";
	errorName = "ChannelServiceError";
	constructor(client: BaseClient) {
		this.client = client;
	}
	/**
	 * @description Gets the ChannelToken by channelId.\
	 * channelIds:
	 * - linevoom: 1341209850
	 */
	async approveChannelAndIssueChannelToken(
		param: StructInit<StructOf<"approveChannelAndIssueChannelToken_args">> = {},
	): Promise<NonNullable<StructOf<"approveChannelAndIssueChannelToken_result">["success"]>> {
		return await this.client.request.request(
			createStruct("approveChannelAndIssueChannelToken_args", param),
			"approveChannelAndIssueChannelToken",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getChannelInfo(
		param: StructInit<StructOf<"getChannelInfo_args">> = {},
	): Promise<NonNullable<StructOf<"getChannelInfo_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getChannelInfo_args", param),
			"getChannelInfo",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getCommonDomains(
		param: StructInit<StructOf<"getCommonDomains_args">> = {},
	): Promise<NonNullable<StructOf<"getCommonDomains_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getCommonDomains_args", param),
			"getCommonDomains",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async issueRequestTokenWithAuthScheme(
		param: StructInit<StructOf<"issueRequestTokenWithAuthScheme_args">> = {},
	): Promise<NonNullable<StructOf<"issueRequestTokenWithAuthScheme_result">["success"]>> {
		return await this.client.request.request(
			createStruct("issueRequestTokenWithAuthScheme_args", param),
			"issueRequestTokenWithAuthScheme",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getReturnUrlWithRequestTokenForAutoLogin(
		param: StructInit<StructOf<"getReturnUrlWithRequestTokenForAutoLogin_args">> = {},
	): Promise<NonNullable<StructOf<"getReturnUrlWithRequestTokenForAutoLogin_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getReturnUrlWithRequestTokenForAutoLogin_args", param),
			"getReturnUrlWithRequestTokenForAutoLogin",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getWebLoginDisallowedUrl(
		param: StructInit<StructOf<"getWebLoginDisallowedUrl_args">> = {},
	): Promise<NonNullable<StructOf<"getWebLoginDisallowedUrl_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getWebLoginDisallowedUrl_args", param),
			"getWebLoginDisallowedUrl",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async updateChannelNotificationSetting(
		param: StructInit<StructOf<"updateChannelNotificationSetting_args">> = {},
	): Promise<void> {
		return await this.client.request.request(
			createStruct("updateChannelNotificationSetting_args", param),
			"updateChannelNotificationSetting",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async updateChannelSettings(
		param: StructInit<StructOf<"updateChannelSettings_args">> = {},
	): Promise<NonNullable<StructOf<"updateChannelSettings_result">["success"]>> {
		return await this.client.request.request(
			createStruct("updateChannelSettings_args", param),
			"updateChannelSettings",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getUpdatedChannelIds(
		param: StructInit<StructOf<"getUpdatedChannelIds_args">> = {},
	): Promise<NonNullable<StructOf<"getUpdatedChannelIds_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getUpdatedChannelIds_args", param),
			"getUpdatedChannelIds",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getChannelNotificationSettings(
		param: StructInit<StructOf<"getChannelNotificationSettings_args">> = {},
	): Promise<NonNullable<StructOf<"getChannelNotificationSettings_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getChannelNotificationSettings_args", param),
			"getChannelNotificationSettings",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getApprovedChannels(
		param: StructInit<StructOf<"getApprovedChannels_args">> = {},
	): Promise<NonNullable<StructOf<"getApprovedChannels_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getApprovedChannels_args", param),
			"getApprovedChannels",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async issueChannelToken(
		param: StructInit<StructOf<"issueChannelToken_args">> = {},
	): Promise<NonNullable<StructOf<"issueChannelToken_result">["success"]>> {
		return await this.client.request.request(
			createStruct("issueChannelToken_args", param),
			"issueChannelToken",
			this.protocolType,
			true,
			this.requestPath,
		);
	}
}
