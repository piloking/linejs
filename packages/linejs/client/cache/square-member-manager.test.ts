import { assert, test } from "vite-plus/test";
import { MemoryCacheStorage } from "../../base/storage/cache.ts";
import {
	createStruct,
	fromEnvelope,
	ThriftMap,
	type ThriftEnvelope,
} from "../../base/thrift/mod.ts";
import { ClientCache } from "./client-cache.ts";

const memberRaw = (mid: string, extra: Record<string, unknown> = {}) =>
	createStruct("SquareMember", {
		squareMemberMid: mid,
		squareMid: "s1",
		displayName: `name-${mid}`,
		profileImageObsHash: "",
		ableToReceiveMessage: true,
		membershipState: "JOINED",
		role: "MEMBER",
		revision: 1,
		joinMessage: "",
		createdAt: 1000,
		selfIntroduction: "",
		...extra,
	}) as never;

/** Chat-scoped membership as getSquareChatMembers returns it. */
const chatMemberRaw = (mid: string) =>
	createStruct("SquareChatMember", {
		squareMemberMid: mid,
		squareChatMid: "m1",
		membershipState: "JOINED",
		revision: 1,
	}) as never;

function fakeClient(calls: { method: string; arg: unknown }[] = []) {
	const square = {
		fetchMyEvents: async () => ({
			events: [],
			continuationToken: "tok",
			syncToken: "s",
			subscription: {},
		}),
		getSquareChatMembers: async (arg: { squareChatMid: string }) => {
			calls.push({ method: "getSquareChatMembers", arg });
			return {
				squareChatMembers: [chatMemberRaw("p1"), chatMemberRaw("p2")],
				continuationToken: "",
				contentsAttributes: {},
			};
		},
		getSquareMember: async (arg: { squareMemberMid: string }) => {
			calls.push({ method: "getSquareMember", arg });
			return {
				squareMember: memberRaw(arg.squareMemberMid, { displayName: "full-name" }),
				relation: createStruct("SquareMemberRelation", { state: "NONE", revision: 3 }),
			};
		},
		getSquareMembers: async (arg: { request: { mids: string[] } }) => {
			calls.push({ method: "getSquareMembers", arg });
			const members = new ThriftMap<string, unknown>(11, 12);
			for (const mid of arg.request.mids) members.set(mid, memberRaw(mid));
			return { members };
		},
		kickSquareMember: async (arg: unknown) => {
			calls.push({ method: "kickSquareMember", arg });
			const mid =
				typeof arg === "string" ? arg : (arg as { squareMemberMid: string }).squareMemberMid;
			return { squareMember: memberRaw(mid, { membershipState: "KICK_OUT", revision: 2 }) };
		},
		banSquareMember: async (arg: unknown) => {
			calls.push({ method: "banSquareMember", arg });
			const mid =
				typeof arg === "string" ? arg : (arg as { squareMemberMid: string }).squareMemberMid;
			return { squareMember: memberRaw(mid, { membershipState: "BANNED", revision: 2 }) };
		},
		setSquareMemberRole: async (arg: unknown, role: string) => {
			calls.push({ method: "setSquareMemberRole", arg: { arg, role } });
			const mid =
				typeof arg === "string" ? arg : (arg as { squareMemberMid: string }).squareMemberMid;
			return { squareMember: memberRaw(mid, { role, revision: 2 }) };
		},
		updateSquareMemberRelation: async (arg: never) => {
			calls.push({ method: "updateSquareMemberRelation", arg });
			const req = (arg as { request: { relation: unknown } }).request;
			return {
				relation: createStruct("SquareMemberRelation", {
					...(req.relation as object),
					revision: 4,
				}),
			};
		},
		approveSquareMembers: async (arg: unknown) => {
			calls.push({ method: "approveSquareMembers", arg });
			return {};
		},
	};
	return {
		base: {
			profile: { mid: "u-self" },
			e2ee: { decryptE2EEMessage: async (m: unknown) => m },
			square,
		},
		emit: () => {},
		fetchJoinedChats: async () => [],
		fetchUsers: async () => [],
		cache: undefined as ClientCache | undefined,
	} as never;
}

async function makeCache(storage?: MemoryCacheStorage) {
	const calls: { method: string; arg: unknown }[] = [];
	const client = fakeClient(calls) as { cache?: ClientCache };
	const cache = new ClientCache(client as never, { storage });
	client.cache = cache;
	await cache.init({ skipBootstrap: true });
	cache.squareChats._add(
		createStruct("SquareChat", { squareChatMid: "m1", squareMid: "s1" }) as never,
	);
	return { cache, calls };
}

const settle = () => new Promise((r) => setTimeout(r, 10));

test("chat members enter as partials and are not persisted", async () => {
	const storage = new MemoryCacheStorage();
	const { cache } = await makeCache(storage);
	const members = await cache.fetchSquareChatMembers("m1");
	assert.equal(members.length, 2);
	assert.equal(members[0].partial, true);
	assert.equal(members[0].chatMids.includes("m1"), true);
	assert.equal(cache.squareMembers.byChat("m1").size, 2);
	// squareMid is seeded from the cached chat.
	assert.equal(cache.squareMembers.bySquare("s1").size, 2);
	await settle();
	assert.equal(await storage.getRecord("squareMembers", "p1"), undefined);
});

test("fetch completes a partial in place and persists only then", async () => {
	const storage = new MemoryCacheStorage();
	const { cache } = await makeCache(storage);
	const [member] = await cache.fetchSquareChatMembers("m1");
	const updates: { changed: ReadonlySet<string> }[] = [];
	cache.squareMembers.on("update", (_o, _n, changed) => updates.push({ changed }));

	const fetched = await member.fetch();
	assert.strictEqual(fetched, member);
	assert.equal(member.partial, false);
	assert.equal(member.displayName, "full-name");
	assert.equal(updates.length, 1);
	assert.equal(updates[0].changed.has("partial"), true);
	assert.equal(updates[0].changed.has("displayName"), true);
	await settle();
	const record = await storage.getRecord("squareMembers", "p1");
	assert.ok(record);
	assert.equal(
		(fromEnvelope(record.raw as ThriftEnvelope) as { displayName?: string }).displayName,
		"full-name",
	);
	assert.equal(cache.squareMembers.bySquare("s1").size, 2);
	// The other partial member is still not persisted.
	assert.equal(await storage.getRecord("squareMembers", "p2"), undefined);

	// Restore: only the completed member comes back, complete.
	const second = new ClientCache(fakeClient(), { storage });
	await second.init({ skipBootstrap: true });
	assert.equal(second.squareMembers.get("p1")?.partial, false);
	assert.equal(second.squareMembers.get("p1")?.displayName, "full-name");
	assert.equal(second.squareMembers.has("p2"), false);
});

test("manager fetchMany completes partials via getSquareMembers", async () => {
	const { cache, calls } = await makeCache();
	await cache.fetchSquareChatMembers("m1");
	const result = await cache.squareMembers.fetchMany(["p1", "p2"]);
	assert.equal(result.size, 2);
	assert.equal(result.get("p1")?.partial, false);
	assert.deepEqual(calls.filter((c) => c.method === "getSquareMembers").length, 1);
	// Complete members are not refetched.
	await cache.squareMembers.fetchMany(["p1", "p2"]);
	assert.deepEqual(calls.filter((c) => c.method === "getSquareMembers").length, 1);
});

test("kick/ban/setRole/block/approve call updateAttr APIs and patch", async () => {
	const { cache, calls } = await makeCache();
	const [member] = await cache.fetchSquareChatMembers("m1");
	await member.fetch();

	await member.setRole("CO_ADMIN");
	assert.equal(member.role, "CO_ADMIN");

	await member.block();
	assert.equal(member.isBlocked, true);
	const relationCall = calls.find((c) => c.method === "updateSquareMemberRelation");
	assert.deepEqual((relationCall?.arg as { request: unknown }).request, {
		squareMid: "s1",
		targetSquareMemberMid: "p1",
		updatedAttrs: [1],
		relation: { state: "BLOCKED", revision: 3n },
	});

	await member.kick();
	assert.equal(member.membershipState, "KICK_OUT");
	await member.ban();
	assert.equal(member.membershipState, "BANNED");

	const other = cache.squareMembers.get("p2")!;
	await other.approve();
	assert.equal(other.membershipState, "JOINED");
	assert.deepEqual(calls.find((c) => c.method === "approveSquareMembers")?.arg, {
		request: { squareMid: "s1", requestedMemberMids: ["p2"] },
	});
});

test("member events patch cached members only", async () => {
	const { cache } = await makeCache();
	await cache.fetchSquareChatMembers("m1");
	const updates: string[] = [];
	cache.squareMembers.on("update", (_o, n, changed) =>
		updates.push(`${n.mid}:${[...changed].join(",")}`),
	);
	cache.applySquareEvents(
		[
			createStruct("SquareEvent", {
				type: "NOTIFIED_UPDATE_SQUARE_MEMBER_PROFILE",
				payload: {
					notifiedUpdateSquareMemberProfile: {
						squareChatMid: "m1",
						squareMember: memberRaw("p1", { displayName: "renamed" }),
					},
				},
			}) as never,
			createStruct("SquareEvent", {
				// Unknown member: dropped, not cached.
				type: "NOTIFIED_UPDATE_SQUARE_MEMBER_PROFILE",
				payload: {
					notifiedUpdateSquareMemberProfile: {
						squareChatMid: "m1",
						squareMember: memberRaw("p-unknown"),
					},
				},
			}) as never,
			createStruct("SquareEvent", {
				type: "NOTIFIED_UPDATE_SQUARE_MEMBER_RELATION",
				payload: {
					notifiedUpdateSquareMemberRelation: {
						squareMid: "s1",
						myMemberMid: "p-self",
						targetSquareMemberMid: "p2",
						squareMemberRelation: { state: "BLOCKED", revision: 5 },
					},
				},
			}) as never,
		],
		"myEvents",
	);
	assert.equal(cache.squareMembers.get("p1")?.displayName, "renamed");
	assert.equal(cache.squareMembers.has("p-unknown"), false);
	assert.equal(cache.squareMembers.get("p2")?.isBlocked, true);
	assert.equal(
		updates.some((u) => u.startsWith("p1:") && u.includes("displayName")),
		true,
	);
	assert.equal(
		updates.some((u) => u.startsWith("p2:") && u.includes("isBlocked")),
		true,
	);
});
