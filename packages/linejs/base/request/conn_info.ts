/**
 * connInfo: dynamic endpoint discovery, plus the endpoint candidate list
 * used for connection-failure fallback.
 *
 * What is established (from the LINE Chrome extension inventory): at
 * startup the client fetches connInfo from `ci.line-apps.com/R4` (JP) /
 * `cix.line-apps.com/R4` (GLOBAL), selected by region and phase
 * (beta/rc/real), as a signed GET with `type` / `version` / `region`
 * parameters, keeps a revision, and refetches when a `connInfoRevision`
 * push event arrives. The built-in fallback hosts are legy-jp (priority 1)
 * and legy-backup (priority 2), plus OBS/CDN hosts.
 *
 * What is NOT established: the exact query format and signing scheme for
 * non-Chrome device types, and the exact response JSON shape. So
 * {@link fetchConnInfo} is best-effort: it sends the documented parameters,
 * lets the caller inject signing headers/query via `sign`, parses the
 * response tolerantly ({@link parseConnInfo}), and returns `null` on any
 * failure so callers fall back to {@link DEFAULT_CONN_INFO}. It is never
 * called automatically; the request layer only uses the candidate list for
 * fallback unless the caller explicitly refreshes connInfo.
 */

export interface ConnInfoHosts {
	/** LEGY API hosts in priority order. */
	legy: string[];
	obs?: string;
	cdnObs?: string;
	cdnSticker?: string;
	cdnProfile?: string;
	cdnShop?: string;
	chromeGw?: string;
}

export interface ConnInfo {
	hosts: ConnInfoHosts;
	/** connInfo revision, when the response carries one. */
	revision?: number | string;
	/** Server-provided settings, when present (shape is server-defined). */
	settings?: Record<string, unknown>;
}

/** Built-in fallback hosts, from the Chrome extension's connInfo defaults. */
export const DEFAULT_CONN_INFO: ConnInfo = {
	hosts: {
		legy: ["legy-jp.line-apps.com", "legy-backup.line-apps.com"],
		obs: "obs.line-apps.com",
		cdnObs: "obs.line-scdn.net",
		cdnSticker: "stickershop.line-scdn.net",
		cdnProfile: "profile.line-scdn.net",
		cdnShop: "shop.line-scdn.net",
		chromeGw: "line-chrome-gw.line-apps.com",
	},
};

const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

function asHost(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const host = value
		.trim()
		.replace(/^https?:\/\//i, "")
		.replace(/\/.*$/, "");
	return HOST_PATTERN.test(host) ? host : undefined;
}

function hostList(value: unknown): string[] {
	if (typeof value === "string") {
		const host = asHost(value);
		return host ? [host] : [];
	}
	if (!Array.isArray(value)) return [];
	const entries = value
		.map((entry) => {
			if (typeof entry === "string") return { host: asHost(entry), priority: 0 };
			if (typeof entry === "object" && entry !== null) {
				const record = entry as Record<string, unknown>;
				const host = asHost(record.host ?? record.hostname ?? record.domain ?? record.url);
				const priority =
					typeof record.priority === "number"
						? record.priority
						: typeof record.order === "number"
							? record.order
							: 0;
				return { host, priority };
			}
			return { host: undefined, priority: 0 };
		})
		.filter((entry): entry is { host: string; priority: number } => entry.host !== undefined);
	entries.sort((a, b) => a.priority - b.priority);
	return [...new Set(entries.map((entry) => entry.host))];
}

function firstHost(value: unknown): string | undefined {
	return hostList(value)[0];
}

/**
 * Tolerantly parse a connInfo response. The exact server shape is not
 * established, so this accepts the plausible nestings (`hosts.legy`,
 * `legy`, `servers`, arrays of `{host, priority}`, plain host strings) and
 * returns `null` when no LEGY host can be found. Unknown fields are ignored.
 */
export function parseConnInfo(payload: unknown): ConnInfo | null {
	if (typeof payload !== "object" || payload === null) return null;
	const root = payload as Record<string, unknown>;
	// Some gateways wrap payloads as {message: "OK", data: {...}}.
	const data =
		typeof root.data === "object" && root.data !== null
			? (root.data as Record<string, unknown>)
			: root;
	const hostsRecord =
		typeof data.hosts === "object" && data.hosts !== null
			? (data.hosts as Record<string, unknown>)
			: typeof data.servers === "object" && data.servers !== null
				? (data.servers as Record<string, unknown>)
				: data;

	const legy = hostList(hostsRecord.legy ?? hostsRecord.legyHosts ?? data.legy);
	if (legy.length === 0) return null;

	const hosts: ConnInfoHosts = { legy };
	const obs = firstHost(hostsRecord.obs);
	if (obs) hosts.obs = obs;
	const cdnObs = firstHost(hostsRecord.cdn_obs ?? hostsRecord.cdnObs);
	if (cdnObs) hosts.cdnObs = cdnObs;
	const cdnSticker = firstHost(hostsRecord.cdn_sticker ?? hostsRecord.cdnSticker);
	if (cdnSticker) hosts.cdnSticker = cdnSticker;
	const cdnProfile = firstHost(hostsRecord.cdn_profile ?? hostsRecord.cdnProfile);
	if (cdnProfile) hosts.cdnProfile = cdnProfile;
	const cdnShop = firstHost(hostsRecord.cdn_shop ?? hostsRecord.cdnShop);
	if (cdnShop) hosts.cdnShop = cdnShop;
	const chromeGw = firstHost(hostsRecord.chrome_gw ?? hostsRecord.chromeGw);
	if (chromeGw) hosts.chromeGw = chromeGw;

	const info: ConnInfo = { hosts };
	const revision = data.revision ?? data.connInfoRevision ?? root.revision;
	if (typeof revision === "number" || typeof revision === "string") {
		info.revision = revision;
	}
	if (typeof data.settings === "object" && data.settings !== null) {
		info.settings = data.settings as Record<string, unknown>;
	}
	return info;
}

export interface FetchConnInfoOptions {
	fetch: (info: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
	/** `"JP"` uses ci.line-apps.com, anything else cix.line-apps.com. */
	region?: string;
	/** Release phase; only `"real"` is expected in production. */
	phase?: "beta" | "rc" | "real";
	/** Client type parameter, e.g. the device type. */
	type?: string;
	/** Client version parameter. */
	version?: string;
	/**
	 * Inject signing material (headers and/or extra query parameters). The
	 * signing scheme is not established for non-Chrome clients, so linejs
	 * does not sign by itself.
	 */
	sign?: (request: { url: URL; headers: Record<string, string> }) => void | Promise<void>;
	timeoutMs?: number;
}

/**
 * Best-effort connInfo fetch. Returns `null` on any failure (network, HTTP
 * error, unparsable body) so the caller keeps the fallback hosts. See the
 * module comment for what is established vs. estimated.
 */
export async function fetchConnInfo(options: FetchConnInfoOptions): Promise<ConnInfo | null> {
	const region = options.region ?? "JP";
	const host = region.toUpperCase() === "JP" ? "ci.line-apps.com" : "cix.line-apps.com";
	const url = new URL(`https://${host}/R4`);
	url.searchParams.set("region", region);
	if (options.phase) url.searchParams.set("phase", options.phase);
	if (options.type) url.searchParams.set("type", options.type);
	if (options.version) url.searchParams.set("version", options.version);
	const headers: Record<string, string> = { accept: "application/json" };
	try {
		await options.sign?.({ url, headers });
		const response = await options.fetch(url, {
			method: "GET",
			headers,
			signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
		});
		if (!response.ok) return null;
		return parseConnInfo(await response.json());
	} catch {
		return null;
	}
}

/**
 * Ordered endpoint candidates with failure-driven rotation.
 *
 * The first candidate is the configured endpoint; the rest are fallbacks.
 * `markFailure` advances to the next candidate (wrapping is left to the
 * caller via `reset`), `markSuccess` keeps the current one. This only
 * decides which host the *next* request uses; whether a failed request is
 * retried at all is the retry policy's decision (idempotent operations
 * only by default).
 */
export class EndpointPool {
	#candidates: string[];
	#index = 0;

	constructor(candidates: string[]) {
		this.#candidates = [...new Set(candidates.filter((host) => asHost(host) !== undefined))];
		if (this.#candidates.length === 0) {
			throw new Error("EndpointPool needs at least one valid host");
		}
	}

	get candidates(): readonly string[] {
		return this.#candidates;
	}

	get current(): string {
		return this.#candidates[this.#index];
	}

	/** Replace the candidate list (e.g. from connInfo), keeping the current host first if still present. */
	setCandidates(candidates: string[]): void {
		const next = [...new Set(candidates.filter((host) => asHost(host) !== undefined))];
		if (next.length === 0) return;
		const currentIndex = next.indexOf(this.current);
		this.#candidates = next;
		this.#index = currentIndex >= 0 ? currentIndex : 0;
	}

	/**
	 * Record that `host` failed to connect. If it is the current host and a
	 * fallback exists, switch to it and return the new current host;
	 * otherwise return null.
	 */
	markFailure(host: string): string | null {
		if (host !== this.current) return null;
		if (this.#index + 1 >= this.#candidates.length) return null;
		this.#index++;
		return this.current;
	}

	markSuccess(host: string): void {
		const index = this.#candidates.indexOf(host);
		if (index >= 0) this.#index = index;
	}

	/** Back to the first (highest-priority) candidate. */
	reset(): void {
		this.#index = 0;
	}
}
