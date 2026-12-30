import { createStruct } from "../../../base/thrift/mod.ts";
import { assert, test } from "vite-plus/test";
import {
	createCallClient,
	defaultCallFromEnvInfo,
	parseCancelCall,
	parseIncomingCall,
} from "./mod.ts";

function fakeBaseClient() {
	const calls: { method: string; args: unknown[] }[] = [];
	const record =
		(method: string) =>
		(...args: unknown[]) => {
			calls.push({ method, args });
			return Promise.resolve({ ok: true, method });
		};
	const base = {
		getReqseq: async () => 7,
		deviceDetails: {
			device: "ANDROID",
			appVersion: "26.6.2",
			systemName: "Android OS",
			systemVersion: "16",
		},
		call: {
			acquireCallRoute: record("acquireCallRoute"),
			acquireGroupCallRoute: record("acquireGroupCallRoute"),
			acquireOACallRoute: record("acquireOACallRoute"),
			getGroupCall: record("getGroupCall"),
			createGroupCallUrl: record("createGroupCallUrl"),
			getGroupCallUrlInfo: record("getGroupCallUrlInfo"),
			getGroupCallUrls: record("getGroupCallUrls"),
			updateGroupCallUrl: record("updateGroupCallUrl"),
			deleteGroupCallUrl: record("deleteGroupCallUrl"),
			joinChatByCallUrl: record("joinChatByCallUrl"),
			inviteIntoGroupCall: record("inviteIntoGroupCall"),
			kickoutFromGroupCall: record("kickoutFromGroupCall"),
		},
	};
	return { client: { base } as never, calls, base };
}

test("call.acquireRoute defaults callType=AUDIO", async () => {
	const { client, calls } = fakeBaseClient();
	const cc = createCallClient(client);
	await cc.acquireRoute({ to: "u-peer" });
	assert.deepEqual(calls[0].method, "acquireCallRoute");
	assert.deepEqual((calls[0].args[0] as { callType: string }).callType, "AUDIO");
	assert.deepEqual((calls[0].args[0] as { to: string }).to, "u-peer");
	assert.deepEqual((calls[0].args[0] as { fromEnvInfo: Record<string, string> }).fromEnvInfo, {
		devname: "Android",
	});
});

test("call.acquireRoute respects explicit callType", async () => {
	const { client, calls } = fakeBaseClient();
	await createCallClient(client).acquireRoute({
		to: "u-peer",
		callType: "VIDEO",
	});
	assert.deepEqual((calls[0].args[0] as { callType: string }).callType, "VIDEO");
});

test("call.acquireRoute respects explicit fromEnvInfo", async () => {
	const { client, calls } = fakeBaseClient();
	await createCallClient(client).acquireRoute({
		to: "u-peer",
		fromEnvInfo: { devname: "Pixel 8" },
	});
	assert.deepEqual((calls[0].args[0] as { fromEnvInfo: Record<string, string> }).fromEnvInfo, {
		devname: "Pixel 8",
	});
});

test("defaultCallFromEnvInfo returns native-shaped devname values", () => {
	assert.deepEqual(
		defaultCallFromEnvInfo({
			device: "IOSIPAD",
			appVersion: "26.7.2",
			systemName: "iOS",
			systemVersion: "18.0",
		}),
		{ devname: "iPad" },
	);
});

test("call.getGroupCall + URL CRUD route to right base methods", async () => {
	const { client, calls } = fakeBaseClient();
	const cc = createCallClient(client);
	await cc.getGroupCall("c-chat");
	await cc.getGroupCallUrl("ticket-1");
	await cc.listGroupCallUrls();
	await cc.joinChatByUrl("ticket-2");
	assert.deepEqual(
		calls.map((c) => c.method),
		["getGroupCall", "getGroupCallUrlInfo", "getGroupCallUrls", "joinChatByCallUrl"],
	);
	assert.deepEqual(calls[1].args[0], { request: { urlId: "ticket-1" } });
	assert.deepEqual(calls[2].args[0], { request: {} });
	assert.deepEqual(calls[3].args[0], { request: { urlId: "ticket-2", reqSeq: 7 } });
});

test("parseIncomingCall fallback never surfaces the fromToken or JSON", () => {
	// Native layout: param1 = caller MID, param2 = fromToken (secret),
	// param3 = JSON metadata.
	const e = parseIncomingCall({
		param1: "u-caller",
		param2: "secret-token",
		param3: '{"k":"VC"}',
		type: "NOTIFIED_RECEIVED_CALL",
	} as never);
	assert.deepEqual(e.callMid, "");
	assert.deepEqual(e.from, "u-caller");
	assert.deepEqual(e.kind, undefined);
});

test("parseCancelCall never surfaces param2", () => {
	const e = parseCancelCall({
		param1: "u-caller",
		param2: "secret-token",
		param3: "DECLINED",
		type: "CANCEL_CALL",
	} as never);
	assert.deepEqual(e.from, "u-caller");
	assert.deepEqual(e.reason, "DECLINED");
});

test("parseIncomingCall handles missing param2/param3", () => {
	const e = parseIncomingCall({
		param1: "u-caller",
		type: "NOTIFIED_RECEIVED_CALL",
	} as never);
	assert.deepEqual(e.callMid, "");
	assert.deepEqual(e.from, "u-caller");
	assert.deepEqual(e.kind, undefined);
});
