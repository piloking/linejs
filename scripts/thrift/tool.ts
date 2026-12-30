// --input=path/to/file.thrift --thrift=path/to/out.ts --type=path/to/out.ts --struct=path/to/out.ts
//
// --input and --thrift must be given together (parse IDL, write schema).
// --type / --struct regenerate from the parsed schema when --input is
// given, otherwise from the committed packages/types/thrift.ts.
// Every flag needs a non-empty value; positionals are rejected.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs as nodeParseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { parseThrift } from "./parser.ts";
import { main as typedef } from "./gen_typedef.ts";
import { main as structTypes } from "./gen_struct_types.ts";
import { Thrift as _Thrift } from "../../packages/types/thrift.ts";

export interface ToolFlags {
	thrift?: string;
	type?: string;
	struct?: string;
	input?: string;
}

export function parseFlags(argv: string[]): ToolFlags {
	const { values, positionals } = nodeParseArgs({
		args: argv,
		options: {
			thrift: { type: "string", short: "T" },
			type: { type: "string", short: "t" },
			input: { type: "string", short: "i" },
			struct: { type: "string", short: "s" },
		},
		allowPositionals: true,
	});
	if (positionals.length) {
		throw new Error(`unexpected positional argument(s): ${positionals.join(", ")}`);
	}
	const flags = { ...(values as ToolFlags) };
	for (const [name, value] of Object.entries(flags)) {
		if (value === "") throw new Error(`--${name} needs a non-empty path`);
	}
	if ((flags.input === undefined) !== (flags.thrift === undefined)) {
		throw new Error("--input and --thrift must be given together");
	}
	if (!flags.input && !flags.type && !flags.struct) {
		throw new Error("nothing to do: pass --input/--thrift, --type, and/or --struct");
	}
	return flags;
}

/** Render thrift.ts in the committed format (LooseType header + parseEnum). */
export function renderThriftModule(thrift: unknown): string {
	return (
		"// oxlint-disable-next-line no-explicit-any\n" +
		"type LooseType = any;\n\n" +
		"export const Thrift: LooseType = " +
		JSON.stringify(thrift, null, "\t") +
		";\n" +
		"export function parseEnum(name: string, value: number | string): string | null {\n" +
		"\treturn (Thrift as LooseType)[name]?.[value] ?? null;\n" +
		"}\n"
	);
}

export function runTool(argv: string[]): void {
	const flags = parseFlags(argv);
	let Thrift = _Thrift;
	if (flags.input !== undefined && flags.thrift !== undefined) {
		console.log("parsing thrift...");
		Thrift = parseThrift(readFileSync(flags.input, "utf8"));
		writeFileSync(flags.thrift, renderThriftModule(Thrift));
	}
	if (flags.type !== undefined) {
		console.log("generating ts typedef...");
		typedef(Thrift, flags.type);
	}
	if (flags.struct !== undefined) {
		console.log("generating struct parser...");
		structTypes(Thrift, flags.struct);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		runTool(process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
