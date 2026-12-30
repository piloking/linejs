import { assert, test } from "vite-plus/test";
import {
	createStruct,
	type StructInit,
	type StructOf,
	type ThriftStruct,
} from "../../thrift/mod.ts";
import { SquareService } from "./mod.ts";

interface RequestCall {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	value: any;
	methodName: string;
}

const memberInit: StructInit<StructOf<"SquareMember">> = {
	squareMemberMid: "p-member",
	squareMid: "s-square",
	displayName: "member",
	profileImageObsHash: "hash",
	ableToReceiveMessage: true,
	membershipState: "JOINED",
	role: "MEMBER",
	revision: 42,
	preference: { favoriteTimestamp: 0, notiForNewJoinRequest: false },
	joinMessage: "",
	createdAt: 0,
	selfIntroduction: "",
	socialMediaAccountUrls: [],
};

const member = createStruct("SquareMember", memberInit);

function makeStubSquare() {
	const calls: RequestCall[] = [];
	const uploads: { obsPath?: string; oType?: string }[] = [];
	const client = {
		request: {
			request(value: ThriftStruct, methodName: string) {
				calls.push({ value, methodName });
				if (methodName === "getSquareMember") {
					return Promise.resolve({ squareMember: member });
				}
				if (methodName === "updateSquareMember") {
					return Promise.resolve({ squareMember: member });
				}
				return Promise.resolve({});
			},
		},
		obs: {
			uploadObjectForService(options: { obsPath?: string; oType?: string }) {
				uploads.push(options);
				return Promise.resolve({ objId: "oid", objHash: "new-hash", headers: new Headers() });
			},
		},
	};
	return { calls, uploads, square: new SquareService(client as never) };
}

/** The `request` struct of an RPC args struct. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function requestOf(call: RequestCall): any {
	return call.value.request;
}

test("searchSquareMembersByState defaults to limit 200 and filters by state", async () => {
	const { calls, square } = makeStubSquare();
	await square.searchSquareMembersByState("s-square", "BANNED");
	assert.deepEqual(calls[0].methodName, "searchSquareMembers");
	const request = requestOf(calls[0]);
	assert.deepEqual(request.squareMid, "s-square");
	assert.deepEqual(request.limit, 200);
	assert.deepEqual(request.searchOption.membershipState, "BANNED");
});

test("searchSquareCoAdmins searches JOINED members with CO_ADMIN role", async () => {
	const { calls, square } = makeStubSquare();
	await square.searchSquareCoAdmins("s-square", { continuationToken: "tok", limit: 50 });
	const request = requestOf(calls[0]);
	assert.deepEqual(request.continuationToken, "tok");
	assert.deepEqual(request.limit, 50);
	assert.deepEqual(request.searchOption.membershipState, "JOINED");
	assert.deepEqual([...request.searchOption.memberRoles], ["CO_ADMIN"]);
});

test("ban/unban/kick update MEMBERSHIP_STATE on a member copy", async () => {
	const { calls, square } = makeStubSquare();
	await square.banSquareMember(member);
	await square.unbanSquareMember(member);
	await square.kickSquareMember(member);
	// A fetched member object is used as-is, without a getSquareMember round trip.
	assert.deepEqual(
		calls.map((call) => call.methodName),
		["updateSquareMember", "updateSquareMember", "updateSquareMember"],
	);
	const states = calls.map((call) => {
		const request = requestOf(call);
		assert.deepEqual([...request.updatedAttrs], ["MEMBERSHIP_STATE"]);
		assert.deepEqual([...request.updatedPreferenceAttrs], []);
		return request.squareMember.membershipState;
	});
	// Unban and kick both land on KICK_OUT.
	assert.deepEqual(states, ["BANNED", "KICK_OUT", "KICK_OUT"]);
});

test("banSquareMember accepts a squareMemberMid and fetches the member first", async () => {
	const { calls, square } = makeStubSquare();
	await square.banSquareMember("p-member");
	assert.deepEqual(
		calls.map((call) => call.methodName),
		["getSquareMember", "updateSquareMember"],
	);
});

test("setSquareMemberRole sends ROLE with a full member copy", async () => {
	const { calls, square } = makeStubSquare();
	await square.setSquareMemberRole({ ...memberInit, role: "CO_ADMIN" }, "MEMBER");
	const request = requestOf(calls[0]);
	assert.deepEqual([...request.updatedAttrs], ["ROLE"]);
	assert.deepEqual(request.squareMember.displayName, "member");
	assert.deepEqual(request.squareMember.role, "MEMBER");
});

test("updateSquareMembersRole sends minimal member objects", async () => {
	const { calls, square } = makeStubSquare();
	await square.updateSquareMembersRole([
		{ squareMemberMid: "p-member", squareMid: "s-square", revision: 42, role: "CO_ADMIN" },
	]);
	assert.deepEqual(calls[0].methodName, "updateSquareMembers");
	const request = requestOf(calls[0]);
	assert.deepEqual([...request.updatedAttrs], ["ROLE"]);
	const sent = request.members[0];
	assert.deepEqual(sent.squareMemberMid, "p-member");
	assert.deepEqual(sent.squareMid, "s-square");
	assert.deepEqual(sent.displayName, "");
	assert.deepEqual(sent.profileImageObsHash, "");
	assert.deepEqual(sent.membershipState, "JOINED");
	assert.deepEqual(sent.role, "CO_ADMIN");
	assert.deepEqual(sent.revision, 42n);
	// preference is unset (empty struct, as the app sends it as null).
	assert.deepEqual(sent.preference.$fields(), []);
	assert.deepEqual(sent.joinMessage, "");
});

test("updateMySquareProfile renames via DISPLAY_NAME and uploads the icon to OBS only", async () => {
	const { calls, uploads, square } = makeStubSquare();
	const result = await square.updateMySquareProfile("p-member", {
		displayName: "new name",
		profileImage: new Blob(["img"], { type: "image/jpeg" }),
	});
	assert.deepEqual(
		calls.map((call) => call.methodName),
		["getSquareMember", "updateSquareMember"],
	);
	const request = requestOf(calls[1]);
	assert.deepEqual([...request.updatedAttrs], ["DISPLAY_NAME"]);
	assert.deepEqual(request.squareMember.displayName, "new name");
	assert.deepEqual(uploads.length, 1);
	assert.deepEqual(uploads[0].obsPath, "g2/member/p-member");
	assert.deepEqual(uploads[0].oType, "image");
	assert.deepEqual(result.profileImageObsHash, "new-hash");
});

test("updateMySquareProfile with only an icon sends no RPC", async () => {
	const { calls, uploads, square } = makeStubSquare();
	await square.updateMySquareProfile("p-member", {
		profileImage: new Blob(["img"], { type: "image/jpeg" }),
	});
	assert.deepEqual(calls, []);
	assert.deepEqual(uploads.length, 1);
});
