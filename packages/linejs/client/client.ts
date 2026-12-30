import type { BaseClient } from "../base/mod.ts";
import { Square, SquareChat } from "./features/square/mod.ts";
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
import type * as LINETypes from "@evex-dev/linejs-types";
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
export { Chat, Square, SquareChat, SquareMessage, TalkMessage, User };
export { buildTextDecorations, parseTextDecorations } from "./features/message/utils.ts";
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
	event: (event: LINETypes.Operation) => void;
	"square:message": (message: SquareMessage) => void;
	"square:event": (event: LINETypes.SquareEvent) => void;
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
	#listening = false;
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
						this.emit("event", event);
						if (event.type === "SEND_MESSAGE" || event.type === "RECEIVE_MESSAGE") {
							this.emit(
								"message",
								new TalkMessage({
									raw: await this.base.e2ee.decryptE2EEMessage(event.message),
									client: this,
								}),
							);
						} else if (
							// 159: someone else edited a message in a chat we are in.
							event.type === "NOTIFIED_EDIT_MESSAGE" ||
							// 158: we edited a message ourselves, synced from another
							// device. Both are surfaced for the same reason
							// SEND_MESSAGE and RECEIVE_MESSAGE both emit "message".
							event.type === "EDIT_MESSAGE"
						) {
							this.emit(
								"message:edit",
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
						if (event.type === "NOTIFICATION_MESSAGE") {
							this.emit(
								"square:message",
								new SquareMessage({
									raw: event.payload.notificationMessage.squareMessage,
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
	getMyProfile(): Promise<LINETypes.Profile> {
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
			out.push(...chats.map((raw) => new Chat({ client: this, raw })));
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
				out.push(...res.responses.map((raw) => new User({ client: this, raw })));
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
				// V2 returns { contacts: Record<mid, entry> }; shim to V3 shape.
				for (const [mid, entry] of Object.entries(res2.contacts ?? {})) {
					out.push(
						new User({
							client: this,
							raw: { ...(entry as object), targetUserMid: mid } as never,
						}),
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
		return joined.squares.map((raw) => new Square({ raw, client: this }));
	}
	/**
	 * Fetches all square chats the user joined.
	 */
	async fetchJoinedSquareChats(): Promise<SquareChat[]> {
		const squareChats: SquareChat[] = [];
		const seen = new Set<string>();
		const seenTokens = new Set<string>();
		let continuationToken: string | undefined;
		for (let page = 0; page < 100; page++) {
			const response = await this.base.square.fetchMyEvents({
				limit: 200,
				continuationToken,
			});
			for (const event of response.events) {
				const chat = event.payload.notifiedCreateSquareChatMember?.chat;
				if (!chat?.squareChatMid || seen.has(chat.squareChatMid)) continue;
				seen.add(chat.squareChatMid);
				squareChats.push(new SquareChat({ client: this, raw: chat }));
			}
			const next = response.continuationToken || undefined;
			if (!next || seenTokens.has(next) || !response.events.length) break;
			seenTokens.add(next);
			continuationToken = next;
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
		const raw = res.responses.find((r) => r.targetUserMid === mid);
		if (!raw) throw new Error(`getUser: no contact returned for ${mid}`);
		return new User({
			client: this,
			raw,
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
		if (!raw?.chatMid) throw new Error(`getChat: no chat returned for ${chatMid}`);
		return new Chat({ client: this, raw });
	}

	/**
	 * Gets square by mid.
	 * @param squareMid Square mid
	 * @returns Square
	 */
	async getSquare(squareMid: string): Promise<Square> {
		const raw = await this.base.square.getSquare({ squareMid });
		if (!raw.square) throw new Error(`getSquare: no square returned for ${squareMid}`);
		return new Square({ client: this, raw: raw.square });
	}

	/**
	 * Gets square by mid.
	 * @param squareChatMid Square chat mid
	 * @returns SquareChat
	 */
	async getSquareChat(squareChatMid: string): Promise<SquareChat> {
		const raw = await this.base.square.getSquareChat({ squareChatMid });
		if (!raw.squareChat) {
			throw new Error(`getSquareChat: no square chat returned for ${squareChatMid}`);
		}
		return new SquareChat({ client: this, raw: raw.squareChat });
	}
}
