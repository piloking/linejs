// For Relation (find user, etc)

import {
	createStruct,
	type StructInit,
	type StructOf,
	type ProtocolKey,
} from "../../thrift/mod.ts";
import type { BaseClient } from "../../core/mod.ts";
import type { BaseService, ServiceRequestOptions } from "../types.ts";

export class RelationService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/RE4";
	constructor(client: BaseClient) {
		this.client = client;
	}
	async getTargetProfiles(
		param: StructInit<StructOf<"getTargetProfiles_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getTargetProfiles_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getTargetProfiles_args", param),
			"getTargetProfiles",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getRecommendationDetails(
		param: StructInit<StructOf<"getRecommendationDetails_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getRecommendationDetails_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getRecommendationDetails_args", param),
			"getRecommendationDetails",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getContactCalendarEvents(
		param: StructInit<StructOf<"getContactCalendarEvents_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getContactCalendarEvents_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getContactCalendarEvents_args", param),
			"getContactCalendarEvents",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getContactsV3(options: {
		mids: string[];
		checkUserStatusStrictly?: boolean;
	}): Promise<NonNullable<StructOf<"getContactsV3_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getContactsV3_args", {
				request: {
					targetUsers: options.mids.map((m) => ({
						targetUserMid: m,
					})),
					syncReason: "AUTO_REPAIR",
					checkUserStatusStrictly: options.checkUserStatusStrictly,
				},
			}),
			"getContactsV3",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	async getFriendDetails(
		param: StructInit<StructOf<"getFriendDetails_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getFriendDetails_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getFriendDetails_args", param),
			"getFriendDetails",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	async getUserFriendIds(
		param: StructInit<StructOf<"getUserFriendIds_args">> = {},
		requestOptions: ServiceRequestOptions = {},
	): Promise<NonNullable<StructOf<"getUserFriendIds_result">["success"]>> {
		return await this.client.request.request(
			createStruct("getUserFriendIds_args", param),
			"getUserFriendIds",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}

	/**
	 * @description Add friend by mid.
	 */
	public async addFriendByMid(options: {
		mid: string;
		reference?: string;
		trackingMetaType?: number;
		trackingMetaHint?: string;
	}): Promise<NonNullable<StructOf<"addFriendByMid_result">["success"]>> {
		const { mid, reference, trackingMetaHint } = options;
		const trackingMetaType = options.trackingMetaType ?? 5;
		return await this.client.request.request(
			createStruct("addFriendByMid_args", {
				request: {
					reqSeq: await this.client.getReqseq(),
					userMid: mid,
					tracking: {
						reference,
						// trackingMeta is a union; the branch is selected by fid.
						trackingMeta: { [trackingMetaType]: { 1: trackingMetaHint } },
					},
				},
			}),
			"addFriendByMid",
			this.protocolType,
			true,
			this.requestPath,
		);
	}

	/**
	 * @description Find a contact by its search id (the user's LINE ID) or by a
	 * user ticket (the identifier behind a friend-add QR code / link). Official
	 * Account search ids include the leading `@`, e.g. `@livecast`. The request
	 * identifier is a union: fid 1 = searchId, fid 2 = ticket. Throws when
	 * nothing matches (unknown id, expired / exhausted ticket) or the lookup
	 * is rate limited.
	 */
	public async findContactBySearchIdOrTicketV3(
		options: { searchId: string } | { ticket: string },
	): Promise<StructOf<"GetContactV3Response">> {
		return await this.client.request.request(
			createStruct("findContactBySearchIdOrTicketV3_args", {
				request: {
					identifier:
						"searchId" in options ? { searchId: options.searchId } : { ticket: options.ticket },
				},
			}),
			"findContactBySearchIdOrTicketV3",
			this.protocolType,
			"GetContactV3Response",
			this.requestPath,
		);
	}

	/**
	 * @description Search a user by their LINE ID and add them as a friend. Official
	 * Account IDs include the leading `@`.
	 */
	public async addFriendByUserId(options: {
		userId: string;
	}): Promise<NonNullable<StructOf<"addFriendByMid_result">["success"]>> {
		const contact = await this.findContactBySearchIdOrTicketV3({
			searchId: options.userId,
		});
		return await this.addFriendByMid({
			mid: requireMid(contact.targetUserMid, "targetUserMid"),
			reference: '{"screen":"friendAdd:idSearch","spec":"native"}',
			trackingMetaType: 3,
			trackingMetaHint: options.userId,
		});
	}

	/**
	 * @description Find a contact by phone number. The number is in E.164 form,
	 * e.g. `+66814298575`. Throws when nothing matches or the lookup is rate limited.
	 */
	public async findContactByPhoneV3(options: { phone: string }): Promise<StructOf<"Contact">> {
		return await this.client.request.request(
			createStruct("findContactByPhoneV3_args", {
				request: { phone: options.phone },
			}),
			"findContactByPhoneV3",
			this.protocolType,
			"Contact",
			this.requestPath,
		);
	}

	/**
	 * @description Look up a user by phone number (E.164) and add them as a friend.
	 */
	public async addFriendByPhone(options: {
		phone: string;
	}): Promise<NonNullable<StructOf<"addFriendByMid_result">["success"]>> {
		const contact = await this.findContactByPhoneV3({ phone: options.phone });
		return await this.addFriendByMid({
			mid: requireMid(contact.mid, "mid"),
			reference: '{"screen":"friendAdd:phoneSearch","spec":"native"}',
			trackingMetaType: 2,
			trackingMetaHint: options.phone,
		});
	}
}

function requireMid(value: unknown, field: string): string {
	if (typeof value !== "string" || !value) {
		throw new Error(`relation lookup returned no ${field}`);
	}
	return value;
}
