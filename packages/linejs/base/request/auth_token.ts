import { base64ToBytes, bytesToBase64, utf8Decode, utf8Encode } from "../core/bytes.ts";
import { hmacSha1 } from "../crypto/sha1.ts";

export interface AuthTokenCredential {
	accessToken: string;
	refreshToken?: string;
	expire?: number;
}

export type AuthTokenInput = string | AuthTokenCredential;

export function parseAuthTokenInput(input: AuthTokenInput): AuthTokenCredential {
	if (typeof input !== "string") {
		if (!input || typeof input.accessToken !== "string" || !input.accessToken.trim()) {
			throw new Error("auth token object must contain a nonempty accessToken");
		}
		return {
			accessToken: input.accessToken.trim(),
			refreshToken:
				typeof input.refreshToken === "string" ? input.refreshToken.trim() : undefined,
			expire: numberField(input.expire),
		};
	}
	const value = input.trim();
	if (!value) return { accessToken: value };

	const lines = value
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length >= 2 && isJwt(lines[0]) && isJwt(lines[1])) {
		return { accessToken: lines[0], refreshToken: lines[1] };
	}

	if (value.startsWith("{")) {
		let parsed: Record<string, unknown>;
		try {
			parsed = JSON.parse(value) as Record<string, unknown>;
		} catch {
			throw new Error("auth token JSON is not valid JSON");
		}
		const nested = parsed.tokenV3IssueResult as Record<string, unknown> | undefined;
		const accessToken =
			stringField(parsed.accessToken) ??
			stringField(parsed.authToken) ??
			(nested ? stringField(nested.accessToken) : undefined);
		if (!accessToken) {
			throw new Error("auth token JSON must contain accessToken");
		}
		const refreshToken =
			stringField(parsed.refreshToken) ?? (nested ? stringField(nested.refreshToken) : undefined);
		const expire = numberField(parsed.expire);
		return { accessToken, refreshToken, expire };
	}

	return { accessToken: value };
}

export async function resolveLineAccessToken(token: string): Promise<string> {
	const value = token.trim();
	const colon = value.indexOf(":");
	if (colon === -1) return value;

	const payload = value.slice(colon + 1);
	if (isJwt(payload)) return payload;
	if (isPrimaryAccessToken(value)) return value;
	if (looksLikeAuthKey(value)) return await createPrimaryAccessToken(value);
	return value;
}

export function shouldUseLegyEncryptedAccess(token: string | undefined): boolean {
	if (!token) return false;
	const value = token.trim();
	if (isJwt(value)) return true;
	const colon = value.indexOf(":");
	if (colon === -1) return false;
	const payload = value.slice(colon + 1);
	return isJwt(payload) || isPrimaryAccessToken(value) || looksLikeAuthKey(value);
}

export function isJwt(value: string): boolean {
	const parts = value.split(".");
	if (parts.length !== 3 || !parts[2]) return false;
	try {
		const header = JSON.parse(utf8Decode(base64UrlDecode(parts[0]))) as {
			alg?: unknown;
		};
		const payload = JSON.parse(utf8Decode(base64UrlDecode(parts[1]))) as Record<string, unknown>;
		return (
			typeof header.alg === "string" &&
			header.alg.toLowerCase() !== "none" &&
			typeof payload === "object" &&
			payload !== null &&
			(typeof payload.ver !== "undefined" ||
				typeof payload.scp !== "undefined" ||
				typeof payload.exp !== "undefined" ||
				typeof payload.iat !== "undefined" ||
				typeof payload.sub !== "undefined" ||
				typeof payload.iss !== "undefined" ||
				typeof payload.aud !== "undefined")
		);
	} catch {
		return false;
	}
}

export function isPrimaryAccessToken(value: string): boolean {
	const colon = value.indexOf(":");
	if (colon === -1) return false;
	const payload = value.slice(colon + 1);
	const first = payload.split(".")[0];
	try {
		return utf8Decode(base64ToBytes(first)).startsWith("iat:");
	} catch {
		return false;
	}
}

export async function createPrimaryAccessToken(authKey: string, now = Date.now()): Promise<string> {
	const colon = authKey.indexOf(":");
	if (colon === -1) return authKey;
	const mid = authKey.slice(0, colon);
	const key = base64ToBytes(authKey.slice(colon + 1));
	const iat = bytesToBase64(utf8Encode(`iat: ${Math.floor(now / 60000) * 60}\n`)) + ".";
	const digest = bytesToBase64(await hmacSha1(key, utf8Encode(iat)));
	return `${mid}:${iat}.${digest}`;
}

function looksLikeAuthKey(value: string): boolean {
	const colon = value.indexOf(":");
	if (colon === -1) return false;
	const mid = value.slice(0, colon);
	const payload = value.slice(colon + 1);
	if (!/^[a-z][0-9a-f]{32}$/i.test(mid)) return false;
	// An auth key is canonical base64 of a nontrivial key; arbitrary
	// base64-looking opaque tokens must not be converted as auth keys.
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || payload.length % 4 !== 0) return false;
	try {
		const key = base64ToBytes(payload);
		return key.length >= 4 && bytesToBase64(key) === payload;
	} catch {
		return false;
	}
}

function stringField(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberField(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function base64UrlDecode(value: string): Uint8Array {
	return base64ToBytes(value);
}
