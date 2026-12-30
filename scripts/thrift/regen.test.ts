/**
 * @description Guard that `packages/types/line_types.ts` is exactly
 *              what the generator produces from `packages/types/thrift.ts`.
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
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, test } from "vite-plus/test";
import { main as genTypedef } from "./gen_typedef.ts";
import { Thrift } from "../../packages/types/thrift.ts";
import { structFromFidObject } from "../../packages/linejs/base/thrift/mod.ts";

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

		genTypedef(Thrift as Parameters<typeof genTypedef>[0], genTypes);
		await vpFmt([genTypes]);

		const committed = join(linejsRoot, "packages/types/line_types.ts");
		const normalizeNewlines = (text: string) => text.replaceAll("\r\n", "\n");
		assert.deepEqual(
			normalizeNewlines(await readFile(genTypes, "utf8")),
			normalizeNewlines(await readFile(committed, "utf8")),
			`${committed} differs from what the generator produces — re-run\n` +
				`  node scripts/thrift/gen_typedef.ts\n` +
				`then \`pnpm exec vp fmt\`, or teach the generator to emit the hand edit.`,
		);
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
	// structFromFidObject is the TMoreCompact sync path's replacement for
	// the deleted rename parser.
	const token = structFromFidObject("GetAccessTokenResponse", {
		1: { a: ["x", "y"] },
		3: 42,
	});
	assert.deepEqual(Object.fromEntries(token.queryParams as Map<string, string[]>), {
		a: ["x", "y"],
	});
	assert.deepEqual(token.expiresAtMillis, 42n);

	const beacon = structFromFidObject("BeaconBackgroundNotification", {
		4: [[{ 1: "AND" }]],
	});
	assert.deepEqual(beacon.actionConditions.length, 1);
});
