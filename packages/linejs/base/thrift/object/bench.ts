/**
 * Simple prototype benchmark: plain object vs ThriftStruct.
 * Run: node packages/linejs/base/thrift/object/bench.ts
 * (Node 24 type stripping; not part of the test suite.)
 */
import { Protocols, type NestedArray } from "../readwrite/declares.ts";
import { writeStruct } from "../readwrite/write.ts";
import { decodeStruct, type StructOf } from "./mod.ts";

const nested = [
	[11, 1, "u1234567890abcdef"],
	[11, 2, "c1234567890abcdef"],
	[8, 3, 2],
	[11, 4, "618946633287860670"],
	[10, 5, 1735689600000n],
	[10, 6, 1735689601000n],
	[11, 10, "hello world, this is a message body"],
	[2, 14, true],
	[8, 15, 0],
	[11, 17, "preview"],
	[13, 18, [11, 11, { KEY1: "v1", KEY2: "v2", KEY3: "v3" }]],
	[11, 21, "related-id"],
] as NestedArray;
const bytes = writeStruct(nested, Protocols[4]);
const plain = {
	from: "u1234567890abcdef",
	to: "c1234567890abcdef",
	toType: "GROUP",
	id: "618946633287860670",
	createdTime: 1735689600000n,
	deliveredTime: 1735689601000n,
	text: "hello world, this is a message body",
	hasContent: true,
	contentType: "NONE",
	contentPreview: "preview",
	contentMetadata: { KEY1: "v1", KEY2: "v2", KEY3: "v3" },
	relatedMessageId: "related-id",
};

function bench(name: string, iterations: number, fn: () => number): void {
	// Warm up, then take the best of 5 rounds.
	let sink = 0;
	for (let i = 0; i < iterations / 10; i++) sink += fn();
	let best = Infinity;
	for (let round = 0; round < 5; round++) {
		const start = performance.now();
		for (let i = 0; i < iterations; i++) sink += fn();
		best = Math.min(best, performance.now() - start);
	}
	const perOpUs = (best / iterations) * 1000;
	console.log(`${name}: ${perOpUs.toFixed(2)} us/op (sink=${sink})`);
}

const messages: StructOf<"Message">[] = Array.from({ length: 50 }, () =>
	decodeStruct(bytes, "Message", Protocols[4]),
) as StructOf<"Message">[];
const plains = Array.from({ length: 50 }, () => ({ ...plain }));

// DTO-style read: the same 12 fields x 50 messages on both sides;
// the struct side reads through fname accessors only.
bench("plain DTO read 50x12 fields", 2000, () => {
	let sum = 0;
	for (const p of plains) {
		sum +=
			p.from.length +
			p.to.length +
			p.toType.length +
			p.id.length +
			Number(p.createdTime % 1000n) +
			Number(p.deliveredTime % 1000n) +
			p.text.length +
			(p.hasContent ? 1 : 0) +
			p.contentType.length +
			p.contentPreview.length +
			Object.keys(p.contentMetadata).length +
			p.relatedMessageId.length;
	}
	return sum;
});
bench("struct DTO read 50x12 fields", 2000, () => {
	let sum = 0;
	for (const m of messages) {
		sum +=
			(m.from?.length ?? 0) +
			(m.to?.length ?? 0) +
			(String(m.toType ?? "").length) +
			(m.id?.length ?? 0) +
			Number((m.createdTime ?? 0n) % 1000n) +
			Number((m.deliveredTime ?? 0n) % 1000n) +
			(m.text?.length ?? 0) +
			(m.hasContent ? 1 : 0) +
			String(m.contentType ?? "").length +
			(m.contentPreview?.length ?? 0) +
			(m.contentMetadata?.size ?? 0) +
			(m.relatedMessageId?.length ?? 0);
	}
	return sum;
});

// Full traversal: entries vs $fields.
bench("plain Object.entries traversal 50", 2000, () => {
	let sum = 0;
	for (const p of plains) for (const [, v] of Object.entries(p)) sum += String(v).length;
	return sum;
});
bench("struct $fields traversal 50", 2000, () => {
	let sum = 0;
	for (const m of messages) for (const f of m.$fields()) sum += String(f.value).length;
	return sum;
});

// Construction from wire bytes + 1 field read (decode path).
bench("struct decode + 1 field", 20000, () => {
	const m = decodeStruct(bytes, "Message", Protocols[4]) as StructOf<"Message">;
	return m.text?.length ?? 0;
});
