/**
 * @description Guard that `packages/types/line_types.ts`,
 *              `packages/types/struct_types.ts` are exactly
 *              what the generators produce from `packages/types/thrift.ts`.
 *
 * The file is generated but tracked, so nothing stops a hand edit from
 * landing in it. That used to happen: `Pb1_C13097n4.keyData` was
 * widened to `string | Uint8Array` by hand, the generator did not know the field
 * was Thrift `binary`, and the next APK sync silently reverted it — taking
 * E2EE key registration out of the type check with it.
 *
 * A regeneration that is not a no-op means the schema and the committed
 * artefacts disagree; either re-run the generators or (if the difference is
 * intentional) teach the generators to produce it.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, test } from "vite-plus/test";
import { main as genTypedef } from "./gen_typedef.ts";
import { generateStructTypes, main as genStructTypes } from "./gen_struct_types.ts";
import { Thrift } from "../../packages/types/thrift.ts";
import { createStruct } from "../../packages/linejs/base/thrift/mod.ts";

const linejsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Format `paths` with the repo's own Vite+ formatter settings (tabs, double
 *  quotes, semicolons) from the root vite.config.ts. The generators emit
 *  deliberately sloppy source and the pipeline formats afterwards, so the
 *  committed files can only be compared post-fmt. `vp` runs from
 *  `packages/linejs` so relative paths keep their usual meaning; the fmt
 *  settings themselves come from the workspace root. */
async function vpFmt(paths: string[]): Promise<void> {
	// Prefer the workspace-local vp binary; pnpm may not be on PATH.
	const localVp = join(linejsRoot, "node_modules/.bin/vp");
	const result = spawnSync(localVp, ["fmt", ...paths, "--write"], {
		cwd: resolve(linejsRoot, "packages/linejs"),
		encoding: "utf8",
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`vp fmt failed: ${result.stdout ?? ""}\n${result.stderr ?? ""}`);
	}
}

test("regenerating the Thrift artefacts on a clean tree is a no-op", async () => {
	const tmp = await mkdtemp(join(tmpdir(), "linejs-regen-"));
	try {
		const genTypes = join(tmp, "line_types.ts");
		const genStructTypeFile = join(tmp, "struct_types.ts");

		genTypedef(Thrift as Parameters<typeof genTypedef>[0], genTypes);
		genStructTypes(Thrift as Parameters<typeof genStructTypes>[0], genStructTypeFile);
		await vpFmt([genTypes, genStructTypeFile]);

		for (const [generated, committed] of [
			[genTypes, join(linejsRoot, "packages/types/line_types.ts")],
			[genStructTypeFile, join(linejsRoot, "packages/types/struct_types.ts")],
		]) {
			const normalizeNewlines = (text: string) => text.replaceAll("\r\n", "\n");
			assert.deepEqual(
				normalizeNewlines(await readFile(generated, "utf8")),
				normalizeNewlines(await readFile(committed, "utf8")),
				`${committed} differs from what the generators produce — re-run\n` +
					`  node scripts/thrift/gen_typedef.ts\n` +
					`  node scripts/thrift/gen_struct_types.ts\n` +
					`then \`pnpm exec vp fmt\`, or teach the generator to emit the hand edit.`,
			);
		}
	} finally {
		await rm(tmp, { recursive: true, force: true });
	}
});

test("thrift.ts binary markers survive into the generated typedefs", async () => {
	// The regression that motivated the marker: a Thrift `binary` field is
	// ttype STRING on the wire, so nothing but this flag distinguishes it.
	const binaryFields = Object.entries(Thrift)
		.filter(([, v]) => Array.isArray(v))
		.flatMap(([name, v]) =>
			(v as Array<{ name: string; binary?: boolean }>)
				.filter((f) => f.binary)
				.map((f) => `${name}.${f.name}`),
		);
	assert.isOk(binaryFields.length > 0, "expected at least one binary field declared in thrift.ts");

	const types = await readFile(join(linejsRoot, "packages/types/line_types.ts"), "utf8");
	assert.isOk(types.includes("keyData: string | Uint8Array;"));

	// The v4 surface is stricter: binary is bytes only, under both the
	// field name and the fid key, and binary containers are lists of
	// bytes.
	const structTypes = await readFile(join(linejsRoot, "packages/types/struct_types.ts"), "utf8");
	assert.isOk(structTypes.includes("keyData?: Uint8Array;"));
	assert.isOk(structTypes.includes("chunks?: ThriftListLike<Uint8Array>;"));
});

test("census merge keeps obfuscated-name types lookup-able", () => {
	// AddFriendTracking fid 3 trackingMetaV2 (union mh7_e, fid 10
	// urlScheme) only exists in the APK census; the name-unresolved
	// union must survive under its descriptor name.
	const tracking = (Thrift as any).AddFriendTracking as any[];
	assert.deepEqual(
		tracking.find((f) => f.fid === 3),
		{ fid: 3, name: "trackingMetaV2", struct: "mh7_e" },
	);
	const union = (Thrift as any).mh7_e as any[];
	assert.equal(union.find((f) => f.fid === 10)?.name, "urlScheme");
});

test("fid-keyed objects convert to named structs (nested containers)", () => {
	// Fid-keyed init is the TMoreCompact sync path's replacement for
	// the deleted rename parser.
	const token = createStruct("GetAccessTokenResponse", {
		1: { a: ["x", "y"] },
		3: 42,
	});
	assert.deepEqual(Object.fromEntries(token.queryParams as Map<string, string[]>), {
		a: ["x", "y"],
	});
	assert.deepEqual(token.expiresAtMillis, 42n);

	const beacon = createStruct("BeaconBackgroundNotification", {
		4: [[{ 1: "AND" }]],
	});
	assert.deepEqual(beacon.actionConditions.length, 1);
});

test("struct_types generator maps scalars, containers, enums, and unknown refs", () => {
	const generated = generateStructTypes({
		Kind: { "0": "ALPHA", "1": "BETA" },
		Inner: [{ fid: 1, name: "v", type: 11 }],
		Outer_args: [
			{ fid: 1, name: "kind", struct: "Kind" },
			{ fid: 2, name: "when", type: 10 },
			{ fid: 3, name: "blob", type: 11, binary: true },
			{ fid: 4, name: "items", list: "Inner" },
			{ fid: 5, name: "grid", list: 15, elem: { list: "Inner" } },
			{ fid: 6, name: "byId", map: "Inner", key: 10 },
			{ fid: 7, name: "tiers", map: 13, key: 11, value: { map: "Inner", key: 11 } },
			{ fid: 8, name: "mystery", struct: "NotInSchema" },
			{ fid: 9, name: "toJSON", type: 11 },
			{ fid: 10, name: "first", type: 11 },
			{ fid: 10, name: "second", type: 8 },
		],
		Empty: [],
	} as Parameters<typeof generateStructTypes>[0]);

	assert.include(generated, 'export type Kind = "ALPHA" | "BETA" | number;');
	assert.include(generated, "export interface Outer_argsStruct extends ThriftStructLike {");
	assert.include(generated, "kind?: Kind;");
	assert.include(generated, "1?: Kind;");
	assert.include(generated, "when?: bigint;");
	assert.include(generated, "blob?: Uint8Array;");
	assert.include(generated, "items?: ThriftListLike<InnerStruct>;");
	assert.include(generated, "grid?: ThriftListLike<ThriftListLike<InnerStruct>>;");
	assert.include(generated, "byId?: ThriftMapLike<bigint, InnerStruct>;");
	assert.include(generated, "tiers?: ThriftMapLike<string, ThriftMapLike<string, InnerStruct>>;");
	// Dangling type references degrade to unknown instead of breaking
	// generation.
	assert.include(generated, "mystery?: unknown;");
	// Reserved field names get no fname key (the runtime defines no
	// accessor for them, and toJSON would clash with the base), but
	// the fid key remains.
	assert.notInclude(generated, "toJSON?: string;");
	assert.include(generated, "9?: string;");
	// Duplicate fids collapse to one key with the union of types.
	assert.include(generated, "first?: string;");
	assert.include(generated, "second?: number;");
	assert.include(generated, "10?: string | number;");
	assert.include(generated, "export interface EmptyStruct extends ThriftStructLike {}");
	assert.include(generated, "Outer_args: Outer_argsStruct;");
	assert.include(
		generated,
		"export type StructOf<N extends StructName> = ThriftStructRegistry[N];",
	);
});

test("struct_types generator rejects name collisions and non-identifiers", () => {
	assert.throws(
		() =>
			generateStructTypes({
				Foo: [{ fid: 1, name: "v", type: 11 }],
				FooStruct: { "0": "A" },
				FooStructEnum: { "0": "B" },
			} as Parameters<typeof generateStructTypes>[0]),
		/collision/,
	);
	assert.throws(
		() =>
			generateStructTypes({
				"bad-name": [{ fid: 1, name: "v", type: 11 }],
			} as Parameters<typeof generateStructTypes>[0]),
		/not a valid identifier/,
	);
	// Duplicate field names: last wins (runtime accessor overwrite).
	const generated = generateStructTypes({
		Dup: [
			{ fid: 1, name: "v", type: 11 },
			{ fid: 2, name: "v", type: 8 },
		],
	} as Parameters<typeof generateStructTypes>[0]);
	assert.include(generated, "v?: number;");
	assert.notInclude(generated, "v?: string;");
});

test("BASE_BLOCK mirrors the runtime ThriftStruct public API", async () => {
	const structTypes = await readFile(join(linejsRoot, "packages/types/struct_types.ts"), "utf8");
	const profile = createStruct("Profile", { mid: "u1" }) as unknown as Record<string, unknown>;
	for (const member of [
		"$get",
		"$set",
		"$has",
		"$delete",
		"$field",
		"$fields",
		"$ttype",
		"$clone",
		"$equals",
		"$toPlain",
		"$toNestedArray",
		"$serialize",
		"toJSON",
		"$markClean",
		"$sortFieldsByFid",
	]) {
		assert.equal(typeof profile[member], "function", `runtime missing ${member}`);
		assert.include(structTypes, `${member}(`, `struct_types missing ${member}`);
	}
});
