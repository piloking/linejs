import type {
	ChatStruct,
	GetContactV3ResponseStruct,
	MessageStruct,
	Pb1_C13154r6Struct,
	SquareChatStruct,
	SquareEventPayloadStruct,
	SquareEventStruct,
	SquareMemberStruct,
	SquareMessageStruct,
	SquareStruct,
} from "@evex-dev/linejs-types/struct_types";
import { fromEnvelope, type ThriftEnvelope, type ThriftStructLike } from "../../base/thrift/mod.ts";
import type { CacheBaseStorage, CacheRecord } from "../../base/storage/cache.ts";
import { Chat } from "../features/chat/mod.ts";
import { SquareMessage, TalkMessage } from "../features/message/mod.ts";
import { Square, SquareChat } from "../features/square/mod.ts";
import {
	isSquareChatMemberRaw,
	SquareMember,
	type SquareMemberRaw,
} from "../features/square/member.ts";
import { SquareMemberManager } from "./square-member-manager.ts";
import { User } from "../features/user/mod.ts";
import type { Client } from "../client.ts";
import { createRaw } from "../struct-utils.ts";
import { CachedManager } from "./manager.ts";
import type { Collection } from "./collection.ts";

export interface CacheOptions {
	/** Persistence backend. Omit for memory-only cache. */
	storage?: CacheBaseStorage;
	/** Per-chat message retention. Default 500. */
	messageLimitPerChat?: number;
	/** Skip bootstrap fetch when storage is empty. Default false. */
	skipBootstrap?: boolean;
	/** Persistence failure sink. Default: client log event. */
	onPersistError?: (error: unknown) => void;
}

const ACCOUNT_KEY = "cache:accountMid";
const SCHEMA_KEY = "cache:schemaVersion";
// v3: talk message primary key is chatMid-based (DM fix, D-1) and
// records carry unread/lastMessageAt/syncToken/member-scope meta.
const SCHEMA_VERSION = 3;
const STORES = [
	"users",
	"chats",
	"messages",
	"squares",
	"squareChats",
	"squareMessages",
	"squareMembers",
] as const;

/**
 * Chat a talk message belongs to, seen from this account. Group/room
 * messages address the chat in `to`; DM messages address the other
 * party, so a received DM's chat is `from`, not `to` (which is me).
 */
export function talkMessageChatMid(raw: MessageStruct, myMid: string | undefined): string {
	if (raw.toType === "GROUP" || raw.toType === "ROOM") return raw.to ?? "";
	if (raw.from && raw.from !== myMid) return raw.from;
	return raw.to ?? "";
}

/**
 * Known gaps vs design: no chatCreate/userCreate/square create-update
 * events, no per-chat message index view, bootstrap does not fetch
 * messageBoxes/recent messages. enableCache().ready is not login ready.
 *
 * Client cache: Managers + optional persistence + sync application.
 * Opt-in via `client.enableCache()`. See CLIENT-CACHE-MANAGER-DESIGN.md.
 */
export class ClientCache {
	readonly users: CachedManager<User, GetContactV3ResponseStruct>;
	readonly chats: CachedManager<Chat, ChatStruct>;
	readonly messages: CachedManager<TalkMessage, MessageStruct>;
	readonly squares: CachedManager<Square, SquareStruct>;
	readonly squareChats: CachedManager<SquareChat, SquareChatStruct>;
	readonly squareMessages: CachedManager<SquareMessage, SquareMessageStruct>;
	readonly squareMembers: SquareMemberManager;

	#client: Client;
	#storage?: CacheBaseStorage;
	#limit: number;
	#onPersistError?: (error: unknown) => void;
	#pending = new Set<Promise<unknown>>();
	get storage(): CacheBaseStorage | undefined {
		return this.#storage;
	}
	get messageLimitPerChat(): number {
		return this.#limit;
	}
	#restoring = false;
	#initialized = false;
	#talkRevision?: bigint;
	#squareContinuationToken?: string;

	/** talk revision cursor (bigint as string in storage). */
	get talkRevision(): bigint | undefined {
		return this.#talkRevision;
	}
	/** fetchMyEvents continuation token. */
	get squareContinuationToken(): string | undefined {
		return this.#squareContinuationToken;
	}

	constructor(client: Client, options: CacheOptions = {}) {
		this.#client = client;
		this.#storage = options.storage;
		const limit = options.messageLimitPerChat ?? 500;
		if (!Number.isInteger(limit) || limit <= 0) {
			throw new RangeError(`messageLimitPerChat must be a positive integer: ${limit}`);
		}
		this.#limit = limit;
		this.#onPersistError = options.onPersistError;

		// Persist the entity's current raw (post-merge) as a lossless
		// ThriftStruct envelope; restore goes through fromEnvelope.
		// Meta carries non-raw state (unread, syncToken, member scope).
		const persist =
			(store: string, meta: (entity: never) => Record<string, unknown> = () => ({})) =>
			async (entity: { raw: ThriftStructLike }) => {
				if (!this.#storage || this.#restoring) return;
				const raw = entity.raw;
				await this.#storage.putRecord(store, {
					key: this.#idOf(store, raw),
					raw: raw.$serialize(),
					...meta(entity as never),
				} as CacheRecord);
			};
		const deletePersist = (store: string) => async (id: string) => {
			await this.#storage?.deleteRecord(store, id);
		};
		const chatMeta = (entity: Chat | SquareChat) => ({
			unreadCount: entity.unreadCount,
			lastMessageAt: entity.lastMessageAt,
			...(entity instanceof SquareChat && entity.syncToken ? { syncToken: entity.syncToken } : {}),
		});

		this.users = new CachedManager<User, GetContactV3ResponseStruct>({
			idOf: (raw) => raw.targetUserMid ?? "",
			idOfEntity: (u) => u.mid,
			create: (raw, { partial }) => new User({ client, raw, partial }),
			patch: (u, raw, { partial }) => u._patch(raw, { partial }),
			clone: (u) => u._clone(),
			isPartial: (u) => u.partial,
			onPersist: persist("users"),
			onDeletePersist: deletePersist("users"),
			onPersistError: (e) => this.#reportPersistError(e),
			fetchOne: async (mid) =>
				(await client.base.relation.getContactsV3({ mids: [mid] })).responses?.find(
					(r) => r.targetUserMid === mid,
				),
		});
		this.chats = new CachedManager<Chat, ChatStruct>({
			idOf: (raw) => raw.chatMid ?? "",
			idOfEntity: (c) => c.mid,
			create: (raw, { partial }) => new Chat({ client, raw, partial }),
			patch: (c, raw, { partial }) => c._patch(raw, { partial }),
			clone: (c) => c._clone(),
			isPartial: (c) => c.partial,
			onPersist: persist("chats", chatMeta),
			onDeletePersist: deletePersist("chats"),
			onPersistError: (e) => this.#reportPersistError(e),
			fetchOne: (chatMid) =>
				client.base.talk.getChat({
					chatMid,
					withInvitees: true,
					withMembers: true,
				}),
		});
		this.messages = new CachedManager<TalkMessage, MessageStruct>({
			idOf: (raw) => `${this.#talkChatMid(raw)}:${raw.id ?? ""}`,
			idOfEntity: (m) => `${m.chatMid}:${m.id}`,
			create: (raw, { partial }) => new TalkMessage({ client, raw, partial }),
			patch: (m, raw, { partial }) => m._patch(raw, { partial }),
			clone: (m) => m._clone(),
			isPartial: (m) => m.partial,
			onPersist: persist("messages", (entity: TalkMessage) => ({
				chatMid: entity.chatMid,
				createdAt: Number(entity.createdTime),
			})),
			onDeletePersist: deletePersist("messages"),
			onPersistError: (e) => this.#reportPersistError(e),
		});
		this.squares = new CachedManager<Square, SquareStruct>({
			idOf: (raw) => raw.mid ?? "",
			idOfEntity: (s) => s.mid,
			create: (raw, { partial }) => new Square({ client, raw, partial }),
			patch: (s, raw, { partial }) => s._patch(raw, { partial }),
			clone: (s) => s._clone(),
			isPartial: (s) => s.partial,
			onPersist: persist("squares"),
			onDeletePersist: deletePersist("squares"),
			onPersistError: (e) => this.#reportPersistError(e),
			fetchOne: async (squareMid) => (await client.base.square.getSquare({ squareMid })).square,
		});
		this.squareChats = new CachedManager<SquareChat, SquareChatStruct>({
			idOf: (raw) => raw.squareChatMid ?? "",
			idOfEntity: (c) => c.mid,
			create: (raw, { partial }) => new SquareChat({ client, raw, partial }),
			patch: (c, raw, { partial }) => c._patch(raw, { partial }),
			clone: (c) => c._clone(),
			isPartial: (c) => c.partial,
			onPersist: persist("squareChats", (entity: SquareChat) => ({
				squareMid: entity.squareMid,
				...chatMeta(entity),
			})),
			onDeletePersist: deletePersist("squareChats"),
			onPersistError: (e) => this.#reportPersistError(e),
			fetchOne: async (squareChatMid) => {
				const res = await client.base.square.getSquareChat({ squareChatMid });
				const existing = this.squareChats.get(squareChatMid);
				existing?._noteMyMemberMid(res.squareChatMember?.squareMemberMid);
				return res.squareChat;
			},
		});
		this.squareMessages = new CachedManager<SquareMessage, SquareMessageStruct>({
			idOf: (raw) => `${raw.message?.to ?? ""}:${raw.message?.id ?? ""}`,
			idOfEntity: (m) => `${m.chatMid}:${m.id}`,
			create: (raw, { partial }) => new SquareMessage({ client, raw, partial }),
			patch: (m, raw, { partial }) => m._patch(raw, { partial }),
			clone: (m) => m._clone(),
			isPartial: (m) => m.partial,
			onPersist: persist("squareMessages", (entity: SquareMessage) => ({
				chatMid: entity.chatMid,
				createdAt: Number(entity.createdTime),
			})),
			onDeletePersist: deletePersist("squareMessages"),
			onPersistError: (e) => this.#reportPersistError(e),
		});
		this.squareMembers = new SquareMemberManager({
			idOf: (raw) => raw.squareMemberMid ?? "",
			idOfEntity: (m) => m.mid,
			create: (raw, { partial }) =>
				isSquareChatMemberRaw(raw)
					? new SquareMember({ client, chatMember: raw, partial: true })
					: new SquareMember({ client, raw, partial }),
			patch: (m, raw, { partial }) => m._patch(raw, { partial }),
			clone: (m) => m._clone(),
			isPartial: (m) => m.partial,
			onPersist: async (member) => {
				if (!this.#storage || this.#restoring) return;
				await this.#storage.putRecord("squareMembers", {
					key: member.mid,
					raw: member.raw.$serialize(),
					squareMid: member.squareMid,
					...member._persistMeta(),
				} as CacheRecord);
			},
			onDeletePersist: deletePersist("squareMembers"),
			onPersistError: (e) => this.#reportPersistError(e),
			fetchOne: async (squareMemberMid) =>
				(await client.base.square.getSquareMember({ squareMemberMid })).squareMember,
			fetchMany: async (mids) => {
				const out: SquareMemberStruct[] = [];
				for (let i = 0; i < mids.length; i += 100) {
					const res = await client.base.square.getSquareMembers({
						request: { mids: mids.slice(i, i + 100) },
					});
					out.push(...(res.members?.values() ?? []));
				}
				return out;
			},
		});
	}

	#reportPersistError(error: unknown): void {
		if (this.#onPersistError) this.#onPersistError(error);
		else this.#client.base.log("cache", { type: "persistError", message: String(error) });
	}
	#track<T>(promise: Promise<T>): Promise<T> {
		this.#pending.add(promise);
		void promise
			.catch((e) => this.#reportPersistError(e))
			.finally(() => this.#pending.delete(promise));
		return promise;
	}
	/** Wait for queued persistence, eviction and square-event writes. */
	async flush(): Promise<void> {
		await Promise.allSettled([...this.#pending]);
		await Promise.all([
			this.users.flush(),
			this.chats.flush(),
			this.messages.flush(),
			this.squares.flush(),
			this.squareChats.flush(),
			this.squareMessages.flush(),
			this.squareMembers.flush(),
		]);
	}
	#talkChatMid(raw: MessageStruct): string {
		return talkMessageChatMid(raw, this.#client.base.profile?.mid);
	}

	#idOf(store: string, raw: ThriftStructLike): string {
		switch (store) {
			case "users":
				return (raw as GetContactV3ResponseStruct).targetUserMid ?? "";
			case "chats":
				return (raw as ChatStruct).chatMid ?? "";
			case "messages": {
				const m = raw as MessageStruct;
				return `${this.#talkChatMid(m)}:${m.id ?? ""}`;
			}
			case "squares":
				return (raw as SquareStruct).mid ?? "";
			case "squareChats":
				return (raw as SquareChatStruct).squareChatMid ?? "";
			default: {
				const m = raw as SquareMessageStruct;
				return `${m.message?.to ?? ""}:${m.message?.id ?? ""}`;
			}
		}
	}

	/**
	 * Account check + restore + bootstrap. Idempotent: a second call
	 * is a no-op. Account mismatch (or unknown account with storage)
	 * throws and leaves storage untouched.
	 */
	async init(options: CacheOptions = {}): Promise<void> {
		if (this.#initialized) return;
		const mid = this.#client.base.profile?.mid;
		if (this.#storage) {
			if (!mid) {
				throw new Error(
					"cache storage requires a logged-in profile (account check before restore)",
				);
			}
			const stored = await this.#storage.get(ACCOUNT_KEY);
			if (stored !== undefined && typeof stored !== "string") {
				throw new Error("cache storage account marker is corrupt; refusing to modify it");
			}
			if (typeof stored === "string" && stored !== mid) {
				throw new Error(
					`cache storage belongs to another account (${stored} !== ${mid}); refusing to modify it`,
				);
			}
			if (stored === undefined) await this.#storage.set(ACCOUNT_KEY, mid);
			const schema = await this.#storage.get(SCHEMA_KEY);
			if (schema !== SCHEMA_VERSION) {
				for (const store of STORES) {
					await this.#storage.clearStore(store);
				}
				// Cursors are cache state too: keeping them with empty
				// entities would make differential sync skip data.
				await this.#storage.delete("cache:talkRevision");
				await this.#storage.delete("cache:squareContinuation");
				await this.#storage.delete("cache:bootstrapComplete");
				await this.#storage.set(SCHEMA_KEY, SCHEMA_VERSION);
			}
		}
		await this.#restore();
		this.#initialized = true;
		if (!options.skipBootstrap) await this.bootstrap();
		await this.evictAllChats();
	}

	async #restore(): Promise<boolean> {
		if (!this.#storage) return false;
		this.#restoring = true;
		let count = 0;
		try {
			const load = async <T, R extends ThriftStructLike>(
				store: string,
				manager: CachedManager<T, R>,
				applyMeta?: (entity: T, record: CacheRecord) => void,
			) => {
				for await (const record of this.#storage!.scan(store)) {
					try {
						const raw = fromEnvelope(record.raw as ThriftEnvelope) as unknown as R;
						// squareMembers idOf falls through to squareMessage shape; use raw mid there.
						const expected =
							store === "squareMembers"
								? ((raw as unknown as { squareMemberMid?: string }).squareMemberMid ?? "")
								: this.#idOf(store, raw as ThriftStructLike);
						if (expected !== record.key) {
							throw new Error(
								`cache record key mismatch in ${store}: ${record.key} !== ${expected}`,
							);
						}
						const entity = manager._add(raw);
						applyMeta?.(entity, record);
						count++;
					} catch (error) {
						// Quarantine one corrupt record instead of failing init.
						this.#reportPersistError(error);
						await this.#storage!.deleteRecord(store, record.key).catch(() => {});
					}
				}
			};
			const chatMeta = (entity: Chat | SquareChat, record: CacheRecord) => {
				if (typeof record.unreadCount === "number") entity.unreadCount = record.unreadCount;
				if (typeof record.lastMessageAt === "number") {
					entity.lastMessageAt = record.lastMessageAt;
				}
				if (entity instanceof SquareChat && typeof record.syncToken === "string") {
					entity.syncToken = record.syncToken;
				}
			};
			await load("users", this.users);
			await load("chats", this.chats, chatMeta);
			await load("messages", this.messages);
			await load("squares", this.squares);
			await load("squareChats", this.squareChats, chatMeta);
			await load("squareMessages", this.squareMessages);
			await load("squareMembers", this.squareMembers, (member, record) => {
				const chatMembers = record.chatMembers as Record<string, ThriftEnvelope> | undefined;
				member._restoreStructs(
					Object.entries(chatMembers ?? {}).map(
						([mid, envelope]) => [mid, fromEnvelope(envelope)] as never,
					),
					record.relation ? (fromEnvelope(record.relation as ThriftEnvelope) as never) : undefined,
				);
				for (const mid of (record.chatMids as string[] | undefined) ?? []) {
					member._noteChat(mid);
				}
			});
			// Eviction also applies to restored state.
			for (const chatMid of this.#messageChatMids(this.messages)) {
				await this.#evict(this.messages, chatMid);
			}
			for (const chatMid of this.#messageChatMids(this.squareMessages)) {
				await this.#evict(this.squareMessages, chatMid);
			}
			const rev = await this.#storage.get("cache:talkRevision");
			if (typeof rev === "string" && /^\d+$/.test(rev)) this.#talkRevision = BigInt(rev);
			const token = await this.#storage.get("cache:squareContinuation");
			if (typeof token === "string") this.#squareContinuationToken = token;
		} finally {
			this.#restoring = false;
		}
		return count > 0;
	}

	#messageChatMids<T extends { chatMid: string }>(manager: {
		cache: Collection<string, T>;
	}): Set<string> {
		return new Set([...manager.cache.values()].map((m) => m.chatMid));
	}

	/**
	 * Differential bootstrap: joined chats/users/squares, message-box
	 * unread/last messages, and fetchMyEvents pages from the stored
	 * continuation token. Runs on every enableCache (not only on an
	 * empty cache) so offline changes are picked up; application is
	 * idempotent.
	 */
	async bootstrap(): Promise<void> {
		const client = this.#client;
		for (const chat of await client.fetchJoinedChats()) {
			this.chats._add(chat.raw, { partial: chat.partial });
		}
		for (const user of await client.fetchUsers()) {
			this.users._add(user.raw, { partial: user.partial });
		}
		if (typeof client.fetchJoinedSquares === "function") {
			for (const square of await client.fetchJoinedSquares()) {
				this.squares._add(square.raw, { partial: square.partial });
			}
		}
		await this.#bootstrapMessageBoxes();
		// Square list level: fetchMyEvents, all pages.
		let continuationToken = this.#squareContinuationToken;
		const seenTokens = new Set<string>();
		for (let page = 0; page < 100; page++) {
			const response = await client.base.square.fetchMyEvents({
				limit: 200,
				continuationToken,
			});
			this.applySquareEvents(response.events ?? [], "myEvents");
			const next = response.continuationToken || undefined;
			if (!next || seenTokens.has(next)) {
				continuationToken = next;
				break;
			}
			seenTokens.add(next);
			continuationToken = next;
			if (!response.events?.length) break;
		}
		if (continuationToken !== this.#squareContinuationToken) {
			this.#squareContinuationToken = continuationToken;
			if (continuationToken) {
				await this.#storage?.set("cache:squareContinuation", continuationToken);
			} else {
				await this.#storage?.delete("cache:squareContinuation");
			}
		}
	}

	async #bootstrapMessageBoxes(): Promise<void> {
		const talk = this.#client.base.talk as
			| { getMessageBoxes?: (arg: unknown) => Promise<unknown> }
			| undefined;
		if (!talk?.getMessageBoxes) return;
		const boxes = (await talk.getMessageBoxes({
			messageBoxListRequest: { lastMessagesPerMessageBoxCount: 1 },
		})) as {
			messageBoxes?: {
				id?: string;
				unreadCount?: bigint | number;
				lastMessages?: MessageStruct[];
			}[];
		};
		for (const box of boxes.messageBoxes ?? []) {
			if (!box.id) continue;
			const chat =
				this.chats.get(box.id) ??
				this.chats._add(createRaw<ChatStruct>("Chat", { chatMid: box.id }), { partial: true });
			if (box.unreadCount !== undefined) {
				chat.unreadCount = Number(box.unreadCount);
			}
			for (const raw of box.lastMessages ?? []) {
				const decrypted = raw.contentMetadata?.get("e2eeVersion")
					? await this.#client.base.e2ee.decryptE2EEMessage(raw)
					: raw;
				const message = this.messages._add(decrypted);
				chat.lastMessageAt = Math.max(chat.lastMessageAt, Number(message.createdTime));
			}
			this.chats._persist(chat);
		}
		await this.flush();
	}

	/** Apply a talk operation idempotently. Returns the message if any. */
	async applyTalkOperation(event: Pb1_C13154r6Struct): Promise<TalkMessage | undefined> {
		const revision =
			event.revision !== undefined && event.revision !== null
				? BigInt(event.revision as bigint)
				: undefined;
		if (
			revision !== undefined &&
			this.#talkRevision !== undefined &&
			revision > this.#talkRevision + 1n
		) {
			this.#client.emit("cache:gap", {
				expected: this.#talkRevision + 1n,
				received: revision,
			});
		}
		const result = await this.#applyTalkOperation(event);
		// Advance the cursor only after successful application, so a
		// decrypt/apply failure is retried instead of permanently lost.
		if (
			revision !== undefined &&
			(this.#talkRevision === undefined || revision > this.#talkRevision)
		) {
			this.#talkRevision = revision;
			await this.#storage?.set("cache:talkRevision", String(revision));
		}
		return result;
	}

	async #applyTalkOperation(event: Pb1_C13154r6Struct): Promise<TalkMessage | undefined> {
		if (
			(event.type === "SEND_MESSAGE" ||
				event.type === "RECEIVE_MESSAGE" ||
				event.type === "EDIT_MESSAGE" ||
				event.type === "NOTIFIED_EDIT_MESSAGE") &&
			event.message
		) {
			const isEdit = event.type === "EDIT_MESSAGE" || event.type === "NOTIFIED_EDIT_MESSAGE";
			const raw = await this.#client.base.e2ee.decryptE2EEMessage(event.message);
			const chatMid = this.#talkChatMid(raw);
			const key = `${chatMid}:${raw.id ?? ""}`;
			const isNew = !this.messages.has(key);
			if (isEdit && isNew) {
				// An edit for a message we never saw must not materialize
				// a lone edited copy in history.
				return undefined;
			}
			const message = this.messages._add(raw);
			const chat = this.#ensureChat(chatMid);
			const createdAt = Number(raw.createdTime ?? 0);
			if (createdAt > chat.lastMessageAt) chat.lastMessageAt = createdAt;
			if (
				isNew &&
				event.type === "RECEIVE_MESSAGE" &&
				raw.from !== this.#client.base.profile?.mid
			) {
				chat.unreadCount += 1;
			}
			this.chats._persist(chat);
			await this.#evict(this.messages, chatMid);
			return message;
		}
		if (
			(event.type === "DESTROY_MESSAGE" || event.type === "NOTIFIED_DESTROY_MESSAGE") &&
			event.message
		) {
			const chatMid = this.#talkChatMid(event.message);
			const key = `${chatMid}:${event.message.id ?? ""}`;
			const existing = this.messages.get(key);
			await this.messages._remove(key);
			const chat = this.chats.get(chatMid);
			if (chat && existing) {
				if (existing.authorMid !== this.#client.base.profile?.mid && chat.unreadCount > 0) {
					chat.unreadCount -= 1;
				}
				chat.lastMessageAt = this.#recomputeLastMessageAt(this.messages, chatMid);
				this.chats._persist(chat);
			}
			return undefined;
		}
		if (event.type === "SEND_CHAT_CHECKED" || event.type === "NOTIFIED_READ_MESSAGE") {
			// Own read sync from another device. param1 carries the chat
			// mid in the observed shape; only reset a known chat.
			for (const candidate of [event.param1, event.param2]) {
				const chat = candidate ? this.chats.get(candidate) : undefined;
				if (chat) {
					chat.unreadCount = 0;
					this.chats._persist(chat);
					break;
				}
			}
			return undefined;
		}
		if (
			(event.type === "UPDATE_CHAT" || event.type === "NOTIFIED_UPDATE_CHAT") &&
			event.param1 &&
			this.chats.has(event.param1)
		) {
			// Chat metadata changed; refetch in the background.
			void this.chats.fetch(event.param1, { force: true }).catch(() => {});
		}
		return undefined;
	}

	#ensureChat(chatMid: string): Chat {
		return (
			this.chats.get(chatMid) ??
			this.chats._add(createRaw<ChatStruct>("Chat", { chatMid }), { partial: true })
		);
	}

	#recomputeLastMessageAt<T extends { chatMid: string; createdTime: number | bigint }>(
		manager: { cache: Collection<string, T> },
		chatMid: string,
	): number {
		let max = 0;
		for (const message of manager.cache.values()) {
			if (message.chatMid === chatMid) {
				max = Math.max(max, Number(message.createdTime));
			}
		}
		return max;
	}

	/**
	 * Apply square events. `myEvents` is list-level (NOTIFICATED latest,
	 * detail may be missing); `chatEvents` is the opened chat's history
	 * (backlog there does not count as unread).
	 */
	applySquareEvents(
		events: Iterable<SquareEventStruct>,
		source: "myEvents" | "chatEvents",
	): SquareMessage[] {
		const out: SquareMessage[] = [];
		for (const event of events) {
			const payload = event.payload;
			if (!payload) continue;
			if (payload.notifiedCreateSquareChatMember) {
				const { chat, chatMember } = payload.notifiedCreateSquareChatMember;
				if (chat) this.squareChats._add(chat);
				if (chatMember) this.squareMembers._add(chatMember, { partial: true });
			}
			if (payload.notifiedUpdateSquare?.square) {
				this.squares._add(payload.notifiedUpdateSquare.square);
			}
			if (payload.notifiedUpdateSquareChat?.squareChat) {
				this.squareChats._add(payload.notifiedUpdateSquareChat.squareChat);
			}
			if (payload.notifiedDeleteSquareChat?.squareChat?.squareChatMid) {
				void this.squareChats
					._remove(payload.notifiedDeleteSquareChat.squareChat.squareChatMid)
					.catch(() => {});
			}
			if (payload.notificationSquareChatDelete?.squareChatMid) {
				void this.squareChats
					._remove(payload.notificationSquareChatDelete.squareChatMid)
					.catch(() => {});
			}
			if (payload.notificationSquareDelete?.squareMid) {
				void this.squares._remove(payload.notificationSquareDelete.squareMid).catch(() => {});
			}
			if (payload.notifiedMarkAsRead?.squareChatMid) {
				const chat = this.squareChats.get(payload.notifiedMarkAsRead.squareChatMid);
				if (
					chat &&
					(chat.isOpen ||
						(chat.myMemberMid !== undefined &&
							payload.notifiedMarkAsRead.sMemberMid === chat.myMemberMid))
				) {
					chat.unreadCount = 0;
					this.squareChats._persist(chat);
				}
			}
			this.#applySquareMemberEvent(payload);
			const squareMessage =
				payload.notificationMessage?.squareMessage ??
				payload.sendMessage?.squareMessage ??
				payload.receiveMessage?.squareMessage ??
				payload.mutateMessage?.squareMessage;
			if (squareMessage) {
				const chatMid = squareMessage.message?.to ?? "";
				const key = `${chatMid}:${squareMessage.message?.id ?? ""}`;
				const isNew = !this.squareMessages.has(key);
				const message = this.squareMessages._add(squareMessage);
				out.push(message);
				const chat = this.squareChats.get(chatMid);
				if (chat) {
					const createdAt = Number(squareMessage.message?.createdTime ?? 0);
					if (createdAt > chat.lastMessageAt) chat.lastMessageAt = createdAt;
					if (
						isNew &&
						source === "myEvents" &&
						!chat.isOpen &&
						(event.type === "NOTIFICATION_MESSAGE" || event.type === "RECEIVE_MESSAGE")
					) {
						chat.unreadCount += 1;
					}
					this.squareChats._persist(chat);
				}
				void this.#track(this.#evict(this.squareMessages, chatMid));
			}
			if (payload.notifiedDestroyMessage) {
				const d = payload.notifiedDestroyMessage;
				const chatMid = d.squareChatMid ?? "";
				const key = `${chatMid}:${d.messageId ?? ""}`;
				const existing = this.squareMessages.get(key);
				void this.#track(
					this.squareMessages._remove(key).then(() => {
						const chat = this.squareChats.get(chatMid);
						if (chat && existing) {
							if (chat.unreadCount > 0) chat.unreadCount -= 1;
							chat.lastMessageAt = this.#recomputeLastMessageAt(this.squareMessages, chatMid);
							this.squareChats._persist(chat);
						}
					}),
				);
			}
			if (payload.notifiedUpdateMessageStatus?.squareChatMid) {
				// Message status (read/destroyed) changed; if it names a
				// cached message, drop it when the status says destroyed
				// is not distinguishable here, so only refresh unread
				// bookkeeping via lastMessageAt recompute.
				const chat = this.squareChats.get(payload.notifiedUpdateMessageStatus.squareChatMid);
				if (chat) {
					chat.lastMessageAt = Math.max(
						chat.lastMessageAt,
						this.#recomputeLastMessageAt(this.squareMessages, chat.mid),
					);
				}
			}
		}
		return out;
	}

	/**
	 * Member events: patch cached members only. Events for members not
	 * in cache are dropped (they are rebuilt as partials on chat open
	 * and completed on demand), so a large Square does not fill the
	 * cache/storage from list-level events alone. Creation of my own
	 * member is the exception: it arrives complete and is kept.
	 */
	#applySquareMemberEvent(payload: SquareEventPayloadStruct): void {
		const patchIfCached = (raw: SquareMemberRaw | undefined) => {
			if (raw?.squareMemberMid && this.squareMembers.has(raw.squareMemberMid)) {
				this.squareMembers._add(raw);
			}
		};
		if (payload.notifiedCreateSquareMember?.squareMember) {
			this.squareMembers._add(payload.notifiedCreateSquareMember.squareMember);
		}
		patchIfCached(payload.notifiedUpdateSquareMember?.squareMember);
		patchIfCached(payload.notifiedUpdateSquareMemberProfile?.squareMember);
		patchIfCached(payload.notifiedJoinSquareChat?.joinedMember);
		patchIfCached(payload.notifiedLeaveSquareChat?.squareMember);
		for (const kickee of payload.notifiedKickoutFromSquare?.kickees ?? []) {
			patchIfCached(kickee);
		}
		patchIfCached(payload.notifiedUpdateSquareChatMember?.squareChatMember);
		const relation = payload.notifiedUpdateSquareMemberRelation;
		if (relation?.targetSquareMemberMid && relation.squareMemberRelation) {
			this.squareMembers._patchRelation(
				relation.targetSquareMemberMid,
				relation.squareMemberRelation,
			);
		}
	}

	/**
	 * Fetches all chat members and puts them in the Manager as
	 * partials: `getSquareChatMembers` entries are treated as
	 * membership-level data, so they neither complete a member nor
	 * get persisted. Completion (and persistence) happens via
	 * `member.fetch()` / Manager `fetch`. Already-complete members
	 * keep their full data and only gain the chat association.
	 */
	async fetchSquareChatMembers(squareChatMid: string): Promise<SquareMember[]> {
		const out: SquareMember[] = [];
		const seen = new Set<string>();
		let continuationToken: string | undefined;
		const seenTokens = new Set<string>();
		do {
			const res = await this.#client.base.square.getSquareChatMembers({
				squareChatMid,
				continuationToken,
				limit: 100,
			});
			for (const raw of res.squareChatMembers ?? []) {
				const member = this.squareMembers._add(raw, { partial: true });
				this.squareMembers._noteMembership(
					member,
					squareChatMid,
					this.squareChats.get(squareChatMid)?.squareMid ?? "",
				);
				if (!seen.has(member.mid)) {
					seen.add(member.mid);
					out.push(member);
				}
			}
			continuationToken = res.continuationToken || undefined;
			if (continuationToken && seenTokens.has(continuationToken)) break;
			if (continuationToken) seenTokens.add(continuationToken);
		} while (continuationToken);
		return out;
	}

	/** Apply the per-chat limit to every cached chat (restore/limit change). */
	async evictAllChats(): Promise<void> {
		for (const mid of this.#messageChatMids(this.messages)) {
			await this.#evict(this.messages, mid);
		}
		for (const mid of this.#messageChatMids(this.squareMessages)) {
			await this.#evict(this.squareMessages, mid);
		}
	}

	/** Evicts oldest talk messages of a chat beyond the retention limit. */
	async evictMessages(chatMid: string): Promise<void> {
		await this.#evict(this.messages, chatMid);
	}

	async #evict<T extends { chatMid: string; createdTime: number | bigint }>(
		manager: { cache: Collection<string, T>; _evict(id: string): Promise<void> },
		chatMid: string,
	): Promise<void> {
		const inChat = [...manager.cache.entries()]
			.filter(([, m]) => m.chatMid === chatMid)
			.sort((a, b) => {
				const byTime = Number(a[1].createdTime) - Number(b[1].createdTime);
				return byTime !== 0 ? byTime : a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
			});
		const excess = inChat.length - this.#limit;
		if (excess <= 0) return;
		for (const [key] of inChat.slice(0, excess)) {
			// Silent eviction: no delete event (not an unsend), but the
			// storage delete is serialized with persists for the key.
			await manager._evict(key);
		}
	}
}
