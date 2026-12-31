import { assert, test } from "vite-plus/test";
import { BaseClient } from "../../core/mod.ts";
import { Protocols, type NestedArray } from "../readwrite/declares.ts";
import { writeStruct, writeThrift } from "../readwrite/write.ts";
import {
	createStruct,
	decodeMessage,
	decodeStruct,
	encodeMessage,
	encodeStruct,
	fromEnvelope,
	fromPlain,
	type StructOf,
	ThriftList,
	ThriftMap,
	ThriftStruct,
} from "./mod.ts";

const hex = (data: Uint8Array): string =>
	Array.from(data)
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");

// Message-shaped payload exercising enum, i64, map, binary list,
// an unknown fid (999, string) and an unknown ttype (16 UUID).
function messageBytes(protocol: (typeof Protocols)[3 | 4]): Uint8Array {
	const nested = [
		[11, 1, "u123"],
		[8, 3, 2], // toType: MIDType.GROUP
		[10, 5, 1735689600000n], // createdTime
		[11, 10, "hello"],
		[8, 15, 0], // contentType: ContentType.NONE
		[13, 18, [11, 11, { KEY: "value" }]], // contentMetadata
		[15, 20, [11, [Uint8Array.of(1, 2, 3), Uint8Array.of(0xff, 0xfe)]]], // chunks
		[11, 999, "unknown-field"],
		[16, 1000, Uint8Array.from({ length: 16 }, (_, i) => i)], // UUID ttype
	] as unknown as NestedArray;
	return writeStruct(nested, protocol);
}

test("thrift-object — read/write round trip is byte-identical (compact + binary)", () => {
	for (const protocol of [Protocols[4], Protocols[3]]) {
		const bytes = messageBytes(protocol);
		const msg = decodeStruct(bytes, "Message", protocol);
		assert.deepEqual(hex(encodeStruct(msg, protocol)), hex(bytes));
	}
});

test("thrift-object — fname and fid access read and write the same field", () => {
	const msg = decodeStruct(messageBytes(Protocols[4]), "Message", Protocols[4]) as ThriftStruct & {
		text?: string;
		10?: string;
		createdTime?: bigint;
		toType?: string;
	};
	assert.strictEqual(msg.text, "hello");
	assert.strictEqual(msg[10], "hello");
	assert.strictEqual(msg.$get("text"), "hello");
	assert.strictEqual(msg.$get(10), "hello");
	// i64 is always bigint; enum is the name string.
	assert.strictEqual(msg.createdTime, 1735689600000n);
	assert.strictEqual(msg.toType, "GROUP");
	assert.strictEqual(msg.$ttype("text"), 11);
	assert.strictEqual(msg.$ttype(5), 10);
	assert.strictEqual(msg.$structName, "Message");
	assert.strictEqual(msg.$dirty, false);

	msg.text = "world";
	assert.strictEqual(msg[10], "world");
	assert.strictEqual(msg.$dirty, true);
	msg[10] = "again";
	assert.strictEqual(msg.text, "again");
	msg.$set(10, undefined);
	assert.strictEqual(msg.text, undefined);
	assert.strictEqual(msg.$has(10), false);
});

test("thrift-object — free fid access for 0..255, unknown fids included", () => {
	const msg = decodeStruct(messageBytes(Protocols[4]), "Message", Protocols[4]);
	// Absent fids read undefined, Array-hole style.
	assert.strictEqual(msg[0], undefined);
	assert.strictEqual(msg[201], undefined);
	assert.strictEqual(201 in msg, true);
	assert.deepEqual(Object.keys(msg), []);
	// Unknown fid inside the range is readable by index once present.
	msg.$set(200, "x", { ttype: 11 });
	assert.strictEqual(msg[200], "x");
	// Writing an unknown fid by index still needs an explicit ttype.
	assert.throws(() => {
		msg[202] = "y";
	});
	// Known fid writes through the index setter.
	msg[10] = "via-index";
	assert.strictEqual(msg.$get("text"), "via-index");
	// Above 255 there is no accessor; $get is the way in.
	msg.$set(256, "z", { ttype: 11 });
	assert.strictEqual(msg[256], undefined);
	assert.strictEqual(msg.$get(256), "z");
});

test("thrift-object — unknown fid/ttype are retained and visible", () => {
	const msg = decodeStruct(messageBytes(Protocols[4]), "Message", Protocols[4]);
	const unknown = msg.$field(999);
	assert.strictEqual(unknown?.ttype, 11);
	assert.strictEqual(unknown?.name, undefined);
	// Unknown ttype-11 fields keep bytes; asString decodes on demand.
	assert.instanceOf(unknown?.value, Uint8Array);
	assert.strictEqual(unknown?.asString(), "unknown-field");
	const uuid = msg.$field(1000);
	assert.strictEqual(uuid?.ttype, 16);
	assert.deepEqual([...(uuid?.value as Uint8Array)], [...Array(16).keys()]);
	// Wire order is preserved in $fields().
	assert.deepEqual(
		msg.$fields().map((f) => f.fid),
		[1, 3, 5, 10, 15, 18, 20, 999, 1000],
	);
	// Setting an unknown fid requires an explicit ttype.
	assert.throws(() => msg.$set(1001, "x"));
	msg.$set(1001, "x", { ttype: 11 });
	assert.strictEqual(msg.$field(1001)?.asString(), "x");
});

test("thrift-object — containers are ThriftList/ThriftMap subclasses", () => {
	const msg = decodeStruct(messageBytes(Protocols[4]), "Message", Protocols[4]) as ThriftStruct & {
		contentMetadata?: ThriftMap<string, string>;
		chunks?: ThriftList<Uint8Array>;
	};
	assert.instanceOf(msg.contentMetadata, ThriftMap);
	assert.strictEqual(msg.contentMetadata?.get("KEY"), "value");
	assert.strictEqual(msg.contentMetadata?.$ktype, 11);
	assert.instanceOf(msg.chunks, ThriftList);
	assert.strictEqual(msg.chunks?.$kind, "list");
	assert.deepEqual([...(msg.chunks?.[1] ?? [])], [0xff, 0xfe]);
	// Child mutation marks the parent dirty.
	msg.$markClean();
	msg.contentMetadata?.set("K2", "v2");
	assert.strictEqual(msg.$dirty, true);
});

test("thrift-object — envelope round trip keeps ttype/order/unknown", () => {
	const msg = decodeStruct(messageBytes(Protocols[3]), "Message", Protocols[3]);
	const envelope = JSON.parse(JSON.stringify(msg)) as Parameters<typeof fromEnvelope>[0];
	assert.strictEqual(envelope.$thrift, 1);
	assert.strictEqual(envelope.struct, "Message");
	const restored = fromEnvelope(envelope);
	assert.strictEqual(restored.$equals(msg), true);
	assert.deepEqual(hex(encodeStruct(restored, Protocols[3])), hex(encodeStruct(msg, Protocols[3])));
	assert.strictEqual(restored.$get("createdTime"), 1735689600000n);
});

test("thrift-object — create/fromPlain with init object, plain view", () => {
	const profile = createStruct("Profile", {
		mid: "u123",
		displayName: "Alice",
		allowSearchByUserid: true,
	});
	assert.strictEqual(profile.displayName, "Alice");
	assert.strictEqual(profile[20], "Alice");
	assert.strictEqual(profile.$dirty, false);
	assert.deepEqual(profile.$toPlain(), {
		mid: "u123",
		displayName: "Alice",
		allowSearchByUserid: true,
	});
	// Unknown plain fields are rejected, not guessed.
	assert.throws(() => fromPlain("Profile", { noSuchField: 1 }));
	// Nested plain struct + enum by name.
	const msg = createStruct("Message", {
		text: "hi",
		toType: "USER",
		contentMetadata: { A: "1" },
		location: { latitude: 35.0, longitude: 139.0 },
	});
	assert.strictEqual(msg.$get("toType"), "USER");
	assert.instanceOf(msg.$get("location"), ThriftStruct);
	const bytes = encodeStruct(msg, Protocols[4]);
	const back = decodeStruct(bytes, "Message", Protocols[4]);
	assert.strictEqual(back.$equals(msg), true);
});

test("thrift-object — Like-typed init rebuilds a real instance", () => {
	const profile = createStruct("Profile", { mid: "u123", displayName: "Alice" });
	// Typed only as the structural interface (no private fields):
	// createStruct/fromPlain accept it and return a real instance.
	const like: StructOf<"Profile"> = profile;
	const copy = createStruct("Profile", like);
	assert.instanceOf(copy, ThriftStruct);
	assert.notStrictEqual(copy, profile);
	assert.strictEqual(copy.displayName, "Alice");
	// A foreign Like (not a ThriftStruct instance) rebuilds through
	// its envelope instead of reading as an empty plain object.
	const foreign = { $serialize: () => profile.$serialize() };
	const rebuilt = fromPlain("Profile", foreign as StructOf<"Profile">);
	assert.instanceOf(rebuilt, ThriftStruct);
	assert.strictEqual(rebuilt.displayName, "Alice");
	assert.strictEqual(rebuilt.$equals(profile), true);
});

test("thrift-object — duplicate fids and empty struct survive", () => {
	const nested = [
		[11, 10, "first"],
		[12, 11, [null]], // location: empty struct
		[11, 10, "second"],
	] as unknown as NestedArray;
	const bytes = writeStruct(nested, Protocols[4]);
	const msg = decodeStruct(bytes, "Message", Protocols[4]);
	assert.strictEqual(msg.$get(10), "second"); // last wins
	assert.deepEqual(
		msg.$fields().map((f) => f.fid),
		[10, 11, 10],
	);
	assert.deepEqual(hex(encodeStruct(msg, Protocols[4])), hex(bytes));
});

test("thrift-object — getProfile result decodes to a Profile instance", () => {
	const body = writeThrift(
		[
			[
				12,
				0,
				[
					[11, 1, "u123"],
					[11, 20, "Alice"],
					[2, 31, true],
				],
			],
		] as unknown as NestedArray,
		"getProfile",
		Protocols[4],
	);
	const decoded = decodeMessage(body, "getProfile_result", Protocols[4]);
	const profile = decoded.data.$get(0) as ThriftStruct & StructOf<"Profile">;
	assert.instanceOf(profile, ThriftStruct);
	assert.strictEqual(profile.$structName, "Profile");
	assert.strictEqual(profile.displayName, "Alice");
	assert.strictEqual(profile[20], "Alice");
	assert.strictEqual(profile.mid, "u123");
	// Re-encoding the whole result message is byte-identical
	// (modulo writeThrift's trailing STOP byte, present in both).
	assert.deepEqual(hex(encodeMessage(decoded.data, "getProfile", Protocols[4])), hex(body));
});

test("request returns ThriftStruct by default — getProfile is a Profile struct", async () => {
	const body = writeThrift(
		[
			[
				12,
				0,
				[
					[11, 1, "u123"],
					[11, 20, "Alice"],
				],
			],
		] as unknown as NestedArray,
		"getProfile",
		Protocols[4],
	);
	const makeClient = () =>
		new BaseClient({
			device: "DESKTOPWIN",
			fetch: () => Promise.resolve(new Response(new Uint8Array(body))),
		});

	const profile = await makeClient().request.request<ThriftStruct & StructOf<"Profile">>(
		[],
		"getProfile",
		4,
		true,
		"/S4",
		{},
		undefined,
		{ retry: false },
	);
	assert.instanceOf(profile, ThriftStruct);
	assert.strictEqual(profile.displayName, "Alice");
	assert.strictEqual(profile[20], "Alice");
	assert.strictEqual(profile.$structName, "Profile");
});
