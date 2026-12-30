import { assert, test } from "vite-plus/test";
import { Protocols, type NestedArray } from "../readwrite/declares.ts";
import { writeStruct } from "../readwrite/write.ts";
import {
	createStruct,
	decodeMessage,
	decodeStruct,
	encodeStruct,
	fromEnvelope,
	fromPlain,
	reinterpretStruct,
	thriftEnumName,
	thriftEnumValue,
	ThriftList,
	ThriftMap,
	ThriftStruct,
} from "./mod.ts";

// Audit A-8/A-9/A-21: plain init validation, null deletion, unknown struct.
test("fromPlain validates types and struct name", () => {
	assert.throws(() => fromPlain("NoSuchStruct", {}));
	assert.throws(() => createStruct("Message", { text: 123 as never }));
	assert.throws(() => createStruct("Message", { location: "x" as never }));
	assert.throws(() => createStruct("Message", { toType: "NOPE" as never }));
	assert.throws(() => createStruct("Message", { contentMetadata: 123 as never }));
	assert.throws(() => createStruct("Message", { createdTime: true as never }));
	assert.throws(() => createStruct("Message", { createdTime: "123" as never }));
	assert.throws(() => createStruct("Message", { chunks: ["x", 1] as never }));
	const msg = createStruct("Message", { text: null as never, toType: "USER" });
	assert.equal(msg.$has("text"), false);
	msg.$set("text", "hi");
	msg.$set("text", null);
	assert.equal(msg.$has("text"), false);
});

// Audit A-10/A-11: $set ttype/fid validation.
test("$set validates fid and ttype", () => {
	const msg = createStruct("Message", { text: "hi" });
	assert.throws(() => msg.$set(1.5, "x", { ttype: 11 }));
	assert.throws(() => msg.$set(40000, "x", { ttype: 11 }));
	assert.throws(() => msg.$get("01"));
	assert.throws(() => msg.$set(999, [1, 2], { ttype: 15 }));
	assert.throws(() => msg.$set(999, { a: 1 }, { ttype: 12 }));
	assert.throws(() => msg.$set("text", 5, { ttype: 8 }));
	msg.$set(999, new ThriftList("list", 8, undefined, [1, 2]), { ttype: 15 });
	assert.deepEqual([...(msg.$get(999) as ThriftList<number>)], [1, 2]);
});

// Audit A-3/A-4: dirty propagation (shared child, fill, detach, deep clean).
test("dirty propagates from shared/filled children, not detached ones", () => {
	const child = createStruct("Location", { latitude: 1 });
	const a = createStruct("Message", { location: child });
	const b = createStruct("Message", { location: child });
	a.$markClean();
	b.$markClean();
	child.latitude = 2;
	assert.isTrue(a.$dirty);
	assert.isTrue(b.$dirty);

	const msg = createStruct("Message", { reactions: [] });
	const list = msg.$get("reactions") as ThriftList<ThriftStruct>;
	const reaction = createStruct("Reaction", {});
	list.fill(reaction, 0, 0);
	list.push(reaction);
	msg.$markClean();
	reaction.$set(1, "x", { ttype: 11 });
	assert.isTrue(msg.$dirty);

	const holder = createStruct("Message", { location: child });
	holder.$markClean();
	holder.$set("location", undefined);
	holder.$markClean();
	child.latitude = 3;
	assert.isFalse(holder.$dirty);
});

test("$markClean recurses through nested containers", () => {
	const inner = createStruct("Location", { latitude: 1 });
	const msg = new ThriftStruct(
		[
			{
				ttype: 15,
				fid: 1,
				value: new ThriftList("list", 15, undefined, [
					new ThriftList("list", 12, undefined, [inner]),
				]),
			},
			{
				ttype: 13,
				fid: 2,
				value: new ThriftMap(11, 15, undefined, [
					["k", new ThriftList("list", 12, undefined, [inner])],
				]),
			},
		],
		undefined,
	);
	inner.$set("latitude", 9);
	assert.isTrue(inner.$dirty);
	msg.$markClean();
	assert.isFalse(inner.$dirty);
	// fromPlain does not clean a pre-existing dirty child.
	const dirtyChild = createStruct("Location", { latitude: 1 });
	dirtyChild.latitude = 2;
	createStruct("Message", { location: dirtyChild });
	assert.isTrue(dirtyChild.$dirty);
});

// Audit A-5/A-6: envelope key types, -0, order-independent equals.
test("envelope preserves map key types and -0", () => {
	const map = new ThriftMap<unknown, string>(4, 11, undefined, [
		[Number.NaN, "nan"],
		[Infinity, "inf"],
		[-0, "negzero"],
	]);
	const holder = new ThriftStruct([{ ttype: 13, fid: 1, value: map }], undefined);
	const restored = fromEnvelope(JSON.parse(JSON.stringify(holder)));
	const restoredMap = restored.$get(1) as ThriftMap<unknown, string>;
	assert.equal(restoredMap.size, 3);
	assert.equal(restoredMap.get(Number.NaN), "nan");
	assert.equal(restoredMap.get(Infinity), "inf");
	assert.equal(restoredMap.get(-0), "negzero");

	const binaryKey = new ThriftStruct(
		[
			{
				ttype: 13,
				fid: 1,
				value: new ThriftMap(11, 8, undefined, [[Uint8Array.of(1, 2), 7]]),
			},
		],
		undefined,
	);
	const restoredBinary = fromEnvelope(JSON.parse(JSON.stringify(binaryKey)));
	const entries = [...(restoredBinary.$get(1) as ThriftMap<Uint8Array, number>)];
	assert.deepEqual([...entries[0][0]], [1, 2]);

	const negZero = createStruct("Location", { latitude: -0, longitude: 0 });
	const posZero = createStruct("Location", { latitude: 0, longitude: 0 });
	const roundTripped = fromEnvelope(JSON.parse(JSON.stringify(negZero)));
	assert.isTrue(Object.is(roundTripped.$get("latitude"), -0));
	assert.isFalse(negZero.$equals(posZero));
});

test("$equals ignores field and map entry order, normalizes enums", () => {
	const a = createStruct("Message", {
		text: "hi",
		toType: "USER",
		contentMetadata: { A: "1", B: "2" },
		location: { latitude: 1, longitude: 2 },
	});
	const b = new ThriftStruct([], "Message");
	b.$set("contentMetadata", { B: "2", A: "1" });
	b.$set("location", createStruct("Location", { longitude: 2, latitude: 1 }));
	b.$set("toType", 0); // MIDType.USER as number
	b.$set("text", "hi");
	assert.isTrue(a.$equals(b));
});

// Audit A-7/A-14: depth limit and trailing bytes.
test("decode rejects deep nesting and trailing bytes", () => {
	let nested: NestedArray = [[8, 1, 1]] as NestedArray;
	for (let i = 0; i < 100; i++) nested = [[12, 1, nested]] as NestedArray;
	const deep = writeStruct(nested, Protocols[4]);
	assert.isOk(decodeStruct(deep, undefined, Protocols[4]));
	// Hand-built 300-deep compact struct: fid1 struct delta header 0x1c x300, STOPs.
	const tooDeep = Uint8Array.from([...new Array(300).fill(0x1c), ...new Array(301).fill(0)]);
	assert.throws(() => decodeStruct(tooDeep, undefined, Protocols[4]), /too deep/);

	const msg = createStruct("Message", { text: "hi" });
	const bytes = encodeStruct(msg, Protocols[4]);
	// Trailing padding is tolerated by default (E2EE keychain);
	// strictTrailing rejects it.
	assert.isOk(decodeStruct(Uint8Array.from([...bytes, 0x15, 0x01]), "Message", Protocols[4]));
	assert.throws(() =>
		decodeStruct(Uint8Array.from([...bytes, 0x15, 0x01]), "Message", Protocols[4], {
			strictTrailing: true,
		}),
	);
	const cyclic = createStruct("Message", {});
	cyclic.$set(999, cyclic, { ttype: 12 });
	assert.throws(() => cyclic.$serialize(), /too deep/);
	assert.throws(() => encodeStruct(cyclic, Protocols[4]), /too deep/);
});

// Audit A-17: VOID captures on binary, compact encode throws.
test("VOID field round-trips on binary only", () => {
	const bytes = writeStruct([[1, 1, new Uint8Array(0)]] as unknown as NestedArray, Protocols[3]);
	const decoded = decodeStruct(bytes, undefined, Protocols[3]);
	assert.deepEqual([...(decoded.$get(1) as Uint8Array)], []);
	assert.deepEqual([...encodeStruct(decoded, Protocols[3])], [...bytes]);
	assert.throws(() => encodeStruct(decoded, Protocols[4]));
});

// Audit A-19: duplicate fid names both appear in $toPlain.
test("MentionableBot duplicate fid emits both names", () => {
	const bot = createStruct("MentionableBot", { profileImageObsHash: "h" });
	assert.equal(bot.$get("squareMid"), "h");
	const plain = bot.$toPlain();
	assert.equal(plain.profileImageObsHash, "h");
	assert.equal(plain.squareMid, "h");
});

// Audit A-20: envelope validation.
test("fromEnvelope rejects malformed envelopes", () => {
	assert.throws(() => fromEnvelope({ $thrift: 1, struct: 123, fields: [] } as never));
	assert.throws(() => fromEnvelope({ $thrift: 1, struct: "Message", fields: [[11, 10]] } as never));
	assert.throws(
		() => fromEnvelope({ $thrift: 1, struct: "Message", fields: [["x", "y", "z"]] } as never),
	);
	assert.throws(
		() => fromEnvelope({ $thrift: 1, struct: "Message", fields: [[15, 20, 42]] } as never),
	);
	// Legacy null field means absent.
	const msg = fromEnvelope({
		$thrift: 1,
		struct: "Message",
		fields: [[11, 10, null]],
	} as never);
	assert.equal(msg.$has(10), false);
});

// Audit A-22/A-26: reinterpret clone, clone independence, delete, enum helpers.
test("reinterpretStruct and $clone return independent instances", () => {
	const profile = createStruct("Profile", { mid: "u1", displayName: "A" });
	const again = reinterpretStruct(profile, "Profile");
	assert.notStrictEqual(again, profile);
	again.displayName = "B";
	assert.equal(profile.displayName, "A");
	const clone = profile.$clone();
	assert.isFalse(clone.$dirty);
	clone.displayName = "C";
	assert.equal(profile.displayName, "A");
	assert.isTrue(profile.$delete("displayName"));
	assert.equal(profile.displayName, undefined);
	assert.equal(thriftEnumValue("MIDType", "USER"), 0);
	assert.equal(thriftEnumValue("MIDType", "NOPE"), undefined);
	assert.equal(thriftEnumName("MIDType", 0), "USER");
});

// Audit A-34: $freeze.
test("$freeze blocks mutation of struct and children", () => {
	const msg = createStruct("Message", {
		text: "hi",
		location: { latitude: 1 },
		contentMetadata: { A: "1" },
	});
	msg.$freeze();
	assert.throws(() => {
		msg.text = "x";
	});
	assert.throws(() => msg.$delete("text"));
	const location = msg.$get("location") as ThriftStruct & { latitude?: number };
	assert.throws(() => {
		location.latitude = 2;
	});
	const metadata = msg.$get("contentMetadata") as ThriftMap<string, string>;
	assert.throws(() => metadata.set("B", "2"));
});

// Audit A-26: set kind and i64 map keys round-trip.
test("set kind and i64 map keys survive encode/envelope", () => {
	const holder = new ThriftStruct(
		[
			{ ttype: 14, fid: 1, value: new ThriftList("set", 8, undefined, [1, 2]) },
			{
				ttype: 13,
				fid: 2,
				value: new ThriftMap(10, 11, undefined, [[618946633287860670n, "v"]]),
			},
		],
		undefined,
	);
	const decoded = decodeStruct(encodeStruct(holder, Protocols[4]), undefined, Protocols[4]);
	assert.equal((decoded.$get(1) as ThriftList).$kind, "set");
	// Unnamed struct: ttype-11 map values stay bytes.
	assert.deepEqual(
		[...((decoded.$get(2) as ThriftMap<bigint, Uint8Array>).get(618946633287860670n) ?? [])],
		[0x76],
	);
	const restored = fromEnvelope(JSON.parse(JSON.stringify(holder)));
	assert.equal((restored.$get(2) as ThriftMap<bigint, string>).get(618946633287860670n), "v");
});

// decodeMessage tolerates trailing STOP padding only (A-14).
test("decodeMessage rejects non-zero trailing bytes", async () => {
	const { encodeMessage } = await import("./mod.ts");
	const msg = createStruct("Message", { text: "hi" });
	const bytes = encodeMessage(msg, "sendMessage", Protocols[4]);
	assert.equal(decodeMessage(bytes, "Message", Protocols[4]).data.$get("text"), "hi");
	assert.throws(() =>
		decodeMessage(Uint8Array.from([...bytes, 0x15]), "Message", Protocols[4]),
	);
});
