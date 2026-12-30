/**
 * @description Generate linejs service modules from `endpoints.json`.
 *
 * `endpoints.json` is linejs's own service-catalog manifest — a map from
 * `ServiceName` (e.g. `TalkService`, `ShopService`) to `{ endpoint,
 * protocolType, methods? }`. It is the canonical source of truth for
 * which RPC endpoints a service exposes, and replaces an earlier
 * dependency on CHRLINE-Patch's Python service files. The
 * APK sync tooling (scripts/apk/) can suggest additions, but humans
 * hold the merge bit.
 *
 * For each service in the manifest the generator emits a TypeScript
 * wrapper at `packages/linejs/base/service/<short>/mod.ts` where each
 * method routes through `client.request.request`. A method is included
 * only when `<method>_args` and `<method>_result` exist in linejs's
 * Thrift schema (`packages/types/thrift.ts`), so the generated code
 * type-checks against the published types package.
 *
 * Manifest entries must carry an explicit `"methods": [...]` list
 * (hand-written SKIP_LIST entries are exempt). A missing list is an
 * error, not "every RPC in the schema" — that default once turned a
 * forgotten field into a wrapper exposing all 487 methods.
 *
 * Hand-written services in the SKIP_LIST below are not overwritten — re-
 * running the generator is safe.
 *
 * Usage:
 *   node scripts/services/gen_services.ts [--apply]
 *                                        [--service <Name>]
 *                                        [--manifest <path>]
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));

interface Args {
	apply: boolean;
	manifest: string;
	serviceFilter: Set<string> | null;
}

export function parseArgs(argv: string[]): Args {
	const out: Args = { apply: false, manifest: "", serviceFilter: null };
	const filter = new Set<string>();
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		switch (a) {
			case "--apply":
				out.apply = true;
				break;
			case "--manifest": {
				const value = argv[++i];
				if (!value || value.startsWith("--")) throw new Error("--manifest needs a path");
				out.manifest = value;
				break;
			}
			case "--service": {
				const value = argv[++i];
				if (!value || value.startsWith("--")) throw new Error("--service needs a name");
				filter.add(value);
				break;
			}
			default:
				throw new Error(`unknown arg: ${a}`);
		}
	}
	if (filter.size > 0) out.serviceFilter = filter;
	return out;
}

interface EndpointEntry {
	endpoint: string;
	protocolType: number;
	/** Optional whitelist of method names to emit. If absent, emits every
	 *  RPC whose `<m>_args` exists in the Thrift schema. */
	methods?: string[];
}
type EndpointManifest = Record<string, EndpointEntry>;

/** Services owned by hand-written modules. Re-running the generator
 *  never overwrites these — their behaviour is non-trivial (custom
 *  error handling, batched send, etc.) and the generated template
 *  would lose detail. */
const SKIP_LIST = new Set([
	"AuthService",
	"CallService",
	"ChannelService",
	"LiffService",
	"RelationService",
	"SquareBotService",
	"SquareLiveTalkService",
	"SquareService",
	"TalkService",
]);

const DIR_OVERRIDES: Record<string, string> = {
	SquareLiveTalkService: "livetalk",
};

export function shortDirName(serviceClassName: string): string {
	return DIR_OVERRIDES[serviceClassName] ?? serviceClassName.replace(/Service$/, "").toLowerCase();
}

export function validateManifest(manifest: EndpointManifest): void {
	for (const [name, entry] of Object.entries(manifest)) {
		if (!/^[A-Z]\w*$/.test(name)) throw new Error(`invalid service name: ${name}`);
		if (!entry || typeof entry.endpoint !== "string" || /["\\\s]/.test(entry.endpoint)) {
			throw new Error(`${name}: invalid endpoint`);
		}
		if (!Number.isInteger(entry.protocolType)) {
			throw new Error(`${name}: protocolType must be an integer`);
		}
		if (entry.methods !== undefined) {
			const seen = new Set<string>();
			for (const method of entry.methods) {
				if (!/^[a-z]\w*$/.test(method) || method === "constructor") {
					throw new Error(`${name}: invalid method name: ${method}`);
				}
				if (seen.has(method)) throw new Error(`${name}: duplicate method: ${method}`);
				seen.add(method);
			}
		} else if (!SKIP_LIST.has(name)) {
			throw new Error(`${name}: manifest entry needs an explicit "methods" list`);
		}
	}
}

interface FieldRec {
	fid: number;
}

function hasSuccessField(schemaName: string, thrift: Record<string, unknown>): boolean {
	const entry = thrift[`${schemaName}_result`];
	if (!Array.isArray(entry)) return false;
	return (entry as FieldRec[]).some((f) => f.fid === 0);
}

export function emitModule(
	serviceClassName: string,
	entry: EndpointEntry,
	thrift: Record<string, unknown>,
	knownMethods: Map<string, string>,
): { content: string; included: string[]; skipped: string[] } {
	const candidates = entry.methods ?? [];
	const included: string[] = [];
	const skipped: string[] = [];
	for (const m of candidates) {
		if (knownMethods.has(m)) included.push(m);
		else skipped.push(m);
	}

	const methodBodies = included
		.map((name) => {
			const schema = knownMethods.get(name)!;
			const hasSuccess = hasSuccessField(schema, thrift);
			const ret = hasSuccess ? `LINETypes.${schema}_result["success"]` : "void";
			return `	async ${name}(
		param: Parameters<typeof LINEStruct.${schema}_args>[0] = {} as Parameters<
			typeof LINEStruct.${schema}_args
		>[0],
		requestOptions: ServiceRequestOptions = {},
	): Promise<${ret}> {
		return await this.client.request.request(
			LINEStruct.${schema}_args(param),
			"${name}",
			this.protocolType,
			true,
			this.requestPath,
			requestOptions.headers ?? {},
			requestOptions.timeout ?? this.client.config?.timeout,
			{ ...requestOptions, expectSuccess: ${hasSuccess} },
		);
	}`;
		})
		.join("\n\n");

	const content = `// Generated by scripts/services/gen_services.ts from
// scripts/services/endpoints.json.  Edit the manifest (and re-run the
// generator) to change the wrapped method list.  Hand edits to this
// file are overwritten on the next --apply; hand-written services
// live in the generator's SKIP_LIST and are never emitted.
import { type BaseClient } from "../../core/mod.ts";
import type { ProtocolKey } from "../../thrift/mod.ts";
import type { BaseService, ServiceRequestOptions } from "../types.ts";
import { LINEStruct } from "../../thrift/mod.ts";
import type * as LINETypes from "@evex-dev/linejs-types";

export class ${serviceClassName} implements BaseService {
	client: BaseClient;
	protocolType: ProtocolKey = ${entry.protocolType};
	requestPath = "${entry.endpoint}";
	constructor(client: BaseClient) {
		this.client = client;
	}

${methodBodies}
}
`;
	return { content, included, skipped };
}

async function loadThrift(linejsRoot: string): Promise<Record<string, unknown>> {
	const thriftPath = `${linejsRoot}/packages/types/thrift.ts`;
	const mod = await import(pathToFileURL(thriftPath).href);
	return mod.Thrift as Record<string, unknown>;
}

async function findLinejsRoot(): Promise<string> {
	const here = scriptDir;
	let cur = here;
	while (true) {
		try {
			await stat(`${cur}/pnpm-workspace.yaml`);
			return cur;
		} catch {
			const parent = pathResolve(cur, "..");
			if (parent === cur) throw new Error("could not locate linejs root");
			cur = parent;
		}
	}
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const linejsRoot = await findLinejsRoot();
	const manifestPath = args.manifest
		? pathResolve(args.manifest)
		: `${linejsRoot}/scripts/services/endpoints.json`;
	const outRoot = `${linejsRoot}/packages/linejs/base/service`;

	console.log(`linejs root: ${linejsRoot}`);
	console.log(`manifest:    ${manifestPath}`);

	const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as EndpointManifest;
	validateManifest(manifest);
	if (args.serviceFilter) {
		for (const wanted of args.serviceFilter) {
			const known = Object.keys(manifest).some(
				(name) => name === wanted || name.replace(/Service$/, "") === wanted,
			);
			if (!known) throw new Error(`--service ${wanted}: not in manifest`);
			if (SKIP_LIST.has(wanted) || SKIP_LIST.has(`${wanted}Service`)) {
				throw new Error(`--service ${wanted}: hand-written (SKIP_LIST), not generated`);
			}
		}
	}
	const thrift = await loadThrift(linejsRoot);

	// Method name -> schema name. Square-family structs carry the
	// SquareService_ prefix; the RPC method name does not.
	const knownMethods = new Map<string, string>();
	for (const k of Object.keys(thrift)) {
		const m = /^((?:SquareService_)?[a-z]\w*)_args$/.exec(k);
		if (!m || !Array.isArray(thrift[`${m[1]}_result`])) continue;
		const method = m[1].replace(/^SquareService_/, "");
		const existing = knownMethods.get(method);
		if (existing && existing !== m[1]) {
			console.log(
				`warning: method ${method} has multiple schemas (${existing}, ${m[1]}); keeping ${existing}`,
			);
			continue;
		}
		knownMethods.set(method, m[1]);
	}
	console.log(`linejs Thrift schema has ${knownMethods.size} method args/result pairs`);

	let totalIncluded = 0;
	let totalSkipped = 0;
	let touched = 0;
	const seenMethods = new Map<string, string>();
	let emittedServices = 0;
	for (const [serviceClassName, entry] of Object.entries(manifest)) {
		if (SKIP_LIST.has(serviceClassName)) {
			continue;
		}
		if (
			args.serviceFilter &&
			!args.serviceFilter.has(serviceClassName) &&
			!args.serviceFilter.has(serviceClassName.replace(/Service$/, ""))
		)
			continue;
		const { content, included, skipped } = emitModule(
			serviceClassName,
			entry,
			thrift,
			knownMethods,
		);
		if (included.length === 0) {
			console.log(`  ${serviceClassName}: no methods present in Thrift — skipping`);
			continue;
		}
		const dir = `${outRoot}/${shortDirName(serviceClassName)}`;
		const file = `${dir}/mod.ts`;
		console.log(
			`  ${serviceClassName} (${entry.endpoint}, type=${entry.protocolType}): ` +
				`${included.length} method(s)` +
				(skipped.length > 0 ? `, ${skipped.length} skipped` : ""),
		);
		for (const m of included) {
			const other = seenMethods.get(m);
			if (other && other !== serviceClassName) {
				console.log(
					`warning: ${m} is generated for both ${other} and ${serviceClassName}; ` +
						"they share one _args/_result schema — verify both endpoints really use it",
				);
			}
			seenMethods.set(m, serviceClassName);
		}
		emittedServices++;
		totalIncluded += included.length;
		totalSkipped += skipped.length;
		if (args.apply) {
			await mkdir(dir, { recursive: true });
			await writeFile(file, content);
			touched++;
		}
	}

	console.log();
	console.log(
		`summary: ${totalIncluded} methods across ${emittedServices} services, ${totalSkipped} skipped`,
	);
	// Orphan check: service dirs with no manifest entry (MoaService is
	// REST, intentionally outside the thrift catalog).
	const { readdir } = await import("node:fs/promises");
	const expectedDirs = new Set(Object.keys(manifest).map((name) => shortDirName(name)));
	for (const dir of await readdir(outRoot, { withFileTypes: true })) {
		if (dir.isDirectory() && !expectedDirs.has(dir.name) && dir.name !== "moa") {
			console.log(`  warning: ${dir.name}/ has no manifest entry (orphan?)`);
		}
	}
	if (!args.apply) console.log("(dry-run; pass --apply to write modules)");
}

if (import.meta.main) {
	await main();
}
