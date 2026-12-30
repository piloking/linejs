// Hand-written (listed in SKIP_LIST in scripts/services/gen_services.ts,
// so re-running the service generator does not overwrite this file).
// Originally generated from scripts/services/endpoints.json:
// SquareBotService, /BP1, protocolType 4, getSquareBot only.
import { type BaseClient } from "../../core/mod.ts";
import type { ProtocolKey } from "../../thrift/mod.ts";
import type { BaseService, ServiceRequestOptions } from "../types.ts";
import { LINEStruct } from "../../thrift/mod.ts";
import type * as LINETypes from "@evex-dev/linejs-types";

/**
 * A Square bot (v-prefix mid). Its display name and
 * `profileImageObsHash` are only available through getSquareBot.
 */
export type SquareBot = LINETypes.SquareBot;

/** Response of getSquareBot: `{ squareBot: SquareBot }`. */
export type GetSquareBotResponse = LINETypes.GetSquareBotResponse;

export class SquareBotService implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = 4;
	requestPath = "/BP1";
	constructor(client: BaseClient) {
		this.client = client;
	}

	/**
	 * Fetch a Square bot by its (v-prefix) mid.
	 *
	 * Accepts the flat `{ botMid }` form; the generated
	 * `{ req: { botMid } }` form is still accepted for compatibility
	 * and produces the identical request.
	 */
	async getSquareBot(
		options: { botMid: string },
		requestOptions?: ServiceRequestOptions,
	): Promise<GetSquareBotResponse>;
	async getSquareBot(
		param: Parameters<typeof LINEStruct.getSquareBot_args>[0],
		requestOptions?: ServiceRequestOptions,
	): Promise<GetSquareBotResponse>;
	async getSquareBot(
		options?: { botMid: string } | { req?: { botMid?: string } },
		requestOptions: ServiceRequestOptions = {},
	): Promise<GetSquareBotResponse> {
		const param =
			options && "botMid" in options
				? { req: { botMid: options.botMid } }
				: (options as Parameters<typeof LINEStruct.getSquareBot_args>[0]);
		const botMid = (param as { req?: { botMid?: unknown } } | undefined)?.req?.botMid;
		if (typeof botMid !== "string" || !botMid) {
			throw new Error("getSquareBot requires a nonempty botMid");
		}
		return await this.client.request.request(
			LINEStruct.getSquareBot_args(param),
			"getSquareBot",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: true },
		);
	}
}
