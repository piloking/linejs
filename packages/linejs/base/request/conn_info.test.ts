import { assert, test } from "vite-plus/test";
import { DEFAULT_CONN_INFO, EndpointPool, fetchConnInfo, parseConnInfo } from "./conn_info.ts";

test("default connInfo carries the documented fallback hosts", () => {
	assert.deepEqual(DEFAULT_CONN_INFO.hosts.legy, [
		"legy-jp.line-apps.com",
		"legy-backup.line-apps.com",
	]);
	assert.deepEqual(DEFAULT_CONN_INFO.hosts.obs, "obs.line-apps.com");
});

test("parseConnInfo accepts plausible shapes and rejects junk", () => {
	assert.deepEqual(
		parseConnInfo({
			revision: 7,
			hosts: {
				legy: [
					{ host: "legy-backup.line-apps.com", priority: 2 },
					{ host: "legy-jp.line-apps.com", priority: 1 },
				],
				obs: "obs.line-apps.com",
				cdn_sticker: "stickershop.line-scdn.net",
			},
			settings: { polling_timeout: 140000 },
		}),
		{
			hosts: {
				legy: ["legy-jp.line-apps.com", "legy-backup.line-apps.com"],
				obs: "obs.line-apps.com",
				cdnSticker: "stickershop.line-scdn.net",
			},
			revision: 7,
			settings: { polling_timeout: 140000 },
		},
	);
	assert.deepEqual(parseConnInfo({ data: { legy: ["https://legy-jp.line-apps.com/x"] } }), {
		hosts: { legy: ["legy-jp.line-apps.com"] },
	});
	assert.deepEqual(parseConnInfo({ legy: "legy.line-apps.com" }), {
		hosts: { legy: ["legy.line-apps.com"] },
	});
	assert.deepEqual(parseConnInfo(null), null);
	assert.deepEqual(parseConnInfo("nope"), null);
	assert.deepEqual(parseConnInfo({ hosts: { obs: "obs.line-apps.com" } }), null);
	assert.deepEqual(parseConnInfo({ legy: ["not a host", ""] }), null);
});

test("fetchConnInfo builds the documented URL and falls back to null", async () => {
	let seenUrl = "";
	const ok = await fetchConnInfo({
		fetch: (info) => {
			seenUrl = String(info);
			return Promise.resolve(
				new Response(JSON.stringify({ legy: ["legy-jp.line-apps.com"] }), {
					headers: { "content-type": "application/json" },
				}),
			);
		},
		region: "JP",
		type: "ANDROID",
		version: "26.18.2",
	});
	assert.deepEqual(ok?.hosts.legy, ["legy-jp.line-apps.com"]);
	assert.include(seenUrl, "https://ci.line-apps.com/R4?");
	assert.include(seenUrl, "region=JP");
	assert.include(seenUrl, "type=ANDROID");

	const global = await fetchConnInfo({
		fetch: (info) => {
			seenUrl = String(info);
			return Promise.resolve(new Response("{}", { status: 500 }));
		},
		region: "US",
	});
	assert.deepEqual(global, null);
	assert.include(seenUrl, "https://cix.line-apps.com/R4?");

	const failed = await fetchConnInfo({
		fetch: () => Promise.reject(new TypeError("fetch failed")),
	});
	assert.deepEqual(failed, null);
});

test("EndpointPool rotates on failure and resets", () => {
	const pool = new EndpointPool([
		"legy.line-apps.com",
		"legy-jp.line-apps.com",
		"legy-backup.line-apps.com",
		"legy-jp.line-apps.com",
	]);
	assert.deepEqual(pool.candidates, [
		"legy.line-apps.com",
		"legy-jp.line-apps.com",
		"legy-backup.line-apps.com",
	]);
	assert.deepEqual(pool.current, "legy.line-apps.com");
	// Failure of a non-current host does not rotate.
	assert.deepEqual(pool.markFailure("legy-jp.line-apps.com"), null);
	assert.deepEqual(pool.markFailure("legy.line-apps.com"), "legy-jp.line-apps.com");
	assert.deepEqual(pool.markFailure("legy-jp.line-apps.com"), "legy-backup.line-apps.com");
	// No more fallbacks.
	assert.deepEqual(pool.markFailure("legy-backup.line-apps.com"), null);
	assert.deepEqual(pool.current, "legy-backup.line-apps.com");
	pool.reset();
	assert.deepEqual(pool.current, "legy.line-apps.com");
	pool.markSuccess("legy-backup.line-apps.com");
	assert.deepEqual(pool.current, "legy-backup.line-apps.com");
	// Replacing candidates keeps the current host when still present.
	pool.setCandidates(["legy-jp.line-apps.com", "legy-backup.line-apps.com"]);
	assert.deepEqual(pool.current, "legy-backup.line-apps.com");
	pool.setCandidates(["legy.line-apps.com"]);
	assert.deepEqual(pool.current, "legy.line-apps.com");
	pool.setCandidates(["not a host"]);
	assert.deepEqual(pool.current, "legy.line-apps.com");
});
