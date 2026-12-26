import { assert, test } from "vite-plus/test";
import { type NestedArray, Protocols } from "../../thrift/readwrite/declares.ts";
import { readThrift } from "../../thrift/readwrite/read.ts";
import { writeThrift } from "../../thrift/readwrite/write.ts";
import { RelationService } from "./mod.ts";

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
			getReqseq: () => Promise.resolve(42),
			request: {
				request(
					value: unknown,
					methodName: string,
					protocol: number,
					parse: boolean | string,
					path: string,
				) {
					calls.push({ value, methodName, protocol, parse, path });
					if (methodName === "findContactBySearchIdOrTicketV3") {
						return Promise.resolve({ targetUserMid: "u-resolved" });
					}
					return Promise.resolve({});
				},
			},
		},
	};
}

function decodeAddFriendRequest(value: unknown) {
	return readThrift(writeThrift(value as NestedArray, "addFriendByMid", Protocols[4]), Protocols[4])
		.data;
}

function decodeFindRequest(value: unknown) {
	return readThrift(
		writeThrift(value as NestedArray, "findContactBySearchIdOrTicketV3", Protocols[4]),
		Protocols[4],
	).data;
}

test("addFriendByMid serializes the RE4 request envelope and tracking metadata", async () => {
	const stub = makeStubClient();
	const relation = new RelationService(stub.client as never);

	await relation.addFriendByMid({
		mid: "u-target",
		reference: '{"screen":"groupMemberList","spec":"native"}',
		trackingMetaType: 5,
		trackingMetaHint: "c-group",
	});

	assert.deepEqual(
		stub.calls.map(({ methodName, protocol, parse, path }) => ({
			methodName,
			protocol,
			parse,
			path,
		})),
		[
			{
				methodName: "addFriendByMid",
				protocol: 4,
				parse: true,
				path: "/RE4",
			},
		],
	);
	assert.deepEqual(decodeAddFriendRequest(stub.calls[0]!.value), {
		1: {
			1: 42,
			2: "u-target",
			3: {
				1: '{"screen":"groupMemberList","spec":"native"}',
				2: {
					5: { 1: "c-group" },
				},
			},
		},
	});
});

test("addFriendByUserId uses bySearchId provenance", async () => {
	const stub = makeStubClient();
	const relation = new RelationService(stub.client as never);

	await relation.addFriendByUserId({ userId: "alice" });

	assert.deepEqual(
		stub.calls.map(({ methodName, protocol, parse, path }) => ({
			methodName,
			protocol,
			parse,
			path,
		})),
		[
			{
				methodName: "findContactBySearchIdOrTicketV3",
				protocol: 4,
				parse: "GetContactV3Response",
				path: "/RE4",
			},
			{
				methodName: "addFriendByMid",
				protocol: 4,
				parse: true,
				path: "/RE4",
			},
		],
	);
	assert.deepEqual(decodeAddFriendRequest(stub.calls[1]!.value), {
		1: {
			1: 42,
			2: "u-resolved",
			3: {
				1: '{"screen":"friendAdd:idSearch","spec":"native"}',
				2: {
					3: { 1: "alice" },
				},
			},
		},
	});
});

test("findContactBySearchIdOrTicketV3 serializes the searchId union branch (fid 1)", async () => {
	const stub = makeStubClient();
	const relation = new RelationService(stub.client as never);

	const contact = await relation.findContactBySearchIdOrTicketV3({ searchId: "alice" });

	assert.equal(contact.targetUserMid, "u-resolved");
	assert.deepEqual(
		stub.calls.map(({ methodName, protocol, parse, path }) => ({
			methodName,
			protocol,
			parse,
			path,
		})),
		[
			{
				methodName: "findContactBySearchIdOrTicketV3",
				protocol: 4,
				parse: "GetContactV3Response",
				path: "/RE4",
			},
		],
	);
	assert.deepEqual(decodeFindRequest(stub.calls[0]!.value), {
		1: { 1: { 1: "alice" } },
	});
});

test("findContactBySearchIdOrTicketV3 serializes the ticket union branch (fid 2)", async () => {
	const stub = makeStubClient();
	const relation = new RelationService(stub.client as never);

	const contact = await relation.findContactBySearchIdOrTicketV3({
		ticket: "user-ticket-1",
	});

	assert.equal(contact.targetUserMid, "u-resolved");
	assert.deepEqual(decodeFindRequest(stub.calls[0]!.value), {
		1: { 1: { 2: "user-ticket-1" } },
	});
});

test("addFriendByMid serializes byUserTicket tracking (type 4, ticket hint)", async () => {
	const stub = makeStubClient();
	const relation = new RelationService(stub.client as never);

	await relation.addFriendByMid({
		mid: "u-target",
		trackingMetaType: 4,
		trackingMetaHint: "user-ticket-1",
	});

	assert.deepEqual(decodeAddFriendRequest(stub.calls[0]!.value), {
		1: {
			1: 42,
			2: "u-target",
			3: {
				2: {
					4: { 1: "user-ticket-1" },
				},
			},
		},
	});
});
