/**
 * Encrypted access tokens for OBS.
 *
 * Official clients do not put the normal access token on OBS requests.
 * They call TalkService.acquireEncryptedAccessToken (featureType
 * OBS_GENERAL=2 for upload/download, OBS_VIDEO=1 for playback.obs,
 * OBS_RINGBACK_TONE=3) and send the returned opaque token as
 * x-line-access. The RPC response is "<ttlSeconds>\x1e<token>".
 * Live-verified 2026-12-20: OBS_GENERAL ttl 604800s, OBS_VIDEO ttl
 * 3600s, token length 600, and OBS object_info accepts the token.
 *
 * Cache policy combines the two official behaviours:
 *  - Android: re-issue ahead of expiry at ttl - max(30, min(600, ttl/20))
 *    seconds, single-flight, up to 3 attempts with backoff, and fall back
 *    to the stale cached token when re-issue fails.
 *  - Chrome extension: on OBS 401, renew and retry once (see LineObs).
 * The token is a bearer credential and is kept in memory only, never
 * logged or persisted; the first OBS operation after a restart pays one
 * RPC.
 */

export type ObsFeatureType = 1 | 2 | 3;

export const OBS_VIDEO: ObsFeatureType = 1;
export const OBS_GENERAL: ObsFeatureType = 2;
export const OBS_RINGBACK_TONE: ObsFeatureType = 3;

export interface ParsedEncryptedAccessToken {
	ttlSeconds: number;
	token: string;
}

/** Parse "<ttlSeconds>\x1e<token>"; the token is the whole remainder. */
export function parseEncryptedAccessToken(raw: string): ParsedEncryptedAccessToken {
	const idx = raw.indexOf("\x1e");
	if (idx <= 0) throw new Error("Unexpected encrypted access token format.");
	const ttlText = raw.slice(0, idx).trim();
	if (!/^\d+$/.test(ttlText)) throw new Error("Unexpected encrypted access token format.");
	const ttlSeconds = Number(ttlText);
	const token = raw.slice(idx + 1);
	if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0 || !token) {
		throw new Error("Unexpected encrypted access token format.");
	}
	return { ttlSeconds, token };
}

/** Android margin: max(30, min(600, ttl/20)) seconds before expiry. */
export function encryptedTokenMarginSeconds(ttlSeconds: number): number {
	return Math.max(30, Math.min(600, ttlSeconds / 20));
}

interface CacheEntry {
	token: string;
	/** Epoch ms after which the token should be re-issued (ttl - margin). */
	refreshAt: number;
}

export interface EncryptedAccessTokenManagerOptions {
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	maxAttempts?: number;
}

export class EncryptedAccessTokenManager {
	#acquire: (featureType: ObsFeatureType) => Promise<string>;
	#now: () => number;
	#sleep: (ms: number) => Promise<void>;
	#maxAttempts: number;
	#cache = new Map<ObsFeatureType, CacheEntry>();
	#inFlight = new Map<ObsFeatureType, Promise<string>>();
	#generation = 0;

	constructor(
		acquire: (featureType: ObsFeatureType) => Promise<string>,
		options: EncryptedAccessTokenManagerOptions = {},
	) {
		this.#acquire = acquire;
		this.#now = options.now ?? (() => Date.now());
		this.#sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
		this.#maxAttempts = options.maxAttempts ?? 3;
		if (!Number.isInteger(this.#maxAttempts) || this.#maxAttempts < 1) {
			throw new TypeError("maxAttempts must be a positive integer");
		}
	}

	/** Cached token if still inside its refresh window, else re-issue. */
	async get(featureType: ObsFeatureType = OBS_GENERAL): Promise<string> {
		const cached = this.#cache.get(featureType);
		if (cached && this.#now() < cached.refreshAt) return cached.token;
		return this.#issue(featureType);
	}

	/** Force re-issue (OBS answered 401). Single-flight like get(). */
	async renew(featureType: ObsFeatureType = OBS_GENERAL): Promise<string> {
		return this.#issue(featureType);
	}

	/** Drop all cached tokens (logout / transport change / dispose). */
	clear(): void {
		this.#generation++;
		this.#cache.clear();
		this.#inFlight.clear();
	}

	#issue(featureType: ObsFeatureType): Promise<string> {
		const existing = this.#inFlight.get(featureType);
		if (existing) return existing;
		const generation = this.#generation;
		const promise = (async (): Promise<string> => {
			let lastError: unknown;
			for (let attempt = 1; attempt <= this.#maxAttempts; attempt++) {
				try {
					const raw = await this.#acquire(featureType);
					const { ttlSeconds, token } = parseEncryptedAccessToken(raw);
					const effectiveSeconds = Math.max(
						1,
						ttlSeconds - encryptedTokenMarginSeconds(ttlSeconds),
					);
					if (generation !== this.#generation) {
						throw Object.assign(new Error("Encrypted access token request superseded by clear()"), {
							name: "SupersededError",
						});
					}
					this.#cache.set(featureType, {
						token,
						refreshAt: this.#now() + effectiveSeconds * 1000,
					});
					return token;
				} catch (error) {
					lastError = error;
					if ((error as Error)?.name === "SupersededError") break;
					if (attempt < this.#maxAttempts) {
						await this.#sleep(200 * 2 ** (attempt - 1));
					}
				}
			}
			// Android falls back to the stale cache (even expired) when
			// re-issue fails; the OBS 401 retry then gets another chance.
			if (generation === this.#generation) {
				const stale = this.#cache.get(featureType);
				if (stale) return stale.token;
			}
			throw lastError instanceof Error ? lastError : new Error(String(lastError));
		})();
		this.#inFlight.set(featureType, promise);
		const done = () => {
			if (this.#inFlight.get(featureType) === promise) {
				this.#inFlight.delete(featureType);
			}
		};
		promise.then(done, done);
		return promise;
	}
}
