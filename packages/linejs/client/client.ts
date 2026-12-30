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
	 * @default false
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
	chatUpdate: (oldChat: Chat, newChat: Chat, changed: ReadonlySet<string>) => void;
	userUpdate: (oldUser: User, newUser: User, changed: ReadonlySet<string>) => void;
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
	const msg = e instanceof Error ? e.message : String(e);
	return /API method not capable/i.test(msg);
}

export class Client extends TypedEventEmitter<ClientEvents> {
	readonly base: BaseClient;
	#cache?: ClientCache;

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
		if (this.#cache) {
			if (
				(options.storage !== undefined && options.storage !== this.#cache.storage) ||
				(options.messageLimitPerChat !== undefined &&
					options.messageLimitPerChat !== this.#cache.messageLimitPerChat)
			) {
				throw new Error("cache is already enabled with different options");
			}
			return this.#cache;
		}
		const cache = new ClientCache(this, options);
		cache.messages.on("create", (m) => this.emit("messageCreate", m));
		cache.messages.on("update", (o, n, changed) => this.emit("messageUpdate", o, n, changed));
		cache.messages.on("delete", (m) => this.emit("messageDelete", m));
		cache.chats.on("update", (o, n, changed) => this.emit("chatUpdate", o, n, changed));
		cache.users.on("update", (o, n, changed) => this.emit("userUpdate", o, n, changed));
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
		await cache.init(options);
		this.#cache = cache;
		this.emit("ready");
		return cache;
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
	listen(opts: ListenOptions = { talk: true, square: true }): void {
		const polling = this.base.createPolling();
		const signal = opts.signal;
		signal &&
			signal.addEventListener("abort", () => {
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
		if (opts.talk) {
			(async () => {
				for await (const event of polling.listenTalkEvents()) {
					try {
						this.emit("event", event);
						const cached = this.#cache ? await this.#cache.applyTalkOperation(event) : undefined;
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
		if (opts.square) {
			(async () => {
				for await (const event of polling.listenSquareEvents()) {
					try {
						this.emit("square:event", event);
						const cachedSquare = this.#cache?.applySquareEvents([event], "myEvents");
						const squareMessage = event.payload?.notificationMessage?.squareMessage;
						if (event.type === "NOTIFICATION_MESSAGE" && (cachedSquare?.[0] || squareMessage)) {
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
		// NOTE: client is constructed when logined, so authToken is not undefined.
		return this.base.authToken as string;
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
		for (let i = 0; i < mids.length; i += batchSize) {
			const { chats } = await this.base.talk.getChats({
				chatMids: mids.slice(i, i + batchSize),
			});
			out.push(...(chats ?? []).map((raw) => new Chat({ client: this, raw })));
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
		try {
			const out: User[] = [];
			for (const mids of batches) {
				const res = await this.base.relation.getContactsV3({ mids });
				out.push(...(res.responses ?? []).map((raw) => new User({ client: this, raw })));
			}
			return out;
		} catch (e) {
			if (!isApiNotCapable(e)) throw e;
		}
		try {
			const out: User[] = [];
			for (const mids of batches) {
				const res2 = await this.base.talk.getContactsV2({ mids });
				// V2 returns { contacts: ThriftMap<mid, Contact> }; convert
				// the flat contact fields into the V3 detail shape.
				for (const [mid, entry] of res2.contacts ?? []) {
					out.push(
						new User({
							client: this,
							raw: createRaw<GetContactV3ResponseStruct>("GetContactV3Response", {
								targetUserMid: mid,
								targetProfileDetail: {
									profileName: (entry as { displayName?: string }).displayName,
									picturePath: (entry as { picturePath?: string }).picturePath,
									statusMessage: (entry as { statusMessage?: string }).statusMessage
										? { content: (entry as { statusMessage?: string }).statusMessage }
										: undefined,
								},
							}),
						}),
					);
				}
			}
			if (out.length) return out;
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
		return (joined.squares ?? []).map((raw) => new Square({ raw, client: this }));
	}
	/**
	 * Fetches all square chats the user joined.
	 */
	async fetchJoinedSquareChats(): Promise<SquareChat[]> {
		const response = await this.base.square.fetchMyEvents({
			limit: 200,
		});
		const squareChats: SquareChat[] = [];
		for (const event of response.events ?? []) {
			const chat = event.payload?.notifiedCreateSquareChatMember?.chat;
			if (chat) {
				squareChats.push(new SquareChat({ client: this, raw: chat }));
			}
		}
		return squareChats;
	}

	/**
	 * Gets user by mid.
	 * @param mid User mid
	 * @returns User
	 */
	async getUser(mid: string): Promise<User> {
		const res = await this.base.relation.getContactsV3({
			mids: [mid],
		});
		const raw = res.responses?.[0];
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
		const raw = await this.base.talk.getChat({
			chatMid,
			withInvitees: true,
			withMembers: true,
		});
		if (!raw) throw new Error(`chat not found: ${chatMid}`);
		return new Chat({ client: this, raw });
	}

	/**
	 * Gets square by mid.
	 * @param squareMid Square mid
	 * @returns Square
	 */
	async getSquare(squareMid: string): Promise<Square> {
		const raw = await this.base.square.getSquare({ squareMid });
		return new Square({ client: this, raw: raw.square, mid: squareMid });
	}

	/**
	 * Gets square by mid.
	 * @param squareChatMid Square chat mid
	 * @returns SquareChat
	 */
	async getSquareChat(squareChatMid: string): Promise<SquareChat> {
		const raw = await this.base.square.getSquareChat({ squareChatMid });
		return new SquareChat({ client: this, raw: raw.squareChat, mid: squareChatMid });
	}
}
