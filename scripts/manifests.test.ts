import { assert, test } from "vite-plus/test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// exports / publishConfig / jsr.json / vite pack entry must stay in sync;
// agent once shipped a dist file no export could reach.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packages = ["linejs", "types", "cli", "agent"];

function readJson(path: string): Record<string, any> {
	return JSON.parse(readFileSync(path, "utf8"));
}

for (const name of packages) {
	test(`${name}: manifest exports are consistent`, () => {
		const dir = join(root, "packages", name);
		const pkg = readJson(join(dir, "package.json"));
		const exportsMap: Record<string, unknown> = pkg.exports ?? {};
		// Source exports must point at existing files.
		for (const [subpath, target] of Object.entries(exportsMap)) {
			const file = typeof target === "string" ? target : (target as any)?.import;
			if (typeof file === "string" && !file.includes("*")) {
				assert.isOk(
					existsSync(join(dir, file)),
					`${name} exports[${subpath}] -> ${file} missing`,
				);
			}
		}
		// publishConfig exports must cover the same subpaths.
		const published: Record<string, unknown> | undefined = pkg.publishConfig?.exports;
		if (published) {
			assert.deepEqual(
				Object.keys(published).sort(),
				Object.keys(exportsMap).sort(),
				`${name} publishConfig.exports subpaths differ from exports`,
			);
		}
		// jsr.json exports must cover the same subpaths and exist.
		const jsrPath = join(dir, "jsr.json");
		if (existsSync(jsrPath)) {
			const jsr = readJson(jsrPath);
			assert.deepEqual(
				Object.keys(jsr.exports).sort(),
				Object.keys(exportsMap).sort(),
				`${name} jsr exports subpaths differ from package exports`,
			);
			for (const target of Object.values(jsr.exports) as string[]) {
				assert.isOk(existsSync(join(dir, target)), `${name} jsr target missing: ${target}`);
			}
		}
		// Every vite pack entry must be reachable from some export
		// (source path), so dist does not ship unreachable files.
		const vitePath = join(dir, "vite.config.ts");
		if (existsSync(vitePath) && Object.keys(exportsMap).length > 0) {
			const vite = readFileSync(vitePath, "utf8");
			const entryBlock = vite.match(/entry:\s*\{([\s\S]*?)\n\t\t\}/)?.[1] ?? "";
			const entries = [...entryBlock.matchAll(/:\s*"([^"]+\.ts)"/g)].map((m) => `./${m[1]}`);
			const targets = new Set(
				Object.values(exportsMap).map((t) =>
					typeof t === "string" ? t : (t as any)?.import,
				),
			);
			for (const entry of entries) {
				assert.isOk(
					targets.has(entry),
					`${name} vite entry ${entry} is not reachable from exports`,
				);
			}
		}
	});
}
