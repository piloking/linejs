import type * as LINETypes from "@evex-dev/linejs-types/plain";
import type {
	SendMessageResponseStruct,
	SquareChatStruct,
	SquareEventNotifiedDestroyMessageStruct,
	SquareEventNotifiedJoinSquareChatStruct,
	SquareEventNotifiedKickoutFromSquareStruct,
	SquareEventNotifiedLeaveSquareChatStruct,
	SquareEventStruct,
	SquareMemberStruct,
	SquareStruct,
	UpdateSquareChatResponseStruct,
	UpdateSquareResponseStruct,
} from "@evex-dev/linejs-types/struct_types";
import {
	applyPlainFields,
	assertRawId,
	createRaw,
	diffProps,
	mergeStructFields,
	replaceStruct,
	snapshotProps,
} from "../../struct-utils.ts";
import type { Client } from "../../client.ts";
import { continueRequest } from "../../../base/mod.ts";
import type { ObjType } from "../../../base/obs/mod.ts";
import { SquareMessage } from "../message/mod.ts";
import type { SquareMember } from "./member.ts";
import type { Collection } from "../../cache/collection.ts";
import { TypedEventEmitter } from "../../../base/core/typed-event-emitter/index.ts";

export interface SquareInit {
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: SquareStruct;
	/** Square mid. Required when `raw` is omitted; defaults to `raw.mid`. */
	mid?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
	client: Client;
}

export interface SquarePatchOptions {
	/**
	 * Field-merge into the current raw (fields absent in the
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

/**
 * Square(Openchat) (not a SquareChat)
 */
export class Square {
	raw: SquareStruct;
	#client: Client;
	#partial: boolean;
	readonly #mid: string;
	constructor(init: SquareInit) {
		this.#mid = init.mid ?? init.raw?.mid ?? "";
		assertRawId("Square", this.#mid, init.raw?.mid);
		this.raw = init.raw
			? replaceStruct(init.raw)
			: createRaw<SquareStruct>("Square", { mid: this.#mid });
		if (!this.raw.mid && this.#mid) this.raw.mid = this.#mid;
		this.#client = init.client;
		this.#partial = init.partial ?? !init.raw?.name;
	}

	/** Snapshot copy for Manager `update` old-values. */
	_clone(): Square {
		return new Square({
			client: this.#client,
			raw: replaceStruct(this.raw),
			mid: this.#mid,
			partial: this.#partial,
		});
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
	_patch(raw: SquareStruct, options: SquarePatchOptions = {}): Set<string> {
		assertRawId("Square", this.#mid, raw.mid);
		const before = snapshotProps(this, SQUARE_PROPS);
		this.raw = options.merge === false ? replaceStruct(raw) : mergeStructFields(this.raw, raw);
		if (!this.raw.mid && this.#mid) this.raw.mid = this.#mid;
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (this.raw.name) {
			this.#partial = false;
		}
		return diffProps(before, snapshotProps(this, SQUARE_PROPS));
	}

	/**
	 * Fetches the full square struct and patches this instance in place,
	 * completing a partial. Returns `this`.
	 */
	async fetch(): Promise<Square> {
		const manager = this.#client.cache?.squares;
		if (manager) return manager.fetch(this.mid, { force: true });
		const res = await this.#client.base.square.getSquare({ squareMid: this.mid });
		if (!res.square) throw new Error(`Square.fetch(): no square returned for ${this.mid}`);
		this._patch(res.square, { partial: false });
		return this;
	}

	/** @deprecated Use {@link fetch}. */
	async update(): Promise<void> {
		await this.fetch();
	}
	async updateSquare(input: {
		updatedAttrs: LINETypes.SquareAttribute[];
		square: Partial<LINETypes.Square>;
	}): Promise<UpdateSquareResponseStruct> {
		const merged = applyPlainFields(this.raw, input.square as Record<string, unknown>);
		const result = await this.#client.base.square.updateSquare({
			request: {
				updatedAttrs: input.updatedAttrs,
				square: merged,
			},
		});
		const manager = this.#client.cache?.squares;
		if (manager && manager.get(this.mid) === this) {
			manager._add(merged, { partial: this.#partial });
		} else {
			this._patch(merged, { partial: this.#partial });
		}
		return result;
	}
	async updateName(name: string): Promise<UpdateSquareResponseStruct> {
		return await this.updateSquare({
			updatedAttrs: ["NAME"],
			square: { name },
		});
	}

	/** OpenChat mid */
	get mid(): string {
		return this.#mid;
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
	raw?: SquareChatStruct;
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
	 * Field-merge into the current raw (fields absent in the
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
	kick: (event: SquareEventNotifiedKickoutFromSquareStruct) => void;
	leave: (event: SquareEventNotifiedLeaveSquareChatStruct) => void;
	join: (event: SquareEventNotifiedJoinSquareChatStruct) => void;
	mention: (message: SquareMessage) => void;
	// unsend: (event: SquareEventNotifiedUpdateMessageStatusStruct) => void;
	destroy: (event: SquareEventNotifiedDestroyMessageStruct) => void;
	event: (event: SquareEventStruct) => void;
	"update:syncToken": (syncToken: string) => void;
};
export class SquareChat extends TypedEventEmitter<SquareChatEvents> {
	raw: SquareChatStruct;
	#client: Client;
	#partial: boolean;
	#lastMessageAt = 0;
	#unreadCount = 0;
	#syncToken?: string;
	readonly #mid: string;
	/** My squareMemberMid in this chat, once known (fetch/open). */
	#myMemberMid?: string;
	constructor(init: SquareChatInit) {
		super();
		this.#mid = init.mid ?? init.raw?.squareChatMid ?? "";
		assertRawId("SquareChat", this.#mid, init.raw?.squareChatMid);
		this.raw = init.raw
			? replaceStruct(init.raw)
			: createRaw<SquareChatStruct>("SquareChat", { squareChatMid: this.#mid });
		if (!this.raw.squareChatMid && this.#mid) this.raw.squareChatMid = this.#mid;
		this.#client = init.client;
		this.#partial = init.partial ?? !(init.raw?.name && init.raw?.squareMid);
		this.#syncToken = init.syncToken;
	}

	/** Snapshot copy for Manager `update` old-values. */
	_clone(): SquareChat {
		const copy = new SquareChat({
			client: this.#client,
			raw: replaceStruct(this.raw),
			mid: this.#mid,
			partial: this.#partial,
			syncToken: this.#syncToken,
		});
		copy.#lastMessageAt = this.#lastMessageAt;
		copy.#unreadCount = this.#unreadCount;
		copy.#myMemberMid = this.#myMemberMid;
		return copy;
	}

	get myMemberMid(): string | undefined {
		return this.#myMemberMid;
	}

	/** Records my member mid (from getSquareChat's squareChatMember). */
	_noteMyMemberMid(mid: string | undefined): void {
		if (mid) this.#myMemberMid = mid;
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
		if (this.#syncToken === value) return;
		this.#syncToken = value;
		// Persist through the cache layer when this is the cached instance.
		const manager = this.#client.cache?.squareChats;
		if (manager && manager.get(this.mid) === this) manager._persist(this);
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
	_patch(raw: SquareChatStruct, options: SquareChatPatchOptions = {}): Set<string> {
		assertRawId("SquareChat", this.#mid, raw.squareChatMid);
		const before = snapshotProps(this, SQUARE_CHAT_PROPS);
		this.raw = options.merge === false ? replaceStruct(raw) : mergeStructFields(this.raw, raw);
		if (!this.raw.squareChatMid && this.#mid) this.raw.squareChatMid = this.#mid;
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (this.raw.name && this.raw.squareMid) {
			this.#partial = false;
		}
		return diffProps(before, snapshotProps(this, SQUARE_CHAT_PROPS));
	}

	/**
	 * Fetches the full square chat struct and patches this instance in
	 * place, completing a partial. Returns `this`.
	 */
	async fetch(): Promise<SquareChat> {
		const manager = this.#client.cache?.squareChats;
		if (manager) {
			const fetched = await manager.fetch(this.mid, { force: true });
			// Manager fetchOne also notes myMemberMid (see ClientCache).
			return fetched;
		}
		const res = await this.#client.base.square.getSquareChat({
			squareChatMid: this.mid,
		});
		if (!res.squareChat) {
			throw new Error(`SquareChat.fetch(): no square chat returned for ${this.mid}`);
		}
		this._patch(res.squareChat, { partial: false });
		this._noteMyMemberMid(res.squareChatMember?.squareMemberMid);
		return this;
	}

	/** @deprecated Use {@link fetch}. */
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
	): Promise<SendMessageResponseStruct> {
		if (typeof input === "string") {
			return this.sendMessage({ text: input });
		}
		return await this.#client.base.square.sendMessage({
			...input,
			squareChatMid: this.mid,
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
			this.raw.squareChatMid!,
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
	}): Promise<UpdateSquareChatResponseStruct> {
		const merged = applyPlainFields(this.raw, input.squareChat as Record<string, unknown>);
		const result = await this.#client.base.square.updateSquareChat({
			request: {
				updatedAttrs: input.updatedAttrs,
				squareChat: merged,
			},
		});
		const manager = this.#client.cache?.squareChats;
		if (manager && manager.get(this.mid) === this) {
			manager._add(merged, { partial: this.#partial });
		} else {
			this._patch(merged, { partial: this.#partial });
		}
		return result;
	}
	async updateName(name: string): Promise<UpdateSquareChatResponseStruct> {
		return await this.updateSquareChat({
			updatedAttrs: ["NAME"],
			squareChat: { name },
		});
	}

	async getMembers(): Promise<SquareMemberStruct[]> {
		const res = await continueRequest({
			handler: (arg) => this.#client.base.square.getSquareChatMembers(arg),
			arg: {
				squareChatMid: this.mid,
			},
		});
		return res.squareChatMembers ?? [];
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
		return cache.fetchSquareChatMembers(this.mid);
	}
	#isPolling: boolean = false;
	#pollController?: AbortController;
	#pollDone?: Promise<void>;
	#openController?: AbortController;
	#openReady?: Promise<void>;
	#openSignalCleanup?: () => void;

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
			if (
				options.signal !== undefined ||
				options.syncToken !== undefined ||
				options.onError !== undefined
			) {
				throw new Error(
					"SquareChat.open(): already open; new signal/syncToken/onError would be ignored",
				);
			}
			return this.#openReady;
		}
		if (this.#isPolling) {
			// Previous poll is closing: reopen once it has wound down.
			if (this.#pollController?.signal.aborted && this.#pollDone) {
				return this.#pollDone.then(() => this.open(options));
			}
			return Promise.reject(new Error("Polling has already started (listen)"));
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
		// Opening the chat means its messages are being read.
		this.unreadCount = 0;
		const cache = this.#client.cache;
		if (cache && cache.squareChats.get(this.mid) === this) {
			cache.squareChats._persist(this);
		}
		if (options.signal) {
			const onAbort = () => {
				if (this.#openController === controller) this.close();
			};
			options.signal.addEventListener("abort", onAbort, { once: true });
			this.#openSignalCleanup = () => options.signal!.removeEventListener("abort", onAbort);
		}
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
					this.#openSignalCleanup?.();
					this.#openSignalCleanup = undefined;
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
		this.#openSignalCleanup?.();
		this.#openSignalCleanup = undefined;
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
		const onAbort = () => controller.abort();
		if (param.signal?.aborted) {
			controller.abort();
		} else {
			param.signal?.addEventListener("abort", onAbort, { once: true });
		}
		try {
			await this.#startPoll({
				// Resume from the stored token when none is given, like open().
				syncToken: param.syncToken ?? this.#syncToken,
				signal: controller.signal,
				onError: param.onError,
				pollIntervalMs: 1000,
				errorRetryMs: 2000,
				discardBacklog: !param.syncToken && !this.#syncToken,
			});
		} finally {
			param.signal?.removeEventListener("abort", onAbort);
		}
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
						squareChatMid: this.mid,
						syncToken,
					});
					syncToken = noneEvent.syncToken;
					this.syncToken = syncToken;
					if (!noneEvent.events?.length) {
						break;
					}
				}
				if (syncToken !== undefined) {
					this.emit("update:syncToken", syncToken);
				}
				caughtUp = true;
				options.onCaughtUp?.();
			}
			while (!stopped()) {
				if (!this.#client.base.authToken) {
					throw new Error("SquareChat poll: auth token is gone");
				}
				try {
					const response = await this.#client.base.square.fetchSquareChatEvents({
						squareChatMid: this.mid,
						syncToken: syncToken,
					});
					let cacheApplyFailed = false;
					for (const event of response.events ?? []) {
						try {
							this.#dispatchEvent(event);
						} catch (e) {
							if ((e as { cacheApplyFailed?: boolean })?.cacheApplyFailed) {
								cacheApplyFailed = true;
							}
							if (options.onError) options.onError(e);
						}
					}
					// Advance the cursor after dispatch; cache application
					// happens before listeners run, so a throwing listener
					// does not block it. Only a cache-apply failure keeps
					// the cursor so the batch is refetched (idempotent).
					if (!cacheApplyFailed && syncToken !== response.syncToken) {
						syncToken = response.syncToken;
						this.syncToken = syncToken;
						if (syncToken !== undefined) this.emit("update:syncToken", syncToken);
					}
					if (!caughtUp && !response.events?.length) {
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

	#dispatchEvent(event: SquareEventStruct): void {
		// Apply every event to the cache first (destroy/member/read
		// included), so listeners observe post-apply state.
		let applied: SquareMessage[] | undefined;
		try {
			applied = this.#client.cache?.applySquareEvents([event], "chatEvents");
		} catch (e) {
			throw Object.assign(e instanceof Error ? e : new Error(String(e)), {
				cacheApplyFailed: true,
			});
		}
		this.emit("event", event);
		if (event.type === "SEND_MESSAGE" && event.payload?.sendMessage) {
			const message =
				applied?.[0] ??
				new SquareMessage({
					client: this.#client,
					raw: event.payload.sendMessage.squareMessage,
				});
			this.emit("message", message);
		} else if (event.type === "RECEIVE_MESSAGE" && event.payload?.receiveMessage) {
			const message =
				applied?.[0] ??
				new SquareMessage({
					client: this.#client,
					raw: event.payload.receiveMessage.squareMessage,
				});
			this.emit("message", message);
			// Only text messages carry decorations: getTextDecorations() throws
			// for stickers, images and every other content type.
			// Mention targets in Square are squareMemberMids (p…), not the
			// talk profile mid; compare against both until my member mid
			// is known.
			if (
				message.raw.message?.contentType === "NONE" &&
				message
					.getTextDecorations()
					.some(
						(e) =>
							e.mention &&
							(e.mention.all ||
								e.mention.mid === this.#myMemberMid ||
								e.mention.mid === this.#client.base.profile?.mid),
					)
			) {
				this.emit("mention", message);
			}
		} else if (
			event.type === "NOTIFIED_KICKOUT_FROM_SQUARE" &&
			event.payload?.notifiedKickoutFromSquare
		) {
			this.emit("kick", event.payload?.notifiedKickoutFromSquare);
		} else if (
			event.type === "NOTIFIED_LEAVE_SQUARE_CHAT" &&
			event.payload?.notifiedLeaveSquareChat
		) {
			this.emit("leave", event.payload?.notifiedLeaveSquareChat);
		} else if (
			event.type === "NOTIFIED_JOIN_SQUARE_CHAT" &&
			event.payload?.notifiedJoinSquareChat
		) {
			this.emit("join", event.payload?.notifiedJoinSquareChat);
		} else if (event.type === "NOTIFIED_DESTROY_MESSAGE" && event.payload?.notifiedDestroyMessage) {
			this.emit("destroy", event.payload?.notifiedDestroyMessage);
		}
	}

	/** OpenChat mid */
	get mid(): string {
		return this.#mid;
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
