import type { BaseClient } from "../../core/mod.ts";
import { InternalError } from "../../core/mod.ts";

/**
 * Channel id used by the LINE Album (Moa) subsystem. Every Moa REST request
 * must include a `X-Line-ChannelToken` issued for this channel.
 */
export const MOA_CHANNEL_ID = "1375220249";

const LEGY_MOA_PREFIX = "/ext/album";

export interface MoaAlbum {
	albumId: string;
	chatId: string;
	title?: string;
	photoCount?: number;
	createTime?: number;
	updateTime?: number;
}

export interface MoaAlbumsResult {
	albums: MoaAlbum[];
	cursor?: string;
	nextCursor?: string;
	hasMore?: boolean;
}

export interface MoaAlbumsResponse {
	code?: number;
	message?: string;
	result?: MoaAlbumsResult;
}

export interface AlbumPhoto {
	id?: string | number;
	photoId?: string | number;
	oid?: string;
	obsResourceId?: { oid?: string; svc?: string; sid?: string };
	shotTime?: number;
	createUserMid?: string;
	ownerMid?: string;
	resourceType?: string;
	width?: number;
	height?: number;
}

export interface AlbumPhotosResult {
	photos: AlbumPhoto[];
	nextCursor?: string;
}

export interface AlbumPhotosResponse {
	code?: number;
	message?: string;
	result?: AlbumPhotosResult;
}

/** Album (alias of {@link MoaAlbum}; the name app code should use). */
export type Album = MoaAlbum;

/** Album media item, photo or video (alias of {@link AlbumPhoto}). */
export type AlbumMedia = AlbumPhoto;

/** OBS resource reference of an album media item (`svc` is `"album"`). */
export interface AlbumObsResourceId {
	oid: string;
	/** `"a"` for images, `"v"` for videos. */
	sid?: string;
	svc?: string;
}

/** One media item to register with {@link MoaService.addPhotos}. */
export interface AlbumPhotoCreateInput {
	obsResourceId: AlbumObsResourceId;
	width: number;
	height: number;
	shotTime?: number;
	resourceType?: "IMAGE" | "VIDEO" | (string & {});
}

/** Moa JSON envelope: `{ code, message, result }`, `code !== 0` is an error. */
export interface MoaResponse<T = unknown> {
	code?: number;
	message?: string;
	result?: T;
}

/**
 * Create-album result. The exact shape is unverified against the real
 * server (vyline-observed form only); both `album` and a bare `albumId`
 * are typed so callers can read whichever the server returns.
 */
export interface AlbumCreateResult {
	album?: Album;
	albumId?: string | number;
	[key: string]: unknown;
}

/** Chat-menu preview result: same album list shape as {@link MoaAlbumsResult}. */
export type AlbumPreviewResult = MoaAlbumsResult & { [key: string]: unknown };

/** Result of {@link MoaService.uploadMedia}: feed `obsResourceId` to `addPhotos`. */
export interface AlbumUploadResult {
	oid: string;
	obsResourceId: Required<AlbumObsResourceId>;
	resourceType: "IMAGE" | "VIDEO";
}

/**
 * Build a fully-qualified Moa REST URL from `pathSuffix` (relative to
 * `/ext/album`) and a params object. `undefined` values are dropped so
 * callers can pass optional parameters directly.
 *
 * @example
 * ```ts
 * buildMoaUrl("legy.line-apps.com", "/moa/v2/albums", { cursor: "", orderBy: "createTimeDesc" })
 * // -> "https://legy.line-apps.com/ext/album/moa/v2/albums?cursor=&orderBy=createTimeDesc"
 * ```
 */
export function buildMoaUrl(
	endpoint: string,
	pathSuffix: string,
	params: Record<string, string | number | undefined>,
): string {
	if (!/^[A-Za-z0-9.-]+(?::\d+)?$/.test(endpoint)) {
		throw new InternalError("MoaError", `invalid Moa endpoint: ${endpoint}`);
	}
	if (!pathSuffix.startsWith("/") || pathSuffix.includes("..")) {
		throw new InternalError("MoaError", `invalid Moa path: ${pathSuffix}`);
	}
	const base = `https://${endpoint}${LEGY_MOA_PREFIX}${pathSuffix}`;
	const entries = Object.entries(params).filter(([, v]) => v !== undefined) as [
		string,
		string | number,
	][];
	if (entries.length === 0) return base;
	const q = entries
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
		.join("&");
	return `${base}?${q}`;
}

/**
 * Client for the LINE Album (Moa) REST API.
 *
 * Unlike Talk / Square, Moa speaks JSON over HTTPS through the LEGY proxy
 * — not Thrift — so this service uses `client.fetch` directly with an
 * `X-Line-ChannelToken` obtained from `channel.approveChannelAndIssueChannelToken`.
 *
 * @example
 * ```ts
 * const first = await client.moa.getAlbums({});
 * for (const album of first.result?.albums ?? []) {
 *   console.log(album.title, album.photoCount);
 * }
 * ```
 */
export class MoaService {
	client: BaseClient;
	#channelToken:
		| {
				authToken: string;
				mid: string;
				endpoint: string;
				value: Promise<string>;
		  }
		| undefined;

	constructor(client: BaseClient) {
		this.client = client;
	}

	/** Clear the cached channel token after expiry or revocation, then retry explicitly. */
	clearAlbumChannelToken(): void {
		this.#channelToken = undefined;
	}

	/**
	 * Issue (and memoise) the album channel token. Every subsequent Moa REST
	 * call uses this token via the `X-Line-ChannelToken` header.
	 */
	async getAlbumChannelToken(): Promise<string> {
		const { authToken } = this.client;
		const endpoint = this.client.request.endpoint;
		const mid = this.client.profile?.mid;
		if (!authToken || !mid) {
			throw new InternalError("MoaError", "login must complete before calling Moa");
		}
		const cached = this.#channelToken;
		if (cached?.authToken === authToken && cached.mid === mid && cached.endpoint === endpoint) {
			return await cached.value;
		}
		const entry = {
			authToken,
			mid,
			endpoint,
			value: (async () => {
				const resp = await this.client.channel.approveChannelAndIssueChannelToken({
					channelId: MOA_CHANNEL_ID,
				});
				const token = resp?.channelAccessToken;
				if (typeof token !== "string" || !token) {
					throw new InternalError("MoaError", "channelAccessToken missing from channel response");
				}
				return token;
			})(),
		};
		this.#channelToken = entry;
		try {
			return await entry.value;
		} catch (error) {
			if (this.#channelToken === entry) this.clearAlbumChannelToken();
			throw error;
		}
	}

	/**
	 * One Moa JSON request. The wire form is always an HTTP POST; the
	 * logical method rides in `x-lhm` (via `getHeader(lhm)`) and the
	 * target chat in `X-Line-Chat-Id`. On an auth failure (HTTP or
	 * envelope code 401/403) the cached channel token is dropped,
	 * re-issued, and the request retried exactly once — the same
	 * pattern as the note API in `base/timeline`.
	 */
	async #fetch<T extends { code?: number; message?: string }>(
		pathSuffix: string,
		params: Record<string, string | number | undefined>,
		options: {
			chatId?: string;
			lhm?: "GET" | "POST";
			body?: unknown;
			retry?: boolean;
		} = {},
	): Promise<T> {
		const mid = this.client.profile?.mid;
		if (!mid) {
			throw new InternalError(
				"MoaError",
				"client.profile.mid not populated — login must complete before calling Moa",
			);
		}
		const token = await this.getAlbumChannelToken();
		// Moa is JSON REST. The linejs default getHeader returns
		// accept/content-type application/x-thrift which triggers a
		// {"code":102001,"message":"一時的なエラーが発生しました。"} rejection.
		const headers: Record<string, string> = {
			...this.client.request.getHeader(options.lhm ?? "GET"),
			accept: "application/json",
			"content-type": "application/json; charset=UTF-8",
			"X-Line-ChannelToken": token,
			"X-Line-Mid": mid,
			...(options.chatId ? { "X-Line-Chat-Id": options.chatId } : {}),
		};
		const url = buildMoaUrl(this.client.request.endpoint, pathSuffix, params);
		const res = await this.client.fetch(url, {
			method: "POST",
			headers,
			body: options.body === undefined ? new Uint8Array() : JSON.stringify(options.body),
			signal: AbortSignal.timeout(this.client.config.timeout),
		});
		let json: T | undefined;
		let invalidJson = false;
		try {
			json = await res.json();
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
			invalidJson = true;
		}
		const rawCode =
			json && typeof json === "object" && !Array.isArray(json) ? json.code : undefined;
		const code =
			typeof rawCode === "string" && /^\d+$/.test(rawCode) ? Number(rawCode) : rawCode;
		const authFailure = res.status === 401 || res.status === 403 || code === 401 || code === 403;
		// Retry only logical GETs: re-sending a create/delete/share
		// after an auth failure could execute it twice if the server
		// processed the first attempt before rejecting the token.
		if (authFailure && options.retry !== false && (options.lhm ?? "GET") === "GET") {
			// Channel token may have expired: drop it, re-issue, retry once.
			this.clearAlbumChannelToken();
			return await this.#fetch<T>(pathSuffix, params, { ...options, retry: false });
		}
		if (!res.ok) {
			throw new InternalError("MoaError", `Moa ${pathSuffix} HTTP ${res.status}`, {
				status: res.status,
			});
		}
		if (invalidJson) {
			throw new InternalError("MoaError", "Moa returned invalid JSON");
		}
		if (!json || typeof json !== "object" || Array.isArray(json)) {
			throw new InternalError("MoaError", "Moa returned an invalid response object");
		}
		if (code !== undefined && code !== 0) {
			throw new InternalError(
				"MoaError",
				`Moa ${pathSuffix} code=${code} message=${json.message}`,
				{ code, message: json.message },
			);
		}
		return json;
	}

	/**
	 * Get the caller's album list across all chats, one page at a time.
	 * Pass `cursor` from the previous response to paginate.
	 */
	getAlbums(
		options: { cursor?: string; orderBy?: string; include?: string } = {},
	): Promise<MoaAlbumsResponse> {
		return this.#fetch<MoaAlbumsResponse>("/moa/v2/albums", {
			cursor: options.cursor ?? "",
			orderBy: options.orderBy ?? "createTimeDesc",
			include: options.include ?? "",
		});
	}

	/**
	 * Get the album list of one chat (`chatId` is a group mid `c...` or a
	 * 1:1 peer mid `u...`; Square/OpenChat albums do not exist).
	 * Paginate via `cursor`.
	 */
	getChatAlbums(options: {
		chatId: string;
		cursor?: string;
		orderBy?: string;
		include?: string;
	}): Promise<MoaAlbumsResponse> {
		return this.#fetch<MoaAlbumsResponse>(
			"/api/v6/albums",
			{
				cursor: options.cursor ?? "",
				orderBy: options.orderBy ?? "createTimeDesc",
				include: options.include ?? "",
			},
			{ chatId: options.chatId },
		);
	}

	/** Chat-menu preview of a chat's albums (few albums, with thumbnails). */
	getChatAlbumsPreview(options: {
		chatId: string;
		pageSize?: number;
		thumbnailCount?: number;
		viewType?: string;
	}): Promise<MoaResponse<AlbumPreviewResult>> {
		return this.#fetch<MoaResponse<AlbumPreviewResult>>(
			"/api/v6/albums/preview",
			{
				pageSize: options.pageSize ?? 2,
				thumbnailCount: options.thumbnailCount ?? 1,
				viewType: options.viewType ?? "chatMenu",
			},
			{ chatId: options.chatId },
		);
	}

	/**
	 * Create an album in a chat. With `modifyDuplicateTitle` (default
	 * true) the server renames on a title clash instead of failing.
	 */
	createAlbum(options: {
		chatId: string;
		title: string;
		modifyDuplicateTitle?: boolean;
	}): Promise<MoaResponse<AlbumCreateResult>> {
		assertAlbumTitle(options.title);
		return this.#fetch<MoaResponse<AlbumCreateResult>>(
			"/api/v6/albums/create",
			{ modifyDuplicateTitle: options.modifyDuplicateTitle === false ? "false" : "true" },
			{ chatId: options.chatId, lhm: "POST", body: { title: options.title } },
		);
	}

	/** Rename an album. */
	updateAlbum(options: {
		chatId: string;
		albumId: string | number;
		title: string;
	}): Promise<MoaResponse> {
		assertAlbumTitle(options.title);
		return this.#fetch<MoaResponse>(
			`/api/v6/albums/${encodePathId(options.albumId)}/update`,
			{},
			{ chatId: options.chatId, lhm: "POST", body: { title: options.title } },
		);
	}

	/** Delete an album (and its media registration) from a chat. */
	deleteAlbum(options: { chatId: string; albumId: string | number }): Promise<MoaResponse> {
		return this.#fetch<MoaResponse>(
			`/api/v6/albums/${encodePathId(options.albumId)}/delete`,
			{},
			{ chatId: options.chatId, lhm: "POST" },
		);
	}

	/**
	 * Share an album into its chat. Wire form is vyline-observed
	 * (`POST .../share`, empty body); what the server posts to the talk
	 * (presumably a POSTNOTIFICATION card) is unverified.
	 */
	shareAlbum(options: { chatId: string; albumId: string | number }): Promise<MoaResponse> {
		return this.#fetch<MoaResponse>(
			`/api/v6/albums/${encodePathId(options.albumId)}/share`,
			{},
			{ chatId: options.chatId, lhm: "POST" },
		);
	}

	/**
	 * Get photos inside a specific album (identified by `albumId` in the given
	 * `chatId`). Paginate via `cursor`.
	 */
	getPhotos(options: {
		chatId: string;
		albumId: string | number;
		cursor?: string;
		pageSize?: number;
		orderBy?: string;
		include?: string;
		filterType?: string;
		targetUser?: string;
	}): Promise<AlbumPhotosResponse> {
		return this.#fetch<AlbumPhotosResponse>(
			`/api/v6/albums/${encodePathId(options.albumId)}/photos`,
			{
				cursor: options.cursor ?? "",
				pageSize: options.pageSize ?? 100,
				orderBy: options.orderBy ?? "createTimeDesc",
				include: options.include ?? "all",
				filterType: options.filterType ?? "",
				targetUser: options.targetUser,
			},
			{ chatId: options.chatId },
		);
	}

	/**
	 * Register already-uploaded OBS objects as album media. Upload the
	 * bytes first with {@link MoaService.uploadMedia}; `sid`/`svc` default
	 * to `"a"`/`"album"` when omitted.
	 */
	addPhotos(options: {
		chatId: string;
		albumId: string | number;
		photos: AlbumPhotoCreateInput[];
	}): Promise<MoaResponse> {
		if (!options.photos?.length) {
			throw new InternalError("MoaError", "addPhotos requires at least one photo");
		}
		const photos = options.photos.map((photo) => ({
			...photo,
			obsResourceId: { sid: "a", svc: "album", ...photo.obsResourceId },
		}));
		return this.#fetch<MoaResponse>(
			`/api/v6/albums/${encodePathId(options.albumId)}/photos/create`,
			{},
			{ chatId: options.chatId, lhm: "POST", body: { photos } },
		);
	}

	/** Remove media items from an album by their photo ids. */
	deletePhotos(options: {
		chatId: string;
		albumId: string | number;
		photoIds: Array<string | number>;
	}): Promise<MoaResponse> {
		if (!options.photoIds?.length) {
			throw new InternalError("MoaError", "deletePhotos requires at least one photoId");
		}
		return this.#fetch<MoaResponse>(
			`/api/v6/albums/${encodePathId(options.albumId)}/photos/delete`,
			{},
			{
				chatId: options.chatId,
				lhm: "POST",
				body: { photoIds: options.photoIds.map(String) },
			},
		);
	}

	/**
	 * Upload media bytes to album OBS (`svc=album`, `sid=a` image /
	 * `sid=v` video). The oid is client-generated
	 * (`<uuid32hex>.<YYMMDDHH>` UTC) unless given; the response
	 * `x-obs-oid` wins when present. Register the result with
	 * {@link MoaService.addPhotos}. Video upload form is extrapolated
	 * from the image form and unverified against the real server.
	 */
	async uploadMedia(options: {
		chatId: string;
		albumId: string | number;
		data: Blob | Uint8Array | ArrayBuffer;
		oid?: string;
		resourceType?: "IMAGE" | "VIDEO";
		contentType?: string;
		fileName?: string;
	}): Promise<AlbumUploadResult> {
		const resourceType = options.resourceType ?? "IMAGE";
		const sid = resourceType === "VIDEO" ? "v" : "a";
		const oid = options.oid ?? generateAlbumOid();
		const size = options.data instanceof Blob ? options.data.size : options.data.byteLength;
		const params = {
			ver: "2.0",
			type: resourceType === "VIDEO" ? "video" : "image",
			name: options.fileName ?? `${oid}.${resourceType === "VIDEO" ? "mp4" : "jpeg"}`,
		};
		const attempt = async (token: string) =>
			await this.client.fetch(`https://${ALBUM_OBS_HOST}/r/album/${sid}/${encodePathId(oid)}`, {
				method: "POST",
				headers: {
					...this.client.request.getHeader("POST"),
					"X-Line-ChannelToken": token,
					"X-Line-Mid": options.chatId,
					"X-Line-Album": String(options.albumId),
					"Upload-Draft-Interop-Version": "6",
					"Upload-Complete": "?1",
					"content-type": options.contentType ?? "application/octet-stream",
					"content-length": String(size),
					"x-obs-params": base64Utf8(JSON.stringify(params)),
				},
				body: options.data as BodyInit,
				signal: AbortSignal.timeout(this.client.config.timeout),
			});
		let res = await attempt(await this.getAlbumChannelToken());
		if (res.status === 401 || res.status === 403) {
			await res.body?.cancel().catch(() => {});
			this.clearAlbumChannelToken();
			res = await attempt(await this.getAlbumChannelToken());
		}
		if (!res.ok) {
			throw new InternalError("MoaError", `Album upload ${oid} HTTP ${res.status}`, {
				status: res.status,
			});
		}
		const resultOid = res.headers.get("x-obs-oid") ?? oid;
		return {
			oid: resultOid,
			obsResourceId: { oid: resultOid, sid, svc: "album" },
			resourceType,
		};
	}

	/**
	 * Download the original bytes of an album photo. Returns the response bytes
	 * so the caller can save them to disk or process them further.
	 *
	 * `prefix` defaults to `"album/a"` (still image). For videos, pass
	 * `"album/v"` (that is what `obsResourceId.sid === "v"` maps to).
	 */
	async downloadPhoto(options: {
		chatId: string;
		albumId: string | number;
		oid: string;
		prefix?: "album/a" | "album/v";
	}): Promise<Uint8Array> {
		const prefix = options.prefix ?? "album/a";
		if (prefix !== "album/a" && prefix !== "album/v") {
			throw new InternalError("MoaError", "unsupported album resource prefix");
		}
		const oid = encodePathId(options.oid);
		const attempt = async (token: string) =>
			await this.client.fetch(`https://${this.client.request.endpoint}/oa/r/${prefix}/${oid}`, {
				method: "POST",
				headers: {
					...this.client.request.getHeader("GET"),
					"X-Line-ChannelToken": token,
					"X-Line-Album": String(options.albumId),
					"X-Line-Mid": options.chatId,
				},
				body: new Uint8Array(),
				signal: AbortSignal.timeout(this.client.config.timeout),
			});
		let res = await attempt(await this.getAlbumChannelToken());
		if (res.status === 401 || res.status === 403) {
			await res.body?.cancel().catch(() => {});
			this.clearAlbumChannelToken();
			res = await attempt(await this.getAlbumChannelToken());
		}
		if (!res.ok) {
			throw new InternalError("MoaError", `OBS ${options.oid} HTTP ${res.status}`, {
				status: res.status,
			});
		}
		return new Uint8Array(await res.arrayBuffer());
	}
}

const ALBUM_OBS_HOST = "obs-jp.line-apps.com";

function assertAlbumTitle(title: string): void {
	if (typeof title !== "string" || !title.trim()) {
		throw new InternalError("MoaError", "album title must be a nonempty string");
	}
}

/** Client-generated album OBS oid: `<uuid32hex>.<YYMMDDHH>` (UTC). */
function generateAlbumOid(now = new Date()): string {
	const yy = String(now.getUTCFullYear()).slice(-2);
	const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
	const dd = String(now.getUTCDate()).padStart(2, "0");
	const hh = String(now.getUTCHours()).padStart(2, "0");
	return `${crypto.randomUUID().replaceAll("-", "")}.${yy}${mm}${dd}${hh}`;
}

function base64Utf8(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

function encodePathId(value: string | number): string {
	const id = String(value);
	if (!id || id === "." || id === "..") {
		throw new InternalError("MoaError", "album and object IDs must be nonempty path segments");
	}
	return encodeURIComponent(id);
}
