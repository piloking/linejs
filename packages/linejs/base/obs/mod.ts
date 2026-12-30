import { base64ToBytes, bytesToBase64, utf8Encode } from "../core/bytes.ts";
import { type BaseClient, InternalError } from "../core/mod.ts";
import { chunkDigests } from "../e2ee/mod.ts";
import { MimeType } from "./mime.ts";
import type { StructOf } from "../thrift/mod.ts";

type Message = StructOf<"Message">;
import { writeStruct } from "../thrift/readwrite/write.ts";
import { TBinaryProtocol } from "../thrift/readwrite/protocol.ts";
import {
	EncryptedAccessTokenManager,
	OBS_GENERAL,
	OBS_VIDEO,
	type ObsFeatureType,
} from "./token.ts";

export {
	EncryptedAccessTokenManager,
	encryptedTokenMarginSeconds,
	OBS_GENERAL,
	OBS_RINGBACK_TONE,
	OBS_VIDEO,
	parseEncryptedAccessToken,
	type EncryptedAccessTokenManagerOptions,
	type ObsFeatureType,
	type ParsedEncryptedAccessToken,
} from "./token.ts";

function encodeObsPath(path: string): string {
	return path
		.split("/")
		.map((seg) => encodeURIComponent(seg))
		.join("/");
}
function safeFileName(name: unknown): string {
	if (typeof name !== "string" || !name)
		throw new InternalError("ObsError", "Missing file name in OBS metadata");
	const base = name.split(/[\\/]/).filter(Boolean).at(-1);
	if (!base || base === "." || base === "..")
		throw new InternalError("ObsError", "Invalid file name in OBS metadata");
	return base;
}
const EXT_MIME: Record<string, string> = {
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	png: "image/png",
	gif: "image/gif",
	webp: "image/webp",
	mp4: "video/mp4",
	mov: "video/quicktime",
	m4a: "audio/mp4",
	mp3: "audio/mpeg",
	pdf: "application/pdf",
	txt: "text/plain",
};
export type ObjType = "image" | "gif" | "video" | "audio" | "file";
export interface ObsMetadata {
	status: string;
	name: string;
	mime: string;
	type: string;
	hash: string;
	cksum: string;
	size: number | string;
	ctimeMillis: number;
	imageDetails?: {
		format: string;
		height: number;
		width: number;
		signature: string;
	};
	videoMp4Details?: {
		size: number;
		durationMillis: number;
		height: number;
		width: number;
		format: string;
		status: string;
	};
	audioM4aDetails?: {
		size: number;
		durationMillis: number;
		format: string;
		status: string;
	};
	svc: string;
	offset: number;
	ctime: string;
	oid: string;
	userid: string;
	sid: string;
}

export class LineObs {
	readonly client: BaseClient;
	readonly prefix = "https://obs.line-apps.com/";
	/**
	 * Encrypted access tokens for OBS requests (see token.ts). Official
	 * clients send these as x-line-access instead of the normal access
	 * token; every request below goes through #fetchObs, which attaches
	 * OBS_GENERAL (OBS_VIDEO + Cookie: la= for playback.obs), renews and
	 * retries once on 401, and leaves channel-token requests with only
	 * x-line-channeltoken. Memory-only, never logged.
	 */
	readonly encryptedTokens: EncryptedAccessTokenManager;
	constructor(client: BaseClient) {
		this.client = client;
		this.encryptedTokens = new EncryptedAccessTokenManager(async (featureType) => {
			if (!this.client.authToken) {
				throw new InternalError("Not setup yet", "Please call 'login()' first");
			}
			return await this.client.talk.acquireEncryptedAccessToken({
				featureType,
			});
		});
	}

	/** Encrypted access token for an OBS feature (cached; see token.ts). */
	public async getEncryptedAccessToken(featureType: ObsFeatureType = OBS_GENERAL): Promise<string> {
		return await this.encryptedTokens.get(featureType);
	}

	/** Force re-issue of an encrypted access token (OBS answered 401). */
	public async renewEncryptedAccessToken(
		featureType: ObsFeatureType = OBS_GENERAL,
	): Promise<string> {
		return await this.encryptedTokens.renew(featureType);
	}

	/** Drop cached encrypted access tokens (logout / dispose). */
	public clearEncryptedAccessTokens(): void {
		this.encryptedTokens.clear();
	}

	/**
	 * Single OBS request path. Attaches the encrypted access token for
	 * the URL's feature type (playback.obs -> OBS_VIDEO, also as
	 * Cookie: la= like Android; everything else OBS_GENERAL), replacing
	 * any normal access token the caller put in x-line-access.
	 * Channel-token requests (note media) carry only
	 * x-line-channeltoken and skip issuance. If issuance fails with no
	 * cached token, the request falls through with its original headers
	 * rather than failing here. On 401 with an attached token, renews
	 * and retries exactly once (Chrome-extension behaviour); OBS bodies
	 * are Blobs/strings, so replaying them is safe.
	 */
	async #fetchObs(url: string, init: RequestInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		let isPlayback = false;
		try {
			const u = new URL(url);
			isPlayback = u.hostname.startsWith("playback.obs") || u.pathname.endsWith("/playback.obs");
		} catch {
			isPlayback = false;
		}
		const featureType: ObsFeatureType = isPlayback ? OBS_VIDEO : OBS_GENERAL;
		let attachedToken: string | null = null;
		if (headers.has("x-line-channeltoken")) {
			headers.delete("x-line-access");
		} else {
			try {
				attachedToken = await this.encryptedTokens.get(featureType);
				headers.set("x-line-access", attachedToken);
				if (isPlayback) {
					const existing = headers.get("cookie");
					headers.set(
						"cookie",
						existing ? `${existing}; la=${attachedToken}` : `la=${attachedToken}`,
					);
				}
			} catch {
				// Never fall back to the normal access token on OBS.
				attachedToken = null;
				headers.delete("x-line-access");
			}
		}
		let response = await this.client.fetch(url, { ...init, headers });
		if (response.status === 401 && attachedToken !== null) {
			let renewed: string;
			try {
				renewed = await this.encryptedTokens.renew(featureType);
			} catch {
				return response;
			}
			await response.body?.cancel().catch(() => {});
			const retryHeaders = new Headers(headers);
			retryHeaders.set("x-line-access", renewed);
			if (isPlayback) {
				const existing = retryHeaders.get("cookie");
				const kept = existing
					? existing
							.split(";")
							.map((c) => c.trim())
							.filter((c) => c && !c.startsWith("la="))
					: [];
				retryHeaders.set("cookie", [...kept, `la=${renewed}`].join("; "));
			}
			response = await this.client.fetch(url, { ...init, headers: retryHeaders });
		}
		return response;
	}

	/**
	 * Obs answers a failed download with a plain HTTP error status and an empty,
	 * HTML or JSON error body. Passing that body on as if it were the object
	 * turns an expired (FILE_EXPIRE_TIMESTAMP) or unsent object into an
	 * unrelated "encrypted data too short" / "Unexpected end of JSON input", so
	 * every download stops at the status instead. The body is left out of the
	 * message on purpose: obs error pages embed signed urls.
	 */
	#ensureOk(response: Response, what: string): Response {
		if (!response.ok) {
			throw new InternalError("ObsError", `${what}: HTTP ${response.status}`, {
				status: response.status,
			});
		}
		return response;
	}

	/**
	 * Gets a message data URI
	 * @param {string} [messageId] - The message ID to use in the URLSticker
	 * @param {boolean} [isPreview=false] - Whether to append '/preview' to the URL.
	 * @return {string} The message URI
	 */
	public getMessageDataUrl(
		messageId: string,
		isPreview: boolean = false,
		square: boolean = false,
	): string {
		if (!messageId) throw new InternalError("ObsError", "Missing messageId");
		return `${this.prefix}r/${square ? "g2" : "talk"}/m/${encodeURIComponent(messageId)}${isPreview ? "/preview" : ""}`;
	}

	/**
	 * Gets a message data URI
	 * @param {string} [messageId] - The message ID to use in the URLSticker
	 * @return {string} The message URI
	 */
	public getMessageMetadataUrl(messageId: string, square: boolean = false): string {
		if (!messageId) throw new InternalError("ObsError", "Missing messageId");
		return `${this.prefix}r/${square ? "g2" : "talk"}/m/${encodeURIComponent(messageId)}/object_info.obs`;
	}

	/**
	 * @description Gets the message's data from LINE Obs.
	 */
	public async downloadMessageData(options: {
		messageId: string;
		isPreview?: boolean;
		isSquare?: boolean;
	}): Promise<File> {
		if (!this.client.authToken) {
			throw new InternalError("Not setup yet", "Please call 'login()' first");
		}
		const { messageId, isPreview, isSquare } = {
			isPreview: false,
			isSquare: false,
			...options,
		};
		const response = await this.#fetchObs(this.getMessageDataUrl(messageId, isPreview, isSquare), {
			headers: {
				accept: "application/json, text/plain, */*",
				"x-line-application": this.client.request.systemType,
			},
		});
		const blob = await this.#ensureOk(response, "Message data download failed").blob();
		const fileInfo = await this.getMessageObsMetadata({
			messageId,
			isSquare,
		});
		return new File([blob], safeFileName(fileInfo.name), {
			type: blob.type || fileInfo.mime || "",
		});
	}

	/**
	 * @description Gets the message's data from LINE Obs.
	 */
	public async getMessageObsMetadata(options: {
		messageId: string;
		isSquare?: boolean;
	}): Promise<ObsMetadata> {
		if (!this.client.authToken) {
			throw new InternalError("Not setup yet", "Please call 'login()' first");
		}
		const { messageId, isSquare } = {
			isSquare: false,
			...options,
		};
		const r = await this.#fetchObs(this.getMessageMetadataUrl(messageId, isSquare), {
			headers: {
				accept: "application/json, text/plain, */*",
				"x-line-application": this.client.request.systemType,
			},
		});
		const meta = await this.#ensureOk(r, "Message metadata request failed").json();
		if (!meta || typeof meta !== "object" || typeof meta.name !== "string" || !meta.name) {
			throw new InternalError("ObsError", "Message metadata missing name");
		}
		return meta as ObsMetadata;
	}

	/**
	 * @description Upload obs message to talk.
	 */
	public async uploadObjTalk(
		to: string,
		type: ObjType,
		data: Blob,
		oid?: string,
		filename?: string,
		durationMs?: number,
	): Promise<{
		objId: string;
		objHash: string;
		headers: Headers;
	}> {
		if (!this.client.authToken) {
			throw new InternalError("Not setup yet", "Please call 'login()' first");
		}
		if (!to) throw new InternalError("ObsError", "Missing destination mid");
		if (!data || data.size === 0) throw new InternalError("ObsError", "No data to send.");
		if (durationMs !== undefined && (!Number.isFinite(durationMs) || durationMs < 0)) {
			throw new InternalError("ObsError", "Invalid durationMs");
		}
		const ext = MimeType[(data.type || "").split(";")[0].trim().toLowerCase()] ?? "bin";
		const reqseqValue = oid ? undefined : await this.client.getReqseq("talk");
		const param: {
			oid: string;
			reqseq?: string;
			tomid?: string;
			ver: string;
			name: string;
			type: string;
			cat?: string;
			duration?: string;
		} = {
			ver: "2.0",
			name: filename || "linejs." + ext,
			type,
			...(oid
				? { oid: oid }
				: {
						oid: "reqseq",
						tomid: to,
						reqseq: String(reqseqValue),
					}),
		};
		if (type === "image") {
			param.cat = "original";
		} else if (type === "gif") {
			param.cat = "original";
			param.type = "image";
		} else if (type === "audio" || type === "video") {
			// LINE uses this obs param verbatim as the displayed length (it does not
			// recompute it from the uploaded file), so a caller-supplied real duration
			// must be honoured; keep the historical value as the fallback.
			param.duration = String(Math.round(durationMs ?? 1919));
		}
		const toType: "talk" | "g2" = to[0] === "m" || to[0] === "t" ? "g2" : "talk";
		return await this.uploadObjectForService({
			data,
			oType: type,
			obsPath: `${toType}/m/${oid ?? "reqseq"}`,
			filename: param.name,
			params: param,
		});
	}

	async uploadObjectForService(options: {
		data: Blob;
		oType?: ObjType;
		obsPath?: string;
		params?: Record<string, string | undefined>;
		filename?: string;
		addHeaders?: Record<string, string>;
	}): Promise<{ objId: string; objHash: string; headers: Headers }> {
		if (!this.client.authToken) {
			throw new InternalError("Not setup yet", "Please call 'login()' first");
		}
		this.client.log("Obs.uploadObjectForService", {
			oType: options.oType,
			obsPath: options.obsPath,
			size: options.data?.size,
		});
		let { data, oType, obsPath, params, filename, addHeaders } = {
			oType: "image",
			obsPath: "myhome/h",
			...options,
		};
		const obsPathFinal = `/r/${encodeObsPath(obsPath)}`;
		oType = oType.toLowerCase();

		filename = filename || globalThis.crypto.randomUUID();
		const baseParams = {
			type: oType,
			ver: "2.0",
			name: filename,
		};

		params = { ...baseParams, ...(params || {}) };

		if (!data || data.size === 0) {
			throw new InternalError("ObsError", "No data to send.");
		}
		let headers: Record<string, string> = this.client.request.getHeader("POST");
		headers["content-type"] = "application/octet-stream";
		headers["X-Obs-Params"] = bytesToBase64(utf8Encode(JSON.stringify(params)));

		if (addHeaders) {
			headers = { ...headers, ...addHeaders };
		}

		const response = await this.#fetchObs(this.prefix + obsPathFinal, {
			method: "POST",
			headers,
			body: data,
		});

		this.#ensureOk(response, "Object upload failed");
		const objId = response.headers.get("x-obs-oid") ?? "";
		const objHash = response.headers.get("x-obs-hash") ?? "";
		if (!objId) {
			throw new InternalError("ObsError", "Object upload failed: missing x-obs-oid", {
				status: response.status,
			});
		}
		this.client.log("Obs.uploadObjectForServiceResponse", { objId, status: response.status });

		return { objId, objHash, headers: response.headers };
	}

	async downloadObjectForService(options: {
		obsPath: string;
		oid: string;
		addHeaders?: Record<string, string>;
	}): Promise<Blob> {
		if (!this.client.authToken) {
			throw new InternalError("Not setup yet", "Please call 'login()' first");
		}
		let { obsPath, oid, addHeaders } = {
			addHeaders: {},
			...options,
		};
		if (!oid) throw new InternalError("ObsError", "Missing oid");
		if (obsPath.includes("{oid}")) {
			obsPath = obsPath.split("{oid}").join(oid);
		} else {
			obsPath += "/" + oid;
		}
		let headers: Record<string, string> = this.client.request.getHeader("GET");
		headers = { ...headers, ...addHeaders };

		const obsPathFinal = "r/" + encodeObsPath(obsPath);
		const response = await this.#fetchObs(this.prefix + obsPathFinal, {
			method: "GET",
			headers,
		});
		return this.#ensureOk(response, "Object download failed").blob();
	}

	public async uploadMediaByE2EE(options: {
		data: Blob;
		oType: ObjType;
		to: string;
		filename?: string;
		/** Optional thumbnail; encrypted with the same keyMaterial. #103. */
		preview?: Blob;
		/**
		 * Clip length in milliseconds, rounded to an integer for video `DURATION`.
		 * Omitted unless the rounded value is a positive safe integer. Ignored for
		 * other media types. The duration is caller-supplied, not inferred from data.
		 */
		durationMs?: number;
	}): Promise<Message> {
		const { data, oType, to, filename, preview, durationMs } = options;
		const typeSet: {
			image: [string, 1];
			video: [string, 2];
			audio: [string, 3];
			file: [string, 14];
			gif: [string, 1];
		} = {
			image: ["emi", 1],
			video: ["emv", 2],
			audio: ["ema", 3],
			file: ["emf", 14],
			gif: ["emi", 1],
		};

		if (!data || data.size === 0) throw new InternalError("ObsError", "No data to send.");
		if (preview && preview.size === 0) throw new InternalError("ObsError", "Empty preview data.");
		if (!(oType in typeSet)) throw new InternalError("ObsError", `Invalid media type: ${oType}`);
		const ext =
			(filename && filename.split(".").at(-1)) ||
			MimeType[(data.type || "").split(";")[0].trim().toLowerCase()] ||
			"bin";

		const serviceName = "talk";
		const [obsNamespace, contentType] = typeSet[oType];
		const params: Record<string, string> = { type: "file" };

		if (oType === "gif") {
			params["cat"] = "original";
		}
		if (!(to[0] === "u" || to[0] === "c")) {
			throw new InternalError("ObsError", "Invalid mid");
		}
		// LINE clients verify videos chunk by chunk while streaming them and
		// refuse to play one tagged over the whole ciphertext (#291).
		const { keyMaterial, encryptedData } = await this.client.e2ee.encryptByKeyMaterial(
			new Uint8Array(await data.arrayBuffer()),
			undefined,
			oType === "video" ? { chunked: true } : {},
		);
		const tempId = "reqid-" + globalThis.crypto.randomUUID();
		const mediaName = filename || "line." + ext;
		// Encrypt (negotiation/allowed-types) before uploading so a
		// failure here leaves no orphan OBS object.
		const chunks = await this.client.e2ee.encryptE2EEMessage(
			to,
			{ keyMaterial, fileName: mediaName },
			contentType,
		);

		// @ts-expect-error: will fix cuz typescript version change
		const edata = new Blob([encryptedData]);
		const { objId } = await this.uploadObjectForService({
			data: edata,
			oType: "file",
			obsPath: `${serviceName}/${obsNamespace}/${tempId}`,
			params,
			// LINE clients stream a video straight from obs and give up on an
			// object stored as an anonymous application/octet-stream attachment.
			// The LINE app stores it under its file name and video MIME type (#291).
			...(oType === "video"
				? {
						filename: mediaName,
						addHeaders: { "content-type": data.type || "video/mp4" },
					}
				: {}),
		});
		// Skip __ud-preview for videos without a preview image: the video itself
		// uses chunked HMAC, so uploading edata as an image preview fails
		// decryption on official clients (#291).
		if (oType === "image" || oType === "gif" || (oType === "video" && preview)) {
			let previewEdata: Blob;
			if (preview) {
				const enc = await this.client.e2ee.encryptByKeyMaterial(
					new Uint8Array(await preview.arrayBuffer()),
					base64ToBytes(keyMaterial),
				);
				// @ts-expect-error: Uint8Array is a valid BlobPart at runtime
				previewEdata = new Blob([enc.encryptedData]);
			} else {
				previewEdata = edata;
			}
			const { objId: objId2 } = await this.uploadObjectForService({
				data: previewEdata,
				oType: "file",
				obsPath: `${serviceName}/${obsNamespace}/${objId}__ud-preview`,
				params,
			});
			if (objId !== objId2) {
				// The response headers stay out: they can carry the next access
				// token. Object IDs are no credential; fetching one needs the token.
				throw new InternalError("ObsError", "objId not match", {
					objId,
					previewObjId: objId2,
				});
			}
		}

		if (oType === "video" && encryptedData.length > 32) {
			// LINE official clients require the __ud-hash sidecar (concatenated
			// 32-byte SHA-256 digests of each 128 KiB ciphertext chunk) to stream
			// and verify E2EE videos (#291).
			const digests = await chunkDigests(encryptedData.subarray(0, encryptedData.length - 32));
			await this.uploadObjectForService({
				data: new Blob([new Uint8Array(digests)]),
				oType: "file",
				filename: "hash",
				obsPath: `${serviceName}/${obsNamespace}/${objId}__ud-hash`,
				params,
			});
		}

		// obs only ever sees the encrypted blob here, so it cannot read the length
		// out of the container the way it does for a plain upload; without this
		// LINE clients render the video as a 0:00 clip.
		const roundedDuration = typeof durationMs === "number" ? Math.round(durationMs) : NaN;
		const durationMetadata: Record<string, string> =
			oType === "video" && Number.isSafeInteger(roundedDuration) && roundedDuration > 0
				? { DURATION: roundedDuration.toString() }
				: {};

		// The LINE app reports a video's ciphertext length without the 32-byte
		// tag; other media keep the historical full length.
		const fileSize = oType === "video" ? edata.size - 32 : edata.size;

		const specVersion = (await this.client.e2ee.getE2EEUsableInfo?.(to).catch(() => undefined))
			?.specVersion;
		return await this.client.talk.sendMessage({
			to,
			chunks,
			contentType: contentType,
			contentMetadata: {
				SID: obsNamespace,
				OID: objId,
				FILE_SIZE: fileSize.toString(),
				e2eeVersion: String(specVersion ?? 2),
				// The LINE app marks an E2EE video like this and sends no
				// MEDIA_CONTENT_INFO for it (#291).
				...(oType === "video" ? { e2eeMark: "2", contentType: "2" } : {}),
				...(oType === "image" || oType === "gif"
					? {
							MEDIA_CONTENT_INFO: JSON.stringify({
								category: "original",
								fileSize,
								extension: ext,
								animated: oType == "gif",
							}),
						}
					: {}),
				...durationMetadata,
			},
		});
	}

	public async downloadMediaByE2EE(message: Message): Promise<File | null> {
		if (!(message.to?.[0] === "u" || message.to?.[0] === "c")) {
			throw new InternalError("ObsError", "Invalid mid");
		}
		const { id, contentMetadata, chunks } = message;
		if (!chunks || !chunks.length) {
			return null;
		}
		const oid = contentMetadata?.get("OID");
		const sid = contentMetadata?.get("SID");
		if (!oid || typeof oid !== "string")
			throw new InternalError("ObsError", "Missing OID in contentMetadata");
		if (!sid || typeof sid !== "string" || !/^[A-Za-z0-9_-]+$/.test(sid)) {
			throw new InternalError("ObsError", "Invalid SID in contentMetadata");
		}
		if (id === undefined || id === null || id === "")
			throw new InternalError("ObsError", "Missing message id");
		const { keyMaterial, fileName } = await this.client.e2ee.decryptE2EEDataMessage(message);
		if (!keyMaterial || (typeof keyMaterial !== "string" && !(keyMaterial instanceof Uint8Array)))
			throw new InternalError("ObsError", "Missing keyMaterial in decrypted metadata");
		const safeName = safeFileName(fileName);
		const talkMeta = bytesToBase64(
			utf8Encode(
				JSON.stringify({
					message: bytesToBase64(
						writeStruct(
							[
								[11, 4, id],
								[15, 27, [12, []]],
							],
							TBinaryProtocol,
						),
					),
				}),
			),
		);
		const data = await this.downloadObjectForService({
			oid,
			obsPath: "talk/" + sid,
			addHeaders: { "X-Talk-Meta": talkMeta },
		});
		const fileData = new File(
			[
				// @ts-expect-error: will fix cuz typescript version change
				await this.client.e2ee.decryptByKeyMaterial(
					new Uint8Array(await data.arrayBuffer()),
					keyMaterial,
				),
			],
			safeName,
			{ type: EXT_MIME[safeName.split(".").at(-1)?.toLowerCase() ?? ""] ?? "" },
		);
		return fileData;
	}
}
