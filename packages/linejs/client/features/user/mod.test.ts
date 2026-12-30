import { assert, test } from "vite-plus/test";
import { assertRejects } from "../../../test/assert.ts";
import { User } from "./mod.ts";

function userClient(responses?: unknown[]) {
	const calls: unknown[] = [];
	const client = {
		base: {
			relation: {
				getContactsV3(opts: unknown) {
					calls.push(opts);
					return Promise.resolve({ responses: responses ?? [] });
				},
			},
		},
	};
	return { client: client as never, calls };
}

const fullRaw = {
	targetUserMid: "u1",
	targetProfileDetail: {
		profileName: "Alice",
		picturePath: "/pic",
		statusMessage: { content: "hello" },
	},
	friendDetail: { user: { overriddenName: "Ally", favoriteTime: 123, hidden: false } },
};

test("User partial — ID only, getters return defaults", () => {
	const user = User.partial("u1");
	assert.strictEqual(user.partial, true);
	assert.strictEqual(user.mid, "u1");
	assert.strictEqual(user.displayName, "");
	assert.strictEqual(user.profileName, "");
	assert.strictEqual(user.displayNameOverride, "");
	assert.strictEqual(user.picturePath, "");
	assert.strictEqual(user.statusMessage, "");
	assert.strictEqual(user.isFriend, false);
	assert.strictEqual(user.isBlocked, false);
	assert.strictEqual(user.isFavorite, false);
	assert.strictEqual(user.isHidden, false);
});

test("User getters — override wins over profile name", () => {
	const user = new User({ raw: fullRaw as never });
	assert.strictEqual(user.partial, false);
	assert.strictEqual(user.displayName, "Ally");
	assert.strictEqual(user.profileName, "Alice");
	assert.strictEqual(user.displayNameOverride, "Ally");
	assert.strictEqual(user.picturePath, "/pic");
	assert.strictEqual(user.statusMessage, "hello");
	assert.strictEqual(user.isFriend, true);
	assert.strictEqual(user.isFavorite, true);
	assert.strictEqual(user.isHidden, false);
});

test("User getters — legacy V2 flat fields", () => {
	const user = new User({
		raw: { targetUserMid: "u1", displayName: "Bob", picturePath: "/b" } as never,
	});
	assert.strictEqual(user.displayName, "Bob");
	assert.strictEqual(user.picturePath, "/b");
});

test("User._patch — field merge, changed props, completes partial", () => {
	const user = User.partial("u1");
	const changed = user._patch(fullRaw as never);
	assert.strictEqual(user.partial, false);
	assert.deepEqual(
		[...changed].sort(),
		[
			"displayName",
			"displayNameOverride",
			"isFavorite",
			"isFriend",
			"partial",
			"picturePath",
			"profileName",
			"statusMessage",
		].sort(),
	);

	// Absent fields keep old values under merge.
	const changed2 = user._patch({
		targetUserMid: "u1",
		targetProfileDetail: { profileName: "Alice2" },
	} as never);
	assert.deepEqual([...changed2].sort(), ["profileName"]);
	assert.strictEqual(user.displayName, "Ally");
	assert.strictEqual(user.picturePath, "/pic");
});

test("User.fetch — completes via relation.getContactsV3, same instance", async () => {
	const { client, calls } = userClient([{ targetUserMid: "u-other" }, fullRaw]);
	const user = User.partial("u1", client);
	const out = await user.fetch();
	assert.strictEqual(out, user);
	assert.strictEqual(user.partial, false);
	assert.strictEqual(user.displayName, "Ally");
	assert.deepEqual(calls, [{ mids: ["u1"] }]);
});

test("User.fetch — requires a client and a returned contact", async () => {
	await assertRejects(() => User.partial("u1").fetch(), /requires a Client/);
	const { client } = userClient([]);
	await assertRejects(() => User.partial("u1", client).fetch(), /no contact returned/);
});
