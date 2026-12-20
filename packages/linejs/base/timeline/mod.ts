// oxlint-disable no-explicit-any
import { bytesToBase64, bytesToHex, utf8Encode } from "../core/bytes.ts";
import { md5 } from "../crypto/md5.ts";
import { InternalError, type BaseClient } from "../core/mod.ts";
import type { LooseType } from "../types.ts";

export type TimelineResponse<T = LooseType> = {
	code: number;
	message: string;
	result: T;
};

/**
 * Group notes (グループノート) live on the HOME channel and the
 * /ext/note/nt gateway. Live-verified 2026-12-21 (one request at a
 * time): post/list with this channel's channelAccessToken + homeId
 * returns envelope code 0, while the NOTE channel (1655599932) +
 * legacy token + chatMid form returns envelope code 401. The other
 * group-note operations follow the same wire form (homeId +
 * sourceType=GROUPHOME, GROUPHOME_END for likes/comments,
 * postInfo/contents bodies, { post: { postInfo, contents } } response
 * nesting) but have not each been live-verified yet.
 */
export const HOME_CHANNEL_ID = "1341209850";
/**
 * Square notes channel. Square notes have no verified wire form yet:
 * the /sn + chatMid implementation below is retained as-is and remains
 * UNVERIFIED against the real server.
 */
export const SQUARE_NOTE_CHANNEL_ID = "1657618623";

export type NoteLikeType = "1001" | "1002" | "1003" | "1004" | "1005" | "1006";

export interface NotePost {
	postId: string;
	/** Group mid (homeId) or Square chat mid the note belongs to. */
	homeId: string;
	/** Whole note text (contents.text); group notes have no title field. */
	text: string;
	/** Explicit title/body when the wire form carries them (Square). */
	title?: string;
	body?: string;
	authorMid: string;
	authorName?: string;
	/** Epoch milliseconds. */
	createdTime: number;
	/** Epoch milliseconds. */
	updatedTime: number;
	likeCount: number;
	likedByMe: boolean;
	commentCount: number;
	/** Raw post object as returned, for fields not modelled above. */
	raw: LooseType;
}

export interface NoteComment {
	commentId: string;
	postId: string;
	text: string;
	authorMid: string;
	authorName?: string;
	/** Epoch milliseconds. */
	createdTime: number;
	raw: LooseType;
}

type RawRecord = Record<string, unknown>;

const asRecord = (v: unknown): RawRecord => (v && typeof v === "object" ? (v as RawRecord) : {});

function pickString(raw: RawRecord, keys: string[]): string | undefined {
	for (const key of keys) {
		const v = raw[key];
		if (typeof v === "string" && v) return v;
		if (typeof v === "number" && Number.isFinite(v)) return String(v);
	}
	return undefined;
}

function pickNumber(raw: RawRecord, keys: string[]): number | undefined {
	for (const key of keys) {
		const v = raw[key];
		if (typeof v === "number" && Number.isFinite(v)) return v;
		if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
			return Number(v);
		}
	}
	return undefined;
}

function pickTime(raw: RawRecord, keys: string[]): number | undefined {
	for (const key of keys) {
		const v = raw[key];
		if (typeof v === "number" && Number.isFinite(v) && v > 0) {
			// Seconds-since-epoch values are < 1e11 for the foreseeable future.
			return v < 1e11 ? v * 1000 : v;
		}
		if (typeof v === "string" && v) {
			const n = Number(v);
			if (Number.isFinite(n) && n > 0) return n < 1e11 ? n * 1000 : n;
			const parsed = Date.parse(v);
			if (Number.isFinite(parsed)) return parsed;
		}
	}
	return undefined;
}

function pickBool(raw: RawRecord, keys: string[]): boolean | undefined {
	for (const key of keys) {
		const v = raw[key];
		if (typeof v === "boolean") return v;
		if (v === 1 || v === "1" || v === "true") return true;
		if (v === 0 || v === "0" || v === "false") return false;
	}
	return undefined;
}

function noteAuthorOf(raw: RawRecord): { mid: string; name?: string } {
	const author = asRecord(raw.author ?? raw.writer ?? raw.user);
	const mid =
		pickString(raw, [
			"authorMid",
			"authorId",
			"writerMid",
			"userMid",
			"mid",
			"creatorMid",
			"ownerMid",
		]) ??
		pickString(author, ["mid", "authorMid", "userMid", "id", "creatorMid", "ownerMid"]) ??
		"";
	const name =
		pickString(raw, ["authorName", "writerName", "displayName", "name"]) ??
		pickString(author, ["displayName", "name", "authorName"]);
	return { mid, name };
}

function unwrapNotePost(rawInput: unknown): RawRecord {
	const raw = asRecord(rawInput);
	const post = asRecord(raw.post);
	if (Object.keys(post).length) return post;
	const feedPost = asRecord(asRecord(raw.feed).post);
	if (Object.keys(feedPost).length) return feedPost;
	return raw;
}

/**
 * Tolerant raw-post -> NotePost mapping, incl. the group-note
 * { post: { postInfo, contents } } nesting. Author / like-count /
 * comment-count field names are not live-verified yet, so several
 * plausible spellings are accepted across the raw object and postInfo.
 */
export function parseNotePost(rawInput: unknown, fallback?: Partial<NotePost>): NotePost {
	const raw = unwrapNotePost(rawInput);
	const postInfo = asRecord(raw.postInfo);
	const contents = asRecord(raw.contents ?? raw.content);
	const merged: RawRecord = { ...postInfo, ...raw };
	const author =
		noteAuthorOf(merged).mid || noteAuthorOf(merged).name
			? noteAuthorOf(merged)
			: noteAuthorOf(postInfo);
	const createdTime =
		pickTime(merged, ["createdAt", "createdTime", "createTime", "timestamp", "postedAt"]) ??
		fallback?.createdTime ??
		0;
	const title = pickString(merged, ["title", "postTitle"]) ?? fallback?.title;
	const body = pickString(merged, ["body"]) ?? pickString(contents, ["body"]) ?? fallback?.body;
	const text =
		pickString(contents, ["text"]) ??
		pickString(merged, ["text"]) ??
		(title && body ? `${title}\n\n${body}` : (title ?? body ?? fallback?.text ?? ""));
	return {
		postId: pickString(merged, ["postId", "id", "post_id", "contentId"]) ?? fallback?.postId ?? "",
		homeId:
			pickString(merged, [
				"homeId",
				"homeID",
				"chatMid",
				"chatId",
				"groupId",
				"squareChatMid",
				"squareMid",
			]) ??
			fallback?.homeId ??
			"",
		text,
		...(title !== undefined ? { title } : {}),
		...(body !== undefined ? { body } : {}),
		authorMid: author.mid || fallback?.authorMid || "",
		...((author.name ?? fallback?.authorName)
			? { authorName: author.name ?? fallback?.authorName }
			: {}),
		createdTime,
		updatedTime:
			pickTime(merged, ["updatedAt", "updatedTime", "modifiedAt", "lastModifiedAt"]) ??
			fallback?.updatedTime ??
			createdTime,
		likeCount:
			pickNumber(merged, ["likeCount", "likes", "likeCnt", "like_count", "totalLikeCount"]) ??
			fallback?.likeCount ??
			0,
		likedByMe:
			pickBool(merged, ["likedByMe", "isLiked", "liked", "hasLiked", "myLike"]) ??
			fallback?.likedByMe ??
			false,
		commentCount:
			pickNumber(merged, [
				"commentCount",
				"comments",
				"commentCnt",
				"comment_count",
				"totalCommentCount",
			]) ??
			fallback?.commentCount ??
			0,
		raw: rawInput as LooseType,
	};
}

export function parseNoteComment(rawInput: unknown, fallback?: Partial<NoteComment>): NoteComment {
	const outer = asRecord(rawInput);
	const raw = Object.keys(asRecord(outer.comment)).length ? asRecord(outer.comment) : outer;
	const author = noteAuthorOf(raw);
	return {
		commentId: pickString(raw, ["commentId", "id", "comment_id"]) ?? fallback?.commentId ?? "",
		postId: pickString(raw, ["postId", "post_id", "contentId"]) ?? fallback?.postId ?? "",
		text: pickString(raw, ["commentText", "text", "body", "comment"]) ?? fallback?.text ?? "",
		authorMid: author.mid || fallback?.authorMid || "",
		...((author.name ?? fallback?.authorName)
			? { authorName: author.name ?? fallback?.authorName }
			: {}),
		createdTime:
			pickTime(raw, ["createdAt", "createdTime", "createTime", "timestamp"]) ??
			fallback?.createdTime ??
			0,
		raw: rawInput as LooseType,
	};
}

function channelAccessTokenOf(response: unknown): string {
	if (typeof response === "string") return response;
	const raw = asRecord(response);
	// channelAccessToken is the token the note/timeline gateways accept;
	// the legacy token field is only a compatibility fallback.
	return pickString(raw, ["channelAccessToken", "token"]) ?? "";
}

interface NoteRequestOptions {
	channelId: string;
	approveFallback: boolean;
	prefix: string;
	path: string;
	query?: Record<string, string | number | boolean | undefined>;
	method?: "GET" | "POST";
	body?: unknown;
	/** x-lhm value; group-note delete sends GET on a POST. */
	lhm?: string;
	/** Full Timeline header set (group) vs the legacy Square set. */
	timelineHeaders?: boolean;
	allowEmptyResult?: boolean;
	retry?: boolean;
}

function randomUuid(): string {
	if (typeof globalThis.crypto?.randomUUID === "function") {
		return globalThis.crypto.randomUUID();
	}
	return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
		const r = Math.floor(Math.random() * 16);
		return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
	});
}

export class Timeline {
	protected timelineToken: string | undefined;
	public timelineHeaders: Record<string, string | undefined> = {};
	client: BaseClient;
	#channelTokens = new Map<
		string,
		{ authToken: string; mid: string; endpoint: string; value: Promise<string> }
	>();
	constructor(client: BaseClient) {
		this.client = client;
	}

	/**
	 * Issue (and memoise) a channelAccessToken. Plain issuance is tried
	 * first; when it fails or returns no access token and
	 * `approveFallback` is set, approveChannelAndIssueChannelToken is
	 * used instead (the HOME channel needs approval on some accounts).
	 * The cache is keyed by auth token / mid / endpoint so a login or
	 * transport change never reuses another session's token.
	 */
	async #channelToken(channelId: string, approveFallback: boolean): Promise<string> {
		const authToken = this.client.authToken ?? "";
		const mid = this.client.profile?.mid ?? "";
		const endpoint = this.client.request.endpoint;
		const cached = this.#channelTokens.get(channelId);
		if (
			cached &&
			cached.authToken === authToken &&
			cached.mid === mid &&
			cached.endpoint === endpoint
		) {
			return await cached.value;
		}
		const entry = {
			authToken,
			mid,
			endpoint,
			value: (async (): Promise<string> => {
				let token = "";
				let issueError: unknown;
				try {
					token = channelAccessTokenOf(await this.client.channel.issueChannelToken({ channelId }));
				} catch (error) {
					issueError = error;
				}
				if (!token && approveFallback) {
					token = channelAccessTokenOf(
						await this.client.channel.approveChannelAndIssueChannelToken({
							channelId,
						}),
					);
				}
				if (!token) {
					if (issueError) throw issueError;
					throw new InternalError(
						"NoteError",
						`channelAccessToken missing for channel ${channelId}`,
					);
				}
				return token;
			})(),
		};
		this.#channelTokens.set(channelId, entry);
		try {
			return await entry.value;
		} catch (error) {
			if (this.#channelTokens.get(channelId) === entry) {
				this.#channelTokens.delete(channelId);
			}
			throw error;
		}
	}

	/** Drop cached channel tokens (logout / transport change / dispose). */
	public clearNoteTokens(): void {
		this.#channelTokens.clear();
		this.timelineToken = undefined;
		this.timelineHeaders = {};
	}

	#timelineHeaderSet(channelToken: string): Record<string, string> {
		const headers: Record<string, string> = {
			"x-line-bdbtemplateversion": "v1",
			"x-lsr": "JP",
			"user-agent": this.client.request.userAgent,
			"x-line-channeltoken": channelToken,
			"accept-encoding": "gzip",
			"x-line-global-config": "discover.enable=true; follow.enable=true; reboot.phase=scenario",
			"content-type": "application/json; charset=UTF-8",
			"x-line-application": this.client.request.systemType,
			"x-lal": "ja_JP",
			"x-lpv": "1",
		};
		if (this.client.profile?.mid) headers["x-line-mid"] = this.client.profile.mid;
		if (this.client.authToken) headers["x-line-access"] = this.client.authToken;
		return headers;
	}

	public async initTimeline() {
		this.timelineToken = await this.#channelToken(HOME_CHANNEL_ID, true);
		this.timelineHeaders = this.#timelineHeaderSet(this.timelineToken);
	}

	public async createPost(options: {
		homeId: string;
		text?: string;
		sharedPostId?: string;
		textSizeMode?: "AUTO" | "NORMAL";
		backgroundColor?: string;
		textAnimation?: "NONE" | "SLIDE" | "ZOOM" | "BUZZ" | "BOUNCE" | "BLINK";
		readPermissionType?: "ALL" | "FRIEND" | "GROUP" | "EVENT" | "NONE";
		readPermissionGids?: string[];
		holdingTime?: number;
		stickerIds?: string[];
		stickerPackageIds?: string[];
		locationLatitudes?: number[];
		locationLongitudes?: number[];
		locationNames?: string[];
		mediaObjectIds?: string[];
		mediaObjectTypes?: string[];
		sourceType?: string;
	}): Promise<TimelineResponse> {
		await this.initTimeline();
		const {
			homeId,
			text,
			sharedPostId,
			textSizeMode,
			backgroundColor,
			textAnimation,
			readPermissionType,
			readPermissionGids,
			holdingTime,
			stickerIds,
			stickerPackageIds,
			locationLatitudes,
			locationLongitudes,
			locationNames,
			mediaObjectIds,
			mediaObjectTypes,
			sourceType,
		} = {
			textSizeMode: "NORMAL",
			backgroundColor: "#FFFFFF",
			textAnimation: "NONE",
			readPermissionType: "ALL",
			sourceType: "TIMELINE",
			readPermissionGids: [],
			stickerIds: [],
			stickerPackageIds: [],
			locationLatitudes: [],
			locationLongitudes: [],
			locationNames: [],
			mediaObjectIds: [],
			mediaObjectTypes: [],
			...options,
		};
		if (homeId[0] === "u") {
			throw new Error("Not support oto");
		}
		const params = new URLSearchParams({
			homeId: homeId,
			sourceType: sourceType,
		});
		const postInfo: LooseType = {
			readPermission: {
				type: readPermissionType,
				gids: readPermissionGids,
			},
		};
		const stickers: {
			id: string;
			packageId: string;
			packageVersion: number;
			hasAnimation: boolean;
			hasSound: boolean;
			stickerResourceType: string;
		}[] = [];
		const locations: {
			latitude: number;
			longitude: number;
			name: string;
		}[] = [];
		const medias: { objectId: string; type: string; obsFace: string }[] = [];
		stickerIds.forEach((stickerId, stickerIndex) => {
			stickers.push({
				id: stickerId,
				packageId: stickerPackageIds[stickerIndex],
				packageVersion: 1,
				hasAnimation: true,
				hasSound: true,
				stickerResourceType: "ANIMATION",
			});
		});
		locationLatitudes.forEach((locationLatitude, locatioIndex) => {
			locations.push({
				latitude: locationLatitude,
				longitude: locationLongitudes[locatioIndex],
				name: locationNames[locatioIndex],
			});
		});
		mediaObjectIds.forEach((mediaObjectId, mediaIndex) => {
			medias.push({
				objectId: mediaObjectId,
				type: mediaObjectTypes[mediaIndex],
				obsFace: "[]",
			});
		});
		const contents: LooseType = {
			contentsStyle: {
				textStyle: {
					textSizeMode: textSizeMode,
					backgroundColor: backgroundColor,
					textAnimation: textAnimation,
				},
				mediaStyle: { displayType: "GRID_1_A" },
			},
			stickers: stickers,
			locations: locations,
			media: medias,
		};
		if (typeof holdingTime !== "undefined") {
			postInfo.holdingTime = holdingTime;
		}
		if (typeof text !== "undefined") {
			contents.text = text;
		}
		if (typeof sharedPostId !== "undefined") {
			contents.sharedPostId = sharedPostId;
		}
		const data = { postInfo: postInfo, contents: contents };
		const headers = {
			...this.timelineHeaders,
			"x-lhm": "POST",
		};
		return await this.client
			.fetch(
				`https://${this.client.request.endpoint}/${
					homeId[0] == "s" ? "sn" : "mh"
				}/api/v57/post/create.json?${params}`,
				{ headers, body: JSON.stringify(data), method: "POST" },
			)
			.then((r) => r.json());
	}

	public async deletePost(options: { homeId: string; postId: string }): Promise<TimelineResponse> {
		await this.initTimeline();
		const { homeId, postId } = { ...options };
		const headers = {
			...this.timelineHeaders,
			"x-lhm": "GET",
		};
		const params = new URLSearchParams({
			homeId,
			postId,
		});
		return await this.client
			.fetch(
				`https://${this.client.request.endpoint}/${
					homeId[0] == "s" ? "sn" : "mh"
				}/api/v57/post/delete.json?${params}`,
				{ headers, method: "POST" },
			)
			.then((r) => r.json());
	}

	public async getPost(options: { homeId: string; postId: string }): Promise<TimelineResponse> {
		await this.initTimeline();
		const { homeId, postId } = { ...options };
		const headers = {
			...this.timelineHeaders,
			"x-lhm": "GET",
		};
		const params = new URLSearchParams({
			homeId,
			postId,
		});
		return await this.client
			.fetch(
				`https://${this.client.request.endpoint}/${
					homeId[0] == "s" ? "sn" : "mh"
				}/api/v57/post/get.json?${params}`,
				{ headers },
			)
			.then((r) => r.json());
	}

	public async listComment(options: {
		homeId: string;
		contentId: string;
		scrollId?: string;
	}): Promise<TimelineResponse> {
		await this.initTimeline();
		const { homeId, contentId, scrollId } = { ...options };
		const headers = {
			...this.timelineHeaders,
			"x-lhm": "GET",
		};
		const params = new URLSearchParams({
			homeId,
			contentId,
			...(scrollId ? { scrollId } : {}),
		});

		return await this.client
			.fetch(
				`https://${this.client.request.endpoint}/${
					homeId[0] == "s" ? "sn" : "mh"
				}/api/v57/comment/getList.json?${params}`,
				{ headers },
			)
			.then((r) => r.json());
	}

	public async listPost(options: {
		homeId: string;
		postId?: string;
		updatedTime?: number;
		sourceType?: string;
	}): Promise<TimelineResponse> {
		await this.initTimeline();
		const { homeId, postId, updatedTime, sourceType } = {
			sourceType: "TALKROOM",
			...options,
		};
		const headers = {
			...this.timelineHeaders,
			"x-lhm": "GET",
		};
		const data: Record<string, string> = {
			homeId,
			sourceType,
			likeLimit: "0",
			commentLimit: "0",
		};
		if (postId) {
			data.postId = postId;
		}
		if (updatedTime) {
			data.updatedTime = updatedTime.toString();
		}
		const params = new URLSearchParams(data);
		return await this.client
			.fetch(
				`https://${this.client.request.endpoint}/${
					homeId[0] == "s" ? "sn" : "mh"
				}/api/v57/post/list.json?${params}`,
				{ headers },
			)
			.then((r) => r.json());
	}

	public async updatePost(options: {
		homeId: string;
		postId: string;
		text?: string;
		sharedPostId?: string;
		textSizeMode?: "AUTO" | "NORMAL";
		backgroundColor?: string;
		textAnimation?: "NONE" | "SLIDE" | "ZOOM" | "BUZZ" | "BOUNCE" | "BLINK";
		holdingTime?: number;
		stickerIds?: string[];
		stickerPackageIds?: string[];
		locationLatitudes?: number[];
		locationLongitudes?: number[];
		locationNames?: string[];
		mediaObjectIds?: string[];
		mediaObjectTypes?: string[];
	}): Promise<TimelineResponse> {
		await this.initTimeline();
		const {
			homeId,
			postId,
			text,
			sharedPostId,
			textSizeMode,
			backgroundColor,
			textAnimation,
			holdingTime,
			stickerIds,
			stickerPackageIds,
			locationLatitudes,
			locationLongitudes,
			locationNames,
			mediaObjectIds,
			mediaObjectTypes,
		} = {
			textSizeMode: "NORMAL",
			backgroundColor: "#FFFFFF",
			textAnimation: "NONE",
			stickerIds: [],
			stickerPackageIds: [],
			locationLatitudes: [],
			locationLongitudes: [],
			locationNames: [],
			mediaObjectIds: [],
			mediaObjectTypes: [],
			...options,
		};
		if (!homeId) {
			throw new Error("homeId is required");
		}
		if (!postId) {
			throw new Error("postId is required");
		}
		const postInfo: LooseType = {
			postId: postId,
			editableContents: ["ALL"],
			readPermission: {
				homeID: homeId,
			},
		};
		const stickers: {
			id: string;
			packageId: string;
			packageVersion: number;
			hasAnimation: boolean;
			hasSound: boolean;
			stickerResourceType: string;
		}[] = [];
		const locations: {
			latitude: number;
			longitude: number;
			name: string;
		}[] = [];
		const medias: { objectId: string; type: string; obsFace: string }[] = [];
		stickerIds.forEach((stickerId, stickerIndex) => {
			stickers.push({
				id: stickerId,
				packageId: stickerPackageIds[stickerIndex],
				packageVersion: 1,
				hasAnimation: true,
				hasSound: true,
				stickerResourceType: "ANIMATION",
			});
		});
		locationLatitudes.forEach((locationLatitude, locatioIndex) => {
			locations.push({
				latitude: locationLatitude,
				longitude: locationLongitudes[locatioIndex],
				name: locationNames[locatioIndex],
			});
		});
		mediaObjectIds.forEach((mediaObjectId, mediaIndex) => {
			medias.push({
				objectId: mediaObjectId,
				type: mediaObjectTypes[mediaIndex],
				obsFace: "[]",
			});
		});
		const contents: LooseType = {
			sticonMetas: [],
			contentsStyle: {
				textStyle:
					textSizeMode || textAnimation
						? {
								textSizeMode: textSizeMode,
								textAnimation: textAnimation,
							}
						: {},
				stickerStyle: backgroundColor
					? {
							backgroundColor: backgroundColor,
						}
					: {},
				mediaStyle: {},
			},
			stickers: stickers,
			textMeta: [],
			locations: locations,
			media: medias,
		};
		if (typeof holdingTime !== "undefined") {
			postInfo.holdingTime = holdingTime;
		}
		if (typeof text !== "undefined") {
			contents.text = text;
		}
		if (typeof sharedPostId !== "undefined") {
			contents.sharedPostId = sharedPostId;
		}
		const data = { postInfo: postInfo, contents: contents };
		const params = new URLSearchParams({
			homeId: homeId,
		});
		const headers = {
			...this.timelineHeaders,
			"x-lhm": "POST",
		};
		return await this.client
			.fetch(
				`https://${this.client.request.endpoint}/${
					homeId[0] == "s" ? "sn" : "mh"
				}/api/v57/post/update.json?${params}`,
				{ headers, body: JSON.stringify(data), method: "POST" },
			)
			.then((r) => r.json());
	}

	public async likePost(options: {
		contentId: string; // postId
		homeId: string;
		likeType?: "1003" | "1001" | "1002" | "1004" | "1006" | "1005"; // 1003: GOOD, 1001: LOVE, 1002: FUNNY, 1004: AMAZING, 1006: SAD, 1005: SURPRISED
		sourceType?: string;
	}): Promise<TimelineResponse> {
		await this.initTimeline();
		const { contentId, homeId, likeType, sourceType } = {
			likeType: "1003",
			sourceType: "TIMELINE",
			...options,
		};
		const params = new URLSearchParams({
			homeId,
		});
		const headers = {
			...this.timelineHeaders,
			"x-lhm": "POST",
		};
		return await this.client
			.fetch(
				`https://${this.client.request.endpoint}/ext/note/nt/api/v57/like/create.json?${params}`,
				{
					headers,
					method: "POST",
					body: JSON.stringify({
						sourceType,
						likeType,
						contentId,
					}),
				},
			)
			.then((r) => r.json());
	}

	public async createComment(options: {
		contentId: string; // postId
		commentText: string;
		homeId: string;
		sourceType?: string;
		contentsList?: LooseType[];
	}): Promise<TimelineResponse> {
		await this.initTimeline();
		const { contentId, commentText, homeId, sourceType, contentsList } = {
			sourceType: "TIMELINE",
			contentsList: [],
			...options,
		};
		const params = new URLSearchParams({
			sourceType,
			homeId,
		});
		const headers = {
			...this.timelineHeaders,
			"x-lhm": "POST",
		};
		const body = {
			commentText,
			contentId,
			contentsList,
		};
		return await this.client
			.fetch(
				`https://${this.client.request.endpoint}/ext/note/nt/api/v57/comment/create.json?${params}`,
				{
					headers,
					method: "POST",
					body: JSON.stringify(body),
				},
			)
			.then((r) => r.json());
	}

	// ---------------------------------------------------------------------
	// Notes (group: verified wire form; Square: unverified, see above)
	// ---------------------------------------------------------------------

	async #noteRequest(options: NoteRequestOptions): Promise<LooseType> {
		const {
			channelId,
			approveFallback,
			prefix,
			path,
			query,
			method = "GET",
			body,
			lhm,
			timelineHeaders = true,
			allowEmptyResult = false,
			retry = true,
		} = options;
		const channelToken = await this.#channelToken(channelId, approveFallback);
		const headers: Record<string, string> = timelineHeaders
			? this.#timelineHeaderSet(channelToken)
			: {
					accept: "application/json",
					"x-line-application": this.client.request.systemType,
					"user-agent": this.client.request.userAgent,
					"x-lal": "ja-JP",
					"x-line-bdbtemplateversion": "v1",
					"x-line-channeltoken": channelToken,
				};
		if (!timelineHeaders && this.client.profile?.mid) {
			headers["x-line-mid"] = this.client.profile.mid;
		}
		if (lhm) headers["x-lhm"] = lhm;
		if (body !== undefined) {
			headers["content-type"] = "application/json; charset=UTF-8";
		}
		const params = new URLSearchParams();
		for (const [key, value] of Object.entries(query ?? {})) {
			if (value !== undefined) params.set(key, String(value));
		}
		const qs = params.toString();
		const url = `https://${this.client.request.endpoint}${prefix}${path}${qs ? `?${qs}` : ""}`;
		const response = await this.client.fetch(url, {
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await response.text();
		let envelope: TimelineResponse | null = null;
		if (text) {
			try {
				envelope = JSON.parse(text) as TimelineResponse;
			} catch {
				envelope = null;
			}
		}
		const code = envelope?.code;
		const okCode = code === undefined || code === 0 || code === 200;
		const emptyResult = !envelope || envelope.result == null;
		if (!response.ok || !okCode || (emptyResult && !allowEmptyResult)) {
			const authFailure =
				response.status === 401 || response.status === 403 || code === 401 || code === 403;
			if (authFailure && retry) {
				// Channel token may have expired: drop it, re-issue
				// (approve fallback included) and retry exactly once.
				this.#channelTokens.delete(channelId);
				return await this.#noteRequest({ ...options, retry: false });
			}
			const detail = envelope?.message || text.slice(0, 200) || response.statusText;
			throw new InternalError(
				"NoteError",
				`Note API error (HTTP ${response.status}${
					code !== undefined ? `, code ${code}` : ""
				}): ${detail}`,
				{ status: response.status, code },
			);
		}
		return envelope?.result ?? null;
	}

	#groupNoteRequest(
		path: string,
		options: Omit<
			NoteRequestOptions,
			"channelId" | "approveFallback" | "prefix" | "path" | "timelineHeaders"
		> = {},
	): Promise<LooseType> {
		return this.#noteRequest({
			channelId: HOME_CHANNEL_ID,
			approveFallback: true,
			prefix: "/ext/note/nt",
			path,
			timelineHeaders: true,
			...options,
		});
	}

	#squareNoteRequest(
		path: string,
		options: Omit<
			NoteRequestOptions,
			"channelId" | "approveFallback" | "prefix" | "path" | "timelineHeaders"
		> = {},
	): Promise<LooseType> {
		return this.#noteRequest({
			channelId: SQUARE_NOTE_CHANNEL_ID,
			approveFallback: false,
			prefix: "/sn",
			path,
			timelineHeaders: false,
			...options,
		});
	}

	#notePostsFrom(result: LooseType, homeId: string): NotePost[] {
		const list = Array.isArray(result)
			? result
			: (result?.posts ?? result?.items ?? result?.postList ?? result?.feeds ?? []);
		if (!Array.isArray(list)) return [];
		return list
			.map((raw) => parseNotePost(raw, { homeId }))
			.sort((a, b) => b.updatedTime - a.updatedTime || b.createdTime - a.createdTime);
	}

	#notePostFrom(result: LooseType, fallback: Partial<NotePost>): NotePost | null {
		const raw = result?.post ?? result?.feed?.post ?? result?.item ?? result;
		if (!raw || typeof raw !== "object") return null;
		const post = parseNotePost(raw, fallback);
		return post.postId ? post : null;
	}

	#noteCommentsFrom(result: LooseType, postId: string): NoteComment[] {
		const list = Array.isArray(result)
			? result
			: (result?.comments ?? result?.commentList ?? result?.items ?? []);
		if (!Array.isArray(list)) return [];
		return list
			.map((raw) => parseNoteComment(raw, { postId }))
			.sort((a, b) => a.createdTime - b.createdTime);
	}

	/** Group notes in a group chat (homeId = group mid). */
	public async listGroupNotes(options: {
		homeId: string;
		postLimit?: number;
	}): Promise<NotePost[]> {
		const result = await this.#groupNoteRequest("/api/v57/post/list.json", {
			query: {
				homeId: options.homeId,
				sourceType: "GROUPHOME",
				likeLimit: 0,
				commentLimit: 0,
				showVideoPostsOnly: false,
				postLimit: options.postLimit ?? 20,
			},
			lhm: "GET",
		});
		// An empty group returns homeInfo only (live-verified).
		return this.#notePostsFrom(result, options.homeId);
	}

	public async getGroupNote(options: { homeId: string; postId: string }): Promise<NotePost> {
		const result = await this.#groupNoteRequest("/api/v57/post/get.json", {
			query: { homeId: options.homeId, postId: options.postId },
			lhm: "GET",
		});
		const post = this.#notePostFrom(result, {
			homeId: options.homeId,
			postId: options.postId,
		});
		if (!post) {
			throw new InternalError("NoteError", `Note not found: ${options.postId}`);
		}
		return post;
	}

	public async createGroupNote(options: { homeId: string; text: string }): Promise<NotePost> {
		const text = options.text.trim();
		if (!text) throw new InternalError("NoteError", "Note text is required");
		const result = await this.#groupNoteRequest("/api/v57/post/create.json", {
			method: "POST",
			lhm: "POST",
			query: {
				homeId: options.homeId,
				sourceType: "GROUPHOME",
				ruid: randomUuid(),
			},
			body: {
				postInfo: {
					readPermission: {
						homeID: options.homeId,
						type: "ALL",
						gids: [],
					},
				},
				contents: {
					text,
					textMeta: [],
					sticonMetas: [],
					contentsStyle: {
						textStyle: { textSizeMode: "NORMAL", textAnimation: "NONE" },
						stickerStyle: { backgroundColor: "#FFFFFF" },
						mediaStyle: {},
					},
					stickers: [],
					locations: [],
					media: [],
				},
				sourceType: "GROUPHOME",
				relatedContents: {},
			},
		});
		const now = Date.now();
		return (
			this.#notePostFrom(result, {
				homeId: options.homeId,
				text,
				authorMid: this.client.profile?.mid ?? "",
				createdTime: now,
				updatedTime: now,
			}) ??
			parseNotePost(result, {
				homeId: options.homeId,
				text,
				authorMid: this.client.profile?.mid ?? "",
				createdTime: now,
				updatedTime: now,
			})
		);
	}

	public async updateGroupNote(options: {
		homeId: string;
		postId: string;
		text: string;
	}): Promise<NotePost> {
		const text = options.text.trim();
		if (!text) throw new InternalError("NoteError", "Note text is required");
		const result = await this.#groupNoteRequest("/api/v57/post/update.json", {
			method: "POST",
			lhm: "POST",
			query: { homeId: options.homeId },
			body: {
				postInfo: {
					postId: options.postId,
					editableContents: ["ALL"],
					readPermission: { homeID: options.homeId },
				},
				contents: {
					text,
					sticonMetas: [],
					contentsStyle: {
						textStyle: { textSizeMode: "NORMAL", textAnimation: "NONE" },
						stickerStyle: { backgroundColor: "#FFFFFF" },
						mediaStyle: {},
					},
					stickers: [],
					textMeta: [],
					locations: [],
					media: [],
				},
			},
			allowEmptyResult: true,
		});
		return (
			this.#notePostFrom(result, {
				homeId: options.homeId,
				postId: options.postId,
				text,
				updatedTime: Date.now(),
			}) ?? (await this.getGroupNote(options))
		);
	}

	public async deleteGroupNote(options: { homeId: string; postId: string }): Promise<void> {
		await this.#groupNoteRequest("/api/v57/post/delete.json", {
			method: "POST",
			// The gateway expects x-lhm: GET on this POST (no body).
			lhm: "GET",
			query: { homeId: options.homeId, postId: options.postId },
			allowEmptyResult: true,
		});
	}

	public async listGroupNoteComments(options: {
		homeId: string;
		postId: string;
	}): Promise<NoteComment[]> {
		const result = await this.#groupNoteRequest("/api/v57/comment/getList.json", {
			query: {
				contentId: options.postId,
				homeId: options.homeId,
				sourceType: "GROUPHOME_END",
			},
			lhm: "GET",
		});
		return this.#noteCommentsFrom(result, options.postId);
	}

	public async createGroupNoteComment(options: {
		homeId: string;
		postId: string;
		text: string;
	}): Promise<NoteComment> {
		const text = options.text.trim();
		if (!text) throw new InternalError("NoteError", "Comment text is required");
		const result = await this.#groupNoteRequest("/api/v57/comment/create.json", {
			method: "POST",
			lhm: "POST",
			query: { sourceType: "GROUPHOME_END", homeId: options.homeId },
			body: { commentText: text, contentId: options.postId, contentsList: [] },
			allowEmptyResult: true,
		});
		const raw = result?.comment ?? result?.comments?.at(-1) ?? result;
		return parseNoteComment(raw, {
			postId: options.postId,
			text,
			authorMid: this.client.profile?.mid ?? "",
			createdTime: Date.now(),
		});
	}

	public async likeGroupNote(options: {
		homeId: string;
		postId: string;
		likeType?: NoteLikeType;
	}): Promise<NotePost> {
		const result = await this.#groupNoteRequest("/api/v57/like/create.json", {
			method: "POST",
			lhm: "POST",
			query: { homeId: options.homeId },
			body: {
				sourceType: "GROUPHOME_END",
				likeType: options.likeType ?? "1003",
				contentId: options.postId,
			},
			allowEmptyResult: true,
		});
		return (
			this.#notePostFrom(result, {
				homeId: options.homeId,
				postId: options.postId,
			}) ?? (await this.getGroupNote(options))
		);
	}

	public async unlikeGroupNote(options: { homeId: string; postId: string }): Promise<NotePost> {
		const result = await this.#groupNoteRequest("/api/v57/like/cancel.json", {
			method: "POST",
			lhm: "POST",
			query: {
				homeId: options.homeId,
				sourceType: "GROUPHOME_END",
				contentId: options.postId,
			},
			allowEmptyResult: true,
		});
		return (
			this.#notePostFrom(result, {
				homeId: options.homeId,
				postId: options.postId,
			}) ?? (await this.getGroupNote(options))
		);
	}

	// Square notes: UNVERIFIED wire form (see SQUARE_NOTE_CHANNEL_ID).
	// Retained from the previous implementation; only channelAccessToken
	// extraction is shared with the group path.

	public async listSquareNotes(options: { squareChatMid: string }): Promise<NotePost[]> {
		const result = await this.#squareNoteRequest("/api/v57/post/list.json", {
			query: { chatMid: options.squareChatMid },
		});
		return this.#notePostsFrom(result, options.squareChatMid);
	}

	public async getSquareNote(options: {
		squareChatMid: string;
		postId: string;
	}): Promise<NotePost> {
		const result = await this.#squareNoteRequest("/api/v57/post/get.json", {
			query: { postId: options.postId },
		});
		const post = this.#notePostFrom(result, {
			homeId: options.squareChatMid,
			postId: options.postId,
		});
		if (!post) {
			throw new InternalError("NoteError", `Note not found: ${options.postId}`);
		}
		return post;
	}

	public async createSquareNote(options: {
		squareChatMid: string;
		title: string;
		body: string;
	}): Promise<NotePost> {
		const result = await this.#squareNoteRequest("/api/v57/post/create.json", {
			method: "POST",
			body: {
				chatMid: options.squareChatMid,
				title: options.title,
				body: options.body,
			},
		});
		const now = Date.now();
		const fallback: Partial<NotePost> = {
			homeId: options.squareChatMid,
			title: options.title,
			body: options.body,
			authorMid: this.client.profile?.mid ?? "",
			createdTime: now,
			updatedTime: now,
		};
		return this.#notePostFrom(result, fallback) ?? parseNotePost(result, fallback);
	}

	public async updateSquareNote(options: {
		squareChatMid: string;
		postId: string;
		title: string;
		body: string;
	}): Promise<NotePost> {
		const result = await this.#squareNoteRequest("/api/v57/post/update.json", {
			method: "POST",
			body: { postId: options.postId, title: options.title, body: options.body },
			allowEmptyResult: true,
		});
		return (
			this.#notePostFrom(result, {
				homeId: options.squareChatMid,
				postId: options.postId,
				title: options.title,
				body: options.body,
				updatedTime: Date.now(),
			}) ?? (await this.getSquareNote(options))
		);
	}

	public async deleteSquareNote(options: { squareChatMid: string; postId: string }): Promise<void> {
		await this.#squareNoteRequest("/api/v57/post/delete.json", {
			method: "POST",
			body: { postId: options.postId },
			allowEmptyResult: true,
		});
	}

	public async listSquareNoteComments(options: {
		squareChatMid: string;
		postId: string;
	}): Promise<NoteComment[]> {
		const result = await this.#squareNoteRequest("/api/v57/comment/getList.json", {
			query: { postId: options.postId },
		});
		return this.#noteCommentsFrom(result, options.postId);
	}

	public async createSquareNoteComment(options: {
		squareChatMid: string;
		postId: string;
		text: string;
	}): Promise<NoteComment> {
		const text = options.text.trim();
		if (!text) throw new InternalError("NoteError", "Comment text is required");
		const result = await this.#squareNoteRequest("/api/v57/comment/create.json", {
			method: "POST",
			body: { postId: options.postId, text },
			allowEmptyResult: true,
		});
		const raw = result?.comment ?? result?.comments?.at(-1) ?? result;
		return parseNoteComment(raw, {
			postId: options.postId,
			text,
			authorMid: this.client.profile?.mid ?? "",
			createdTime: Date.now(),
		});
	}

	public async likeSquareNote(options: {
		squareChatMid: string;
		postId: string;
	}): Promise<NotePost> {
		const result = await this.#squareNoteRequest("/api/v57/like/create.json", {
			method: "POST",
			body: { postId: options.postId },
			allowEmptyResult: true,
		});
		return (
			this.#notePostFrom(result, {
				homeId: options.squareChatMid,
				postId: options.postId,
			}) ?? (await this.getSquareNote(options))
		);
	}

	public async unlikeSquareNote(options: {
		squareChatMid: string;
		postId: string;
	}): Promise<NotePost> {
		const result = await this.#squareNoteRequest("/api/v57/like/cancel.json", {
			method: "POST",
			body: { postId: options.postId },
			allowEmptyResult: true,
		});
		return (
			this.#notePostFrom(result, {
				homeId: options.squareChatMid,
				postId: options.postId,
			}) ?? (await this.getSquareNote(options))
		);
	}

	public async sharePost(options: {
		postId: string;
		chatMid: string;
		homeId: string;
	}): Promise<TimelineResponse> {
		const { chatMid, postId, homeId } = {
			...options,
		};
		await this.initTimeline();
		const headers = {
			...this.timelineHeaders,
			"x-lhm": "POST",
		};
		return await this.client
			.fetch(
				`https://${this.client.request.endpoint}/${
					homeId[0] == "s" ? "sn" : "mh"
				}/api/v57/post/sendPostToTalk.json`,
				{
					method: "POST",
					headers,
					body: JSON.stringify({
						postId: postId,
						receiveMids: [chatMid],
					}),
				},
			)
			.then((r) => r.json());
	}

	/**
	 * Uploads an image or video into the myhome OBS space so it can be attached
	 * to a Note post via {@link createPost}'s `mediaObjectIds` / `mediaObjectTypes`
	 * (e.g. `mediaObjectTypes: ["PHOTO"]` for an image, `["VIDEO"]` for a video).
	 *
	 * Note media does NOT go through `obs.uploadObjectForService` — that hits
	 * `/r/{obsPath}`, which the myhome edge rejects with 403. Notes use the legacy
	 * `.nhn` upload endpoint, authenticated with the timeline channel token (see
	 * {@link initTimeline}); the object id is chosen client-side and echoed back as
	 * `x-obs-oid`.
	 */
	public async uploadNoteMedia(
		type: "image" | "video",
		data: Blob,
	): Promise<{ objId: string; objHash: string }> {
		await this.initTimeline();
		const objId = bytesToHex(await md5(utf8Encode(`${this.client.profile!.mid}-${Date.now()}`)));
		const res = await this.#uploadObjNhn("myhome/h", objId, type, data);
		return { objId, objHash: res.headers.get("x-obs-hash") ?? "" };
	}

	/**
	 * Uploads an image into the myhome comment OBS space (`myhome/cmt`) for use in
	 * a Note comment's `contentsList` media entry (`{ categoryId: "media", extData:
	 * { objectId, type: "PHOTO", obsNamespace: "cmt", serviceName: "myhome", … } }`).
	 *
	 * Unlike {@link uploadNoteMedia}, the server assigns the object id here, so the
	 * returned `objId` comes from the response `x-obs-oid` — reusing a client-chosen
	 * id would leave the comment referencing a non-existent object (renders broken).
	 * Note comments accept images only (video comments are not supported by LINE).
	 */
	public async uploadNoteCommentImage(data: Blob): Promise<{ objId: string; objHash: string }> {
		await this.initTimeline();
		const seed = bytesToHex(await md5(utf8Encode(`${this.client.profile!.mid}-${Date.now()}`)));
		const res = await this.#uploadObjNhn("myhome/cmt", seed, "image", data);
		return {
			objId: res.headers.get("x-obs-oid") ?? seed,
			objHash: res.headers.get("x-obs-hash") ?? "",
		};
	}

	async #uploadObjNhn(
		obsPath: string,
		oid: string,
		type: "image" | "video",
		data: Blob,
	): Promise<Response> {
		const contentType = type === "video" ? "video/mp4" : "image/jpeg";
		const params = {
			name: `${oid}.${type === "video" ? "mp4" : "jpg"}`,
			oid,
			type,
			ver: "2.0",
		};
		const body = new Blob([data], { type: contentType });
		// Channel-token OBS upload: only x-line-channeltoken is sent, no
		// x-line-access (neither the normal nor the encrypted token).
		const headers: Record<string, string | undefined> = {
			...this.timelineHeaders,
			"content-type": contentType,
			"content-length": String(body.size),
			"x-obs-params": bytesToBase64(utf8Encode(JSON.stringify(params))),
		};
		delete headers["x-line-access"];
		const res: Response = await this.client.fetch(
			`https://obs.line-apps.com/${obsPath}/upload.nhn`,
			{
				method: "POST",
				headers: headers as Record<string, string>,
				body,
			},
		);
		if (res.status !== 201) {
			throw new Error(`Note media upload failed (${obsPath}): HTTP ${res.status}`);
		}
		return res;
	}
}
