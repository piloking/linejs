import { assert, test } from "vite-plus/test";
import { Protocols } from "../../thrift/readwrite/declares.ts";
import { decodeMessage, encodeMessage, type ThriftStruct } from "../../thrift/mod.ts";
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

/** Wire round-trip of an args struct, as a plain fname view. */
function decodeRequest(value: unknown, methodName: string) {
	const bytes = encodeMessage(value as ThriftStruct, methodName, Protocols[4]);
	return decodeMessage(bytes, `${methodName}_args`, Protocols[4]).data.$toPlain();
}

function decodeAddFriendRequest(value: unknown) {
	return decodeRequest(value, "addFriendByMid");
}

function decodeFindRequest(value: unknown) {
	return decodeRequest(value, "findContactBySearchIdOrTicketV3");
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
		request: {
			reqSeq: 42,
			userMid: "u-target",
			tracking: {
				reference: '{"screen":"groupMemberList","spec":"native"}',
				trackingMeta: { groupMemberList: { chatMid: "c-group" } },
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
		request: {
			reqSeq: 42,
			userMid: "u-resolved",
			tracking: {
				reference: '{"screen":"friendAdd:idSearch","spec":"native"}',
				trackingMeta: { bySearchId: { searchId: "alice" } },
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
		request: { identifier: { searchId: "alice" } },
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
		request: { identifier: { ticket: "user-ticket-1" } },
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
		request: {
			reqSeq: 42,
			userMid: "u-target",
			tracking: {
				trackingMeta: { byUserTicket: { ticket: "user-ticket-1" } },
			},
		},
	});
});
