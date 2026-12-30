import type { BaseClient } from "../base/mod.ts";
import { Square, SquareChat } from "./features/square/mod.ts";
import { SquareMember } from "./features/square/member.ts";
import { ClientCache, type CacheOptions } from "./cache/client-cache.ts";
export { ClientCache, type CacheOptions } from "./cache/client-cache.ts";
export { Collection, CachedManager } from "./cache/mod.ts";
import { continueRequest } from "../base/mod.ts";
import { Chat } from "./features/chat/mod.ts";
import { User } from "./features/user/mod.ts";
import { type BirthdayBoardClient, createBirthdayBoardClient } from "./features/birthday_board.ts";
export * as birthdayBoard from "./features/birthday_board.ts";
export type {
	BirthdayBoardCardInput,
	BirthdayBoardClient,
	BirthdayBoardPageOptions,
	BirthdayBoardRestResponse,
} from "./features/birthday_board.ts";
import { TypedEventEmitter } from "../base/core/typed-event-emitter/index.ts";
import { SquareMessage, TalkMessage } from "./features/message/mod.ts";
import type {
	GetContactV3ResponseStruct,
	Pb1_C13154r6Struct,
	ProfileStruct,
	SquareEventStruct,
} from "@evex-dev/linejs-types/struct_types";
import { createRaw } from "./struct-utils.ts";
import type {
	CompactMessageResponse,
	SendCompactMessageOptions,
} from "../base/service/talk/mod.ts";
import {
	getMyProfile,
	type MyProfileUpdate,
	updateMyProfile,
	uploadMyProfileBackground,
	uploadMyProfileImage,
} from "./features/profile.ts";
import { createLiffClient, type LiffClient } from "./features/liff.ts";
export * as liff from "./features/liff.ts";
export * as voom from "./features/voom.ts";
import {
	createVoomClient,
	VoomChannelId,
	type VoomClient,
	voomRest,
	type VoomRestOptions,
	type VoomRestResponse,
} from "./features/voom.ts";
export { VoomChannelId };
export type { VoomClient, VoomRestOptions, VoomRestResponse };
export type { CompactMessageResponse, SendCompactMessageOptions };
export * as call from "./features/call/mod.ts";
export * as audio from "./features/call/audio.ts";
import {
	type CallClient,
	type CancelCallEvent,
	createCallClient,
	type IncomingCallEvent,
	parseCancelCall,
	parseIncomingCall,
} from "./features/call/mod.ts";
export type {
	CallClient,
	CallType,
	CancelCallEvent,
	IncomingCallEvent,
} from "./features/call/mod.ts";
export { Chat, Square, SquareChat, SquareMember, SquareMessage, TalkMessage, User };
export { SquareThreadMessage } from "./features/message/square.ts";
export { buildTextDecorations, parseTextDecorations } from "./features/message/utils.ts";
export type { SquareMemberManager } from "./cache/square-member-manager.ts";
export type {
	CachedManagerAddOptions,
	CachedManagerEvents,
	CachedManagerFetchOptions,
	CachedManagerHooks,
} from "./cache/manager.ts";
export type { ChatInit, ChatPatchOptions } from "./features/chat/mod.ts";
export type { UserInit, UserPatchOptions } from "./features/user/mod.ts";
export type {
	SquareChatInit,
	SquareChatOpenOptions,
	SquareChatPatchOptions,
	SquareInit,
	SquarePatchOptions,
} from "./features/square/mod.ts";
export type { SquareMemberInit, SquareMemberPatchOptions } from "./features/square/member.ts";
export type { TalkMessageInit, TalkMessagePatchOptions } from "./features/message/talk.ts";
export type {
	SquareMessageInit,
	SquareMessagePatchOptions,
	SquareThreadMessageInit,
} from "./features/message/square.ts";
export { ProfileAttribute } from "./features/profile.ts";
export type { MyProfileUpdate } from "./features/profile.ts";
export interface ListenOptions {
	/**
	 * A boolean of whether to enable receiving talk events.
	 * @default true
	 */
	talk?: boolean;

	/**
	 * A boolean of whether to enable receiving square (OpenChat) events.
	 * @default true
	 */
	square?: boolean;

	/**
	 * A AbortSignal to stop listening.
	 */
	signal?: AbortSignal;
}
export type ClientEvents = {
	message: (message: TalkMessage) => void;
	/**
	 * Fired when a talk message is edited.
	 * The message keeps the id of the original message, so consumers can
	 * replace their cached copy by id.
	 */
	"message:edit": (message: TalkMessage) => void;
	event: (event: Pb1_C13154r6Struct) => void;
	"square:message": (message: SquareMessage) => void;
	"square:event": (event: SquareEventStruct) => void;
	messageCreate: (message: TalkMessage) => void;
	messageUpdate: (
		oldMessage: TalkMessage,
		newMessage: TalkMessage,
		changed: ReadonlySet<string>,
	) => void;
	messageDelete: (message: TalkMessage) => void;
	chatCreate: (chat: Chat) => void;
	chatUpdate: (oldChat: Chat, newChat: Chat, changed: ReadonlySet<string>) => void;
	chatDelete: (chat: Chat) => void;
	userCreate: (user: User) => void;
	userUpdate: (oldUser: User, newUser: User, changed: ReadonlySet<string>) => void;
	userDelete: (user: User) => void;
	squareCreate: (square: Square) => void;
	squareUpdate: (oldSquare: Square, newSquare: Square, changed: ReadonlySet<string>) => void;
	squareDelete: (square: Square) => void;
	squareChatCreate: (chat: SquareChat) => void;
	squareChatUpdate: (
		oldChat: SquareChat,
		newChat: SquareChat,
		changed: ReadonlySet<string>,
	) => void;
	squareChatDelete: (chat: SquareChat) => void;
	squareMessageCreate: (message: SquareMessage) => void;
	squareMessageUpdate: (
		oldMessage: SquareMessage,
		newMessage: SquareMessage,
		changed: ReadonlySet<string>,
	) => void;
	squareMessageDelete: (message: SquareMessage) => void;
	squareMemberCreate: (member: SquareMember) => void;
	squareMemberUpdate: (
		oldMember: SquareMember,
		newMember: SquareMember,
		changed: ReadonlySet<string>,
	) => void;
	squareMemberDelete: (member: SquareMember) => void;
	"cache:gap": (gap: { expected: bigint; received: bigint }) => void;
	ready: () => void;
	"call:incoming": (event: IncomingCallEvent) => void;
	"call:cancel": (event: CancelCallEvent) => void;
};

function isApiNotCapable(e: unknown): boolean {
	const seen = new Set<unknown>();
	const texts: string[] = [];
	const visit = (value: unknown, depth: number) => {
		if (value === null || value === undefined || depth > 4 || seen.has(value)) return;
		if (typeof value === "string") {
			texts.push(value);
			return;
		}
		if (typeof value !== "object") return;
		seen.add(value);
		if (value instanceof Error) texts.push(value.message);
		for (const key of ["message", "code", "errorCode", "data", "cause", "e"]) {
			visit((value as Record<string, unknown>)[key], depth + 1);
		}
	};
	visit(e, 0);
	return texts.some((text) => /API method not capable/i.test(text));
}

export class Client extends TypedEventEmitter<ClientEvents> {
	readonly base: BaseClient;
	#cache?: ClientCache;
	#cacheOptions?: CacheOptions;
	#cacheReady?: Promise<ClientCache>;
	#listening = false;

	/** Cache layer, present after {@link enableCache}. */
	get cache(): ClientCache | undefined {
		return this.#cache;
	}
	get users() {
		return this.#requireCache().users;
	}
	get chats() {
		return this.#requireCache().chats;
	}
	get messages() {
		return this.#requireCache().messages;
	}
	get squares() {
		return this.#requireCache().squares;
	}
	get squareChats() {
		return this.#requireCache().squareChats;
	}
	get squareMessages() {
		return this.#requireCache().squareMessages;
	}
	get squareMembers() {
		return this.#requireCache().squareMembers;
	}
	#requireCache(): ClientCache {
		if (!this.#cache) {
			throw new Error("cache is not enabled; call client.enableCache() first");
		}
		return this.#cache;
	}

	/**
	 * Enables the cache/Manager layer (opt-in). Restores from storage when
	 * given, bootstraps on empty cache, and throws without touching storage
	 * when it belongs to another account.
	 */
	async enableCache(options: CacheOptions = {}): Promise<ClientCache> {
		if (this.#cacheReady) {
			const prev = this.#cacheOptions ?? {};
			if (
				(options.storage !== undefined && options.storage !== prev.storage) ||
				(options.messageLimitPerChat !== undefined &&
					options.messageLimitPerChat !== prev.messageLimitPerChat) ||
				(options.skipBootstrap !== undefined && options.skipBootstrap !== prev.skipBootstrap)
			) {
				throw new Error("enableCache: already enabled with different options");
			}
			return this.#cacheReady;
		}
		const cache = new ClientCache(this, options);
		this.#cache = cache;
		this.#cacheOptions = options;
		// Forward manager events only after init, so restore/bootstrap
		// does not flood listeners before `ready`.
		const forward = () => {
			cache.messages.on("create", (m) => this.emit("messageCreate", m));
			cache.messages.on("update", (o, n, changed) => this.emit("messageUpdate", o, n, changed));
			cache.messages.on("delete", (m) => this.emit("messageDelete", m));
			cache.chats.on("create", (c) => this.emit("chatCreate", c));
			cache.chats.on("update", (o, n, changed) => this.emit("chatUpdate", o, n, changed));
			cache.chats.on("delete", (c) => this.emit("chatDelete", c));
			cache.users.on("create", (u) => this.emit("userCreate", u));
			cache.users.on("update", (o, n, changed) => this.emit("userUpdate", o, n, changed));
			cache.users.on("delete", (u) => this.emit("userDelete", u));
			cache.squares.on("create", (sq) => this.emit("squareCreate", sq));
			cache.squares.on("update", (o, n, changed) => this.emit("squareUpdate", o, n, changed));
			cache.squares.on("delete", (sq) => this.emit("squareDelete", sq));
			cache.squareChats.on("create", (c) => this.emit("squareChatCreate", c));
			cache.squareChats.on("update", (o, n, changed) =>
				this.emit("squareChatUpdate", o, n, changed),
			);
			cache.squareChats.on("delete", (c) => this.emit("squareChatDelete", c));
			cache.squareMessages.on("create", (m) => this.emit("squareMessageCreate", m));
			cache.squareMessages.on("update", (o, n, changed) =>
				this.emit("squareMessageUpdate", o, n, changed),
			);
			cache.squareMessages.on("delete", (m) => this.emit("squareMessageDelete", m));
			cache.squareMembers.on("create", (m) => this.emit("squareMemberCreate", m));
			cache.squareMembers.on("update", (o, n, changed) =>
				this.emit("squareMemberUpdate", o, n, changed),
			);
			cache.squareMembers.on("delete", (m) => this.emit("squareMemberDelete", m));
		};
		this.#cacheReady = (async () => {
			try {
				await cache.init(options);
			} catch (e) {
				if (this.#cache === cache) this.#cache = undefined;
				this.#cacheReady = undefined;
				this.#cacheOptions = undefined;
				throw e;
			}
			forward();
			this.emit("ready");
			return cache;
		})();
		return this.#cacheReady;
	}
	#birthdayBoard?: BirthdayBoardClient;
	#liff?: LiffClient;
	constructor(base: BaseClient) {
		super();
		this.base = base;
	}

	get liff(): LiffClient {
		if (!this.#liff) this.#liff = createLiffClient(this);
		return this.#liff;
	}

	voomRest<T = unknown>(opts: VoomRestOptions): Promise<VoomRestResponse<T>> {
		return voomRest(this, opts);
	}

	#voom?: VoomClient;
	get voom(): VoomClient {
		if (!this.#voom) this.#voom = createVoomClient(this);
		return this.#voom;
	}

	/** Birthday Board APIs backed by the LINE Android BDB endpoints. */
	get birthdayBoard(): BirthdayBoardClient {
		if (!this.#birthdayBoard) {
			this.#birthdayBoard = createBirthdayBoardClient(this);
		}
		return this.#birthdayBoard;
	}

	#call?: CallClient;
	/** Call control-plane wrapper (#148 v3.0). Media plane TBD. */
	get call(): CallClient {
		if (!this.#call) this.#call = createCallClient(this);
		return this.#call;
	}

	/**
	 * Listens for events. Synchronous handler and decryption failures are logged
	 * and skip that event; stream failures are logged and stop that stream.
	 * Async event/log handlers must catch their own rejected promises.
	 * @param opts Options
	 * @returns TypedEventEmitter
	 */
	listen(opts: ListenOptions = {}): void {
		if (this.#listening) {
			throw new Error("listen: already listening");
		}
		this.#listening = true;
		const talk = opts.talk ?? true;
		const square = opts.square ?? true;
		const polling = this.base.createPolling();
		const signal = opts.signal;
		signal &&
			signal.addEventListener("abort", () => {
				this.#listening = false;
				this.base.push.opStream.close();
				this.base.push.sqStream.close();
				// The push connection and its reconnect loop otherwise keep the
				// process alive after listening ends (#266).
				polling.stopLegyPusher();
			});
		// Nothing awaits the loops below, so a throw from the event stream, from
		// decryptE2EEMessage or from one of the user's own listeners used to
		// surface as an unhandled rejection and take the host process down.
		// Catch per-event failures inside the loop, and terminal stream failures
		// outside it. A bad message must not disable subsequent event delivery.
		const reportListenFailure = (error: unknown) => {
			try {
				this.base.log("LegyPusherError", { error });
			} catch {
				// `log` fans out to user-supplied listeners. Letting one throw
				// here would put back the unhandled rejection this handler
				// exists to prevent.
			}
		};
		if (talk) {
			(async () => {
				for await (const event of polling.listenTalkEvents()) {
					try {
						// Cache first, so legacy listeners see post-apply state.
						const cached = this.#cache ? await this.#cache.applyTalkOperation(event) : undefined;
						this.emit("event", event);
						if (
							(event.type === "SEND_MESSAGE" || event.type === "RECEIVE_MESSAGE") &&
							event.message
						) {
							this.emit(
								"message",
								cached ??
									new TalkMessage({
										raw: await this.base.e2ee.decryptE2EEMessage(event.message),
										client: this,
									}),
							);
						} else if (
							event.message &&
							// 159: someone else edited a message in a chat we are in.
							(event.type === "NOTIFIED_EDIT_MESSAGE" ||
								// 158: we edited a message ourselves, synced from another
								// device. Both are surfaced for the same reason
								// SEND_MESSAGE and RECEIVE_MESSAGE both emit "message".
								event.type === "EDIT_MESSAGE")
						) {
							this.emit(
								"message:edit",
								cached ??
									new TalkMessage({
										raw: await this.base.e2ee.decryptE2EEMessage(event.message),
										client: this,
									}),
							);
						} else if (event.type === "NOTIFIED_RECEIVED_CALL") {
							this.emit("call:incoming", parseIncomingCall(event, this.base.profile?.mid));
						} else if (event.type === "CANCEL_CALL") {
							this.emit("call:cancel", parseCancelCall(event));
						}
					} catch (error) {
						reportListenFailure(error);
					}
				}
			})().catch(reportListenFailure);
		}
		if (square) {
			(async () => {
				for await (const event of polling.listenSquareEvents()) {
					try {
						const cachedSquare = this.#cache?.applySquareEvents([event], "myEvents");
						this.emit("square:event", event);
						const squareMessage =
							event.payload?.notificationMessage?.squareMessage ??
							event.payload?.receiveMessage?.squareMessage ??
							event.payload?.sendMessage?.squareMessage;
						if (
							(event.type === "NOTIFICATION_MESSAGE" ||
								event.type === "RECEIVE_MESSAGE" ||
								event.type === "SEND_MESSAGE") &&
							(cachedSquare?.[0] || squareMessage)
						) {
							this.emit(
								"square:message",
								cachedSquare?.[0] ??
									new SquareMessage({
										raw: squareMessage,
										client: this,
									}),
							);
						}
					} catch (error) {
						reportListenFailure(error);
					}
				}
			})().catch(reportListenFailure);
		}
	}

	/** Gets auth token for LINE. */
	get authToken(): string {
		const token = this.base.authToken;
		if (!token) throw new Error("authToken is not set (not logged in)");
		return token;
	}

	/**
	 * Sends a compact talk message through `/CA5` or `/ECA5`.
	 * When `e2ee` is omitted, LINE E2EE retry errors fall back to compact E2EE.
	 */
	sendCompactMessage(
		to: string,
		input: string | Omit<SendCompactMessageOptions, "to">,
	): Promise<CompactMessageResponse> {
		if (typeof input === "string") {
			return this.base.talk.sendCompactMessage({ to, text: input });
		}
		return this.base.talk.sendCompactMessage({ ...input, to });
	}

	/** Returns the signed-in user's own profile. */
	getMyProfile(): Promise<ProfileStruct> {
		return getMyProfile(this);
	}

	/**
	 * Updates one or more attributes on the signed-in user's profile.
	 * @example client.updateMyProfile({ statusMessage: "今日も頑張る" })
	 */
	updateMyProfile(update: MyProfileUpdate): Promise<void> {
		return updateMyProfile(this, update);
	}

	/** Convenience: rename the signed-in user. */
	updateMyDisplayName(displayName: string): Promise<void> {
		return updateMyProfile(this, { displayName });
	}

	/** Convenience: set the signed-in user's status message (ステメ). */
	updateMyStatusMessage(statusMessage: string): Promise<void> {
		return updateMyProfile(this, { statusMessage });
	}

	/**
	 * Uploads a new profile picture for the signed-in user (the avatar
	 * shown in chats).  Returns the OBS object id + hash.
	 */
	uploadMyProfileImage(data: Blob): Promise<{ objId: string; objHash: string }> {
		return uploadMyProfileImage(this, data);
	}

	/**
	 * Uploads a new profile background (the cover photo behind the
	 * profile picture on the user's profile page).
	 */
	uploadMyProfileBackground(data: Blob): Promise<{ objId: string; objHash: string }> {
		return uploadMyProfileBackground(this, data);
	}

	/**
	 * Fetches all chat rooms the user joined.
	 */
	async fetchJoinedChats(): Promise<Chat[]> {
		const joined = await this.base.talk.getAllChatMids({
			request: {
				withMemberChats: true,
			},
			syncReason: "INTERNAL",
		});
		const mids = joined.memberChatMids ?? [];
		// getChats rejects more than 100 MIDs per call with INVALID_LENGTH.
		const batchSize = 100;
		const out: Chat[] = [];
		const seen = new Set<string>();
		for (let i = 0; i < mids.length; i += batchSize) {
			const { chats } = await this.base.talk.getChats({
				chatMids: mids.slice(i, i + batchSize),
			});
			for (const raw of chats ?? []) {
				const chat = this.#cache ? this.#cache.chats._add(raw) : new Chat({ client: this, raw });
				if (!seen.has(chat.mid)) {
					seen.add(chat.mid);
					out.push(chat);
				}
			}
		}
		return out;
	}

	/** Fetches all friends. V3→V2→getUser fallback for #71. */
	async fetchUsers(): Promise<User[]> {
		const { userFriendMids } = await this.base.relation.getUserFriendIds({
			request: { blockStatus: "ALL" },
		});
		if (!userFriendMids?.length) return [];
		const batches: string[][] = [];
		const batchSize = 100;
		for (let i = 0; i < userFriendMids.length; i += batchSize) {
			batches.push(userFriendMids.slice(i, i + batchSize));
		}
		const materialize = (raw: GetContactV3ResponseStruct, partial?: boolean): User =>
			this.#cache
				? this.#cache.users._add(raw, { partial })
				: new User({ client: this, raw, partial });
		try {
			const out: User[] = [];
			for (const mids of batches) {
				const res = await this.base.relation.getContactsV3({ mids });
				out.push(...(res.responses ?? []).map((raw) => materialize(raw)));
			}
			if (out.length) return out;
			// Empty V3 response without an error: fall through to V2.
		} catch (e) {
			if (!isApiNotCapable(e)) throw e;
		}
		try {
			const out: User[] = [];
			for (const mids of batches) {
				const res2 = await this.base.talk.getContactsV2({ mids });
				// V2 returns { contacts: ThriftMap<mid, Contact> }; convert
				// the flat contact fields into the V3 detail shape. The
				// conversion has no friendDetail, so the result is partial
				// (isFriend/isFavorite are unknown, not false).
				for (const [mid, entry] of res2.contacts ?? []) {
					const contact = entry.contact ?? (entry as never);
					out.push(
						materialize(
							createRaw<GetContactV3ResponseStruct>("GetContactV3Response", {
								targetUserMid: mid,
								targetProfileDetail: {
									profileName: contact.displayName,
									picturePath: contact.picturePath,
									statusMessage: contact.statusMessage
										? { content: contact.statusMessage }
										: undefined,
								},
							}),
							true,
						),
					);
				}
			}
			// An empty V2 result is a result, not a reason to hammer the
			// already-incapable V3 API once per friend.
			return out;
		} catch (e) {
			if (!isApiNotCapable(e)) throw e;
		}
		const out: User[] = [];
		for (const mid of userFriendMids) {
			try {
				out.push(await this.getUser(mid));
			} catch {
				/* skip unreachable */
			}
		}
		return out;
	}

	/**
	 * Fetches all squares the user joined.
	 */
	async fetchJoinedSquares(): Promise<Square[]> {
		const joined = await continueRequest({
			handler: (arg) => this.base.square.getJoinedSquares(arg),
			arg: { limit: 100 },
		});
		const out: Square[] = [];
		const seen = new Set<string>();
		for (const raw of joined.squares ?? []) {
			const square = this.#cache
				? this.#cache.squares._add(raw)
				: new Square({ raw, client: this });
			if (!seen.has(square.mid)) {
				seen.add(square.mid);
				out.push(square);
			}
		}
		return out;
	}
	/**
	 * Fetches all square chats the user joined (all fetchMyEvents
	 * pages, deduplicated by squareChatMid).
	 */
	async fetchJoinedSquareChats(): Promise<SquareChat[]> {
		const out: SquareChat[] = [];
		const seen = new Set<string>();
		const seenTokens = new Set<string>();
		let continuationToken: string | undefined;
		for (let page = 0; page < 100; page++) {
			const response = await this.base.square.fetchMyEvents({
				limit: 200,
				continuationToken,
			});
			for (const event of response.events ?? []) {
				const chat = event.payload?.notifiedCreateSquareChatMember?.chat;
				if (!chat?.squareChatMid || seen.has(chat.squareChatMid)) continue;
				seen.add(chat.squareChatMid);
				out.push(
					this.#cache
						? this.#cache.squareChats._add(chat)
						: new SquareChat({ client: this, raw: chat }),
				);
			}
			const next = response.continuationToken || undefined;
			if (!next || seenTokens.has(next) || !response.events?.length) break;
			seenTokens.add(next);
			continuationToken = next;
		}
		return out;
	}

	/**
	 * Gets user by mid.
	 * @param mid User mid
	 * @returns User
	 */
	async getUser(mid: string): Promise<User> {
		if (this.#cache) return this.#cache.users.fetch(mid, { force: true });
		const res = await this.base.relation.getContactsV3({
			mids: [mid],
		});
		const raw = res.responses?.find((r) => r.targetUserMid === mid);
		if (!raw) throw new Error(`getUser: no contact returned for ${mid}`);
		return new User({
			client: this,
			raw,
			mid,
		});
	}

	/**
	 * Gets chat by mid.
	 * @param chatMid Chat mid
	 * @returns Chat
	 */
	async getChat(chatMid: string): Promise<Chat> {
		if (this.#cache) return this.#cache.chats.fetch(chatMid, { force: true });
		const raw = await this.base.talk.getChat({
			chatMid,
			withInvitees: true,
			withMembers: true,
		});
		if (!raw?.chatMid) throw new Error(`getChat: no chat returned for ${chatMid}`);
		return new Chat({ client: this, raw, mid: chatMid });
	}

	/**
	 * Gets square by mid.
	 * @param squareMid Square mid
	 * @returns Square
	 */
	async getSquare(squareMid: string): Promise<Square> {
		if (this.#cache) return this.#cache.squares.fetch(squareMid, { force: true });
		const raw = await this.base.square.getSquare({ squareMid });
		if (!raw.square) throw new Error(`getSquare: no square returned for ${squareMid}`);
		return new Square({ client: this, raw: raw.square, mid: squareMid });
	}

	/**
	 * Gets square by mid.
	 * @param squareChatMid Square chat mid
	 * @returns SquareChat
	 */
	async getSquareChat(squareChatMid: string): Promise<SquareChat> {
		if (this.#cache) return this.#cache.squareChats.fetch(squareChatMid, { force: true });
		const raw = await this.base.square.getSquareChat({ squareChatMid });
		if (!raw.squareChat) {
			throw new Error(`getSquareChat: no square chat returned for ${squareChatMid}`);
		}
		const chat = new SquareChat({ client: this, raw: raw.squareChat, mid: squareChatMid });
		chat._noteMyMemberMid(raw.squareChatMember?.squareMemberMid);
		return chat;
	}
}
