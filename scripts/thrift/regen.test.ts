/**
 * @description Guard that `packages/types/line_types.ts`,
 *              `packages/types/struct_types.ts`, and
 *              `packages/linejs/base/thrift/readwrite/struct.ts` are exactly
 *              what the generators produce from `packages/types/thrift.ts`.
 *
 * Both files are generated but tracked, so nothing stops a hand edit from
 * landing in one of them. That used to happen: `Pb1_C13097n4.keyData` was
 * widened to `string | Uint8Array` by hand, the generator did not know the field
 * was Thrift `binary`, and the next APK sync silently reverted it — taking
 * E2EE key registration out of the type check with it. struct.ts had drifted the
 * other way and was missing a writer the schema had gained.
 *
 * A regeneration that is not a no-op means the schema and the committed
 * artefacts disagree; either re-run the generators or (if the difference is
 * intentional) teach the generators to produce it.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, test } from "vite-plus/test";
import { main as genTypedef } from "./gen_typedef.ts";
import { main as genStruct } from "./gen_struct.ts";
import { generateStructTypes, main as genStructTypes } from "./gen_struct_types.ts";
import { Thrift } from "../../packages/types/thrift.ts";
import { ThriftRenameParser } from "../../packages/linejs/base/thrift/rename/parser.ts";

const linejsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Format `paths` with the repo's own Vite+ formatter settings (tabs, double
 *  quotes, semicolons) from the root vite.config.ts. The generators emit
 *  deliberately sloppy source and the pipeline formats afterwards, so the
 *  committed files can only be compared post-fmt. `vp` runs from
 *  `packages/linejs` so relative paths keep their usual meaning; the fmt
 *  settings themselves come from the workspace root. */
async function vpFmt(paths: string[]): Promise<void> {
	const result = spawnSync(
		process.platform === "win32" ? "pnpm.cmd" : "pnpm",
		["exec", "vp", "fmt", ...paths, "--write"],
		{
			cwd: resolve(linejsRoot, "packages/linejs"),
			encoding: "utf8",
		},
	);
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`vp fmt failed: ${result.stderr ?? ""}`);
	}
}

test("regenerating the Thrift artefacts on a clean tree is a no-op", async () => {
	const tmp = await mkdtemp(join(linejsRoot, ".regen-"));
	try {
		const genTypes = join(tmp, "line_types.ts");
		const genStructTypeFile = join(tmp, "struct_types.ts");
		const genWriters = join(tmp, "struct.ts");

		genTypedef(Thrift as Parameters<typeof genTypedef>[0], genTypes);
		genStructTypes(Thrift as Parameters<typeof genStructTypes>[0], genStructTypeFile);
		genStruct(Thrift as Parameters<typeof genStruct>[0], genWriters);
		await vpFmt([genTypes, genStructTypeFile, genWriters]);

		for (const [generated, committed] of [
			[genTypes, join(linejsRoot, "packages/types/line_types.ts")],
			[genStructTypeFile, join(linejsRoot, "packages/types/struct_types.ts")],
			[genWriters, join(linejsRoot, "packages/linejs/base/thrift/readwrite/struct.ts")],
		]) {
			const normalizeNewlines = (text: string) => text.replaceAll("\r\n", "\n");
			assert.deepEqual(
				normalizeNewlines(await readFile(generated, "utf8")),
				normalizeNewlines(await readFile(committed, "utf8")),
				`${committed} differs from what the generators produce — re-run\n` +
					`  node scripts/thrift/gen_typedef.ts\n` +
					`  node scripts/thrift/gen_struct_types.ts\n` +
					`  node scripts/thrift/gen_struct.ts\n` +
					`then \`pnpm exec vp fmt\`, or teach the generator to emit the hand edit.`,
			);
		}
	} finally {
		await rm(tmp, { recursive: true, force: true });
	}
});

test("thrift.ts binary markers survive into both generated artefacts", async () => {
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

	const writers = await readFile(
		join(linejsRoot, "packages/linejs/base/thrift/readwrite/struct.ts"),
		"utf8",
	);
	assert.isNotOk(writers.includes('from "node:buffer"'));
	assert.isOk(writers.includes("param.keyData as string | Uint8Array | undefined"));
	// Binary *containers* deliberately carry no cast: NestedArray's list/set/map
	// arms end in `unknown[]`, so the element type is unconstrained, while the
	// scalar arm is `string | Uint8Array | undefined` and PartialDeep breaks
	// Uint8Array
	// assignability. If someone narrows those arms, the type check will fail
	// here rather than in a generated file nobody reads.
	assert.isOk(writers.includes("[11, param.chunks]"));
	assert.isOk(writers.includes("[11, param.encryptedSharedKeys]"));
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

test("nested container specs generate recursive writers and rename", async () => {
	const tmp = await mkdtemp(join(linejsRoot, ".regen-"));
	try {
		const writersPath = join(tmp, "struct.ts");
		genStruct(
			{
				Inner: [{ fid: 1, name: "v", type: 11 }],
				Outer_args: [
					{ fid: 1, name: "grid", list: 15, elem: { list: "Inner" } },
					{
						fid: 2,
						name: "tiers",
						map: 13,
						key: 11,
						value: { map: "Inner", key: 11 },
					},
					{ fid: 3, name: "empty", struct: "Empty" },
				],
				Empty: [],
			} as Parameters<typeof genStruct>[0],
			writersPath,
		);
		const writers = await readFile(writersPath, "utf8");
		assert.include(writers, "[15, 1, [15, param.grid?.map(e=>[12, e&&(e).map(e1=>Inner(e1))])]]");
		assert.include(writers, "map(e=>[11, 12, map(Inner, e)], param.tiers)");
		// Empty structs keep the [null] sentinel (field header + STOP).
		assert.include(writers, 'return typeof param === "undefined" ? [] : [null]');
	} finally {
		await rm(tmp, { recursive: true, force: true });
	}

	const parser = new ThriftRenameParser();
	parser.def = Thrift as typeof parser.def;
	assert.deepEqual(
		parser.rename_thrift("GetAccessTokenResponse", {
			1: { a: ["x", "y"] },
			3: 42,
		}),
		{ queryParams: { a: ["x", "y"] }, expiresAtMillis: 42 },
	);
	assert.deepEqual(
		parser.rename_thrift("BeaconBackgroundNotification", {
			4: [[{ 1: "AND" }]],
		}).actionConditions.length,
		1,
	);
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

	assert.include(generated, 'export type Kind = "ALPHA" | "BETA";');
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
