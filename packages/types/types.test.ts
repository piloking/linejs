import { assert, test } from "vite-plus/test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { enums } from "./line_types.ts";
import { parseEnum, Thrift } from "./thrift.ts";

const here = dirname(fileURLToPath(import.meta.url));

test("parseEnum returns null for unknown enum/value instead of throwing", () => {
	assert.deepEqual(parseEnum("NoSuchEnum", 0), null);
	assert.deepEqual(parseEnum("ContentType", 999999), null);
	assert.deepEqual(parseEnum("ContentType", 0), "NONE");
});

test("enums object agrees with the thrift schema for sampled enums", () => {
	const schema = Thrift as Record<string, Record<string, string>>; // value -> name
	for (const name of ["ContentType", "MIDType", "MessageReactionType"]) {
		const fromEnums = (enums as Record<string, Record<string, number>>)[name];
		assert.isOk(fromEnums, `enums.${name} missing`);
		for (const [key, value] of Object.entries(fromEnums)) {
			assert.deepEqual(schema[name]?.[String(value)], key, `${name}.${key}`);
		}
	}
});

test("package exports point at files that exist", () => {
	const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
	for (const target of Object.values(pkg.exports) as string[]) {
		assert.isOk(existsSync(join(here, target)), `exports target missing: ${target}`);
	}
	const jsr = JSON.parse(readFileSync(join(here, "jsr.json"), "utf8"));
	for (const target of Object.values(jsr.exports) as string[]) {
		assert.isOk(existsSync(join(here, target)), `jsr exports target missing: ${target}`);
	}
});
