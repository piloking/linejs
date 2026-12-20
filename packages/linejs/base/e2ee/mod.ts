import type { Location, Message } from "@evex-dev/linejs-types";
import { InternalError } from "../core/utils/error.ts";
import * as LINETypes from "@evex-dev/linejs-types";
import type { BaseClient } from "../core/mod.ts";
import { ContentType } from "../thrift/readwrite/struct.ts";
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

interface GroupKey {
	privKey: string;
	keyId: number;
}

/**
 * Chunk size for the E2EE video tag. LINE tags videos with an HMAC over the
 * SHA-256 of each 128 KiB ciphertext chunk, concatenated, so clients can
 * verify a video while streaming it (LINE Encryption Overview v2.2, "Video
 * Encryption"). Images, audio and files are tagged over the whole ciphertext.
 */
export const MEDIA_TAG_CHUNK = 128 * 1024;

/** SHA-256 of each {@link MEDIA_TAG_CHUNK}-byte ciphertext chunk, concatenated. */
export function chunkDigests(encData: Uint8Array): Uint8Array {
	const digests: Uint8Array[] = [];
	for (let at = 0; at < encData.length; at += MEDIA_TAG_CHUNK) {
		digests.push(sha256(encData.subarray(at, at + MEDIA_TAG_CHUNK)));
	}
	return concatBytes(digests);
}

/** Clamps an X25519 private key in place (RFC 7748) and returns it. */
export function clampX25519(key: Uint8Array): Uint8Array {
	key[0] &= 248;
	key[31] &= 127;
	key[31] |= 64;
	return key;
}

/** Whether an X25519 private key is already clamped. */
export function isClampedX25519(key: Uint8Array): boolean {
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
export function x25519Unclamped(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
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
	constructor(client: BaseClient) {
		this.client = client;
	}
	public verifyE2EEKeyPair(privKey: Uint8Array, registeredPubKey: Uint8Array): boolean {
		return timingSafeEqualBytes(x25519PublicKey(privKey), registeredPubKey);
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
					return this.verifyE2EEKeyPair(privKey, registeredPubKey);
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

	public async getE2EESelfKeyData(mid: string): Promise<LooseType> {
		try {
			const keyData = JSON.parse((await this.client.storage.get("e2eeKeys:" + mid)) as string);
			if (keyData && keyData.privKey && keyData.pubKey) {
				// A new QR login can repair an old mislabelled key without deleting storage.
				const refreshed =
					keyData.keyId === undefined
						? undefined
						: await this.getE2EESelfKeyDataByKeyId(keyData.keyId);
				if (refreshed?.privKey && refreshed?.pubKey) return refreshed;
				return keyData;
			}
		} catch (_e) {
			/* Do Nothing */
		}
		const keys = await this.client.talk.getE2EEPublicKeys();
		for (let i = 0; i < keys.length; i++) {
			const key = keys[i];
			const keyId = key.keyId ?? (key as unknown as { "2"?: string })[2];
			const _keyData = await this.getE2EESelfKeyDataByKeyId(keyId);
			if (_keyData) {
				await this.saveE2EESelfKeyData(_keyData);
				return _keyData;
			}
		}
		throw new InternalError(
			"NoE2EEKey",
			"E2EE Key has not been saved, try register `saveE2EESelfKeyDataByKeyId` or use E2EE Login",
		);
	}
	public async getE2EESelfKeyDataByKeyId(keyId: string | number): Promise<LooseType> {
		try {
			return JSON.parse((await this.client.storage.get("e2eeKeys:" + keyId)) as string);
		} catch (_e) {
			/* Do Nothing */
		}
	}
	public async saveE2EESelfKeyDataByKeyId(keyId: string | number, value: LooseType) {
		await this.client.storage.set("e2eeKeys:" + keyId, JSON.stringify(value));
	}
	public async saveE2EESelfKeyData(value: LooseType) {
		await this.client.storage.set("e2eeKeys:" + this.client.profile?.mid, JSON.stringify(value));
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
				key = (await this.client.storage.get(cacheKey)) as string;
			}
			let receiverKeyData: LINETypes.E2EENegotiationResult;
			if (!key) {
				receiverKeyData = await this.client.talk.negotiateE2EEPublicKey({ mid });
				const specVersion = receiverKeyData.specVersion;
				if (specVersion === -1) {
					throw new InternalError("Not support E2EE", `${mid}`);
				}
				const publicKey = receiverKeyData.publicKey;
				const receiverKeyId = publicKey.keyId;
				if (keyId === undefined || receiverKeyId == keyId) {
					key = bytesToBase64(toBytes(publicKey.keyData));
					await this.client.storage.set(`e2eePublicKeys:${mid}:${receiverKeyId}`, key);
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
			let e2eeGroupSharedKey: LINETypes.Pb1_U3 | undefined;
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
			const cached = (await this.client.storage.get(cacheKey)) as string;
			if (!cached) {
				continue;
			}
			const groupKey = JSON.parse(cached) as GroupKey;
			if (Number(groupKey.keyId) === keyId) {
				return groupKey;
			}
			this.e2eeLog("getE2EELocalPublicKeykeyIdMismatch", mid);
		}
		return undefined;
	}

	/** ECDH against the key creator's public key, then AES-256-CBC over the
	 *  wrapped shared key — the same for a keyed and for a last-key fetch. */
	private async unwrapE2EEGroupSharedKey(
		mid: string,
		e2eeGroupSharedKey: LINETypes.Pb1_U3,
	): Promise<GroupKey> {
		const groupKeyId = e2eeGroupSharedKey.groupKeyId;
		const creator = e2eeGroupSharedKey.creator;
		const creatorKeyId = e2eeGroupSharedKey.creatorKeyId;
		const receiverKeyId = e2eeGroupSharedKey.receiverKeyId;
		const encryptedSharedKey = toBytes(e2eeGroupSharedKey.encryptedSharedKey);
		const selfKey = base64ToBytes((await this.getE2EESelfKeyDataByKeyId(receiverKeyId))["privKey"]);
		const creatorKey = await this.getE2EELocalPublicKey(creator, creatorKeyId);

		const aesKey = this.generateSharedSecret(selfKey, creatorKey as Uint8Array);
		const aes_key = this.getSHA256Sum(aesKey, "Key");
		const aes_iv = this.xor(this.getSHA256Sum(aesKey, "IV"));

		this.e2eeLog("getE2EELocalPublicKeyAESInfo", {
			aes_key,
			aes_iv,
			encryptedSharedKey,
		});
		const plainText = aesCbcDecrypt(aes_key, aes_iv, encryptedSharedKey);
		this.e2eeLog("getE2EELocalPublicKeyDecryptedLength", plainText.length);
		const decrypted = bytesToBase64(plainText);
		this.e2eeLog("getE2EELocalPublicKeyDecrypted", decrypted);
		const data: GroupKey = {
			privKey: decrypted,
			keyId: groupKeyId,
		};
		const key = JSON.stringify(data);
		await this.client.storage.set(`e2eeGroupKeys:${mid}:${groupKeyId}`, key);
		// Consumers that predate the per-keyId slot only know the unsuffixed
		// one, so keep it pointing at the key used most recently.
		await this.client.storage.set(`e2eeGroupKeys:${mid}`, key);
		return data;
	}
	public async tryRegisterE2EEGroupKey(chatMid: string): Promise<LINETypes.Pb1_U3> {
		const e2eePublicKeys = await this.client.talk.getLastE2EEPublicKeys({
			chatMid,
		});
		const members: string[] = [];
		const keyIds: number[] = [];
		const encryptedSharedKeys: Uint8Array[] = [];
		const selfKeyId = e2eePublicKeys[this.client.profile!.mid].keyId;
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
		for (const mid in e2eePublicKeys) {
			if (Object.prototype.hasOwnProperty.call(e2eePublicKeys, mid)) {
				const key = e2eePublicKeys[mid];
				members.push(mid);
				const { keyId, keyData } = key;
				keyIds.push(keyId);

				const aesKey = this.generateSharedSecret(selfKey, toBytes(keyData));
				const aes_key = this.getSHA256Sum(aesKey, "Key");
				const aes_iv = this.xor(this.getSHA256Sum(aesKey, "IV"));
				const encryptedSharedKey = aesCbcEncrypt(aes_key, aes_iv, private_key);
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
	public generateSharedSecret(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
		this.e2eeLog("generateSharedSecretKeyInfo", {
			privateKey: privateKey.length,
			publicKey: publicKey.length,
		});
		// Plain x25519 (not x25519SharedSecret) to keep the old
		// curve25519-js behaviour of returning an all-zero secret for
		// low-order public keys instead of throwing.
		return x25519(privateKey, publicKey);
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
	public generateGroupSharedSecret(groupPrivateKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
		if (groupPrivateKey.length === 32 && !isClampedX25519(groupPrivateKey)) {
			return x25519Unclamped(groupPrivateKey, publicKey);
		}
		return this.generateSharedSecret(groupPrivateKey, publicKey);
	}

	/**
	 * Shared secrets to try when decrypting. Messages linejs itself sent under
	 * an unclamped group key before #301 used clamped X25519, so that one is
	 * tried second.
	 */
	#decryptionSecrets(
		privateKey: Uint8Array,
		publicKey: Uint8Array,
		isGroupKey: boolean,
	): Uint8Array[] {
		if (!isGroupKey) return [this.generateSharedSecret(privateKey, publicKey)];
		const secret = this.generateGroupSharedSecret(privateKey, publicKey);
		if (privateKey.length === 32 && !isClampedX25519(privateKey)) {
			return [secret, this.generateSharedSecret(privateKey, publicKey)];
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

	public getSHA256Sum(...args: (string | Uint8Array)[]): Uint8Array {
		return sha256(concatBytes(args.map((arg) => toBytes(arg))));
	}

	public encryptAESECB(aesKey: Uint8Array, plainData: Uint8Array): Uint8Array {
		return aesEcbEncrypt(aesKey, plainData, { padding: false });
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
		if (data.encryptedKeyChain) {
			const encryptedKeyChain = base64ToBytes(data.encryptedKeyChain);
			const keyId = data.keyId;
			const publicKey = base64ToBytes(data.publicKey);
			const e2eeVersion = data.e2eeVersion;
			const keys = this.decryptKeyChainEntries(publicKey, secret, encryptedKeyChain);
			const selected = keys.find((key) => String(key.keyId) === String(keyId));
			if (!selected) {
				throw new InternalError("NoE2EEKey", "Requested keyId is absent from the login keychain");
			}
			const { privKey, pubKey } = selected;
			// Server verification is deferred until the login token is installed.
			this.loginKey = { keyId, privKey };
			// Keep historical generations under their own IDs, never the selected ID.
			for (const key of keys) {
				await this.client.storage.set(
					"e2eeKeys:" + key.keyId,
					JSON.stringify({
						keyId: key.keyId,
						privKey: bytesToBase64(key.privKey),
						pubKey: bytesToBase64(key.pubKey),
						e2eeVersion,
					}),
				);
			}
			return {
				keyId,
				privKey,
				pubKey,
				e2eeVersion,
			};
		}
	}
	public decryptKeyChain(
		publicKey: Uint8Array,
		privateKey: Uint8Array,
		encryptedKeyChain: Uint8Array,
		keyId?: number | string,
	): Uint8Array[] {
		const keys = this.decryptKeyChainEntries(publicKey, privateKey, encryptedKeyChain);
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

	private decryptKeyChainEntries(
		publicKey: Uint8Array,
		privateKey: Uint8Array,
		encryptedKeyChain: Uint8Array,
	): Array<{ keyId: number; privKey: Uint8Array; pubKey: Uint8Array }> {
		const sharedSecret = this.generateSharedSecret(privateKey, publicKey);
		const aesKey = this.getSHA256Sum(sharedSecret, "Key");
		const aesIv = this.xor(this.getSHA256Sum(sharedSecret, "IV"));
		const keychainData = aesCbcDecrypt(aesKey, aesIv, encryptedKeyChain, {
			padding: false,
		});
		const entries = this.client.thrift.readThriftStruct(keychainData)[1];
		if (!Array.isArray(entries) || entries.length === 0) {
			throw new InternalError("NoE2EEKey", "Login keychain is empty or malformed");
		}
		const seen = new Set<number>();
		return entries.map((entry) => {
			const keyId = entry[2];
			if (!Number.isInteger(keyId) || seen.has(keyId)) {
				throw new InternalError(
					"NoE2EEKey",
					"Login keychain contains an invalid or duplicate keyId",
				);
			}
			seen.add(keyId);
			const pubKey = toBytes(entry[4]);
			const privKey = toBytes(entry[5]);
			if (
				privKey.length !== 32 ||
				pubKey.length !== 32 ||
				!this.verifyE2EEKeyPair(privKey, pubKey)
			) {
				throw new InternalError("NoE2EEKey", "Login keychain contains an invalid key pair");
			}
			return { keyId, privKey, pubKey };
		});
	}

	public encryptDeviceSecret(
		publicKey: Uint8Array,
		privateKey: Uint8Array,
		encryptedKeyChain: Uint8Array,
	): Uint8Array {
		const sharedSecret = this.generateSharedSecret(privateKey, publicKey);
		const aesKey = this.getSHA256Sum(sharedSecret, "Key");
		encryptedKeyChain = this.xor(this.getSHA256Sum(encryptedKeyChain));
		return aesEcbEncrypt(aesKey, encryptedKeyChain, { padding: false });
	}

	public generateAAD(a: string, b: string, c: number, d: number, e = 2, f = 0): Uint8Array {
		return concatBytes([
			utf8Encode(a),
			utf8Encode(b),
			this.getIntBytes(c),
			this.getIntBytes(d),
			this.getIntBytes(e),
			this.getIntBytes(f),
		]);
	}
	public getIntBytes(i: number): Uint8Array {
		const j = 4;
		let res: Uint8Array;

		if (j ** 2 === 16) {
			const buffer = new ArrayBuffer(4);
			const view = new DataView(buffer);
			view.setInt32(0, i);
			res = new Uint8Array(buffer);
		} else {
			const buffer = new ArrayBuffer(8);
			const view = new DataView(buffer);
			view.setBigInt64(0, BigInt(i));
			res = new Uint8Array(buffer);
		}
		return res;
	}

	public async encryptE2EEMessage(
		to: string,
		data: string | Location | Record<string, LooseType>,
		contentType: LINETypes.ContentType = 0,
		specVersion = 2,
	): Promise<Uint8Array[]> {
		contentType = ContentType(contentType) ?? 0;
		const _from = this.client.profile?.mid as string;
		const selfKeyData = await this.getE2EESelfKeyData(_from);

		if (to.length === 0 || ![0, 1, 2].includes(this.client.getToType(to) ?? -1)) {
			throw new InternalError("Invalid mid", to);
		}

		const senderKeyId = selfKeyData.keyId;
		let receiverKeyId, keyData;

		if (this.client.getToType(to) === LINETypes.enums.MIDType.USER) {
			const privateKey = base64ToBytes(selfKeyData.privKey);
			const receiverKeyData = await this.client.talk.negotiateE2EEPublicKey({
				mid: to,
			});
			specVersion = receiverKeyData.specVersion;

			if (specVersion === -1) {
				throw new InternalError("Not support E2EE", `${to}`);
			}

			const publicKey = receiverKeyData.publicKey;
			receiverKeyId = publicKey.keyId;
			const receiverKeyDataBuffer = toBytes(publicKey.keyData);
			keyData = this.generateSharedSecret(privateKey, receiverKeyDataBuffer);
		} else {
			const groupK = (await this.getE2EELocalPublicKey(to, undefined)) as GroupKey;
			const privK = base64ToBytes(groupK.privKey);
			const pubK = base64ToBytes(selfKeyData.pubKey);
			receiverKeyId = groupK.keyId;
			keyData = this.generateGroupSharedSecret(privK, pubK);
		}
		if (contentType === LINETypes.enums.ContentType.LOCATION && typeof data === "object") {
			return this.encryptE2EELocationMessage(
				senderKeyId,
				receiverKeyId,
				keyData,
				specVersion,
				data as Location,
				to,
				_from,
			);
		} else if (
			specVersion === 1 &&
			this.client.getToType(to) !== LINETypes.enums.MIDType.USER &&
			(typeof data === "string" || data instanceof Uint8Array)
		) {
			return this.encryptE2EETextMessageV1(senderKeyId, receiverKeyId, keyData, data);
		} else if (typeof data === "string" || data instanceof Uint8Array) {
			return this.encryptE2EETextMessage(
				senderKeyId,
				receiverKeyId,
				keyData,
				specVersion,
				data,
				to,
				_from,
			);
		} else {
			return this.encryptE2EEMessageByData(
				senderKeyId,
				receiverKeyId,
				keyData,
				specVersion,
				data,
				to,
				_from,
				contentType,
			);
		}
	}

	public encryptE2EETextMessage(
		senderKeyId: number,
		receiverKeyId: number,
		keyData: Uint8Array,
		specVersion: number,
		text: string | Uint8Array,
		to: string,
		_from: string,
	): Uint8Array[] {
		const salt = randomBytes(16);
		const gcmKey = this.getSHA256Sum(keyData, salt, "Key");
		const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, 0);
		const sign = randomBytes(12);
		const data = utf8Encode(
			JSON.stringify({ text: typeof text === "string" ? text : utf8Decode(text) }),
		);
		const encData = this.encryptE2EEMessageV2(data, gcmKey, sign, aad);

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
	public encryptE2EETextMessageV1(
		senderKeyId: number,
		receiverKeyId: number,
		keyData: Uint8Array,
		text: string | Uint8Array,
	): Uint8Array[] {
		const salt = randomBytes(8);
		const key = this.getSHA256Sum(keyData, salt, "Key");
		const iv = this.xor(this.getSHA256Sum(keyData, salt, "IV"));
		const encData = aesCbcEncrypt(
			key,
			iv,
			utf8Encode(JSON.stringify({ text: typeof text === "string" ? text : utf8Decode(text) })),
		);
		const sign = aesEcbEncrypt(key, this.xor(this.getSHA256Sum(encData)), { padding: false });
		return [salt, encData, sign, this.getIntBytes(senderKeyId), this.getIntBytes(receiverKeyId)];
	}

	public encryptE2EEMessageByData(
		senderKeyId: number,
		receiverKeyId: number,
		keyData: Uint8Array,
		specVersion: number,
		rawdata: Record<string, LooseType>,
		to: string,
		_from: string,
		contentType: number,
	): Uint8Array[] {
		const salt = randomBytes(16);
		const gcmKey = this.getSHA256Sum(keyData, salt, "Key");
		const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, contentType);
		const sign = randomBytes(12);
		const data = utf8Encode(JSON.stringify(rawdata));
		const encData = this.encryptE2EEMessageV2(data, gcmKey, sign, aad);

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

	public encryptE2EELocationMessage(
		senderKeyId: number,
		receiverKeyId: number,
		keyData: Uint8Array,
		specVersion: number,
		location: Location,
		to: string,
		_from: string,
	): Uint8Array[] {
		const salt = randomBytes(16);
		const gcmKey = this.getSHA256Sum(keyData, salt, "Key");
		const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, 15);
		const sign = randomBytes(12);
		const data = utf8Encode(JSON.stringify({ location: location }));
		const encData = this.encryptE2EEMessageV2(data, gcmKey, sign, aad);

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

	public encryptE2EEMessageV2(
		data: Uint8Array,
		gcmKey: Uint8Array,
		nonce: Uint8Array,
		aad: Uint8Array,
	): Uint8Array {
		this.e2eeLog("createCipheriv", { data, gcmKey, nonce, aad });
		return aesGcmEncrypt(gcmKey, nonce, data, aad);
	}

	public async decryptE2EEMessage(messageObj: Message): Promise<Message> {
		if (
			(messageObj.contentType === "NONE" ||
				messageObj.contentType === LINETypes.enums.ContentType.NONE) &&
			messageObj.chunks
		) {
			const [text, meta] = await this.decryptE2EETextMessage(messageObj);
			messageObj.text = text;
			messageObj.contentMetadata = {
				...messageObj.contentMetadata,
				...meta,
			};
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
		const _from = messageObj.from;
		const to = messageObj.to;
		if (_from === this.client.profile?.mid) {
			isSelf = true;
		}
		const toType = messageObj.toType;
		const metadata = messageObj.contentMetadata;
		const specVersion = metadata.e2eeVersion || "2";
		const contentType = messageObj.contentType;
		const chunks = messageObj.chunks.map((chunk) =>
			typeof chunk === "string" ? utf8Encode(chunk) : chunk,
		);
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
			let selfKey = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
			if (!selfKey) {
				selfKey = await this.getE2EESelfKeyData(this.client.profile!.mid);
			}
			privK = base64ToBytes(selfKey.privKey);
			selfPubKey = base64ToBytes(selfKey.pubKey);
			pubK = await this.getE2EELocalPublicKey(
				isSelf ? to : _from,
				isSelf ? receiverKeyId : senderKeyId,
			);
		} else {
			const selfKey = await this.getE2EESelfKeyData(this.client.profile!.mid);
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
		if (specVersion === "2") {
			decrypted = this.decryptE2EEMessageV2(
				to,
				_from,
				chunks,
				privK,
				pubK,
				parseInt(specVersion),
				contentType as number,
				isGroupKey,
			);
		} else {
			decrypted = this.decryptE2EEMessageV1(chunks, privK, pubK, isGroupKey);
		}
		const text = decrypted.text || "";
		const meta: Record<string, string> = {};
		for (const key in decrypted) {
			if (key === "text") {
				continue;
			}
			if (Object.prototype.hasOwnProperty.call(decrypted, key)) {
				const val = decrypted[key];
				if (typeof val === "string") {
					meta[key] = val;
				} else {
					meta[key] = JSON.stringify(val);
				}
			}
		}
		return [text, meta];
	}
	public async decryptE2EELocationMessage(messageObj: Message, isSelf = false): Promise<Location> {
		const _from = messageObj.from;
		if (_from === this.client.profile?.mid) {
			isSelf = true;
		}
		const to = messageObj.to;
		const toType = messageObj.toType;
		const metadata = messageObj.contentMetadata;
		const specVersion = metadata.e2eeVersion || "2";
		// Incoming messages carry the enum *name* (e.g. "LOCATION") because
		// rename_thrift maps numeric enums back to strings. The AAD needs the
		// numeric value (LOCATION = 15) — passing the string through produced
		// NaN → 0 in getIntBytes, so decryption always failed GCM auth.
		const contentType =
			typeof messageObj.contentType === "string"
				? LINETypes.enums.ContentType[messageObj.contentType]
				: messageObj.contentType;
		const chunks = messageObj.chunks.map((chunk) =>
			typeof chunk === "string" ? utf8Encode(chunk) : chunk,
		);

		const senderKeyId = byte2int(chunks[3]);
		const receiverKeyId = byte2int(chunks[4]);
		this.e2eeLog("decryptE2EELocationMessageSenderKeyId", senderKeyId);
		this.e2eeLog("decryptE2EELocationMessageReceiverKeyId", receiverKeyId);

		let privK: Uint8Array;
		let pubK: LooseType;

		if (toType === LINETypes.enums.MIDType.USER || toType === "USER") {
			// #88: pin self-key by id from envelope.
			const selfKeyId = isSelf ? senderKeyId : receiverKeyId;
			let selfKey = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
			if (!selfKey) {
				selfKey = await this.getE2EESelfKeyData(this.client.profile!.mid as string);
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
		if (specVersion === "2") {
			decrypted = this.decryptE2EEMessageV2(
				to,
				_from,
				chunks,
				privK,
				pubK,
				parseInt(specVersion),
				contentType as number,
				isGroupKey,
			);
		} else {
			decrypted = this.decryptE2EEMessageV1(chunks, privK, pubK, isGroupKey);
		}

		return decrypted.location || undefined;
	}
	public async decryptE2EEDataMessage(
		messageObj: Message,
		isSelf = false,
	): Promise<Record<string, LooseType>> {
		const _from = messageObj.from;
		const to = messageObj.to;
		if (_from === this.client.profile?.mid) {
			isSelf = true;
		}
		const toType = messageObj.toType;
		const metadata = messageObj.contentMetadata;
		const specVersion = metadata.e2eeVersion || "2";
		const contentType =
			typeof messageObj.contentType === "string"
				? LINETypes.enums.ContentType[messageObj.contentType]
				: messageObj.contentType;
		const chunks = messageObj.chunks.map((chunk) =>
			typeof chunk === "string" ? utf8Encode(chunk) : chunk,
		);

		const senderKeyId = byte2int(chunks[3]);
		const receiverKeyId = byte2int(chunks[4]);

		let privK: Uint8Array;
		let pubK: LooseType;

		if (toType === LINETypes.enums.MIDType.USER || toType === "USER") {
			// #88: pin self-key by id from envelope.
			const selfKeyId = isSelf ? senderKeyId : receiverKeyId;
			let selfKey = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
			if (!selfKey) {
				selfKey = await this.getE2EESelfKeyData(this.client.profile?.mid as string);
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
		if (specVersion === "2") {
			decrypted = this.decryptE2EEMessageV2(
				to,
				_from,
				chunks,
				privK,
				pubK,
				parseInt(specVersion),
				contentType as number,
				isGroupKey,
			);
		} else {
			decrypted = this.decryptE2EEMessageV1(chunks, privK, pubK, isGroupKey);
		}

		return decrypted || {};
	}

	public decryptE2EEMessageV1(
		chunks: Uint8Array[],
		privK: Uint8Array,
		pubK: Uint8Array,
		/** True when `privK` is a group shared key. */
		isGroupKey = false,
	): LooseType {
		this.e2eeLog("decryptE2EEMessageV1_arg", {
			chunks,
			privK,
			pubK,
		});
		const salt = chunks[0];
		const message = chunks[1];
		const _sign = chunks[2];
		const [aesKey, ...fallbacks] = this.#decryptionSecrets(privK, pubK, isGroupKey);
		if (fallbacks.length) {
			try {
				return this.#decryptV1WithSecret(salt, message, aesKey);
			} catch (error) {
				this.e2eeLog("decryptE2EEMessageV1UnclampedFailed", String(error));
				return this.#decryptV1WithSecret(salt, message, fallbacks[0]);
			}
		}
		return this.#decryptV1WithSecret(salt, message, aesKey);
	}

	#decryptV1WithSecret(salt: Uint8Array, message: Uint8Array, aesKey: Uint8Array): LooseType {
		const aes_key = this.getSHA256Sum(aesKey, salt, "Key");
		const aes_iv = this.xor(this.getSHA256Sum(aesKey, salt, "IV"));
		this.e2eeLog("decryptE2EEMessageV1", {
			aes_key,
			aes_iv,
			message,
		});

		let decrypted: Uint8Array;
		try {
			decrypted = aesCbcDecrypt(aes_key, aes_iv, message);
		} catch {
			decrypted = aesCbcDecrypt(aes_key, aes_iv, message, { padding: false });
		}

		this.e2eeLog("decryptE2EEMessageV1DecryptedMessage", utf8Decode(decrypted));
		return JSON.parse(utf8Decode(decrypted));
	}

	public decryptE2EEMessageV2(
		to: string,
		_from: string,
		chunks: Uint8Array[],
		privK: Uint8Array,
		pubK: Uint8Array,
		specVersion = 2,
		contentType = 0,
		/** True when `privK` is a group shared key. */
		isGroupKey = false,
	): LooseType {
		const salt = chunks[0];
		const message = chunks[1];
		const sign = chunks[2];
		const senderKeyId = byte2int(chunks[3]);
		const receiverKeyId = byte2int(chunks[4]);
		const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, contentType);
		const [aesKey, ...fallbacks] = this.#decryptionSecrets(privK, pubK, isGroupKey);
		if (fallbacks.length) {
			try {
				return this.#decryptV2WithSecret(salt, message, sign, aad, aesKey);
			} catch (error) {
				this.e2eeLog("decryptE2EEMessageV2UnclampedFailed", String(error));
				return this.#decryptV2WithSecret(salt, message, sign, aad, fallbacks[0]);
			}
		}
		return this.#decryptV2WithSecret(salt, message, sign, aad, aesKey);
	}

	#decryptV2WithSecret(
		salt: Uint8Array,
		message: Uint8Array,
		sign: Uint8Array,
		aad: Uint8Array,
		aesKey: Uint8Array,
	): LooseType {
		const gcmKey = this.getSHA256Sum(aesKey, salt, "Key");
		this.e2eeLog("decryptE2EEMessageV2Info", {
			iv: sign.length,
			key: gcmKey.length,
			tag: 16,
			aad: aad.length,
			encrypted: Math.max(0, message.length - 16),
		});
		let decrypted: Uint8Array;
		try {
			decrypted = aesGcmDecrypt(gcmKey, sign, message, aad);
		} catch (error) {
			if (error instanceof Error) {
				this.e2eeLog("decryptE2EEMessageV2DecryptionFailed", error.message);
			}
			throw error;
		}
		this.e2eeLog("decryptE2EEMessageV2DecryptedMessage", decrypted);
		return JSON.parse(utf8Decode(decrypted));
	}

	private e2eeLog(type: string, message: LooseType) {
		this.client.log("e2ee", { type, message });
	}

	public createSqrSecret(base64Only: boolean = false): [Uint8Array, string] {
		// Same key shape tweetnacl's box.keyPair produced: a clamped
		// random secret key and its X25519 public key.
		const secretKey = clampX25519(randomBytes(32));
		const publicKey = x25519PublicKey(secretKey);
		const secret = encodeURIComponent(bytesToBase64(publicKey));
		const version = 1;

		if (base64Only) {
			return [secretKey, bytesToBase64(publicKey)];
		}
		return [secretKey, `?secret=${secret}&e2eeVersion=${version}`];
	}

	public async registerE2EEKeyPair(): Promise<
		{ keyId: number; privKey: Uint8Array; pubKey: Uint8Array; e2eeVersion: number } | undefined
	> {
		const privKey = clampX25519(randomBytes(32));
		const pubKey = x25519PublicKey(privKey);
		try {
			const registered = await this.client.talk.registerE2EEPublicKey({
				publicKey: {
					version: 1,
					keyId: 0,
					keyData: pubKey,
					createdTime: 0,
				},
			});
			const keyId = registered.keyId;
			const keyData = {
				keyId,
				privKey: bytesToBase64(privKey),
				pubKey: bytesToBase64(pubKey),
				e2eeVersion: 1,
			};
			await this.client.storage.set("e2eeKeys:" + keyId, JSON.stringify(keyData));
			await this.saveE2EESelfKeyData(keyData);
			this.e2eeLog("registerE2EEKeyPairSuccess", { keyId });
			return { keyId, privKey, pubKey, e2eeVersion: 1 };
		} catch (e) {
			this.e2eeLog("registerE2EEKeyPairFailed", e);
			return undefined;
		}
	}

	// for e2ee next

	// AES-CTR variants. These used to be three implementations
	// (node:crypto, WebCrypto with a 32-bit counter, and crypto-js);
	// all now delegate to the in-house AES-CTR with a full 128-bit
	// big-endian counter. For the media nonce derived in
	// deriveKeyMaterial (12 derived bytes + 4 zero bytes) the counter
	// starts at zero in its low 32 bits, so the WebCrypto variant
	// produced identical output for any reachable data length.
	_encryptAESCTR(aesKey: Uint8Array, nonce: Uint8Array, data: Uint8Array): Uint8Array {
		return aesCtrCrypt(aesKey, nonce, data);
	}

	async __encryptAESCTR(
		aesKey: Uint8Array,
		nonce: Uint8Array,
		data: Uint8Array,
	): Promise<Uint8Array> {
		return aesCtrCrypt(aesKey, nonce, data);
	}

	___encryptAESCTR(aesKey: Uint8Array, nonce: Uint8Array, data: Uint8Array): Uint8Array {
		return aesCtrCrypt(aesKey, nonce, data);
	}

	_decryptAESCTR(aesKey: Uint8Array, nonce: Uint8Array, data: Uint8Array): Uint8Array {
		return aesCtrCrypt(aesKey, nonce, data);
	}

	async ___decryptAESCTR(
		aesKey: Uint8Array,
		nonce: Uint8Array,
		data: Uint8Array,
	): Promise<Uint8Array> {
		return aesCtrCrypt(aesKey, nonce, data);
	}

	__decryptAESCTR(aesKey: Uint8Array, nonce: Uint8Array, data: Uint8Array): Uint8Array {
		return aesCtrCrypt(aesKey, nonce, data);
	}

	signData(data: Uint8Array, key: Uint8Array): Uint8Array {
		return hmacSha256(key, data);
	}

	async deriveKeyMaterial(
		keyMaterial: Uint8Array,
	): Promise<{ encKey: Uint8Array; macKey: Uint8Array; nonce: Uint8Array }> {
		const derived = hkdfSha256(keyMaterial, new Uint8Array(0), utf8Encode("FileEncryption"), 76);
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
		const encData = await this.__encryptAESCTR(keys.encKey, keys.nonce, rawData);
		const sign = this.signData(options.chunked ? chunkDigests(encData) : encData, keys.macKey);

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
			!timingSafeEqualBytes(sign, this.signData(encData, keys.macKey)) &&
			!timingSafeEqualBytes(sign, this.signData(chunkDigests(encData), keys.macKey))
		) {
			throw new InternalError(
				"E2EEMediaError",
				"HMAC verification failed: ciphertext was tampered with or keyMaterial is wrong",
			);
		}
		return await this.___decryptAESCTR(keys.encKey, keys.nonce, encData);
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
	decryptAESGCMSIV(
		gcmsivKey: Uint8Array,
		nonce: Uint8Array,
		data: Uint8Array,
		aad?: Uint8Array,
	): Uint8Array {
		return aesGcmSivDecrypt(gcmsivKey, nonce, data, aad);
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
	decryptEncryptedQrIdentifier(
		encryptedQrIdentifier: Uint8Array,
		privateKey: Uint8Array,
		publicKey: Uint8Array,
	): Uint8Array {
		const sharedSecret = this.generateSharedSecret(privateKey, publicKey);
		const NONCE_SIZE = 12;
		return this.decryptAESGCMSIV(
			sharedSecret,
			encryptedQrIdentifier.subarray(0, NONCE_SIZE),
			encryptedQrIdentifier.subarray(NONCE_SIZE),
		);
	}
}

export default E2EE;

function byte2int(t: Uint8Array) {
	let e = 0;
	const s = t.length;
	for (let i = 0; i < s; i++) {
		e = 256 * e + t[i];
	}
	return e;
}

function _bin2bytes(k: string) {
	const e: number[] = [];
	for (let i = 0; i < k.length / 2; i++) {
		const _i = parseInt(k.substring(i * 2, i * 2 + 2), 16);
		e.push(_i);
	}
	return new Uint8Array(e);
}
