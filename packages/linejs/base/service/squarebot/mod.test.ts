import { assert, test } from "vite-plus/test";
import { BaseClient } from "../../core/mod.ts";
import { createStruct, type ThriftStruct } from "../../thrift/mod.ts";
import { type GetSquareBotResponse, SquareBotService } from "./mod.ts";

const botMid = "v0123456789abcdef0123456789abcdef";
const squareBot = createStruct("SquareBot", {
	botMid,
	active: true,
	displayName: "Square Bot",
	profileImageObsHash: "obs-hash",
	iconType: 0,
	lastModifiedAt: 1,
	expiredIn: 2,
});

interface RequestCall {
	value: unknown;
	methodName: string;
	protocol: number;
	parse: boolean | string;
	path: string;
}

function makeStubClient() {
	const calls: RequestCall[] = [];
	return {
		calls,
		client: {
			request: {
				request(
					value: unknown,
					methodName: string,
					protocol: number,
					parse: boolean | string,
					path: string,
				): Promise<GetSquareBotResponse> {
					calls.push({ value, methodName, protocol, parse, path });
					return Promise.resolve(createStruct("GetSquareBotResponse", { squareBot }));
				},
			},
		},
	};
}

test("BaseClient exposes squareBot wired to itself", () => {
	const base = new BaseClient({ device: "DESKTOPWIN" });
	assert.instanceOf(base.squareBot, SquareBotService);
	assert.strictEqual(base.squareBot.client, base);
	assert.strictEqual(base.squareBot.requestPath, "/BP1");
	assert.strictEqual(base.squareBot.protocolType, 4);
});

test("getSquareBot({ botMid }) sends the getSquareBot request to /BP1", async () => {
	const stub = makeStubClient();
	const squareBotService = new SquareBotService(stub.client as never);

	const result = await squareBotService.getSquareBot({ botMid });

	assert.deepEqual(result.squareBot?.botMid, botMid);
	assert.deepEqual(
		stub.calls.map((call) => ({
			...call,
			value: (call.value as ThriftStruct).$toNestedArray(),
		})),
		[
			{
				// getSquareBot_args({ req: { botMid } })
				value: [[12, 1, [[11, 1, botMid]]]],
				methodName: "getSquareBot",
				protocol: 4,
				parse: true,
				path: "/BP1",
			},
		],
	);
});

test("getSquareBot({ req: { botMid } }) stays compatible with the generated form", async () => {
	const stub = makeStubClient();
	const squareBotService = new SquareBotService(stub.client as never);

	const result = await squareBotService.getSquareBot({ req: { botMid } });

	assert.deepEqual(result.squareBot?.botMid, botMid);
	assert.deepEqual(
		stub.calls.map((call) => ({
			...call,
			value: (call.value as ThriftStruct).$toNestedArray(),
		})),
		[
			{
				// getSquareBot_args({ req: { botMid } })
				value: [[12, 1, [[11, 1, botMid]]]],
				methodName: "getSquareBot",
				protocol: 4,
				parse: true,
				path: "/BP1",
			},
		],
	);
});
