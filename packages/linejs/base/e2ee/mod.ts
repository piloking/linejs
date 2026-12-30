import { InternalError } from "../core/utils/error.ts";
import * as LINETypes from "@evex-dev/linejs-types/plain";
import type { ContentType } from "@evex-dev/linejs-types/struct_types";
import type { BaseClient } from "../core/mod.ts";
import {
	createStruct,
	decodeStruct,
	type StructInit,
	type StructOf,
	ThriftStruct,
	thriftEnumValue,
} from "../thrift/mod.ts";

/** E2EE message struct (fname/fid access, ThriftMap metadata). */
export type Message = StructOf<"Message">;
export type Location = StructInit<StructOf<"Location">> | StructOf<"Location">;
import type { LooseType } from "../types.ts";
import {
	base64ToBytes,
	bytesToBase64,
	bytesToHex,
	concatBytes,
	randomBytes,
	timingSafeEqualBytes,
	utf8Decode,
	utf8Encode,
} from "../core/bytes.ts";
import { aesCbcDecrypt, aesCbcEncrypt, aesCtrCrypt, aesEcbEncrypt } from "../crypto/aes.ts";
import { aesGcmDecrypt, aesGcmEncrypt } from "../crypto/aes_gcm.ts";
import { aesGcmSivDecrypt } from "../crypto/aes_gcm_siv.ts";
import { hkdfSha256, hmacSha256, sha256 } from "../crypto/sha256.ts";
import { x25519, x25519PublicKey } from "../crypto/x25519.ts";

/**
 * Coerce a thrift binary field (`string | Uint8Array`; Node.js `Buffer`
 * callers still fit) to bytes. A string is UTF-8 encoded, matching the
 * old `Buffer.from(value)` behaviour.
 */
function toBytes(value: string | Uint8Array): Uint8Array {
	return typeof value === "string" ? utf8Encode(value) : Uint8Array.from(value);
}

function isValidBase64Key(value: unknown, length = 32): value is string {
	if (typeof value !== "string" || !value) return false;
	try {
		return base64ToBytes(value).length === length;
	} catch {
		return false;
	}
}
function bytesField(value: unknown, name: string): Uint8Array {
	if (value instanceof Uint8Array) return Uint8Array.from(value);
	if (typeof value === "string") {
		try {
			return base64ToBytes(value);
		} catch {
			/* fall through */
		}
	}
	throw new InternalError("NoE2EEKey", `E2EE info field ${name} is missing or not base64/binary`);
}
interface GroupKey {
	privKey: string;
	keyId: number;
}

/**
 * Per-destination Letter Sealing sending info, mirroring the LINE apps'
 * `E2EEUsableInfo`: what the server negotiation (1:1) or the group shared
 * key response (group/room) said about this destination. Persisted through
 * the storage adapter under `e2eeUsableInfo:${mid}` so the spec version and
 * allowed content types survive restarts. The V2 nonce sequence number is
 * kept separately under `e2eeSequenceNumbers:${mid}` (see
 * {@link E2EE.nextE2EESequenceNumber}).
 */
export interface E2EEUsableInfo {
	/** Key id of the peer account key (1:1) or group key (group/room). */
	currentKeyId?: number;
	/** Negotiated spec version: 1 (AES-CBC) or 2 (AES-GCM). */
	specVersion?: number;
	/** Content types the server allows E2EE for, as numeric values. */
	allowedTypes?: number[];
}

/** `Long.MAX_VALUE`: the V2 sequence number wraps back to 0 past this. */
const SEQUENCE_NUMBER_MAX = (1n << 63n) - 1n;

/** Next V2 sequence number: pre-increment, wrapping `Long.MAX_VALUE` to 0. */
function nextSequenceNumber(current: bigint): bigint {
	return current < SEQUENCE_NUMBER_MAX ? current + 1n : 0n;
}

/**
 * Builds a Letter Sealing V2 nonce the way the LINE apps do:
 * `int64BE(sequenceNumber) || random4`, not 12 random bytes. The sequence
 * number is per destination and pre-incremented before use, so the first
 * V2 message to a destination carries sequence number 1.
 */
export function buildE2EEV2Nonce(sequenceNumber: bigint): Uint8Array {
	if (sequenceNumber < 0n || sequenceNumber > SEQUENCE_NUMBER_MAX) {
		throw new InternalError(
			"E2EEInvalidArgument",
			`V2 sequence number out of int64 range: ${sequenceNumber}`,
		);
	}
	const nonce = new Uint8Array(12);
	new DataView(nonce.buffer).setBigInt64(0, sequenceNumber);
	nonce.set(randomBytes(4), 8);
	return nonce;
}

/**
 * Reads `contentMetadata.e2eeVersion` the way the LINE apps do: a decimal
 * integer, 1 for V1 and 2 for V2. Anything else — missing, non-numeric, or
 * another number — is UNKNOWN and the message must not be decrypted.
 * (linejs used to treat a missing version as "2".)
 */
export function e2eeSpecVersionFromMetadata(
	contentMetadata: Record<string, string> | ReadonlyMap<string, string> | undefined | null,
): 1 | 2 | undefined {
	const raw =
		contentMetadata instanceof Map
			? contentMetadata.get("e2eeVersion")
			: (contentMetadata as Record<string, string> | undefined | null)?.e2eeVersion;
	if (typeof raw !== "string" || !/^-?\d+$/.test(raw)) return undefined;
	const value = Number(raw);
	return value === 1 || value === 2 ? value : undefined;
}

/**
 * Strict plaintext-JSON validation the LINE apps run after decrypting and
 * before parsing (it exists because Android's `org.json` accepts loose
 * syntax). Rules, from the smali extraction:
 *
 * - `'` (single quote), `/` and `#` outside a string are non-standard JSON.
 * - A string may only start where the previous non-whitespace character is
 *   `{`, `[`, `:` or `,`, or at the start of the text.
 * - `{`/`[` nesting deeper than 64 is rejected.
 *
 * This is unrelated to the malformed-character display sanitizer.
 */
export function validateE2EEPlaintextJson(text: string): void {
	let depth = 0;
	let inString = false;
	let escaped = false;
	let prevNonWhitespace = "";
	for (const ch of text) {
		if (inString) {
			if (escaped) {
				escaped = false;
			} else if (ch === "\\") {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
				prevNonWhitespace = '"';
			}
			continue;
		}
		if (ch === '"') {
			if (
				prevNonWhitespace !== "" &&
				prevNonWhitespace !== "{" &&
				prevNonWhitespace !== "[" &&
				prevNonWhitespace !== ":" &&
				prevNonWhitespace !== ","
			) {
				throw new InternalError(
					"E2EEInvalidPlaintext",
					"E2EE content has a quote outside a value position",
				);
			}
			inString = true;
			prevNonWhitespace = '"';
			continue;
		}
		if (ch === "'" || ch === "/" || ch === "#") {
			throw new InternalError("E2EEInvalidPlaintext", "E2EE content uses non-standard JSON syntax");
		}
		if (ch === "{" || ch === "[") {
			depth++;
			if (depth > 64) {
				throw new InternalError(
					"E2EEInvalidPlaintext",
					"E2EE content nesting depth exceeds max of 64",
				);
			}
		} else if (ch === "}" || ch === "]") {
			depth--;
		}
		if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") {
			prevNonWhitespace = ch;
		}
	}
}

/** Normalises a server `allowedTypes` set to numeric content type values. */
function normalizeAllowedTypes(raw: unknown): number[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const values: number[] = [];
	for (const entry of raw) {
		const value =
			typeof entry === "string"
				? LINETypes.enums.ContentType[entry as keyof typeof LINETypes.enums.ContentType]
				: entry;
		if (typeof value === "number" && Number.isInteger(value)) values.push(value);
	}
	return values;
}

/**
 * Chunk size for the E2EE video tag. LINE tags videos with an HMAC over the
 * SHA-256 of each 128 KiB ciphertext chunk, concatenated, so clients can
 * verify a video while streaming it (LINE Encryption Overview v2.2, "Video
 * Encryption"). Images, audio and files are tagged over the whole ciphertext.
 */
export const MEDIA_TAG_CHUNK = 128 * 1024;

/** SHA-256 of each {@link MEDIA_TAG_CHUNK}-byte ciphertext chunk, concatenated. */
export async function chunkDigests(encData: Uint8Array): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	for (let at = 0; at < encData.length; at += MEDIA_TAG_CHUNK) {
		chunks.push(encData.subarray(at, at + MEDIA_TAG_CHUNK));
	}
	return concatBytes(await Promise.all(chunks.map((chunk) => sha256(chunk))));
}

/** Clamps an X25519 private key in place (RFC 7748) and returns it. */
export function clampX25519(key: Uint8Array): Uint8Array {
	if (key.length !== 32) throw new TypeError("X25519 key must be 32 bytes");
	key[0] &= 248;
	key[31] &= 127;
	key[31] |= 64;
	return key;
}

/** Whether an X25519 private key is already clamped. */
export function isClampedX25519(key: Uint8Array): boolean {
	if (key.length !== 32) throw new TypeError("X25519 key must be 32 bytes");
	return (key[0] & 7) === 0 && (key[31] & 192) === 64;
}

const P25519 = (1n << 255n) - 19n;

function modP(n: bigint): bigint {
	const r = n % P25519;
	return r < 0n ? r + P25519 : r;
}

function powP(base: bigint, exp: bigint): bigint {
	let result = 1n;
	let b = modP(base);
	while (exp > 0n) {
		if (exp & 1n) result = (result * b) % P25519;
		b = (b * b) % P25519;
		exp >>= 1n;
	}
	return result;
}

function leToBigInt(bytes: Uint8Array): bigint {
	let n = 0n;
	for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
	return n;
}

/**
 * X25519 over all 256 bits of the scalar, without clamping: how the LINE apps
 * compute ECDH (#301). Not constant time; it is only used for group keys that
 * linejs created unclamped before #301.
 */
export async function x25519Unclamped(
	privateKey: Uint8Array,
	publicKey: Uint8Array,
): Promise<Uint8Array> {
	if (privateKey.length !== 32 || publicKey.length !== 32) {
		throw new TypeError("X25519 keys must be 32 bytes");
	}
	const k = leToBigInt(privateKey);
	const u = leToBigInt(publicKey) & ((1n << 255n) - 1n);
	const x1 = modP(u);
	let x2 = 1n;
	let z2 = 0n;
	let x3 = x1;
	let z3 = 1n;
	let swap = 0n;
	for (let t = 255n; t >= 0n; t--) {
		const bit = (k >> t) & 1n;
		swap ^= bit;
		if (swap) {
			[x2, x3] = [x3, x2];
			[z2, z3] = [z3, z2];
		}
		swap = bit;
		const a = modP(x2 + z2);
		const aa = (a * a) % P25519;
		const b = modP(x2 - z2);
		const bb = (b * b) % P25519;
		const e = modP(aa - bb);
		const c = modP(x3 + z3);
		const d = modP(x3 - z3);
		const da = (d * a) % P25519;
		const cb = (c * b) % P25519;
		x3 = modP((da + cb) ** 2n);
		z3 = modP(x1 * modP((da - cb) ** 2n));
		x2 = (aa * bb) % P25519;
		z2 = modP(e * (aa + 121665n * e));
	}
	if (swap) {
		[x2, x3] = [x3, x2];
		[z2, z3] = [z3, z2];
	}
	let x = (x2 * powP(z2, P25519 - 2n)) % P25519;
	const out = new Uint8Array(32);
	for (let i = 0; i < 32; i++) {
		out[i] = Number(x & 0xffn);
		x >>= 8n;
	}
	return out;
}

export class E2EE {
	readonly client: BaseClient;
	private loginKey?: { keyId: number | string; privKey: Uint8Array };
	/** Last V2 sequence number used per destination MID, in this process. */
	private sequenceNumbers = new Map<string, bigint>();
	/** Serialises sequence-number read-modify-write per destination. */
	private sequenceChains = new Map<string, Promise<unknown>>();
	private groupKeyRegistrations = new Map<string, Promise<never>>();
	constructor(client: BaseClient) {
		this.client = client;
	}

	/**
	 * Returns the next V2 nonce sequence number for a destination and
	 * persists it through the storage adapter (`e2eeSequenceNumbers:${mid}`,
	 * decimal string) before it is used, mirroring the LINE apps saving the
	 * usable info before encrypting. The counter is pre-incremented (the
	 * first V2 message to a destination uses 1) and wraps from
	 * `Long.MAX_VALUE` back to 0.
	 *
	 * Unlike the apps, negotiation does not reset the counter to 0 here:
	 * linejs negotiates on every 1:1 send instead of caching usable info,
	 * so resetting would pin every nonce to sequence number 1.
	 */
	public async nextE2EESequenceNumber(to: string): Promise<bigint> {
		const previous = this.sequenceChains.get(to) ?? Promise.resolve();
		const run = previous.then(async () => {
			let current = this.sequenceNumbers.get(to);
			if (current === undefined) {
				current = 0n;
				const stored = await this.client.storage?.get(`e2eeSequenceNumbers:${to}`);
				if (typeof stored === "string" && /^\d+$/.test(stored)) {
					const parsed = BigInt(stored);
					if (parsed <= SEQUENCE_NUMBER_MAX) {
						current = parsed;
					} else {
						throw new InternalError(
							"E2EEInvalidArgument",
							`Stored E2EE sequence number out of range for ${to}`,
						);
					}
				} else if (stored !== undefined && stored !== null) {
					// Never silently restart at 0: that reuses sequence numbers.
					throw new InternalError(
						"E2EEInvalidArgument",
						`Stored E2EE sequence number is corrupt for ${to}`,
					);
				}
			}
			const next = nextSequenceNumber(current);
			this.sequenceNumbers.set(to, next);
			// Persist before use; a storage failure aborts the send rather
			// than risking sequence reuse after a restart.
			await this.client.storage?.set(`e2eeSequenceNumbers:${to}`, next.toString());
			return next;
		});
		// Keep the chain alive for the next caller even if this run fails.
		this.sequenceChains.set(
			to,
			run.catch(() => {}),
		);
		return run;
	}

	/**
	 * Sequence number for the synchronous encrypt helpers. An explicitly
	 * supplied number (from {@link nextE2EESequenceNumber}, via
	 * `encryptE2EEMessage`) is used as-is; otherwise an in-process counter
	 * is bumped, which keeps the nonce shape but does not persist across
	 * restarts — direct callers who need persistence should go through
	 * `encryptE2EEMessage` or pass `nextE2EESequenceNumber(to)`.
	 */
	#resolveSequenceNumber(to: string, supplied: bigint | undefined): bigint {
		if (supplied !== undefined) {
			if (supplied < 0n || supplied > SEQUENCE_NUMBER_MAX) {
				throw new InternalError("E2EEInvalidArgument", "V2 sequence number out of range");
			}
			const current = this.sequenceNumbers.get(to) ?? 0n;
			if (supplied > current) this.sequenceNumbers.set(to, supplied);
			return supplied;
		}
		const next = nextSequenceNumber(this.sequenceNumbers.get(to) ?? 0n);
		this.sequenceNumbers.set(to, next);
		return next;
	}

	/** Persisted usable info for a destination, if negotiation recorded any. */
	public async getE2EEUsableInfo(mid: string): Promise<E2EEUsableInfo | undefined> {
		try {
			const raw = await this.client.storage?.get(`e2eeUsableInfo:${mid}`);
			if (typeof raw !== "object" || raw === null) return undefined;
			const parsed = raw as unknown as E2EEUsableInfo;
			return {
				currentKeyId: typeof parsed.currentKeyId === "number" ? parsed.currentKeyId : undefined,
				specVersion: typeof parsed.specVersion === "number" ? parsed.specVersion : undefined,
				allowedTypes: normalizeAllowedTypes(parsed.allowedTypes),
			};
		} catch (_e) {
			return undefined;
		}
	}

	private async saveE2EEUsableInfo(mid: string, info: E2EEUsableInfo): Promise<void> {
		// Persistence failure must not fail encryption with a key in hand.
		try {
			await this.client.storage?.set(`e2eeUsableInfo:${mid}`, { ...info });
		} catch (e) {
			this.e2eeLog("saveE2EEUsableInfoFailed", String(e));
		}
	}

	/**
	 * The apps only encrypt a content type the destination's usable info
	 * allows, and otherwise leave the message plain for the upper layer to
	 * judge. linejs's encrypt entry points return chunks only, so the safe
	 * equivalent is to throw — never silently fall back to plaintext.
	 * An empty/absent allowed set means "not recorded" (older storages and
	 * mocks), not "nothing allowed", and does not block encryption.
	 */
	private assertContentTypeAllowed(
		to: string,
		allowedTypes: number[] | undefined,
		contentType: number,
	): void {
		if (allowedTypes && allowedTypes.length > 0 && !allowedTypes.includes(contentType)) {
			throw new InternalError(
				"E2EENotAllowedContentType",
				`Content type ${contentType} is not E2EE-allowed for ${to}`,
			);
		}
	}
	public async verifyE2EEKeyPair(
		privKey: Uint8Array,
		registeredPubKey: Uint8Array,
	): Promise<boolean> {
		return timingSafeEqualBytes(await x25519PublicKey(privKey), registeredPubKey);
	}

	public async verifyStoredKeyAgainstServer(
		keyId: number | string,
		privKey: Uint8Array,
	): Promise<boolean> {
		return (await this.checkStoredKeyAgainstServer(keyId, privKey)) === true;
	}

	private async checkStoredKeyAgainstServer(
		keyId: number | string,
		privKey: Uint8Array,
	): Promise<boolean | undefined> {
		try {
			const registeredKeys = await this.client.talk.getE2EEPublicKeys();
			for (const key of registeredKeys) {
				const regKeyId = key.keyId ?? (key as unknown as { "2"?: number })[2];
				if (String(regKeyId) === String(keyId)) {
					const regKeyData = key.keyData ?? (key as unknown as { "4"?: string })[4];
					if (!regKeyData) continue;
					const registeredPubKey = toBytes(regKeyData);
					return await this.verifyE2EEKeyPair(privKey, registeredPubKey);
				}
			}
		} catch (_e) {
			this.e2eeLog("verifyStoredKeyAgainstServerFailed", _e);
		}
		// An unavailable/missing server key is not evidence of a match.
		return undefined;
	}

	/** Run only after login has installed the token. Never rotate keys on failure. */
	public async verifyLoginKey(): Promise<void> {
		const key = this.loginKey;
		if (!key) return;
		const verified = await this.checkStoredKeyAgainstServer(key.keyId, key.privKey);
		if (verified === false) {
			throw new InternalError(
				"E2EEKeyMismatch",
				"Login key does not match the server-registered public key; no replacement key was registered",
			);
		}
		this.loginKey = undefined;
	}

	#selfKeyKeys(keyId: string | number): string[] {
		const mid = this.client.profile?.mid;
		return mid ? [`e2eeKeys:${mid}:${keyId}`, `e2eeKeys:${keyId}`] : [`e2eeKeys:${keyId}`];
	}
	#validSelfKey(value: LooseType, keyId?: string | number): boolean {
		return (
			!!value &&
			typeof value === "object" &&
			isValidBase64Key(value.privKey) &&
			isValidBase64Key(value.pubKey) &&
			(keyId === undefined || value.keyId === undefined || String(value.keyId) === String(keyId))
		);
	}
	public async getE2EESelfKeyData(mid: string): Promise<LooseType> {
		try {
			const keyData = (await this.client.storage.get("e2eeKeys:" + mid)) as LooseType;
			if (this.#validSelfKey(keyData)) {
				const refreshed =
					keyData.keyId === undefined
						? undefined
						: await this.getE2EESelfKeyDataByKeyId(keyData.keyId);
				if (this.#validSelfKey(refreshed, keyData.keyId)) return refreshed;
				return keyData;
			}
		} catch (_e) {
			/* fall through to server key list */
		}
		const keys = await this.client.talk.getE2EEPublicKeys();
		for (const key of keys) {
			const keyId = key.keyId ?? (key as unknown as { "2"?: string })[2];
			if (keyId === undefined) continue;
			const _keyData = await this.getE2EESelfKeyDataByKeyId(keyId);
			if (_keyData) {
				await this.saveE2EESelfKeyData(_keyData, mid).catch(() => {});
				return _keyData;
			}
		}
		throw new InternalError(
			"NoE2EEKey",
			"E2EE Key has not been saved, try register `saveE2EESelfKeyDataByKeyId` or use E2EE Login",
		);
	}
	public async getE2EESelfKeyDataByKeyId(keyId: string | number): Promise<LooseType> {
		for (const storageKey of this.#selfKeyKeys(keyId)) {
			try {
				const value = (await this.client.storage.get(storageKey)) as LooseType;
				if (this.#validSelfKey(value, keyId)) {
					// Migrate legacy keyId-only entries to the account-scoped key.
					const mid = this.client.profile?.mid;
					if (mid && storageKey === `e2eeKeys:${keyId}`) {
						await this.client.storage.set?.(`e2eeKeys:${mid}:${keyId}`, value)?.catch?.(() => {});
					}
					return value;
				}
			} catch (_e) {
				/* try next */
			}
		}
		return undefined;
	}
	public async saveE2EESelfKeyDataByKeyId(keyId: string | number, value: LooseType) {
		const mid = this.client.profile?.mid;
		await this.client.storage.set(mid ? `e2eeKeys:${mid}:${keyId}` : `e2eeKeys:${keyId}`, value);
	}
	public async saveE2EESelfKeyData(value: LooseType, mid?: string) {
		const owner = mid ?? this.client.profile?.mid;
		if (!owner)
			throw new InternalError("NoE2EEKey", "Cannot save E2EE self key without a profile mid");
		await this.client.storage.set("e2eeKeys:" + owner, value);
	}
	public async getE2EELocalPublicKey(
		mid: string,
		keyId?: string | number | undefined,
	): Promise<Uint8Array | GroupKey> {
		const toType = this.client.getToType(mid);

		if (toType === LINETypes.enums.MIDType.USER) {
			// Cache keys must include the mid: LINE key ids are small
			// per-account counters (each user's first key is typically 1 or 2),
			// so a keyId-only cache key collides across contacts and returns
			// one contact's public key for another — producing wrong ECDH
			// shared secrets and undecryptable messages.
			const cacheKey = `e2eePublicKeys:${mid}:${keyId}`;
			let key: string | undefined = undefined;
			if (keyId !== undefined) {
				const cached = await this.client.storage.get(cacheKey).catch(() => undefined);
				if (isValidBase64Key(cached)) key = cached;
				else if (cached !== undefined)
					await this.client.storage.delete?.(cacheKey)?.catch?.(() => {});
			}
			let receiverKeyData: StructOf<"E2EENegotiationResult">;
			if (!key) {
				receiverKeyData = await this.client.talk.negotiateE2EEPublicKey({ mid });
				const specVersion = receiverKeyData.specVersion;
				if (specVersion === -1) {
					throw new InternalError("Not support E2EE", `${mid}`);
				}
				const publicKey = receiverKeyData.publicKey;
				if (!publicKey) {
					throw new InternalError("NoE2EEKey", `No E2EE public key negotiated for ${mid}`);
				}
				const receiverKeyId = publicKey.keyId as number;
				if (
					!Number.isInteger(receiverKeyId) ||
					!isValidBase64Key(bytesToBase64(toBytes(publicKey.keyData as Uint8Array))) ||
					(specVersion !== 1 && specVersion !== 2)
				) {
					throw new InternalError("NoE2EEKey", `Invalid E2EE negotiation result for ${mid}`);
				}
				await this.saveE2EEUsableInfo(mid, {
					currentKeyId: receiverKeyId,
					specVersion,
					allowedTypes: normalizeAllowedTypes(receiverKeyData.allowedTypes),
				});
				if (keyId === undefined || receiverKeyId == keyId) {
					key = bytesToBase64(toBytes(publicKey.keyData as Uint8Array));
					await this.client.storage
						.set(`e2eePublicKeys:${mid}:${receiverKeyId}`, key)
						.catch(() => {});
				} else {
					throw new InternalError(
						"No E2EEKey",
						`E2EE key id ${keyId} not found on ${mid}, key id should be ${receiverKeyId}`,
					);
				}
			}
			return base64ToBytes(key);
		} else {
			// `keyId` is the groupKeyId taken from the message envelope; the
			// signature also allows the string form, so normalise it once.
			let requestedKeyId = keyId === undefined ? undefined : Number(keyId);
			if (requestedKeyId !== undefined && !Number.isFinite(requestedKeyId)) {
				// A key id that is not a number names no generation, and
				// passing it on would put NaN on the wire; ask for the current
				// key instead, which is what happened before key ids were used
				// to pick the generation.
				this.e2eeLog("getE2EELocalPublicKeyInvalidGroupKeyId", mid);
				requestedKeyId = undefined;
			}
			const cached = await this.getCachedE2EEGroupKey(mid, requestedKeyId);
			if (cached) {
				return cached;
			}
			let e2eeGroupSharedKey: StructOf<"Pb1_U3"> | undefined;
			if (requestedKeyId !== undefined) {
				// LINE rotates a group's shared key whenever the membership
				// changes, so a message must be decrypted with the generation
				// it was encrypted under. Asking for the last key here decrypts
				// every older message with the wrong key and the GCM tag check
				// fails ("unable to authenticate data") for the whole group.
				try {
					e2eeGroupSharedKey = await this.client.talk.getE2EEGroupSharedKey({
						keyVersion: 2,
						chatMid: mid,
						groupKeyId: requestedKeyId,
					});
				} catch (error) {
					if (error instanceof InternalError && error.data.code == "NOT_FOUND") {
						// The server no longer serves that generation; the last
						// key is still the best guess, as it was before.
						this.e2eeLog("getE2EELocalPublicKeyGroupKeyIdNotFound", mid);
					} else {
						throw error;
					}
				}
			}
			if (!e2eeGroupSharedKey) {
				try {
					e2eeGroupSharedKey = await this.client.talk.getLastE2EEGroupSharedKey({
						keyVersion: 2,
						chatMid: mid,
					});
				} catch (error) {
					if (error instanceof InternalError && error.data.code == "NOT_FOUND") {
						e2eeGroupSharedKey = await this.tryRegisterE2EEGroupKey(mid);
					} else {
						throw error;
					}
				}
			}
			if (!e2eeGroupSharedKey) {
				throw new InternalError("NoE2EEKey", `No E2EE group shared key for ${mid}`);
			}
			return await this.unwrapE2EEGroupSharedKey(mid, e2eeGroupSharedKey);
		}
	}

	private async getCachedE2EEGroupKey(
		mid: string,
		keyId: number | undefined,
	): Promise<GroupKey | undefined> {
		// Without a requested generation the caller wants whatever key is
		// current, and only the server knows that.
		if (keyId === undefined) {
			return undefined;
		}
		// `e2eeGroupKeys:${mid}` held a single key per group, so two
		// generations of a rotated key kept evicting each other and every
		// lookup went back to the server for the wrong one. The per-keyId slot
		// is the real cache; the unsuffixed one is read for storages written
		// by earlier versions.
		for (const cacheKey of [`e2eeGroupKeys:${mid}:${keyId}`, `e2eeGroupKeys:${mid}`]) {
			const cached = await this.client.storage.get(cacheKey);
			if (!cached || typeof cached !== "object") {
				continue;
			}
			const groupKey = cached as unknown as GroupKey;
			if (Number(groupKey.keyId) === keyId && isValidBase64Key(groupKey.privKey)) {
				return groupKey;
			}
			if (Number(groupKey.keyId) === keyId) {
				await this.client.storage.delete?.(cacheKey)?.catch?.(() => {});
				continue;
			}
			this.e2eeLog("getE2EELocalPublicKeykeyIdMismatch", mid);
		}
		return undefined;
	}

	/** ECDH against the key creator's public key, then AES-256-CBC over the
	 *  wrapped shared key — the same for a keyed and for a last-key fetch. */
	private async unwrapE2EEGroupSharedKey(
		mid: string,
		e2eeGroupSharedKey: StructOf<"Pb1_U3">,
	): Promise<GroupKey> {
		const groupKeyId = e2eeGroupSharedKey.groupKeyId as number;
		const creator = e2eeGroupSharedKey.creator as string;
		const creatorKeyId = e2eeGroupSharedKey.creatorKeyId as number;
		const receiverKeyId = e2eeGroupSharedKey.receiverKeyId as number;
		const encryptedSharedKey = toBytes(
			e2eeGroupSharedKey.encryptedSharedKey as unknown as Uint8Array,
		);
		const selfKey = base64ToBytes((await this.getE2EESelfKeyDataByKeyId(receiverKeyId))["privKey"]);
		const creatorKey = await this.getE2EELocalPublicKey(creator, creatorKeyId);

		const aesKey = await this.generateSharedSecret(selfKey, creatorKey as Uint8Array);
		const aes_key = await this.getSHA256Sum(aesKey, "Key");
		const aes_iv = this.xor(await this.getSHA256Sum(aesKey, "IV"));

		if (
			!Number.isInteger(groupKeyId) ||
			!creator ||
			!Number.isInteger(creatorKeyId) ||
			!Number.isInteger(receiverKeyId) ||
			encryptedSharedKey.length === 0
		) {
			throw new InternalError("NoE2EEKey", `Invalid E2EE group shared key for ${mid}`);
		}
		const plainText = await aesCbcDecrypt(aes_key, aes_iv, encryptedSharedKey);
		this.e2eeLog("getE2EELocalPublicKeyDecryptedLength", plainText.length);
		if (plainText.length !== 32) {
			throw new InternalError("NoE2EEKey", `Invalid E2EE group key length for ${mid}`);
		}
		const decrypted = bytesToBase64(plainText);
		const data: GroupKey = {
			privKey: decrypted,
			keyId: groupKeyId,
		};
		// The group response is the group's usable info: its spec version and
		// allowed content types decide how later sends are encrypted.
		await this.saveE2EEUsableInfo(mid, {
			currentKeyId: groupKeyId,
			specVersion: e2eeGroupSharedKey.specVersion as number,
			allowedTypes: normalizeAllowedTypes(e2eeGroupSharedKey.allowedTypes),
		});
		await this.client.storage
			.set(`e2eeGroupKeys:${mid}:${groupKeyId}`, { ...data })
			.catch(() => {});
		// Consumers that predate the per-keyId slot only know the unsuffixed
		// one, so keep it pointing at the key used most recently.
		await this.client.storage.set(`e2eeGroupKeys:${mid}`, { ...data }).catch(() => {});
		return data;
	}
	public async tryRegisterE2EEGroupKey(chatMid: string): Promise<StructOf<"Pb1_U3">> {
		const existing = this.groupKeyRegistrations.get(chatMid);
		if (existing) return existing as Promise<never>;
		const run = this.#tryRegisterE2EEGroupKey(chatMid);
		this.groupKeyRegistrations.set(chatMid, run as Promise<never>);
		try {
			return await run;
		} finally {
			this.groupKeyRegistrations.delete(chatMid);
		}
	}
	async #tryRegisterE2EEGroupKey(chatMid: string): Promise<StructOf<"Pb1_U3">> {
		const e2eePublicKeys = await this.client.talk.getLastE2EEPublicKeys({
			chatMid,
		});
		const members: string[] = [];
		const keyIds: number[] = [];
		const encryptedSharedKeys: Uint8Array[] = [];
		const selfMid = this.client.profile?.mid;
		if (!selfMid)
			throw new InternalError("NoE2EEKey", "E2EE group key registration requires a profile");
		const selfEntry = e2eePublicKeys.get(selfMid);
		if (!selfEntry)
			throw new InternalError(
				"NoE2EEKey",
				"Self member is absent from E2EE group key registration",
			);
		const selfKeyId = selfEntry.keyId as number;
		const selfKeyData = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
		if (!selfKeyData) {
			throw new InternalError(
				"NoE2EEKey",
				"E2EE Key has not been saved, try register `saveE2EESelfKeyDataByKeyId` or use E2EE Login",
			);
		}
		const selfKey = base64ToBytes(selfKeyData.privKey);
		// Clamp the key like every key the LINE apps create. They run X25519
		// over all 256 bits of the scalar without clamping, so an unclamped key
		// gives them different message keys than linejs (#301).
		const private_key = clampX25519(randomBytes(32));
		for (const [mid, key] of e2eePublicKeys) {
			{
				members.push(mid);
				const keyId = key.keyId as number;
				if (
					!Number.isInteger(keyId) ||
					!key.keyData ||
					toBytes(key.keyData as Uint8Array).length !== 32
				) {
					throw new InternalError("NoE2EEKey", `Invalid E2EE public key for group member ${mid}`);
				}
				keyIds.push(keyId);

				const aesKey = await this.generateSharedSecret(selfKey, toBytes(key.keyData as Uint8Array));
				const aes_key = await this.getSHA256Sum(aesKey, "Key");
				const aes_iv = this.xor(await this.getSHA256Sum(aesKey, "IV"));
				const encryptedSharedKey = await aesCbcEncrypt(aes_key, aes_iv, private_key);
				encryptedSharedKeys.push(encryptedSharedKey);
			}
		}
		return this.client.talk.registerE2EEGroupKey({
			keyVersion: 1,
			chatMid,
			keyIds,
			members,
			encryptedSharedKeys,
		});
	}
	public async generateSharedSecret(
		privateKey: Uint8Array,
		publicKey: Uint8Array,
	): Promise<Uint8Array> {
		this.e2eeLog("generateSharedSecretKeyInfo", {
			privateKey: privateKey.length,
			publicKey: publicKey.length,
		});
		// Plain x25519 (not x25519SharedSecret) to keep the old
		// curve25519-js behaviour of returning an all-zero secret for
		// low-order public keys instead of throwing.
		return await x25519(privateKey, publicKey);
	}

	/**
	 * ECDH with a group private key, as the LINE apps compute it: over the raw
	 * scalar, without clamping. For a clamped key (every key the LINE apps
	 * create) this is plain X25519. Group keys created by linejs before #301
	 * were not clamped, and this makes them readable by the LINE apps again.
	 *
	 * Only group keys take this path. A linejs account key is used with the
	 * public key it registered, which was derived with clamping.
	 */
	public async generateGroupSharedSecret(
		groupPrivateKey: Uint8Array,
		publicKey: Uint8Array,
	): Promise<Uint8Array> {
		if (groupPrivateKey.length === 32 && !isClampedX25519(groupPrivateKey)) {
			return await x25519Unclamped(groupPrivateKey, publicKey);
		}
		return await this.generateSharedSecret(groupPrivateKey, publicKey);
	}

	/**
	 * Shared secrets to try when decrypting. Messages linejs itself sent under
	 * an unclamped group key before #301 used clamped X25519, so that one is
	 * tried second.
	 */
	async #decryptionSecrets(
		privateKey: Uint8Array,
		publicKey: Uint8Array,
		isGroupKey: boolean,
	): Promise<Uint8Array[]> {
		if (!isGroupKey) return [await this.generateSharedSecret(privateKey, publicKey)];
		const secret = await this.generateGroupSharedSecret(privateKey, publicKey);
		if (privateKey.length === 32 && !isClampedX25519(privateKey)) {
			return [secret, await this.generateSharedSecret(privateKey, publicKey)];
		}
		return [secret];
	}

	public xor(buf: Uint8Array): Uint8Array {
		const bufLength = Math.floor(buf.length / 2);
		const buf2 = new Uint8Array(bufLength);
		for (let i = 0; i < bufLength; i++) {
			buf2[i] = buf[i] ^ buf[bufLength + i];
		}
		return buf2;
	}

	public async getSHA256Sum(...args: (string | Uint8Array)[]): Promise<Uint8Array> {
		return await sha256(concatBytes(args.map((arg) => toBytes(arg))));
	}

	public async encryptAESECB(aesKey: Uint8Array, plainData: Uint8Array): Promise<Uint8Array> {
		return await aesEcbEncrypt(aesKey, plainData, { padding: false });
	}

	public async decodeE2EEKeyV1(
		data: LooseType,
		secret: Uint8Array,
	): Promise<
		| {
				keyId: LooseType;
				privKey: Uint8Array;
				pubKey: Uint8Array;
				e2eeVersion: LooseType;
		  }
		| undefined
	> {
		if (data === undefined || data === null || data === "") return undefined;
		if (typeof data === "string") {
			try {
				data = JSON.parse(data);
			} catch {
				throw new InternalError(
					"NoE2EEKey",
					"E2EE info is not valid JSON; refusing to register a new key",
				);
			}
		} else if (typeof ThriftStruct !== "undefined" && data instanceof ThriftStruct) {
			const plain: Record<string, unknown> = {};
			for (const name of ["encryptedKeyChain", "keyId", "publicKey", "e2eeVersion"]) {
				try {
					plain[name] = data.$get(name);
				} catch {
					/* unnamed struct */
				}
			}
			data = plain;
		} else if (data instanceof Map) {
			data = Object.fromEntries(data);
		}
		if (
			!data ||
			typeof data !== "object" ||
			!data.encryptedKeyChain ||
			!data.publicKey ||
			data.keyId === undefined
		) {
			// Present but unreadable (e.g. unnamed fid struct): never fall
			// through to registering a fresh key and losing history.
			throw new InternalError(
				"NoE2EEKey",
				"E2EE info present but unreadable; refusing to register a new key",
			);
		}
		if (data?.encryptedKeyChain) {
			const encryptedKeyChain = bytesField(data.encryptedKeyChain, "encryptedKeyChain");
			const keyId = data.keyId;
			const publicKey = bytesField(data.publicKey, "publicKey");
			const e2eeVersion = data.e2eeVersion;
			const keys = await this.decryptKeyChainEntries(publicKey, secret, encryptedKeyChain);
			const selected = keys.find((key) => String(key.keyId) === String(keyId));
			if (!selected) {
				throw new InternalError("NoE2EEKey", "Requested keyId is absent from the login keychain");
			}
			const { privKey, pubKey } = selected;
			// Server verification is deferred until the login token is installed.
			this.loginKey = { keyId, privKey };
			// Keep historical generations under their own IDs, never the selected ID.
			for (const key of keys) {
				await this.saveE2EESelfKeyDataByKeyId(key.keyId, {
					keyId: key.keyId,
					privKey: bytesToBase64(key.privKey),
					pubKey: bytesToBase64(key.pubKey),
					e2eeVersion,
				});
			}
			return {
				keyId,
				privKey,
				pubKey,
				e2eeVersion,
			};
		}
	}
	public async decryptKeyChain(
		publicKey: Uint8Array,
		privateKey: Uint8Array,
		encryptedKeyChain: Uint8Array,
		keyId?: number | string,
	): Promise<Uint8Array[]> {
		const keys = await this.decryptKeyChainEntries(publicKey, privateKey, encryptedKeyChain);
		const selected =
			keyId === undefined
				? keys.length === 1
					? keys[0]
					: undefined
				: keys.find((key) => String(key.keyId) === String(keyId));
		if (!selected) {
			throw new InternalError("NoE2EEKey", "A matching keyId is required for the login keychain");
		}
		return [selected.privKey, selected.pubKey];
	}

	private async decryptKeyChainEntries(
		publicKey: Uint8Array,
		privateKey: Uint8Array,
		encryptedKeyChain: Uint8Array,
	): Promise<Array<{ keyId: number; privKey: Uint8Array; pubKey: Uint8Array }>> {
		const sharedSecret = await this.generateSharedSecret(privateKey, publicKey);
		const aesKey = await this.getSHA256Sum(sharedSecret, "Key");
		const aesIv = this.xor(await this.getSHA256Sum(sharedSecret, "IV"));
		const keychainData = await aesCbcDecrypt(aesKey, aesIv, encryptedKeyChain, {
			padding: false,
		});
		const entries = decodeStruct(keychainData).$get(1);
		if (!Array.isArray(entries) || entries.length === 0) {
			throw new InternalError("NoE2EEKey", "Login keychain is empty or malformed");
		}
		const seen = new Set<number>();
		const result: Array<{ keyId: number; privKey: Uint8Array; pubKey: Uint8Array }> = [];
		for (const entry of entries as ThriftStruct[]) {
			const keyId = entry.$get(2) as number;
			if (!Number.isInteger(keyId) || seen.has(keyId)) {
				throw new InternalError(
					"NoE2EEKey",
					"Login keychain contains an invalid or duplicate keyId",
				);
			}
			seen.add(keyId);
			const pubKey = toBytes(entry.$get(4) as Uint8Array);
			const privKey = toBytes(entry.$get(5) as Uint8Array);
			if (
				privKey.length !== 32 ||
				pubKey.length !== 32 ||
				!(await this.verifyE2EEKeyPair(privKey, pubKey))
			) {
				throw new InternalError("NoE2EEKey", "Login keychain contains an invalid key pair");
			}
			result.push({ keyId, privKey, pubKey });
		}
		return result;
	}

	public async encryptDeviceSecret(
		publicKey: Uint8Array,
		privateKey: Uint8Array,
		encryptedKeyChain: Uint8Array,
	): Promise<Uint8Array> {
		const sharedSecret = await this.generateSharedSecret(privateKey, publicKey);
		const aesKey = await this.getSHA256Sum(sharedSecret, "Key");
		encryptedKeyChain = this.xor(await this.getSHA256Sum(encryptedKeyChain));
		return await aesEcbEncrypt(aesKey, encryptedKeyChain, { padding: false });
	}

	/**
	 * V2 additional authenticated data, built the way the LINE apps build
	 * it: a fixed 82-byte buffer holding
	 * `UTF8(to) || UTF8(from) || int32BE(senderKeyId) ||
	 *  int32BE(receiverKeyId) || int32BE(2) || int32BE(contentType)`.
	 * Real MIDs are 33 bytes each (33 + 33 + 4*4 = 82); shorter MIDs leave
	 * zero bytes at the end of the buffer.
	 *
	 * If the MIDs do not fit, the apps' `ByteBuffer` overflows and throws.
	 * We throw too instead of falling back to the old variable-length
	 * concatenation: emitting an AAD no official client can reproduce would
	 * produce undecryptable messages, and real MIDs always fit. Decryption
	 * still tries the legacy variable-length AAD (see
	 * {@link E2EE.decryptE2EEMessageV2}) so messages linejs sent before this
	 * change — only distinguishable when a MID is not 33 bytes — stay
	 * readable.
	 */
	public generateAAD(a: string, b: string, c: number, d: number, e = 2, f = 0): Uint8Array {
		const aBytes = utf8Encode(a);
		const bBytes = utf8Encode(b);
		if (aBytes.length + bBytes.length + 16 > 82) {
			throw new InternalError(
				"E2EEInvalidArgument",
				`MIDs too long for the fixed 82-byte V2 AAD (${aBytes.length} + ${bBytes.length} bytes)`,
			);
		}
		const aad = new Uint8Array(82);
		aad.set(aBytes, 0);
		aad.set(bBytes, aBytes.length);
		const view = new DataView(aad.buffer);
		let offset = aBytes.length + bBytes.length;
		for (const value of [c, d, e, f]) {
			view.setInt32(offset, value);
			offset += 4;
		}
		return aad;
	}

	/** Pre-82-byte linejs AAD: plain variable-length concatenation. */
	#legacyAAD(a: string, b: string, c: number, d: number, e: number, f: number): Uint8Array {
		return concatBytes([
			utf8Encode(a),
			utf8Encode(b),
			this.getIntBytes(c),
			this.getIntBytes(d),
			this.getIntBytes(e),
			this.getIntBytes(f),
		]);
	}

	/**
	 * AADs to try when decrypting V2: the fixed 82-byte form first, then
	 * the legacy variable-length form when it differs (short MIDs) or when
	 * the fixed form cannot be built at all (overlong MIDs only old linejs
	 * could have encrypted to).
	 */
	#aadCandidates(
		to: string,
		_from: string,
		senderKeyId: number,
		receiverKeyId: number,
		specVersion: number,
		contentType: number,
	): Uint8Array[] {
		const legacy = this.#legacyAAD(to, _from, senderKeyId, receiverKeyId, specVersion, contentType);
		try {
			const fixed = this.generateAAD(
				to,
				_from,
				senderKeyId,
				receiverKeyId,
				specVersion,
				contentType,
			);
			return timingSafeEqualBytes(fixed, legacy) ? [fixed] : [fixed, legacy];
		} catch (_e) {
			return [legacy];
		}
	}
	public getIntBytes(i: number): Uint8Array {
		if (!Number.isInteger(i))
			throw new InternalError("E2EEInvalidArgument", "key id must be an integer");
		const buffer = new ArrayBuffer(4);
		new DataView(buffer).setInt32(0, i);
		return new Uint8Array(buffer);
	}

	public async encryptE2EEMessage(
		to: string,
		data: string | Location | Record<string, LooseType>,
		contentType: ContentType = 0,
		specVersion = 2,
	): Promise<Uint8Array[]> {
		const contentTypeValue = thriftEnumValue("ContentType", contentType);
		if (contentTypeValue === undefined) {
			throw new InternalError("E2EEInvalidArgument", `Unknown contentType: ${contentType}`);
		}
		if (!to || ![0, 1, 2].includes(this.client.getToType(to) ?? -1)) {
			throw new InternalError("Invalid mid", to);
		}
		const _from = this.client.profile?.mid as string;
		if (!_from) throw new InternalError("NoE2EEKey", "E2EE encryption requires a profile");
		if (specVersion !== 1 && specVersion !== 2) {
			throw new InternalError("Not support E2EE", `specVersion ${specVersion}`);
		}
		const selfKeyData = await this.getE2EESelfKeyData(_from);

		const senderKeyId = selfKeyData.keyId;
		let receiverKeyId: number, keyData;
		let allowedTypes: number[] | undefined;

		if (this.client.getToType(to) === LINETypes.enums.MIDType.USER) {
			const privateKey = base64ToBytes(selfKeyData.privKey);
			const receiverKeyData = await this.client.talk.negotiateE2EEPublicKey({
				mid: to,
			});
			// The negotiated spec version and allowed content types are the
			// destination's usable info; they, not the caller's default,
			// decide how this message is encrypted. UNKNOWN (-1) or any
			// other value means E2EE is not usable for this peer: throw
			// rather than send plaintext or guess a version.
			specVersion = receiverKeyData.specVersion!;
			allowedTypes = normalizeAllowedTypes(receiverKeyData.allowedTypes);

			if (specVersion !== 1 && specVersion !== 2) {
				throw new InternalError("Not support E2EE", `${to}`);
			}

			const publicKey = receiverKeyData.publicKey;
			if (!publicKey) {
				throw new InternalError("No E2EEKey", `No E2EE public key negotiated for ${to}`);
			}
			receiverKeyId = publicKey.keyId!;
			await this.saveE2EEUsableInfo(to, {
				currentKeyId: receiverKeyId,
				specVersion,
				allowedTypes,
			});
			const receiverKeyDataBuffer = toBytes(publicKey.keyData as Uint8Array);
			keyData = await this.generateSharedSecret(privateKey, receiverKeyDataBuffer);
		} else {
			const groupK = (await this.getE2EELocalPublicKey(to, undefined)) as GroupKey;
			const privK = base64ToBytes(groupK.privKey);
			const pubK = base64ToBytes(selfKeyData.pubKey);
			receiverKeyId = groupK.keyId;
			keyData = await this.generateGroupSharedSecret(privK, pubK);
			// Fetching the group key recorded the group's usable info (spec
			// version + allowed types from the shared-key response). Use it
			// when present; a group key cached by an older version has none
			// recorded, and the caller's specVersion stands as before.
			const usableInfo = await this.getE2EEUsableInfo(to);
			if (usableInfo?.specVersion !== undefined) {
				if (usableInfo.specVersion !== 1 && usableInfo.specVersion !== 2) {
					throw new InternalError("Not support E2EE", `${to}`);
				}
				specVersion = usableInfo.specVersion;
			}
			allowedTypes = usableInfo?.allowedTypes;
		}
		this.assertContentTypeAllowed(to, allowedTypes, contentTypeValue);
		// V2 nonce sequence numbers are per destination, persisted and
		// pre-incremented before encrypting, as in the LINE apps.
		const options =
			specVersion === 2 ? { sequenceNumber: await this.nextE2EESequenceNumber(to) } : {};
		if (contentTypeValue === LINETypes.enums.ContentType.LOCATION && typeof data === "object") {
			return await this.encryptE2EELocationMessage(
				senderKeyId,
				receiverKeyId,
				keyData,
				specVersion,
				data as Location,
				to,
				_from,
				options,
			);
		} else if (typeof data === "string" || data instanceof Uint8Array) {
			return await this.encryptE2EETextMessage(
				senderKeyId,
				receiverKeyId,
				keyData,
				specVersion,
				data,
				to,
				_from,
				options,
			);
		} else {
			return await this.encryptE2EEMessageByData(
				senderKeyId,
				receiverKeyId,
				keyData,
				specVersion,
				data,
				to,
				_from,
				contentTypeValue,
				options,
			);
		}
	}

	public async encryptE2EETextMessage(
		senderKeyId: number,
		receiverKeyId: number,
		keyData: Uint8Array,
		specVersion: number,
		text: string | Uint8Array,
		to: string,
		_from: string,
		options: { sequenceNumber?: bigint } = {},
	): Promise<Uint8Array[]> {
		if (specVersion === 1) {
			return await this.encryptE2EETextMessageV1(senderKeyId, receiverKeyId, keyData, text);
		}
		if (specVersion !== 2) {
			throw new InternalError("Not support E2EE", `specVersion ${specVersion}`);
		}
		const salt = randomBytes(16);
		const gcmKey = await this.getSHA256Sum(keyData, salt, "Key");
		const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, 0);
		const sign = buildE2EEV2Nonce(this.#resolveSequenceNumber(to, options.sequenceNumber));
		const data = utf8Encode(
			JSON.stringify({ text: typeof text === "string" ? text : utf8Decode(text) }),
		);
		const encData = await this.encryptE2EEMessageV2(data, gcmKey, sign, aad);

		const bSenderKeyId = this.getIntBytes(senderKeyId);
		const bReceiverKeyId = this.getIntBytes(receiverKeyId);

		this.e2eeLog(
			"encryptE2EETextMessageSenderKeyId",
			`${senderKeyId} (${bytesToHex(bSenderKeyId)})`,
		);
		this.e2eeLog(
			"encryptE2EETextMessageReceiverKeyId",
			`${receiverKeyId} (${bytesToHex(bReceiverKeyId)})`,
		);

		return [salt, encData, sign, bSenderKeyId, bReceiverKeyId];
	}

	/**
	 * Letter Sealing spec-1 text chunks for a group: AES-256-CBC with the key and
	 * IV derived from the shared secret and an 8-byte salt (what
	 * `decryptE2EEMessageV1` reads). The 16-byte signature chunk matches what the
	 * PC LINE client sends (captured with Frida): AES-256-ECB, under the same AES
	 * key, of the two halves of SHA-256(ciphertext) XORed together.
	 *
	 * Verified for group text only.
	 */
	public async encryptE2EETextMessageV1(
		senderKeyId: number,
		receiverKeyId: number,
		keyData: Uint8Array,
		text: string | Uint8Array,
	): Promise<Uint8Array[]> {
		return await this.#encryptE2EEJsonV1(
			senderKeyId,
			receiverKeyId,
			keyData,
			JSON.stringify({ text: typeof text === "string" ? text : utf8Decode(text) }),
		);
	}

	/** Letter Sealing spec-1 chunks for an already-built plaintext JSON. */
	async #encryptE2EEJsonV1(
		senderKeyId: number,
		receiverKeyId: number,
		keyData: Uint8Array,
		plaintextJson: string,
	): Promise<Uint8Array[]> {
		const salt = randomBytes(8);
		const key = await this.getSHA256Sum(keyData, salt, "Key");
		const iv = this.xor(await this.getSHA256Sum(keyData, salt, "IV"));
		const encData = await aesCbcEncrypt(key, iv, utf8Encode(plaintextJson));
		const sign = await aesEcbEncrypt(key, this.xor(await this.getSHA256Sum(encData)), {
			padding: false,
		});
		return [salt, encData, sign, this.getIntBytes(senderKeyId), this.getIntBytes(receiverKeyId)];
	}

	public async encryptE2EEMessageByData(
		senderKeyId: number,
		receiverKeyId: number,
		keyData: Uint8Array,
		specVersion: number,
		rawdata: Record<string, LooseType>,
		to: string,
		_from: string,
		contentType: number,
		options: { sequenceNumber?: bigint } = {},
	): Promise<Uint8Array[]> {
		if (specVersion === 1) {
			return await this.#encryptE2EEJsonV1(
				senderKeyId,
				receiverKeyId,
				keyData,
				JSON.stringify(rawdata),
			);
		}
		if (specVersion !== 2) {
			throw new InternalError("Not support E2EE", `specVersion ${specVersion}`);
		}
		const salt = randomBytes(16);
		const gcmKey = await this.getSHA256Sum(keyData, salt, "Key");
		const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, contentType);
		const sign = buildE2EEV2Nonce(this.#resolveSequenceNumber(to, options.sequenceNumber));
		const data = utf8Encode(JSON.stringify(rawdata));
		const encData = await this.encryptE2EEMessageV2(data, gcmKey, sign, aad);

		const bSenderKeyId = this.getIntBytes(senderKeyId);
		const bReceiverKeyId = this.getIntBytes(receiverKeyId);

		this.e2eeLog(
			"encryptE2EEDataMessageSenderKeyId",
			`${senderKeyId} (${bytesToHex(bSenderKeyId)})`,
		);
		this.e2eeLog(
			"encryptE2EEDataMessageReceiverKeyId",
			`${receiverKeyId} (${bytesToHex(bReceiverKeyId)})`,
		);

		return [salt, encData, sign, bSenderKeyId, bReceiverKeyId];
	}

	#normalizeLocation(location: Location): Record<string, unknown> {
		const names = [
			"title",
			"address",
			"latitude",
			"longitude",
			"phone",
			"categoryId",
			"provider",
			"accuracy",
			"altitudeMeters",
		] as const;
		const out: Record<string, unknown> = {};
		const src: Record<string, unknown> =
			typeof ThriftStruct !== "undefined" && location instanceof ThriftStruct
				? (location as LooseType).$toPlain()
				: (location as Record<string, unknown>);
		names.forEach((name, i) => {
			const value = src[name] ?? src[String(i + 1)];
			if (value !== undefined) out[name] = value;
		});
		// Unknown fids are dropped rather than emitted in a form the
		// receiver cannot parse; provider is always numeric.
		if (typeof out.provider === "string") {
			const providers: Record<string, number> = {
				GOOGLE: 0,
				BAIDU: 1,
				FOURSQUARE: 2,
				YAHOOJAPAN: 3,
				KINGWAY: 4,
			};
			if (!(out.provider in providers))
				throw new InternalError(
					"E2EEInvalidArgument",
					`Unknown location provider: ${out.provider}`,
				);
			out.provider = providers[out.provider];
		}
		return out;
	}

	public async encryptE2EELocationMessage(
		senderKeyId: number,
		receiverKeyId: number,
		keyData: Uint8Array,
		specVersion: number,
		location: Location,
		to: string,
		_from: string,
		options: { sequenceNumber?: bigint } = {},
	): Promise<Uint8Array[]> {
		if (specVersion === 1) {
			return await this.#encryptE2EEJsonV1(
				senderKeyId,
				receiverKeyId,
				keyData,
				JSON.stringify({
					location: this.#normalizeLocation(location),
				}),
			);
		}
		if (specVersion !== 2) {
			throw new InternalError("Not support E2EE", `specVersion ${specVersion}`);
		}
		const salt = randomBytes(16);
		const gcmKey = await this.getSHA256Sum(keyData, salt, "Key");
		const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, 15);
		const sign = buildE2EEV2Nonce(this.#resolveSequenceNumber(to, options.sequenceNumber));
		const data = utf8Encode(
			JSON.stringify({
				location: this.#normalizeLocation(location),
			}),
		);
		const encData = await this.encryptE2EEMessageV2(data, gcmKey, sign, aad);

		const bSenderKeyId = this.getIntBytes(senderKeyId);
		const bReceiverKeyId = this.getIntBytes(receiverKeyId);

		this.e2eeLog(
			"encryptE2EELocationMessageSenderKeyId",
			`${senderKeyId} (${bytesToHex(bSenderKeyId)})`,
		);
		this.e2eeLog(
			"encryptE2EELocationMessageReceiverKeyId",
			`${receiverKeyId} (${bytesToHex(bReceiverKeyId)})`,
		);

		return [salt, encData, sign, bSenderKeyId, bReceiverKeyId];
	}

	public async encryptE2EEMessageV2(
		data: Uint8Array,
		gcmKey: Uint8Array,
		nonce: Uint8Array,
		aad: Uint8Array,
	): Promise<Uint8Array> {
		this.e2eeLog("createCipheriv", {
			dataLength: data.length,
			nonceLength: nonce.length,
			aadLength: aad.length,
		});
		return await aesGcmEncrypt(gcmKey, nonce, data, aad);
	}

	/**
	 * Spec version for an explicit decrypt call. A missing or unknown
	 * `e2eeVersion` is UNKNOWN in the LINE apps and is never decrypted
	 * (linejs used to assume "2"); explicit decrypt entry points throw so
	 * the caller cannot mistake the ciphertext for an empty plaintext.
	 * Existing tests and the mock always set `e2eeVersion`, so no
	 * assume-version-2 compatibility option is provided.
	 */
	#specVersionOrThrow(messageObj: Message): 1 | 2 {
		const specVersion = e2eeSpecVersionFromMetadata(messageObj.contentMetadata);
		if (specVersion === undefined) {
			throw new InternalError(
				"E2EEUnknownVersion",
				`Unknown or missing e2eeVersion: ${messageObj.contentMetadata instanceof Map ? messageObj.contentMetadata.get("e2eeVersion") : (messageObj.contentMetadata as { e2eeVersion?: string } | undefined)?.e2eeVersion}`,
			);
		}
		return specVersion;
	}

	#validateDecryptInput(messageObj: Message): {
		chunks: Uint8Array[];
		contentType: number;
		toType: LooseType;
	} {
		const specVersion = this.#specVersionOrThrow(messageObj);
		void specVersion;
		if (!messageObj.from || !messageObj.to) {
			throw new InternalError("E2EEInvalidArgument", "E2EE message missing from/to");
		}
		const rawChunks = messageObj.chunks ?? [];
		if (!Array.isArray(rawChunks) || rawChunks.length < 5) {
			throw new InternalError("E2EEInvalidArgument", "E2EE message needs at least 5 chunks");
		}
		const chunks = rawChunks.map((chunk: LooseType) =>
			typeof chunk === "string" ? utf8Encode(chunk) : chunk,
		);
		for (const chunk of chunks.slice(0, 5)) {
			if (!(chunk instanceof Uint8Array) || chunk.length === 0) {
				throw new InternalError("E2EEInvalidArgument", "E2EE chunk is missing or not binary");
			}
		}
		if (chunks[3].length > 8 || chunks[4].length > 8) {
			throw new InternalError("E2EEInvalidArgument", "E2EE key id chunk too long");
		}
		const ctRaw = messageObj.contentType as LooseType;
		const contentType = typeof ctRaw === "string" ? thriftEnumValue("ContentType", ctRaw) : ctRaw;
		if (typeof contentType !== "number" || !Number.isInteger(contentType)) {
			throw new InternalError("E2EEInvalidArgument", `Unknown contentType: ${ctRaw}`);
		}
		const toType = messageObj.toType as LooseType;
		if (!(
			toType === LINETypes.enums.MIDType.USER ||
			toType === "USER" ||
			toType === LINETypes.enums.MIDType.GROUP ||
			toType === "GROUP" ||
			toType === LINETypes.enums.MIDType.ROOM ||
			toType === "ROOM"
		)) {
			throw new InternalError("E2EEInvalidArgument", `Unknown toType: ${toType}`);
		}
		return { chunks, contentType, toType };
	}
	#assertPlaintextObject(decrypted: LooseType): Record<string, LooseType> {
		if (!decrypted || typeof decrypted !== "object" || Array.isArray(decrypted)) {
			throw new InternalError("E2EEInvalidPlaintext", "E2EE plaintext is not a JSON object");
		}
		return decrypted;
	}

	/** Decrypts NONE/LOCATION in place. Other content types are
	 * returned still-encrypted (chunks intact), not plaintext. */
	public async decryptE2EEMessage(messageObj: Message): Promise<Message> {
		// Like the apps: UNKNOWN version or fewer than 5 chunks means this
		// is not decrypted here at all; the message is returned unchanged
		// instead of being treated as version 2 or as plaintext.
		if (
			!messageObj.chunks ||
			messageObj.chunks.length < 5 ||
			e2eeSpecVersionFromMetadata(messageObj.contentMetadata) === undefined
		) {
			return messageObj;
		}
		if (
			(messageObj.contentType === "NONE" ||
				messageObj.contentType === LINETypes.enums.ContentType.NONE) &&
			messageObj.chunks
		) {
			const [text, meta] = await this.decryptE2EETextMessage(messageObj);
			messageObj.text = text;
			// Apply onto the existing ThriftMap so duplicate/__proto__
			// keys and untouched entries survive.
			const existing = messageObj.contentMetadata as unknown as Map<string, string> | undefined;
			if (existing instanceof Map) {
				for (const [k, v] of Object.entries(meta)) existing.set(k, v);
			} else {
				messageObj.contentMetadata = { ...meta } as unknown as Message["contentMetadata"];
			}
		} else if (
			(messageObj.contentType === "LOCATION" ||
				messageObj.contentType === LINETypes.enums.ContentType.LOCATION) &&
			messageObj.chunks
		) {
			messageObj.location = await this.decryptE2EELocationMessage(messageObj);
		}

		return messageObj;
	}

	public async decryptE2EETextMessage(
		messageObj: Message,
		isSelf = false,
	): Promise<[string, Record<string, string>]> {
		const _from = messageObj.from as string;
		const to = messageObj.to as string;
		if (_from === this.client.profile?.mid) {
			isSelf = true;
		}
		const toType = messageObj.toType;
		const specVersion = this.#specVersionOrThrow(messageObj);
		// As in decryptE2EELocationMessage: incoming enum names must become
		// the numeric value the AAD carries.
		const contentType =
			typeof messageObj.contentType === "string"
				? thriftEnumValue("ContentType", messageObj.contentType)
				: messageObj.contentType;
		const { chunks } = this.#validateDecryptInput(messageObj);
		const senderKeyId = byte2int(chunks[3]);
		const receiverKeyId = byte2int(chunks[4]);
		this.e2eeLog("decryptE2EETextMessageSenderKeyId", senderKeyId);
		this.e2eeLog("decryptE2EETextMessageReceiverKeyId", receiverKeyId);

		let privK: Uint8Array;
		let pubK: LooseType;
		let selfPubKey: Uint8Array | undefined;

		if (toType === LINETypes.enums.MIDType.USER || toType === "USER") {
			// #88: pin self-key by id from envelope.
			const selfKeyId = isSelf ? senderKeyId : receiverKeyId;
			const selfKey = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
			if (!selfKey) {
				throw new InternalError("NoE2EEKey", `No E2EE self key for keyId ${selfKeyId}`);
			}
			privK = base64ToBytes(selfKey.privKey);
			selfPubKey = base64ToBytes(selfKey.pubKey);
			pubK = await this.getE2EELocalPublicKey(
				isSelf ? to : _from,
				isSelf ? receiverKeyId : senderKeyId,
			);
		} else {
			const selfKey = await this.getE2EESelfKeyData(this.client.profile!.mid!);
			selfPubKey = base64ToBytes(selfKey.pubKey);
			const groupK = (await this.getE2EELocalPublicKey(to, receiverKeyId)) as GroupKey;
			privK = base64ToBytes(groupK.privKey);
			pubK = selfPubKey;
			if (_from !== this.client.profile?.mid) {
				pubK = await this.getE2EELocalPublicKey(_from, senderKeyId);
			}
		}

		const isGroupKey = !(toType === LINETypes.enums.MIDType.USER || toType === "USER");
		let decrypted;
		if (specVersion === 2) {
			decrypted = await this.decryptE2EEMessageV2(
				to,
				_from,
				chunks,
				privK,
				pubK,
				specVersion,
				contentType as number,
				isGroupKey,
			);
		} else {
			decrypted = await this.decryptE2EEMessageV1(chunks, privK, pubK, isGroupKey);
		}
		this.#assertPlaintextObject(decrypted);
		if (decrypted.text !== undefined && typeof decrypted.text !== "string") {
			throw new InternalError("E2EEInvalidPlaintext", "E2EE text is not a string");
		}
		const text = decrypted.text || "";
		const meta: Record<string, string> = {};
		for (const key in decrypted) {
			if (key === "text") {
				continue;
			}
			if (Object.prototype.hasOwnProperty.call(decrypted, key)) {
				const val = decrypted[key];
				const metaValue = typeof val === "string" ? val : JSON.stringify(val);
				Object.defineProperty(meta, key, {
					value: metaValue,
					enumerable: true,
					writable: true,
					configurable: true,
				});
			}
		}
		return [text, meta];
	}
	public async decryptE2EELocationMessage(
		messageObj: Message,
		isSelf = false,
	): Promise<StructOf<"Location">> {
		const _from = messageObj.from as string;
		if (_from === this.client.profile?.mid) {
			isSelf = true;
		}
		const to = messageObj.to as string;
		const toType = messageObj.toType;
		const specVersion = this.#specVersionOrThrow(messageObj);
		// Incoming messages carry the enum *name* (e.g. "LOCATION"):
		// ThriftStruct enum fields decode to name strings. The AAD needs the
		// numeric value (LOCATION = 15) — passing the string through produced
		// NaN → 0 in getIntBytes, so decryption always failed GCM auth.
		const contentType =
			typeof messageObj.contentType === "string"
				? thriftEnumValue("ContentType", messageObj.contentType)
				: messageObj.contentType;
		const { chunks } = this.#validateDecryptInput(messageObj);

		const senderKeyId = byte2int(chunks[3]);
		const receiverKeyId = byte2int(chunks[4]);
		this.e2eeLog("decryptE2EELocationMessageSenderKeyId", senderKeyId);
		this.e2eeLog("decryptE2EELocationMessageReceiverKeyId", receiverKeyId);

		let privK: Uint8Array;
		let pubK: LooseType;

		if (toType === LINETypes.enums.MIDType.USER || toType === "USER") {
			// #88: pin self-key by id from envelope.
			const selfKeyId = isSelf ? senderKeyId : receiverKeyId;
			const selfKey = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
			if (!selfKey) {
				throw new InternalError("NoE2EEKey", `No E2EE self key for keyId ${selfKeyId}`);
			}
			privK = base64ToBytes(selfKey.privKey);
			pubK = await this.getE2EELocalPublicKey(
				isSelf ? to : _from,
				isSelf ? receiverKeyId : senderKeyId,
			);
		} else {
			const selfKey = await this.getE2EESelfKeyData(this.client.profile?.mid as string);
			const groupK = (await this.getE2EELocalPublicKey(to, receiverKeyId)) as GroupKey;
			privK = base64ToBytes(groupK.privKey);
			pubK = base64ToBytes(selfKey.pubKey);
			if (_from !== this.client.profile?.mid) {
				pubK = await this.getE2EELocalPublicKey(_from, senderKeyId);
			}
		}

		const isGroupKey = !(toType === LINETypes.enums.MIDType.USER || toType === "USER");
		let decrypted;
		if (specVersion === 2) {
			decrypted = await this.decryptE2EEMessageV2(
				to,
				_from,
				chunks,
				privK,
				pubK,
				specVersion,
				contentType as number,
				isGroupKey,
			);
		} else {
			decrypted = await this.decryptE2EEMessageV1(chunks, privK, pubK, isGroupKey);
		}

		this.#assertPlaintextObject(decrypted);
		if (
			!decrypted.location ||
			typeof decrypted.location !== "object" ||
			Array.isArray(decrypted.location)
		) {
			throw new InternalError("E2EEInvalidPlaintext", "E2EE location is missing or not an object");
		}
		return createStruct("Location", this.#normalizeLocation(decrypted.location) as never);
	}
	public async decryptE2EEDataMessage(
		messageObj: Message,
		isSelf = false,
	): Promise<Record<string, LooseType>> {
		const _from = messageObj.from as string;
		const to = messageObj.to as string;
		if (_from === this.client.profile?.mid) {
			isSelf = true;
		}
		const toType = messageObj.toType;
		const specVersion = this.#specVersionOrThrow(messageObj);
		const contentType =
			typeof messageObj.contentType === "string"
				? thriftEnumValue("ContentType", messageObj.contentType)
				: messageObj.contentType;
		const { chunks } = this.#validateDecryptInput(messageObj);

		const senderKeyId = byte2int(chunks[3]);
		const receiverKeyId = byte2int(chunks[4]);

		let privK: Uint8Array;
		let pubK: LooseType;

		if (toType === LINETypes.enums.MIDType.USER || toType === "USER") {
			// #88: pin self-key by id from envelope.
			const selfKeyId = isSelf ? senderKeyId : receiverKeyId;
			const selfKey = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
			if (!selfKey) {
				throw new InternalError("NoE2EEKey", `No E2EE self key for keyId ${selfKeyId}`);
			}
			privK = base64ToBytes(selfKey.privKey);
			pubK = await this.getE2EELocalPublicKey(
				isSelf ? to : _from,
				isSelf ? receiverKeyId : senderKeyId,
			);
		} else {
			const selfKey = await this.getE2EESelfKeyData(this.client.profile?.mid as string);
			privK = base64ToBytes(selfKey.privKey);
			const groupK = (await this.getE2EELocalPublicKey(to, receiverKeyId)) as GroupKey;
			privK = base64ToBytes(groupK.privKey);
			pubK = base64ToBytes(selfKey.pubKey);
			if (_from !== this.client.profile?.mid) {
				pubK = await this.getE2EELocalPublicKey(_from, senderKeyId);
			}
		}

		const isGroupKey = !(toType === LINETypes.enums.MIDType.USER || toType === "USER");
		let decrypted;
		if (specVersion === 2) {
			decrypted = await this.decryptE2EEMessageV2(
				to,
				_from,
				chunks,
				privK,
				pubK,
				specVersion,
				contentType as number,
				isGroupKey,
			);
		} else {
			decrypted = await this.decryptE2EEMessageV1(chunks, privK, pubK, isGroupKey);
		}

		return this.#assertPlaintextObject(decrypted);
	}

	public async decryptE2EEMessageV1(
		chunks: Uint8Array[],
		privK: Uint8Array,
		pubK: Uint8Array,
		/** True when `privK` is a group shared key. */
		isGroupKey = false,
	): Promise<LooseType> {
		this.e2eeLog("decryptE2EEMessageV1_arg", { chunkCount: chunks?.length });
		if (!chunks || chunks.length < 5) {
			throw new InternalError("E2EEInvalidArgument", "E2EE message needs at least 5 chunks");
		}
		const salt = chunks[0];
		const message = chunks[1];
		const sign = chunks[2];
		const [aesKey, ...fallbacks] = await this.#decryptionSecrets(privK, pubK, isGroupKey);
		if (fallbacks.length) {
			try {
				return await this.#decryptV1WithSecret(salt, message, sign, aesKey);
			} catch (error) {
				this.e2eeLog("decryptE2EEMessageV1UnclampedFailed", String(error));
				return await this.#decryptV1WithSecret(salt, message, sign, fallbacks[0]);
			}
		}
		return await this.#decryptV1WithSecret(salt, message, sign, aesKey);
	}

	async #decryptV1WithSecret(
		salt: Uint8Array,
		message: Uint8Array,
		sign: Uint8Array,
		aesKey: Uint8Array,
	): Promise<LooseType> {
		const aes_key = await this.getSHA256Sum(aesKey, salt, "Key");
		const aes_iv = this.xor(await this.getSHA256Sum(aesKey, salt, "IV"));
		// Verify the signature chunk before decrypting, as the LINE apps
		// do: sign = AES-256-ECB(key, fold16(SHA-256(ciphertext))). The apps
		// ECB-decrypt the chunk and compare the folded digest with
		// Arrays.equals; re-encrypting and comparing in constant time is
		// equivalent. A mismatch is a decryption failure, never plaintext.
		const expectedSign = await aesEcbEncrypt(aes_key, this.xor(await this.getSHA256Sum(message)), {
			padding: false,
		});
		if (!timingSafeEqualBytes(sign, expectedSign)) {
			throw new InternalError("E2EESignatureError", "E2EE V1 signature verification failed");
		}
		this.e2eeLog("decryptE2EEMessageV1", { messageLength: message.length });

		let decrypted: Uint8Array;
		try {
			decrypted = await aesCbcDecrypt(aes_key, aes_iv, message);
		} catch {
			decrypted = await aesCbcDecrypt(aes_key, aes_iv, message, { padding: false });
		}

		this.e2eeLog("decryptE2EEMessageV1DecryptedMessage", decrypted.length);
		return this.#parseE2EEPlaintext(decrypted);
	}

	/** Strict-validate decrypted plaintext JSON, then parse it. */
	#parseE2EEPlaintext(decrypted: Uint8Array): LooseType {
		const text = utf8Decode(decrypted);
		validateE2EEPlaintextJson(text);
		const parsed = JSON.parse(text);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new InternalError("E2EEInvalidPlaintext", "E2EE plaintext is not a JSON object");
		}
		return parsed;
	}

	public async decryptE2EEMessageV2(
		to: string,
		_from: string,
		chunks: Uint8Array[],
		privK: Uint8Array,
		pubK: Uint8Array,
		specVersion = 2,
		contentType = 0,
		/** True when `privK` is a group shared key. */
		isGroupKey = false,
	): Promise<LooseType> {
		if (!chunks || chunks.length < 5) {
			throw new InternalError("E2EEInvalidArgument", "E2EE message needs at least 5 chunks");
		}
		const salt = chunks[0];
		const message = chunks[1];
		const sign = chunks[2];
		const senderKeyId = byte2int(chunks[3]);
		const receiverKeyId = byte2int(chunks[4]);
		// Fixed 82-byte AAD first; the legacy variable-length AAD second so
		// messages linejs sent before the 82-byte change (only possible to
		// tell apart when a MID is not 33 bytes) remain readable. GCM
		// authentication decides which, if any, is right.
		const aads = this.#aadCandidates(
			to,
			_from,
			senderKeyId,
			receiverKeyId,
			specVersion,
			contentType,
		);
		const secrets = await this.#decryptionSecrets(privK, pubK, isGroupKey);
		let firstError: unknown;
		for (const [index, secret] of secrets.entries()) {
			for (const aad of aads) {
				try {
					return await this.#decryptV2WithSecret(salt, message, sign, aad, secret);
				} catch (error) {
					firstError ??= error;
					if (index > 0 || aad !== aads[0]) {
						this.e2eeLog("decryptE2EEMessageV2CandidateFailed", String(error));
					}
				}
			}
		}
		throw firstError;
	}

	async #decryptV2WithSecret(
		salt: Uint8Array,
		message: Uint8Array,
		sign: Uint8Array,
		aad: Uint8Array,
		aesKey: Uint8Array,
	): Promise<LooseType> {
		const gcmKey = await this.getSHA256Sum(aesKey, salt, "Key");
		this.e2eeLog("decryptE2EEMessageV2Info", {
			iv: sign.length,
			key: gcmKey.length,
			tag: 16,
			aad: aad.length,
			encrypted: Math.max(0, message.length - 16),
		});
		let decrypted: Uint8Array;
		try {
			decrypted = await aesGcmDecrypt(gcmKey, sign, message, aad);
		} catch (error) {
			if (error instanceof Error) {
				this.e2eeLog("decryptE2EEMessageV2DecryptionFailed", error.message);
			}
			throw error;
		}
		this.e2eeLog("decryptE2EEMessageV2DecryptedMessage", decrypted.length);
		return this.#parseE2EEPlaintext(decrypted);
	}

	private e2eeLog(type: string, message: LooseType) {
		this.client.log("e2ee", { type, message });
	}

	public async createSqrSecret(base64Only: boolean = false): Promise<[Uint8Array, string]> {
		// Same key shape tweetnacl's box.keyPair produced: a clamped
		// random secret key and its X25519 public key.
		const secretKey = clampX25519(randomBytes(32));
		const publicKey = await x25519PublicKey(secretKey);
		const secret = encodeURIComponent(bytesToBase64(publicKey));
		const version = 1;

		if (base64Only) {
			return [secretKey, bytesToBase64(publicKey)];
		}
		return [secretKey, `?secret=${secret}&e2eeVersion=${version}`];
	}

	public async registerE2EEKeyPair(): Promise<{
		keyId: number;
		privKey: Uint8Array;
		pubKey: Uint8Array;
		e2eeVersion: number;
	}> {
		const privKey = clampX25519(randomBytes(32));
		const pubKey = await x25519PublicKey(privKey);
		const registered = await this.client.talk.registerE2EEPublicKey({
			publicKey: { version: 1, keyId: 0, keyData: pubKey, createdTime: 0 },
		});
		const keyId = registered.keyId;
		if (!Number.isInteger(keyId)) {
			throw new InternalError("NoE2EEKey", "E2EE key registration returned no keyId");
		}
		const keyData = {
			keyId,
			privKey: bytesToBase64(privKey),
			pubKey: bytesToBase64(pubKey),
			e2eeVersion: 1,
		};
		await this.saveE2EESelfKeyDataByKeyId(keyId as number, keyData);
		if (this.client.profile?.mid) await this.saveE2EESelfKeyData(keyData);
		this.e2eeLog("registerE2EEKeyPairSuccess", { keyId });
		return { keyId: keyId as number, privKey, pubKey, e2eeVersion: 1 };
	}

	// for e2ee next

	// AES-CTR variants. These used to be three implementations
	// (node:crypto, WebCrypto with a 32-bit counter, and crypto-js);
	// all now delegate to WebCrypto AES-CTR with a full 128-bit
	// big-endian counter (`length: 128`). For the media nonce derived
	// in deriveKeyMaterial (12 derived bytes + 4 zero bytes) the
	// counter starts at zero in its low 32 bits, so the old 32-bit
	// counter variant produced identical output for any reachable
	// data length.
	async _encryptAESCTR(
		aesKey: Uint8Array,
		nonce: Uint8Array,
		data: Uint8Array,
	): Promise<Uint8Array> {
		return await aesCtrCrypt(aesKey, nonce, data);
	}

	async _decryptAESCTR(
		aesKey: Uint8Array,
		nonce: Uint8Array,
		data: Uint8Array,
	): Promise<Uint8Array> {
		return await aesCtrCrypt(aesKey, nonce, data);
	}

	async signData(data: Uint8Array, key: Uint8Array): Promise<Uint8Array> {
		return await hmacSha256(key, data);
	}

	async deriveKeyMaterial(
		keyMaterial: Uint8Array,
	): Promise<{ encKey: Uint8Array; macKey: Uint8Array; nonce: Uint8Array }> {
		const derived = await hkdfSha256(
			keyMaterial,
			new Uint8Array(0),
			utf8Encode("FileEncryption"),
			76,
		);
		return {
			encKey: derived.slice(0, 32),
			macKey: derived.slice(32, 64),
			nonce: concatBytes([derived.slice(64, 76), new Uint8Array(4)]),
		};
	}

	async encryptByKeyMaterial(
		rawData: Uint8Array,
		keyMaterial?: Uint8Array,
		options: {
			/**
			 * Tag the ciphertext the way LINE tags videos: an HMAC over the
			 * SHA-256 of each 128 KiB chunk instead of over the ciphertext.
			 */
			chunked?: boolean;
		} = {},
	): Promise<{ keyMaterial: string; encryptedData: Uint8Array }> {
		// Encrypt file for E2EE Next
		if (!keyMaterial) {
			keyMaterial = randomBytes(32);
		}
		const keys = await this.deriveKeyMaterial(keyMaterial);
		const encData = await this._encryptAESCTR(keys.encKey, keys.nonce, rawData);
		const sign = await this.signData(
			options.chunked ? await chunkDigests(encData) : encData,
			keys.macKey,
		);

		return {
			keyMaterial: bytesToBase64(keyMaterial),
			encryptedData: concatBytes([encData, sign]),
		};
	}

	async decryptByKeyMaterial(
		rawData: Uint8Array,
		keyMaterial: Uint8Array | string,
	): Promise<Uint8Array> {
		// Decrypt file for E2EE Next
		if (typeof keyMaterial === "string") {
			keyMaterial = base64ToBytes(keyMaterial);
		}
		const keys = await this.deriveKeyMaterial(keyMaterial);
		if (rawData.length < 32) {
			throw new InternalError(
				"E2EEMediaError",
				`encrypted data too short (${rawData.length} bytes) to contain HMAC`,
			);
		}
		const encData = rawData.subarray(0, -32);
		const sign = rawData.subarray(-32);
		// Videos from the LINE app carry the chunked tag (#291); other media and
		// older linejs uploads tag the whole ciphertext.
		if (
			!timingSafeEqualBytes(sign, await this.signData(encData, keys.macKey)) &&
			!timingSafeEqualBytes(sign, await this.signData(await chunkDigests(encData), keys.macKey))
		) {
			throw new InternalError(
				"E2EEMediaError",
				"HMAC verification failed: ciphertext was tampered with or keyMaterial is wrong",
			);
		}
		return await this._decryptAESCTR(keys.encKey, keys.nonce, encData);
	}

	/**
	 * AES-GCM-SIV authenticated decryption. RFC 8452.
	 *
	 * Used as a low-level primitive by {@link decryptEncryptedQrIdentifier}
	 * (LINE's newer secure-login / QR-identity flow). Matches CHRLINE-Patch's
	 * `e2ee._decryptAESGCMSIV`.
	 *
	 * @param gcmsivKey - 16 or 32-byte symmetric key.
	 * @param nonce     - 12-byte nonce.
	 * @param data      - ciphertext concatenated with the 16-byte tag.
	 * @param aad       - optional additional authenticated data.
	 */
	async decryptAESGCMSIV(
		gcmsivKey: Uint8Array,
		nonce: Uint8Array,
		data: Uint8Array,
		aad?: Uint8Array,
	): Promise<Uint8Array> {
		return await aesGcmSivDecrypt(gcmsivKey, nonce, data, aad);
	}

	/**
	 * Decrypt an encrypted QR identifier received during LINE's
	 * secure-login / secondary-device handshake.
	 *
	 * The wire layout is `<12-byte nonce><ciphertext+16-byte tag>` keyed by
	 * an ECDH-derived shared secret over Curve25519 (the same shared-secret
	 * helper {@link generateSharedSecret} returns).
	 *
	 * Mirrors CHRLINE-Patch's `e2ee.decryptEncryptedQrIdentifier`.
	 */
	async decryptEncryptedQrIdentifier(
		encryptedQrIdentifier: Uint8Array,
		privateKey: Uint8Array,
		publicKey: Uint8Array,
	): Promise<Uint8Array> {
		const sharedSecret = await this.generateSharedSecret(privateKey, publicKey);
		const NONCE_SIZE = 12;
		return await this.decryptAESGCMSIV(
			sharedSecret,
			encryptedQrIdentifier.subarray(0, NONCE_SIZE),
			encryptedQrIdentifier.subarray(NONCE_SIZE),
		);
	}
}

export default E2EE;

function byte2int(t: Uint8Array) {
	if (!t || t.length === 0 || t.length > 8) {
		throw new InternalError("E2EEInvalidArgument", "Invalid E2EE key id chunk");
	}
	let e = 0;
	const s = t.length;
	for (let i = 0; i < s; i++) {
		e = 256 * e + t[i];
	}
	return e;
}
