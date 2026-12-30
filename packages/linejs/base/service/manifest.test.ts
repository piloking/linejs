import { readFileSync } from "node:fs";
import { assert, test } from "vite-plus/test";

// Generated services must match scripts/services/endpoints.json:
// a path/protocol drift between manifest and module is exactly the
// class of bug no type check can see.
const SKIP = new Set([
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

test("generated service modules match the endpoints manifest", () => {
	const manifest = JSON.parse(
		readFileSync(new URL("../../../../scripts/services/endpoints.json", import.meta.url), "utf8"),
	) as Record<string, { endpoint: string; protocolType: number; methods?: string[] }>;
	let checked = 0;
	for (const [name, entry] of Object.entries(manifest)) {
		if (SKIP.has(name)) continue;
		const dir = name.replace(/Service$/, "").toLowerCase();
		const source = readFileSync(new URL(`./${dir}/mod.ts`, import.meta.url), "utf8");
		assert.include(source, `requestPath = "${entry.endpoint}"`, name);
		assert.include(source, `protocolType: ProtocolKey = ${entry.protocolType}`, name);
		for (const method of entry.methods ?? []) {
			assert.include(source, `async ${method}(`, `${name}.${method}`);
		}
		checked++;
	}
	assert.isOk(checked >= 25, `expected generated services, checked ${checked}`);
});
