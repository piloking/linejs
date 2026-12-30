import { assert, test } from "vite-plus/test";
import { createStruct } from "../object/mod.ts";

test("ReactionType writes paidReactionType at fid 2", () => {
	const reaction = createStruct("ReactionType", {
		paidReactionType: {
			productId: "123",
			emojiId: "456",
			resourceType: "STATIC",
			version: 1n,
		},
	});
	// Only the set field is emitted (the generated struct.ts emitted an
	// [8, 1, undefined] slot for the unset type field).
	assert.deepEqual(reaction.$toNestedArray(), [
		[
			12,
			2,
			[
				[11, 1, "123"],
				[11, 2, "456"],
				[8, 3, 1],
				[10, 4, 1n],
			],
		],
	]);
	assert.strictEqual(reaction.paidReactionType?.resourceType, "STATIC");
});

test("PaidReactionType maps ANIMATION resourceType", () => {
	const paid = createStruct("PaidReactionType", {
		productId: "1",
		emojiId: "2",
		resourceType: "ANIMATION",
		version: 2n,
	});
	assert.deepEqual(paid.$toNestedArray(), [
		[11, 1, "1"],
		[11, 2, "2"],
		[8, 3, 2],
		[10, 4, 2n],
	]);
});
