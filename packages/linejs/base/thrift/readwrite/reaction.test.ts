import { assert, test } from "vite-plus/test";
import { PaidReactionType, ReactionType } from "./struct.ts";

test("ReactionType writes paidReactionType at fid 2", () => {
	assert.deepEqual(
		ReactionType({
			paidReactionType: {
				productId: "123",
				emojiId: "456",
				resourceType: "STATIC",
				version: 1n,
			},
		}),
		[
			[8, 1, undefined],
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
		],
	);
});

test("PaidReactionType maps ANIMATION resourceType", () => {
	assert.deepEqual(
		PaidReactionType({ productId: "1", emojiId: "2", resourceType: "ANIMATION", version: 2n }),
		[
			[11, 1, "1"],
			[11, 2, "2"],
			[8, 3, 2],
			[10, 4, 2n],
		],
	);
});
