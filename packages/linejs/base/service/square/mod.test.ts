import { assert, test } from "vite-plus/test";
import type * as LINETypes from "@evex-dev/linejs-types";
import type { NestedArray } from "../../thrift/readwrite/declares.ts";
import { SquareService } from "./mod.ts";

interface RequestCall {
	value: NestedArray;
	methodName: string;
}

const member: LINETypes.SquareMember = {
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

function makeStubSquare() {
	const calls: RequestCall[] = [];
	const uploads: { obsPath?: string; oType?: string }[] = [];
	const client = {
		request: {
			request(value: NestedArray, methodName: string) {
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

/** Reads field `fid` from a NestedArray struct. */
function field(value: NestedArray, fid: number): unknown {
	return value.find((entry) => (entry as unknown[])[1] === fid)?.[2];
}

/** The `request` struct (fid 1) of an RPC args NestedArray. */
function requestOf(call: RequestCall): NestedArray {
	return field(call.value, 1) as NestedArray;
}

test("searchSquareMembersByState defaults to limit 200 and filters by state", async () => {
	const { calls, square } = makeStubSquare();
	await square.searchSquareMembersByState("s-square", "BANNED");
	assert.deepEqual(calls[0].methodName, "searchSquareMembers");
	const request = requestOf(calls[0]);
	assert.deepEqual(field(request, 2), "s-square");
	assert.deepEqual(field(request, 5), 200);
	const searchOption = field(request, 3) as NestedArray;
	// BANNED = 6
	assert.deepEqual(field(searchOption, 1), 6);
});

test("searchSquareCoAdmins searches JOINED members with CO_ADMIN role", async () => {
	const { calls, square } = makeStubSquare();
	await square.searchSquareCoAdmins("s-square", { continuationToken: "tok", limit: 50 });
	const request = requestOf(calls[0]);
	assert.deepEqual(field(request, 4), "tok");
	assert.deepEqual(field(request, 5), 50);
	const searchOption = field(request, 3) as NestedArray;
	// JOINED = 2, memberRoles = [CO_ADMIN = 2]
	assert.deepEqual(field(searchOption, 1), 2);
	assert.deepEqual(field(searchOption, 2), [8, [2]]);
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
		// updatedAttrs = [MEMBERSHIP_STATE = 5], updatedPreferenceAttrs = []
		assert.deepEqual(field(request, 2), [8, [5]]);
		assert.deepEqual(field(request, 3), [8, []]);
		return field(field(request, 4) as NestedArray, 7);
	});
	// BANNED = 6; unban and kick both land on KICK_OUT = 5.
	assert.deepEqual(states, [6, 5, 5]);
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
	await square.setSquareMemberRole({ ...member, role: "CO_ADMIN" }, "MEMBER");
	const request = requestOf(calls[0]);
	// updatedAttrs = [ROLE = 6]
	assert.deepEqual(field(request, 2), [8, [6]]);
	const squareMember = field(request, 4) as NestedArray;
	assert.deepEqual(field(squareMember, 3), "member");
	// MEMBER = 10
	assert.deepEqual(field(squareMember, 8), 10);
});

test("updateSquareMembersRole sends minimal member objects", async () => {
	const { calls, square } = makeStubSquare();
	await square.updateSquareMembersRole([
		{ squareMemberMid: "p-member", squareMid: "s-square", revision: 42, role: "CO_ADMIN" },
	]);
	assert.deepEqual(calls[0].methodName, "updateSquareMembers");
	const request = requestOf(calls[0]);
	assert.deepEqual(field(request, 2), [8, [6]]);
	const members = field(request, 3) as [number, NestedArray[]];
	const sent = members[1][0];
	assert.deepEqual(field(sent, 1), "p-member");
	assert.deepEqual(field(sent, 2), "s-square");
	assert.deepEqual(field(sent, 3), "");
	assert.deepEqual(field(sent, 4), "");
	// membershipState JOINED = 2, role CO_ADMIN = 2, revision kept, no preference.
	assert.deepEqual(field(sent, 7), 2);
	assert.deepEqual(field(sent, 8), 2);
	assert.deepEqual(field(sent, 9), 42);
	// preference is unset (empty struct, as the app sends it as null).
	assert.deepEqual(field(sent, 10), []);
	assert.deepEqual(field(sent, 11), "");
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
	// updatedAttrs = [DISPLAY_NAME = 1]
	assert.deepEqual(field(request, 2), [8, [1]]);
	assert.deepEqual(field(field(request, 4) as NestedArray, 3), "new name");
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
