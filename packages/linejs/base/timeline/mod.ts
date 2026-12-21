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
 * Square (OpenChat) notes channel. Per APK analysis (2026-12-21) the
 * Square note API is the same Note API client as group notes, routed
 * by homeId: a Square mid ("s...") goes to /sn on this channel with
 * its channelAccessToken, sourceType=SQUARE_POST_LIST for the list,
 * and postInfo/contents bodies. The previous /sn + chatMid +
 * { chatMid, title, body } form does not exist in the APK and drew
 * envelope code 405. The APK form below is NOT live-verified yet;
 * sourceType values beyond the list (create/update assumed
 * SQUARE_POST_LIST, comment/like assumed POST_END, mirroring the
 * group GROUPHOME / GROUPHOME_END split), actorId necessity,
 * readPermission shape, and the delete/like-cancel gateway method
 * (POST + x-lhm, following the group form, vs the APK's GET) remain
 * assumptions marked at each call site.
 */
export const SQUARE_NOTE_CHANNEL_ID = "1657618623";

/**
 * TIMELINE channel. The APK (26.19.2 smali) issues this channel's
 * token for the /hm (MYHOME_RENEWAL) home-cover endpoints below,
 * while vyline live-verified the user cover endpoint with the HOME
 * channel (1341209850) and the official Chrome extension also issues
 * HOME for its cover call. The sources disagree and neither form
 * has been re-measured from linejs, so getHomeCover/getGroupCover
 * try HOME first (the live-verified one) and retry exactly once
 * with TIMELINE only on an auth failure (HTTP or envelope
 * 401/403, or HOME token issuance failing). This is a deliberate,
 * documented two-channel probe, not a silent fallback: any other
 * error surfaces immediately, and once one channel is measured
 * live the other attempt should be removed.
 */
export const TIMELINE_CHANNEL_ID = "1341209950";

/**
 * Profile/group cover (背景画像) as returned by
 * GET /hm/api/v1/home/cover.json (user) and
 * GET /hm/api/v1/home/groupprofile.json (group), both on
 * gw.line.naver.jp. `url` is the display URL built from
 * coverObsInfo as https://obs.line-apps.com/r/<serviceName>/
 * <obsNamespace>/<objectId> (serviceName/obsNamespace default to
 * myhome/c, the vyline live-verified values, when the response
 * omits them). A cover that was never set (isDefaultCover=true,
 * or no coverObsInfo/objectId) is reported as null by the
 * getters, never as a HomeCover.
 */
export interface HomeCover {
	/** Display URL of the cover image. */
	url: string;
	/** coverObsInfo.objectId. */
	objectId: string;
	/** coverObsInfo.serviceName (default "myhome"). */
	serviceName: string;
	/** coverObsInfo.obsNamespace (default "c"). */
	obsNamespace: string;
	/** coverObsInfo.type: "PHOTO" | "VIDEO" | "ANIGIF" | "SNAP". */
	type?: string;
	width?: number;
	height?: number;
	/** coverObsInfo.hash, when present. */
	hash?: string;
	/** Display URL of videoCoverObsInfo, when the cover has one. */
	videoUrl?: string;
	/** homeId from the response, or the requested one. */
	homeId: string;
	/** profileId from the response (multi-profile), when present. */
	profileId?: string;
	/** Raw ProfileCover object as returned, for unmodelled fields. */
	raw: LooseType;
}

export type NoteLikeType = "1001" | "1002" | "1003" | "1004" | "1005" | "1006";

export interface NotePost {
	postId: string;
	/** Home the note belongs to: group mid ("c...") or Square mid ("s..."). */
	homeId: string;
	/** Whole note text (contents.text); notes have no title field. */
	text: string;
	authorMid: string;
	authorName?: string;
	/** Author profile image URL (userInfo.pictureUrl), when present. */
	authorPictureUrl?: string;
	/** Epoch milliseconds. */
	createdTime: number;
	/** Epoch milliseconds. */
	updatedTime: number;
	likeCount: number;
	likedByMe: boolean;
	commentCount: number;
	/** Comments embedded in the post object (post.comments); [] when absent. */
	comments: NoteComment[];
	/** True when contents.media is non-empty. Media itself is not modelled. */
	hasMedia: boolean;
	/**
	 * URL preview from post.additionalContents, when the note carries
	 * one: { title, main, sub, url: { type: "WEB", targetUrl,
	 * marketUrl } } (title = page title, main = description,
	 * sub = host name; there is no thumbnail field). Absent when
	 * additionalContents or its url.targetUrl is missing/empty.
	 */
	linkPreview?: { url: string; title?: string; description?: string; siteName?: string };
	/** Raw post object as returned, for fields not modelled above. */
	raw: LooseType;
}

/**
 * Options for listGroupNotes / listSquareNotes.
 *
 * Paging (APK analysis 2026-12-21, not live-verified): the list
 * query accepts an optional cursor — postId plus updatedTime and/or
 * createdTime (epoch milliseconds, as on NotePost) — alongside
 * postLimit. To fetch the next page, pass the last (oldest) note of
 * the current page as the cursor: its postId and updatedTime, or
 * createdTime. Whether the server includes the cursor note itself
 * in the next page or starts strictly after it is unverified, so
 * callers should dedupe by postId when appending pages. Omitting
 * the cursor fetches the first (newest) page, as before.
 */
export interface NoteListOptions {
	homeId: string;
	postLimit?: number;
	/** Paging cursor: postId of the last note of the previous page. */
	postId?: string;
	/** Paging cursor: that note's updatedTime (epoch milliseconds). */
	updatedTime?: number;
	/** Paging cursor alternative: that note's createdTime (epoch ms). */
	createdTime?: number;
}

export interface NoteComment {
	commentId: string;
	postId: string;
	text: string;
	authorMid: string;
	authorName?: string;
	/** Author profile image URL (userInfo.pictureUrl), when present. */
	authorPictureUrl?: string;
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

function noteAuthorOf(raw: RawRecord): { mid: string; name?: string; pictureUrl?: string } {
	// Real wire form carries the author under
	// userInfo { mid, nickname, pictureUrl, ... }
	// on both posts and comments; older spellings stay as fallbacks.
	const author = asRecord(raw.userInfo ?? raw.author ?? raw.writer ?? raw.user);
	const mid =
		pickString(author, [
			"mid",
			"writerMid",
			"authorMid",
			"userMid",
			"id",
			"creatorMid",
			"ownerMid",
		]) ??
		pickString(raw, [
			"authorMid",
			"authorId",
			"writerMid",
			"userMid",
			"mid",
			"creatorMid",
			"ownerMid",
		]) ??
		"";
	const name =
		pickString(author, ["nickname", "displayName", "name", "authorName"]) ??
		pickString(raw, ["authorName", "writerName", "nickname", "displayName", "name"]);
	const pictureUrl =
		pickString(author, [
			"pictureUrl",
			"profileImageUrl",
			"picturePath",
			"thumbnailUrl",
			"iconUrl",
		]) ?? pickString(raw, ["authorPictureUrl", "pictureUrl", "profileImageUrl"]);
	return { mid, name, pictureUrl };
}

function unwrapNotePost(rawInput: unknown): RawRecord {
	const raw = asRecord(rawInput);
	const post = asRecord(raw.post);
	if (Object.keys(post).length) return post;
	const feedPost = asRecord(asRecord(raw.feed).post);
	if (Object.keys(feedPost).length) return feedPost;
	// Full envelope { code, message, result: { feed: { post } } }.
	const result = asRecord(raw.result);
	if (Object.keys(result).length) return unwrapNotePost(result);
	return raw;
}

/**
 * URL preview from post.additionalContents:
 * { title: string, main: string, sub: string,
 *   url: { type: "WEB", targetUrl: string, marketUrl: string } }
 * where title is the page title, main the description and sub the
 * host name; there is no thumbnail field. Returns undefined when
 * additionalContents or url.targetUrl is missing/empty, so callers
 * omit linkPreview entirely instead of attaching an empty preview.
 */
function parseNoteLinkPreview(
	raw: RawRecord,
	fallback?: NotePost["linkPreview"],
): NotePost["linkPreview"] {
	const additional = asRecord(raw.additionalContents);
	const url = pickString(asRecord(additional.url), ["targetUrl"]);
	if (!url) return fallback?.url ? fallback : undefined;
	const title = pickString(additional, ["title"]);
	const description = pickString(additional, ["main"]);
	const siteName = pickString(additional, ["sub"]);
	return {
		url,
		...(title ? { title } : {}),
		...(description ? { description } : {}),
		...(siteName ? { siteName } : {}),
	};
}

/**
 * Tolerant raw-post -> NotePost mapping, incl. the group-note
 * { post: { userInfo, postInfo, contents, comments } } nesting
 * (also under feed / the result envelope). The author lives under
 * userInfo { mid, nickname }; comments are embedded in post.comments,
 * media in contents.media (only its presence is modelled) and a URL
 * preview in post.additionalContents (see parseNoteLinkPreview).
 * Several older spellings are still accepted as fallbacks.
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
	// Legacy title/body spellings are folded into text; NotePost has
	// no separate title/body fields.
	const title = pickString(merged, ["title", "postTitle"]);
	const body = pickString(merged, ["body"]) ?? pickString(contents, ["body"]);
	const text =
		pickString(contents, ["text"]) ??
		pickString(merged, ["text"]) ??
		(title && body ? `${title}\n\n${body}` : (title ?? body ?? fallback?.text ?? ""));
	const postId =
		pickString(merged, ["postId", "id", "post_id", "contentId"]) ?? fallback?.postId ?? "";
	const embeddedComments = Array.isArray(raw.comments) ? raw.comments : [];
	const comments = embeddedComments.length
		? embeddedComments
				.map((comment) => parseNoteComment(comment, { postId }))
				.sort((a, b) => a.createdTime - b.createdTime)
		: (fallback?.comments ?? []);
	const hasMedia = Array.isArray(contents.media)
		? contents.media.length > 0
		: (fallback?.hasMedia ?? false);
	const linkPreview = parseNoteLinkPreview(raw, fallback?.linkPreview);
	return {
		postId,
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
		authorMid: author.mid || fallback?.authorMid || "",
		...((author.name ?? fallback?.authorName)
			? { authorName: author.name ?? fallback?.authorName }
			: {}),
		...((author.pictureUrl ?? fallback?.authorPictureUrl)
			? { authorPictureUrl: author.pictureUrl ?? fallback?.authorPictureUrl }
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
			comments.length,
		comments,
		hasMedia,
		...(linkPreview ? { linkPreview } : {}),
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
		...((author.pictureUrl ?? fallback?.authorPictureUrl)
			? { authorPictureUrl: author.pictureUrl ?? fallback?.authorPictureUrl }
			: {}),
		createdTime:
			pickTime(raw, ["createdAt", "createdTime", "createTime", "timestamp"]) ??
			fallback?.createdTime ??
			0,
		raw: rawInput as LooseType,
	};
}

function coverObsUrl(obs: RawRecord): string | undefined {
	const objectId = pickString(obs, ["objectId"]);
	if (!objectId) return undefined;
	const serviceName = pickString(obs, ["serviceName"]) ?? "myhome";
	const obsNamespace = pickString(obs, ["obsNamespace"]) ?? "c";
	return (
		"https://obs.line-apps.com/r/" +
		[serviceName, obsNamespace, objectId].map(encodeURIComponent).join("/")
	);
}

/**
 * Tolerant ProfileCover -> HomeCover mapping. Accepts the bare
 * ProfileCover object and the envelopes seen around it
 * ({ code, message, result } from the /hm gateway, { message,
 * data } from the Chrome extension's timeline cover call).
 * Returns null when the cover was never set: isDefaultCover=true
 * (vyline treats the default cover as unset and does not display
 * it), or coverObsInfo/objectId is missing.
 */
export function parseHomeCover(rawInput: unknown, fallbackHomeId = ""): HomeCover | null {
	let raw = asRecord(rawInput);
	// Unwrap one envelope level at a time; the ProfileCover fields
	// themselves decide when to stop.
	for (let depth = 0; depth < 3; depth++) {
		if ("coverObsInfo" in raw || "isDefaultCover" in raw) break;
		const inner = asRecord(raw.result ?? raw.data);
		if (!Object.keys(inner).length) break;
		raw = inner;
	}
	if (pickBool(raw, ["isDefaultCover"]) === true) return null;
	const obs = asRecord(raw.coverObsInfo);
	const url = coverObsUrl(obs);
	const objectId = pickString(obs, ["objectId"]);
	if (!url || !objectId) return null;
	const videoUrl = coverObsUrl(asRecord(raw.videoCoverObsInfo));
	const type = pickString(obs, ["type"]);
	const width = pickNumber(obs, ["width"]);
	const height = pickNumber(obs, ["height"]);
	const hash = pickString(obs, ["hash"]);
	const profileId = pickString(raw, ["profileId"]);
	return {
		url,
		objectId,
		serviceName: pickString(obs, ["serviceName"]) ?? "myhome",
		obsNamespace: pickString(obs, ["obsNamespace"]) ?? "c",
		...(type ? { type } : {}),
		...(width !== undefined ? { width } : {}),
		...(height !== undefined ? { height } : {}),
		...(hash ? { hash } : {}),
		...(videoUrl ? { videoUrl } : {}),
		homeId: pickString(raw, ["homeId"]) ?? fallbackHomeId,
		...(profileId ? { profileId } : {}),
		raw: raw as LooseType,
	};
}

function channelAccessTokenOf(response: unknown): string {
	if (typeof response === "string") return response;
	const raw = asRecord(response);
	// channelAccessToken is the token the note/timeline gateways accept;
	// the legacy token field is only a compatibility fallback.
	return pickString(raw, ["channelAccessToken", "token"]) ?? "";
}

interface CoverRequestResult {
	status: number;
	code?: number;
	message?: string;
	body: unknown;
}

interface NoteRequestOptions {
	channelId: string;
	approveFallback: boolean;
	prefix: string;
	path: string;
	query?: Record<string, string | number | boolean | undefined>;
	method?: "GET" | "POST";
	body?: unknown;
	/** x-lhm value; note delete sends GET on a POST. */
	lhm?: string;
	/** Extra headers (e.g. x-line-app-request-time on Square create). */
	extraHeaders?: Record<string, string>;
	allowEmptyResult?: boolean;
	retry?: boolean;
}

/**
 * One note home kind. Group and Square notes share every operation;
 * only the channel, gateway prefix, and sourceType values differ,
 * plus the APK-form query details Square follows where the group form
 * verified so far differs (`apkForm`, see each call site).
 */
interface NoteHomeConfig {
	channelId: string;
	prefix: string;
	/** sourceType for list/create (and Square update). */
	homeSourceType: string;
	/** sourceType for comment/like (the "post detail" context). */
	endSourceType: string;
	apkForm: boolean;
}

const GROUP_NOTE_HOME: NoteHomeConfig = {
	channelId: HOME_CHANNEL_ID,
	prefix: "/ext/note/nt",
	homeSourceType: "GROUPHOME",
	endSourceType: "GROUPHOME_END",
	apkForm: false,
};

const SQUARE_NOTE_HOME: NoteHomeConfig = {
	channelId: SQUARE_NOTE_CHANNEL_ID,
	prefix: "/sn",
	homeSourceType: "SQUARE_POST_LIST",
	// Assumed: the APK enum's POST_END is the detail-screen context,
	// mirroring GROUPHOME_END. Not confirmed for Square.
	endSourceType: "POST_END",
	apkForm: true,
};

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
	// Notes (group: list live-verified; Square: APK form, unverified)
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
			extraHeaders,
			allowEmptyResult = false,
			retry = true,
		} = options;
		const channelToken = await this.#channelToken(channelId, approveFallback);
		// Group and Square notes send the same header set (the APK
		// builds one header set for both note destinations).
		const headers: Record<string, string> = {
			...this.#timelineHeaderSet(channelToken),
			...extraHeaders,
		};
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

	#noteHomeRequest(
		home: NoteHomeConfig,
		path: string,
		options: Omit<NoteRequestOptions, "channelId" | "approveFallback" | "prefix" | "path"> = {},
	): Promise<LooseType> {
		return this.#noteRequest({
			channelId: home.channelId,
			// Both channels may need approval before issuance on some
			// accounts (vyline approves on issue failure for both).
			approveFallback: true,
			prefix: home.prefix,
			path,
			...options,
		});
	}

	#notePostsFrom(result: LooseType, homeId: string): NotePost[] {
		// APK list parser reads result.feeds[] ({ post: {...} } elements);
		// posts/items/postList stay as tolerant fallbacks (the group
		// live-verified list uses posts).
		const list = Array.isArray(result)
			? result
			: (result?.feeds ?? result?.posts ?? result?.items ?? result?.postList ?? []);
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

	async #listNotes(home: NoteHomeConfig, options: NoteListOptions): Promise<NotePost[]> {
		const result = await this.#noteHomeRequest(home, "/api/v57/post/list.json", {
			query: {
				homeId: options.homeId,
				sourceType: home.homeSourceType,
				likeLimit: 0,
				commentLimit: 0,
				showVideoPostsOnly: false,
				postLimit: options.postLimit ?? 20,
				// Paging cursor (see NoteListOptions); empty/0 values
				// are omitted so a cursor-less call stays the plain
				// first-page query.
				postId: options.postId || undefined,
				updatedTime: options.updatedTime || undefined,
				createdTime: options.createdTime || undefined,
			},
			lhm: "GET",
		});
		// An empty group returns homeInfo only (live-verified); an empty
		// Square list shape is unverified and parsed tolerantly.
		return this.#notePostsFrom(result, options.homeId);
	}

	async #getNote(
		home: NoteHomeConfig,
		options: { homeId: string; postId: string },
	): Promise<NotePost> {
		const result = await this.#noteHomeRequest(home, "/api/v57/post/get.json", {
			query: {
				homeId: options.homeId,
				postId: options.postId,
				// APK detail asks for all likes/comments embedded; the
				// group form verified so far sends neither limit.
				...(home.apkForm ? { likeLimit: -1, commentLimit: -1 } : {}),
			},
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

	async #createNote(
		home: NoteHomeConfig,
		options: { homeId: string; text: string },
	): Promise<NotePost> {
		const text = options.text.trim();
		if (!text) throw new InternalError("NoteError", "Note text is required");
		const result = await this.#noteHomeRequest(home, "/api/v57/post/create.json", {
			method: "POST",
			lhm: "POST",
			// APK create/edit carry X-Line-App-Request-Time; the group
			// form verified so far does not, so only Square sends it.
			...(home.apkForm ? { extraHeaders: { "x-line-app-request-time": String(Date.now()) } } : {}),
			query: {
				homeId: options.homeId,
				sourceType: home.homeSourceType,
				ruid: randomUuid(),
			},
			body: {
				postInfo: {
					// Square readPermission shape is unverified; the group
					// form ({ homeID, type: "ALL", gids: [] }) is reused.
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
				sourceType: home.homeSourceType,
				relatedContents: {},
			},
		});
		const now = Date.now();
		const fallback: Partial<NotePost> = {
			homeId: options.homeId,
			text,
			authorMid: this.client.profile?.mid ?? "",
			createdTime: now,
			updatedTime: now,
		};
		return this.#notePostFrom(result, fallback) ?? parseNotePost(result, fallback);
	}

	async #updateNote(
		home: NoteHomeConfig,
		options: { homeId: string; postId: string; text: string },
	): Promise<NotePost> {
		const text = options.text.trim();
		if (!text) throw new InternalError("NoteError", "Note text is required");
		const result = await this.#noteHomeRequest(home, "/api/v57/post/update.json", {
			method: "POST",
			lhm: "POST",
			...(home.apkForm ? { extraHeaders: { "x-line-app-request-time": String(Date.now()) } } : {}),
			// APK update carries sourceType in the query (value assumed
			// SQUARE_POST_LIST for Square); the group form does not.
			query: {
				homeId: options.homeId,
				...(home.apkForm ? { sourceType: home.homeSourceType } : {}),
			},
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
			}) ?? (await this.#getNote(home, options))
		);
	}

	async #deleteNote(
		home: NoteHomeConfig,
		options: { homeId: string; postId: string },
	): Promise<void> {
		// APK marks delete as GET with a query and no body. Through the
		// legy gateway the group form is POST + x-lhm: GET (no body);
		// Square follows that gateway form. Whether a real GET also
		// works on /sn is unverified.
		await this.#noteHomeRequest(home, "/api/v57/post/delete.json", {
			method: "POST",
			lhm: "GET",
			query: { homeId: options.homeId, postId: options.postId },
			allowEmptyResult: true,
		});
	}

	async #listNoteComments(
		home: NoteHomeConfig,
		options: {
			homeId: string;
			postId: string;
			actorId?: string;
			scrollId?: string;
			limit?: number;
		},
	): Promise<NoteComment[]> {
		const result = await this.#noteHomeRequest(home, "/api/v57/comment/getList.json", {
			// APK comment list: homeId + contentId (+ actorId/scrollId/
			// limit when paging), no sourceType. The group form sends
			// sourceType=GROUPHOME_END instead. actorId's necessity and
			// exact value (squareMemberMid?) are unverified, so it is
			// only sent when the caller provides it.
			query: home.apkForm
				? {
						homeId: options.homeId,
						contentId: options.postId,
						actorId: options.actorId,
						scrollId: options.scrollId,
						limit: options.limit,
					}
				: {
						contentId: options.postId,
						homeId: options.homeId,
						sourceType: home.endSourceType,
					},
			lhm: "GET",
		});
		return this.#noteCommentsFrom(result, options.postId);
	}

	async #createNoteComment(
		home: NoteHomeConfig,
		options: { homeId: string; postId: string; text: string; actorId?: string },
	): Promise<NoteComment> {
		const text = options.text.trim();
		if (!text) throw new InternalError("NoteError", "Comment text is required");
		const result = await this.#noteHomeRequest(home, "/api/v57/comment/create.json", {
			method: "POST",
			lhm: "POST",
			// APK comment create also carries ruid in the query; the
			// group form verified so far does not.
			query: {
				homeId: options.homeId,
				sourceType: home.endSourceType,
				...(home.apkForm ? { ruid: randomUuid() } : {}),
			},
			body: {
				commentText: text,
				contentId: options.postId,
				contentsList: [],
				...(options.actorId ? { actorId: options.actorId } : {}),
			},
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

	async #likeNote(
		home: NoteHomeConfig,
		options: {
			homeId: string;
			postId: string;
			likeType?: NoteLikeType;
			actorId?: string;
		},
	): Promise<NotePost> {
		// APK like create: sourceType + ruid in the query, contentId /
		// likeType (and optionally actorId) in the body. The group form
		// puts sourceType in the body and sends no ruid.
		const result = await this.#noteHomeRequest(home, "/api/v57/like/create.json", {
			method: "POST",
			lhm: "POST",
			query: home.apkForm
				? {
						homeId: options.homeId,
						sourceType: home.endSourceType,
						ruid: randomUuid(),
					}
				: { homeId: options.homeId },
			body: home.apkForm
				? {
						contentId: options.postId,
						likeType: options.likeType ?? "1003",
						...(options.actorId ? { actorId: options.actorId } : {}),
					}
				: {
						sourceType: home.endSourceType,
						likeType: options.likeType ?? "1003",
						contentId: options.postId,
					},
			allowEmptyResult: true,
		});
		return (
			this.#notePostFrom(result, {
				homeId: options.homeId,
				postId: options.postId,
			}) ?? (await this.#getNote(home, options))
		);
	}

	async #unlikeNote(
		home: NoteHomeConfig,
		options: { homeId: string; postId: string },
	): Promise<NotePost> {
		// APK marks like-cancel as GET with a query and no body. The
		// group gateway form is POST + x-lhm: POST with the same query;
		// Square follows that form (unlike delete's x-lhm: GET, this
		// mirrors the group cancel exactly). Whether a real GET, or
		// x-lhm: GET, is what /sn expects is unverified.
		const result = await this.#noteHomeRequest(home, "/api/v57/like/cancel.json", {
			method: "POST",
			lhm: "POST",
			query: {
				homeId: options.homeId,
				sourceType: home.endSourceType,
				contentId: options.postId,
			},
			allowEmptyResult: true,
		});
		return (
			this.#notePostFrom(result, {
				homeId: options.homeId,
				postId: options.postId,
			}) ?? (await this.#getNote(home, options))
		);
	}

	/**
	 * Group notes in a group chat (homeId = group mid, "c...").
	 * Pass a paging cursor (postId + updatedTime/createdTime of the
	 * last note seen) for the next page; see NoteListOptions.
	 */
	public listGroupNotes(options: NoteListOptions): Promise<NotePost[]> {
		return this.#listNotes(GROUP_NOTE_HOME, options);
	}

	public getGroupNote(options: { homeId: string; postId: string }): Promise<NotePost> {
		return this.#getNote(GROUP_NOTE_HOME, options);
	}

	public createGroupNote(options: { homeId: string; text: string }): Promise<NotePost> {
		return this.#createNote(GROUP_NOTE_HOME, options);
	}

	public updateGroupNote(options: {
		homeId: string;
		postId: string;
		text: string;
	}): Promise<NotePost> {
		return this.#updateNote(GROUP_NOTE_HOME, options);
	}

	public deleteGroupNote(options: { homeId: string; postId: string }): Promise<void> {
		return this.#deleteNote(GROUP_NOTE_HOME, options);
	}

	public listGroupNoteComments(options: {
		homeId: string;
		postId: string;
	}): Promise<NoteComment[]> {
		return this.#listNoteComments(GROUP_NOTE_HOME, options);
	}

	public createGroupNoteComment(options: {
		homeId: string;
		postId: string;
		text: string;
	}): Promise<NoteComment> {
		return this.#createNoteComment(GROUP_NOTE_HOME, options);
	}

	public likeGroupNote(options: {
		homeId: string;
		postId: string;
		likeType?: NoteLikeType;
	}): Promise<NotePost> {
		return this.#likeNote(GROUP_NOTE_HOME, options);
	}

	public unlikeGroupNote(options: { homeId: string; postId: string }): Promise<NotePost> {
		return this.#unlikeNote(GROUP_NOTE_HOME, options);
	}

	// Square (OpenChat) notes: same Note API as group notes, routed by
	// homeId. homeId is the Square mid itself ("s..."), NOT a
	// squareChatMid ("m...") or squareMemberMid ("p..."): notes belong
	// to the Square, so every chat in one Square shares one list.
	// Wire form follows the APK (see SQUARE_NOTE_CHANNEL_ID); it has
	// not been live-verified yet. actorId (comment/like) is only sent
	// when provided; whether the server requires it, and whether it is
	// the squareMemberMid, is unverified.

	/**
	 * Square notes (homeId = Square mid, "s..."). Pass a paging
	 * cursor (postId + updatedTime/createdTime of the last note
	 * seen) for the next page; see NoteListOptions.
	 */
	public listSquareNotes(options: NoteListOptions): Promise<NotePost[]> {
		return this.#listNotes(SQUARE_NOTE_HOME, options);
	}

	public getSquareNote(options: { homeId: string; postId: string }): Promise<NotePost> {
		return this.#getNote(SQUARE_NOTE_HOME, options);
	}

	public createSquareNote(options: { homeId: string; text: string }): Promise<NotePost> {
		return this.#createNote(SQUARE_NOTE_HOME, options);
	}

	public updateSquareNote(options: {
		homeId: string;
		postId: string;
		text: string;
	}): Promise<NotePost> {
		return this.#updateNote(SQUARE_NOTE_HOME, options);
	}

	public deleteSquareNote(options: { homeId: string; postId: string }): Promise<void> {
		return this.#deleteNote(SQUARE_NOTE_HOME, options);
	}

	public listSquareNoteComments(options: {
		homeId: string;
		postId: string;
		actorId?: string;
		scrollId?: string;
		limit?: number;
	}): Promise<NoteComment[]> {
		return this.#listNoteComments(SQUARE_NOTE_HOME, options);
	}

	public createSquareNoteComment(options: {
		homeId: string;
		postId: string;
		text: string;
		actorId?: string;
	}): Promise<NoteComment> {
		return this.#createNoteComment(SQUARE_NOTE_HOME, options);
	}

	public likeSquareNote(options: {
		homeId: string;
		postId: string;
		likeType?: NoteLikeType;
		actorId?: string;
	}): Promise<NotePost> {
		return this.#likeNote(SQUARE_NOTE_HOME, options);
	}

	public unlikeSquareNote(options: { homeId: string; postId: string }): Promise<NotePost> {
		return this.#unlikeNote(SQUARE_NOTE_HOME, options);
	}

	// ---------------------------------------------------------------------
	// Home covers (user/group 背景画像): /hm on gw.line.naver.jp.
	// Channel choice is the documented HOME-then-TIMELINE probe
	// described at TIMELINE_CHANNEL_ID; not live-verified from
	// linejs yet (vyline verified HOME for the user endpoint).
	// ---------------------------------------------------------------------

	async #coverRequest(
		channelId: string,
		path: string,
		query: Record<string, string | undefined>,
	): Promise<CoverRequestResult> {
		const channelToken = await this.#channelToken(channelId, true);
		const params = new URLSearchParams();
		for (const [key, value] of Object.entries(query)) {
			if (value !== undefined) params.set(key, value);
		}
		const response = await this.client.fetch(`https://gw.line.naver.jp/hm${path}?${params}`, {
			method: "GET",
			headers: this.#timelineHeaderSet(channelToken),
		});
		const text = await response.text();
		let body: unknown = null;
		if (text) {
			try {
				body = JSON.parse(text);
			} catch {
				body = null;
			}
		}
		const envelope = asRecord(body);
		return {
			status: response.status,
			code: typeof envelope.code === "number" ? envelope.code : undefined,
			message: typeof envelope.message === "string" ? envelope.message : undefined,
			body,
		};
	}

	async #getCover(path: string, homeId: string, profileId?: string): Promise<HomeCover | null> {
		if (!homeId) throw new InternalError("CoverError", "homeId is required");
		const query = { homeId, profileId };
		// HOME first (vyline live-verified, Chrome extension agrees);
		// on an auth failure only, retry once with TIMELINE (the
		// APK's channel for /hm). See TIMELINE_CHANNEL_ID. A HOME
		// token-issuance failure counts as an auth failure here:
		// if the account cannot mint HOME at all, TIMELINE is the
		// only remaining documented route, and its own failure
		// still surfaces.
		let first: CoverRequestResult | undefined;
		let firstError: unknown;
		try {
			first = await this.#coverRequest(HOME_CHANNEL_ID, path, query);
		} catch (error) {
			firstError = error;
		}
		const authFailure =
			firstError !== undefined ||
			first!.status === 401 ||
			first!.status === 403 ||
			first!.code === 401 ||
			first!.code === 403;
		const res = authFailure ? await this.#coverRequest(TIMELINE_CHANNEL_ID, path, query) : first!;
		const okCode = res.code === undefined || res.code === 0 || res.code === 200;
		if (res.status < 200 || res.status >= 300 || !okCode) {
			throw new InternalError(
				"CoverError",
				`Cover API error (HTTP ${res.status}${
					res.code !== undefined ? `, code ${res.code}` : ""
				}): ${res.message ?? ""}`,
				{ status: res.status, code: res.code },
			);
		}
		return parseHomeCover(res.body, homeId);
	}

	/**
	 * User cover (背景画像): GET /hm/api/v1/home/cover.json?homeId=
	 * <mid>. profileId is only sent for multi-profile accounts
	 * (APK form). Returns null when no cover is set
	 * (isDefaultCover=true or no coverObsInfo).
	 */
	public getHomeCover(
		homeId: string,
		options: { profileId?: string } = {},
	): Promise<HomeCover | null> {
		return this.#getCover("/api/v1/home/cover.json", homeId, options.profileId);
	}

	/**
	 * Group cover (背景画像): GET /hm/api/v1/home/groupprofile.json?
	 * homeId=<groupMid>. Same ProfileCover shape as the user cover;
	 * returns null when no cover is set. Not live-verified yet
	 * (APK form; the Chrome extension does not call this and reuses
	 * the group picturePath instead).
	 */
	public getGroupCover(groupMid: string): Promise<HomeCover | null> {
		return this.#getCover("/api/v1/home/groupprofile.json", groupMid);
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
