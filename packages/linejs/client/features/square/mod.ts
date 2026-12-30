import type { Square as SquareRaw, SquareChat as SquareChatRaw } from "@evex-dev/linejs-types";
import type * as LINETypes from "@evex-dev/linejs-types";
import type { Client } from "../../mod.ts";
import { continueRequest } from "../../../base/mod.ts";
import type { ObjType } from "../../../base/obs/mod.ts";
import { SquareMessage } from "../message/mod.ts";
import type { SquareMember } from "./member.ts";
import type { Collection } from "../../cache/collection.ts";
import { TypedEventEmitter } from "../../../base/core/typed-event-emitter/index.ts";

export interface SquareInit {
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: SquareRaw;
	/** Square mid. Required when `raw` is omitted; defaults to `raw.mid`. */
	mid?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
	client: Client;
}

export interface SquarePatchOptions {
	/**
	 * Field-merge into the current raw (fields absent/`undefined` in the
	 * new raw keep their old values) instead of replacing it wholesale.
	 * @default true
	 */
	merge?: boolean;
	/**
	 * Force the partial flag after patching. Defaults to clearing it when
	 * the new raw carries any field beyond the square mid.
	 */
	partial?: boolean;
}

/** Utilization-type properties tracked for `_patch` change detection. */
const SQUARE_PROPS = [
	"partial",
	"name",
	"desc",
	"welcomeMessage",
	"profileImageObsHash",
	"searchable",
	"categoryId",
	"invitationURL",
	"revision",
	"createdAt",
] as const;

function snapshotProps(obj: object, props: readonly string[]): Map<string, unknown> {
	const out = new Map<string, unknown>();
	for (const prop of props) {
		out.set(prop, (obj as Record<string, unknown>)[prop]);
	}
	return out;
}

function diffProps(before: Map<string, unknown>, after: Map<string, unknown>): Set<string> {
	const changed = new Set<string>();
	for (const [prop, value] of after) {
		const old = before.get(prop);
		if (Object.is(old, value)) continue;
		const encode = (v: unknown) =>
			JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `bigint:${x}` : x));
		if (encode(old) !== encode(value)) changed.add(prop);
	}
	return changed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const proto: unknown = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/**
 * Field-merge `next` into `old`: absent/`undefined` fields keep old
 * values, nested structs merge recursively (bounded depth, so map
 * fields like `memberMids` still replace wholesale), arrays replace.
 */
function mergeFields<T extends object>(old: T, next: Partial<T>, levels = 3): T {
	const merged: Record<string, unknown> = { ...(old as Record<string, unknown>) };
	for (const [key, value] of Object.entries(next)) {
		if (value === undefined) continue;
		const oldValue = merged[key];
		merged[key] =
			levels > 1 && isPlainObject(oldValue) && isPlainObject(value)
				? mergeFields(oldValue, value, levels - 1)
				: value;
	}
	return merged as unknown as T;
}

/**
 * Square(Openchat) (not a SquareChat)
 */
export class Square {
	raw: SquareRaw;
	#client: Client;
	#partial: boolean;
	constructor(init: SquareInit) {
		this.raw = init.raw ?? ({ mid: init.mid ?? "" } as SquareRaw);
		this.#client = init.client;
		this.#partial = init.partial ?? init.raw === undefined;
	}

	/** ID-only partial instance; complete it with {@link fetch} or `_patch`. */
	static partial(client: Client, mid: string): Square {
		return new Square({ client, mid, partial: true });
	}

	/**
	 * `true` while only the mid is known. Utilization getters return
	 * defaults (`""`/`0`/`false`) instead of `undefined` either way:
	 * absorbing raw optionality is the client layer's job.
	 */
	get partial(): boolean {
		return this.#partial;
	}

	/**
	 * Applies a new raw struct to this instance in place (identity is
	 * preserved for cache Managers) and returns the set of
	 * utilization-type property names whose values changed.
	 */
	_patch(raw: Partial<SquareRaw>, options: SquarePatchOptions = {}): Set<string> {
		const before = snapshotProps(this, SQUARE_PROPS);
		this.raw = options.merge === false ? ({ ...raw } as SquareRaw) : mergeFields(this.raw, raw);
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (Object.keys(raw).some((key) => key !== "mid")) {
			this.#partial = false;
		}
		return diffProps(before, snapshotProps(this, SQUARE_PROPS));
	}

	/**
	 * Fetches the full square struct and patches this instance in place,
	 * completing a partial. Returns `this`.
	 */
	async fetch(): Promise<Square> {
		const res = await this.#client.base.square.getSquare({ squareMid: this.mid });
		this._patch(res.square, { partial: false });
		return this;
	}

	/** Updates square information */
	async update(): Promise<void> {
		await this.fetch();
	}
	async updateSquare(input: {
		updatedAttrs: LINETypes.SquareAttribute[];
		square: Partial<LINETypes.Square>;
	}): Promise<LINETypes.UpdateSquareResponse> {
		return await this.#client.base.square.updateSquare({
			request: {
				updatedAttrs: input.updatedAttrs,
				square: { ...this.raw, ...input.square },
			},
		});
	}
	async updateName(name: string): Promise<LINETypes.UpdateSquareResponse> {
		return await this.updateSquare({
			updatedAttrs: ["NAME"],
			square: { name },
		});
	}

	/** OpenChat mid */
	get mid(): string {
		return this.raw.mid ?? "";
	}
	/** OpenChat Name, `""` when unknown. */
	get name(): string {
		return this.raw.name ?? "";
	}
	get desc(): string {
		return this.raw.desc ?? "";
	}
	get welcomeMessage(): string {
		return this.raw.welcomeMessage ?? "";
	}
	get profileImageObsHash(): string {
		return this.raw.profileImageObsHash ?? "";
	}
	get searchable(): boolean {
		return this.raw.searchable ?? false;
	}
	get categoryId(): number {
		return this.raw.categoryId ?? 0;
	}
	get invitationURL(): string {
		return this.raw.invitationURL ?? "";
	}
	get revision(): number | bigint {
		return this.raw.revision ?? 0;
	}
	get createdAt(): number | bigint {
		return this.raw.createdAt ?? 0;
	}
	/**
	 * Members of this Square currently in cache (index view over
	 * `client.squareMembers`). `undefined` when the cache layer is
	 * not enabled. Members enter the cache as partials on chat open
	 * and are completed/persisted on demand.
	 */
	get members(): Collection<string, SquareMember> | undefined {
		return this.#client.cache?.squareMembers.bySquare(this.mid);
	}
}

export interface SquareChatInit {
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: SquareChatRaw;
	/** SquareChat mid. Required when `raw` is omitted; defaults to `raw.squareChatMid`. */
	mid?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
	/** Restored per-chat syncToken for {@link SquareChat.open}. */
	syncToken?: string;
	client: Client;
}

export interface SquareChatPatchOptions {
	/**
	 * Field-merge into the current raw (fields absent/`undefined` in the
	 * new raw keep their old values) instead of replacing it wholesale.
	 * @default true
	 */
	merge?: boolean;
	/**
	 * Force the partial flag after patching. Defaults to clearing it when
	 * the new raw carries any field beyond the square chat mid.
	 */
	partial?: boolean;
}

export interface SquareChatOpenOptions {
	/** Start differential fetch from this token instead of the stored one. */
	syncToken?: string;
	/** Aborting closes the chat (same as {@link SquareChat.close}). */
	signal?: AbortSignal;
	onError?: (error: unknown) => void;
	/** Delay between polls once caught up. @default 1000 */
	pollIntervalMs?: number;
	/** Delay before retrying after a fetch error. @default 2000 */
	errorRetryMs?: number;
}

/** Utilization-type properties tracked for `_patch` change detection. */
const SQUARE_CHAT_PROPS = [
	"partial",
	"name",
	"squareMid",
	"chatImageObsHash",
	"maxMemberCount",
	"revision",
	"invitationUrl",
	"lastMessageAt",
	"unreadCount",
] as const;
export type SquareChatEvents = {
	message: (message: SquareMessage) => void;
	// TODO:
	kick: (event: LINETypes.SquareEventNotifiedKickoutFromSquare) => void;
	leave: (event: LINETypes.SquareEventNotifiedLeaveSquareChat) => void;
	join: (event: LINETypes.SquareEventNotifiedJoinSquareChat) => void;
	mention: (message: SquareMessage) => void;
	// unsend: (event: LINETypes.SquareEventNotifiedUpdateMessageStatus) => void;
	destroy: (event: LINETypes.SquareEventNotifiedDestroyMessage) => void;
	event: (event: LINETypes.SquareEvent) => void;
	"update:syncToken": (syncToken: string) => void;
};
export class SquareChat extends TypedEventEmitter<SquareChatEvents> {
	raw: SquareChatRaw;
	#client: Client;
	#partial: boolean;
	#lastMessageAt = 0;
	#unreadCount = 0;
	#syncToken?: string;
	constructor(init: SquareChatInit) {
		super();
		this.raw = init.raw ?? ({ squareChatMid: init.mid ?? "" } as SquareChatRaw);
		this.#client = init.client;
		this.#partial = init.partial ?? init.raw === undefined;
		this.#syncToken = init.syncToken;
	}

	/** ID-only partial instance; complete it with {@link fetch} or `_patch`. */
	static partial(client: Client, mid: string): SquareChat {
		return new SquareChat({ client, mid, partial: true });
	}

	/**
	 * `true` while only the mid is known. Utilization getters return
	 * defaults (`""`/`0`) instead of `undefined` either way: absorbing
	 * raw optionality is the client layer's job.
	 */
	get partial(): boolean {
		return this.#partial;
	}

	/**
	 * Per-chat `fetchSquareChatEvents` cursor, held on the instance.
	 * Persisting/restoring it (storage) is the cache layer's job: read
	 * it here (or via `update:syncToken`) and pass it back through the
	 * init, this setter, or {@link open} options.
	 */
	get syncToken(): string | undefined {
		return this.#syncToken;
	}
	set syncToken(value: string | undefined) {
		this.#syncToken = value;
	}

	/**
	 * Last message time (ms), `0` when unknown. Not part of the raw
	 * struct; maintained by the cache/sync layer via the setter.
	 */
	get lastMessageAt(): number {
		return this.#lastMessageAt;
	}
	set lastMessageAt(value: number) {
		this.#lastMessageAt = value;
	}

	/** Unread count, `0` when unknown. Maintained by the cache/sync layer. */
	get unreadCount(): number {
		return this.#unreadCount;
	}
	set unreadCount(value: number) {
		this.#unreadCount = value;
	}

	/**
	 * Applies a new raw struct to this instance in place (identity is
	 * preserved for cache Managers) and returns the set of
	 * utilization-type property names whose values changed.
	 */
	_patch(raw: Partial<SquareChatRaw>, options: SquareChatPatchOptions = {}): Set<string> {
		const before = snapshotProps(this, SQUARE_CHAT_PROPS);
		this.raw = options.merge === false ? ({ ...raw } as SquareChatRaw) : mergeFields(this.raw, raw);
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (Object.keys(raw).some((key) => key !== "squareChatMid")) {
			this.#partial = false;
		}
		return diffProps(before, snapshotProps(this, SQUARE_CHAT_PROPS));
	}

	/**
	 * Fetches the full square chat struct and patches this instance in
	 * place, completing a partial. Returns `this`.
	 */
	async fetch(): Promise<SquareChat> {
		const res = await this.#client.base.square.getSquareChat({
			squareChatMid: this.raw.squareChatMid,
		});
		this._patch(res.squareChat, { partial: false });
		return this;
	}

	/** Updates square information */
	async update() {
		await this.fetch();
	}
	async sendMessage(
		input:
			| string
			| {
					text?: string;
					contentType?: LINETypes.ContentType;
					contentMetadata?: Record<string, string>;
					relatedMessageId?: string;
					location?: LINETypes.Location;
			  },
	): Promise<LINETypes.SendMessageResponse> {
		if (typeof input === "string") {
			return this.sendMessage({ text: input });
		}
		return await this.#client.base.square.sendMessage({
			...input,
			squareChatMid: this.raw.squareChatMid,
		});
	}

	/**
	 * Sends an image to this OpenChat.
	 *
	 * OpenChat rejects the "reserve an empty IMAGE/AUDIO/VIDEO message via
	 * `sendMessage`, then attach the obs object to its id" pattern with
	 * ILLEGAL_ARGUMENT. Uploading the obs object with no `oid` ("reqseq" mode)
	 * instead makes the server create the message itself. A consequence is that
	 * such a message can't carry a `relatedMessageId`, so media sent this way is
	 * never threaded as a reply.
	 */
	async sendImage(data: Blob, filename = "image"): Promise<{ objId: string; objHash: string }> {
		return await this.#sendMedia("image", data, filename);
	}

	/** Sends a video to this OpenChat. See {@link sendImage} for the caveats. */
	async sendVideo(
		data: Blob,
		filename = "video",
		durationMs?: number,
	): Promise<{ objId: string; objHash: string }> {
		return await this.#sendMedia("video", data, filename, durationMs);
	}

	/**
	 * Sends a voice/audio message to this OpenChat.
	 * See {@link sendImage} for the caveats.
	 */
	async sendAudio(
		data: Blob,
		filename = "voice.m4a",
		durationMs?: number,
	): Promise<{ objId: string; objHash: string }> {
		return await this.#sendMedia("audio", data, filename, durationMs);
	}

	async #sendMedia(
		type: ObjType,
		data: Blob,
		filename: string,
		durationMs?: number,
	): Promise<{ objId: string; objHash: string }> {
		const { objId, objHash } = await this.#client.base.obs.uploadObjTalk(
			this.raw.squareChatMid,
			type,
			data,
			undefined, // oid unset => reqseq mode => the server creates the message
			filename,
			durationMs,
		);
		return { objId, objHash };
	}

	async updateSquareChat(input: {
		updatedAttrs: LINETypes.SquareChatAttribute[];
		squareChat: Partial<LINETypes.SquareChat>;
	}): Promise<LINETypes.UpdateSquareChatResponse> {
		return await this.#client.base.square.updateSquareChat({
			request: {
				updatedAttrs: input.updatedAttrs,
				squareChat: { ...this.raw, ...input.squareChat },
			},
		});
	}
	async updateName(name: string): Promise<LINETypes.UpdateSquareChatResponse> {
		return await this.updateSquareChat({
			updatedAttrs: ["NAME"],
			squareChat: { name },
		});
	}

	async getMembers(): Promise<LINETypes.SquareMember[]> {
		const res = await continueRequest({
			handler: (arg) => this.#client.base.square.getSquareChatMembers(arg),
			arg: {
				squareChatMid: this.raw.squareChatMid,
			},
		});
		return res.squareChatMembers;
	}

	/**
	 * Members of this chat currently in cache (index view).
	 * `undefined` when the cache layer is not enabled.
	 */
	get members(): Collection<string, SquareMember> | undefined {
		return this.#client.cache?.squareMembers.byChat(this.mid);
	}

	/**
	 * Fetches all chat members into the cache as partials
	 * (`getSquareChatMembers` is membership-level data; see
	 * ClientCache.fetchSquareChatMembers). Requires the cache layer.
	 * Complete individual members with `member.fetch()`.
	 */
	async fetchMembers(): Promise<SquareMember[]> {
		const cache = this.#client.cache;
		if (!cache) {
			throw new Error(
				"SquareChat.fetchMembers() requires the cache layer; call client.enableCache() first",
			);
		}
		return cache.fetchSquareChatMembers(this.raw.squareChatMid);
	}
	#isPolling: boolean = false;
	#pollController?: AbortController;
	#pollDone?: Promise<void>;
	#openController?: AbortController;
	#openReady?: Promise<void>;

	/** `true` between {@link open} and {@link close}. */
	get isOpen(): boolean {
		return !!this.#openController && !this.#openController.signal.aborted;
	}

	/**
	 * Opens the chat (トーク画面を開く): differentially fetches
	 * `fetchSquareChatEvents` from the stored per-chat syncToken,
	 * dispatching through the same event path as {@link listen}, and
	 * keeps fetching while open. This is the detailed-history path;
	 * list-level updates for closed chats come from `fetchMyEvents`
	 * elsewhere. Resolves once the initial differential fetch has
	 * caught up (an empty batch) or the chat is closed; fetching then
	 * continues in the background until {@link close}. Calling `open`
	 * again while open returns the same promise. Fetch errors are
	 * reported via `onError` and retried, not rejected.
	 */
	public open(options: SquareChatOpenOptions = {}): Promise<void> {
		if (this.isOpen && this.#openReady) {
			return this.#openReady;
		}
		if (this.#isPolling) {
			// Previous poll is closing: reopen once it has wound down.
			if (this.#pollController?.signal.aborted && this.#pollDone) {
				return this.#pollDone.then(() => this.open(options));
			}
			throw new Error("Polling has already started");
		}
		if (options.signal?.aborted) {
			return Promise.resolve();
		}
		const controller = new AbortController();
		this.#openController = controller;
		let resolveReady!: () => void;
		const ready = new Promise<void>((resolve) => {
			resolveReady = resolve;
		});
		this.#openReady = ready;
		options.signal?.addEventListener("abort", () => this.close(), { once: true });
		// Opening a chat materializes its members as partials in the
		// cache (membership-level; completed/persisted on demand).
		// Background: failures go to onError and do not block open().
		if (this.#client.cache) {
			void this.fetchMembers().catch((e) => options.onError?.(e));
		}
		const done = this.#startPoll({
			syncToken: options.syncToken ?? this.#syncToken,
			signal: controller.signal,
			onError: options.onError,
			pollIntervalMs: options.pollIntervalMs ?? 1000,
			errorRetryMs: options.errorRetryMs ?? 2000,
			discardBacklog: false,
			onCaughtUp: resolveReady,
		});
		void done
			.catch((e) => options.onError?.(e))
			.finally(() => {
				if (this.#openController === controller) {
					this.#openController = undefined;
					this.#openReady = undefined;
				}
				resolveReady();
			});
		return ready;
	}

	/**
	 * Closes the chat: stops the continuous `fetchSquareChatEvents`
	 * fetching started by {@link open} (or {@link listen}). The stored
	 * syncToken is kept, so reopening resumes differentially. A fetch
	 * already in flight cannot be cancelled; its batch is still
	 * dispatched before the loop stops.
	 */
	public close(): void {
		this.#openController?.abort();
		this.#pollController?.abort();
	}

	/**
	 * @description start listen (fetchSquareChatEvents)
	 *
	 * Compatibility wrapper over the {@link open} polling core: blocks
	 * until `signal` aborts (or auth is gone), and when no `syncToken`
	 * is given it first drains/discards the backlog so only new events
	 * are dispatched, as before. Unlike `open`, drain errors reject.
	 */
	public async listen(
		param: {
			signal?: AbortSignal;
			syncToken?: string;
			onError?: (error: unknown) => void;
		} = {},
	): Promise<void> {
		if (this.#isPolling) {
			throw new Error("Polling has already started");
		}
		const controller = new AbortController();
		if (param.signal?.aborted) {
			controller.abort();
		} else {
			param.signal?.addEventListener("abort", () => controller.abort(), { once: true });
		}
		await this.#startPoll({
			syncToken: param.syncToken,
			signal: controller.signal,
			onError: param.onError,
			pollIntervalMs: 1000,
			errorRetryMs: 2000,
			discardBacklog: !param.syncToken,
		});
	}

	#startPoll(options: {
		syncToken?: string;
		signal: AbortSignal;
		onError?: (error: unknown) => void;
		pollIntervalMs: number;
		errorRetryMs: number;
		discardBacklog: boolean;
		onCaughtUp?: () => void;
	}): Promise<void> {
		const done = this.#poll(options);
		this.#pollDone = done;
		return done;
	}

	async #poll(options: {
		syncToken?: string;
		signal: AbortSignal;
		onError?: (error: unknown) => void;
		pollIntervalMs: number;
		errorRetryMs: number;
		discardBacklog: boolean;
		onCaughtUp?: () => void;
	}): Promise<void> {
		this.#isPolling = true;
		const controller = new AbortController();
		this.#pollController = controller;
		const { signal } = options;
		const onAbort = () => controller.abort();
		if (signal.aborted) controller.abort();
		else signal.addEventListener("abort", onAbort, { once: true });
		const stopped = () => controller.signal.aborted;
		try {
			let syncToken = options.syncToken;
			let caughtUp = false;
			if (options.discardBacklog) {
				while (!stopped()) {
					const noneEvent = await this.#client.base.square.fetchSquareChatEvents({
						squareChatMid: this.raw.squareChatMid,
						syncToken,
					});
					syncToken = noneEvent.syncToken;
					this.#syncToken = syncToken;
					if (noneEvent.events.length === 0) {
						break;
					}
				}
				if (syncToken !== undefined) {
					this.emit("update:syncToken", syncToken);
				}
				caughtUp = true;
				options.onCaughtUp?.();
			}
			while (!stopped() && this.#client.base.authToken) {
				try {
					const response = await this.#client.base.square.fetchSquareChatEvents({
						squareChatMid: this.raw.squareChatMid,
						syncToken: syncToken,
					});
					if (syncToken !== response.syncToken) {
						syncToken = response.syncToken;
						this.#syncToken = syncToken;
						this.emit("update:syncToken", syncToken);
					}
					for (const event of response.events) {
						// syncToken has already moved past this batch, so an event that
						// fails here is not fetched again. Report it and dispatch the rest
						// of the batch instead of dropping them.
						try {
							this.#dispatchEvent(event);
						} catch (e) {
							if (options.onError) options.onError(e);
						}
					}
					if (!caughtUp && response.events.length === 0) {
						caughtUp = true;
						options.onCaughtUp?.();
					}
					// Until caught up, drain the differential backlog back-to-back;
					// afterwards poll on the interval.
					if (caughtUp) {
						await this.#sleep(options.pollIntervalMs, controller.signal);
					}
				} catch (e) {
					if (stopped()) break;
					if (options.onError) options.onError(e);
					await this.#sleep(options.errorRetryMs, controller.signal);
				}
			}
		} finally {
			signal.removeEventListener("abort", onAbort);
			this.#isPolling = false;
			if (this.#pollController === controller) {
				this.#pollController = undefined;
			}
			// Closing before catch-up still settles open().
			options.onCaughtUp?.();
		}
	}

	#sleep(ms: number, signal: AbortSignal): Promise<void> {
		if (signal.aborted) return Promise.resolve();
		return new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			}, ms);
			const onAbort = () => {
				clearTimeout(timer);
				resolve();
			};
			signal.addEventListener("abort", onAbort, { once: true });
		});
	}

	#dispatchEvent(event: LINETypes.SquareEvent): void {
		this.emit("event", event);
		if (event.type === "SEND_MESSAGE" && event.payload.sendMessage) {
			const message =
				this.#client.cache?.applySquareEvents([event], "chatEvents")[0] ??
				new SquareMessage({
					client: this.#client,
					raw: event.payload.sendMessage.squareMessage,
				});
			this.emit("message", message);
		} else if (event.type === "RECEIVE_MESSAGE" && event.payload.receiveMessage) {
			const message =
				this.#client.cache?.applySquareEvents([event], "chatEvents")[0] ??
				new SquareMessage({
					client: this.#client,
					raw: event.payload.receiveMessage.squareMessage,
				});
			this.emit("message", message);
			// Only text messages carry decorations: getTextDecorations() throws
			// for stickers, images and every other content type.
			if (
				message.raw.message.contentType === "NONE" &&
				message
					.getTextDecorations()
					.some((e) => e.mention && e.mention.mid === this.#client.base.profile?.mid)
			) {
				this.emit("mention", message);
			}
		} else if (
			event.type === "NOTIFIED_KICKOUT_FROM_SQUARE" &&
			event.payload.notifiedKickoutFromSquare
		) {
			this.emit("kick", event.payload.notifiedKickoutFromSquare);
		} else if (
			event.type === "NOTIFIED_LEAVE_SQUARE_CHAT" &&
			event.payload.notifiedLeaveSquareChat
		) {
			this.emit("leave", event.payload.notifiedLeaveSquareChat);
		} else if (event.type === "NOTIFIED_JOIN_SQUARE_CHAT" && event.payload.notifiedJoinSquareChat) {
			this.emit("join", event.payload.notifiedJoinSquareChat);
		} else if (event.type === "NOTIFIED_DESTROY_MESSAGE" && event.payload.notifiedDestroyMessage) {
			this.emit("destroy", event.payload.notifiedDestroyMessage);
		}
	}

	/** OpenChat mid */
	get mid(): string {
		return this.raw.squareChatMid ?? "";
	}
	/** OpenChat Name, `""` when unknown. */
	get name(): string {
		return this.raw.name ?? "";
	}
	/** Parent square mid, `""` when unknown. */
	get squareMid(): string {
		return this.raw.squareMid ?? "";
	}
	get chatImageObsHash(): string {
		return this.raw.chatImageObsHash ?? "";
	}
	get maxMemberCount(): number {
		return this.raw.maxMemberCount ?? 0;
	}
	get revision(): number | bigint {
		return this.raw.squareChatRevision ?? 0;
	}
	get invitationUrl(): string {
		return this.raw.invitationUrl ?? "";
	}
}
