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
import { CachedManager } from "./manager.ts";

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
const SCHEMA_VERSION = 2;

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
	/** talk revision cursor (bigint as string in storage). */
	talkRevision?: bigint;
	/** fetchMyEvents continuation token. */
	squareContinuationToken?: string;

	constructor(client: Client, options: CacheOptions = {}) {
		this.#client = client;
		this.#storage = options.storage;
		this.#limit = options.messageLimitPerChat ?? 500;
		if (!Number.isInteger(this.#limit) || this.#limit < 0) {
			throw new TypeError("messageLimitPerChat must be a non-negative integer");
		}
		this.#onPersistError = options.onPersistError;

		// Persist the entity's current raw (post-merge) as a lossless
		// ThriftStruct envelope; restore goes through fromEnvelope.
		const persist =
			(store: string, meta: (raw: never) => Record<string, unknown> = () => ({})) =>
			async (entity: { raw: ThriftStructLike }) => {
				if (!this.#storage || this.#restoring) return;
				const raw = entity.raw;
				await this.#storage.putRecord(store, {
					key: this.#idOf(store, raw),
					raw: raw.$serialize(),
					...meta(raw as never),
				} as CacheRecord);
			};
		const deletePersist = (store: string) => async (id: string) => {
			await this.#storage?.deleteRecord(store, id);
		};

		this.users = new CachedManager<User, GetContactV3ResponseStruct>({
			idOf: (raw) => raw.targetUserMid ?? "",
			idOfEntity: (u) => u.mid,
			create: (raw, { partial }) => new User({ client, raw, partial }),
			patch: (u, raw, { partial }) => u._patch(raw, { partial }),
			isPartial: (u) => u.partial,
			onPersist: persist("users"),
			onDeletePersist: deletePersist("users"),
			onPersistError: (e) => this.#reportPersistError(e),
			fetchOne: async (mid) =>
				(await client.base.relation.getContactsV3({ mids: [mid] })).responses?.[0],
		});
		this.chats = new CachedManager<Chat, ChatStruct>({
			idOf: (raw) => raw.chatMid ?? "",
			idOfEntity: (c) => c.mid,
			create: (raw, { partial }) => new Chat({ client, raw, partial }),
			patch: (c, raw, { partial }) => c._patch(raw, { partial }),
			isPartial: (c) => c.partial,
			onPersist: persist("chats"),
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
			idOf: (raw) => `${raw.to ?? ""}:${raw.id ?? ""}`,
			idOfEntity: (m) => `${m.chatMid}:${m.id}`,
			create: (raw, { partial }) => new TalkMessage({ client, raw, partial }),
			patch: (m, raw, { partial }) => m._patch(raw, { partial }),
			isPartial: (m) => m.partial,
			onPersist: persist("messages", (raw: MessageStruct) => ({
				chatMid: raw.to ?? "",
				createdAt: Number(raw.createdTime ?? 0),
			})),
			onDeletePersist: deletePersist("messages"),
			onPersistError: (e) => this.#reportPersistError(e),
		});
		this.squares = new CachedManager<Square, SquareStruct>({
			idOf: (raw) => raw.mid ?? "",
			idOfEntity: (s) => s.mid,
			create: (raw, { partial }) => new Square({ client, raw, partial }),
			patch: (s, raw, { partial }) => s._patch(raw, { partial }),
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
			isPartial: (c) => c.partial,
			onPersist: persist("squareChats", (raw: SquareChatStruct) => ({
				squareMid: raw.squareMid,
			})),
			onDeletePersist: deletePersist("squareChats"),
			onPersistError: (e) => this.#reportPersistError(e),
			fetchOne: async (squareChatMid) =>
				(await client.base.square.getSquareChat({ squareChatMid })).squareChat,
		});
		this.squareMessages = new CachedManager<SquareMessage, SquareMessageStruct>({
			idOf: (raw) => `${raw.message?.to ?? ""}:${raw.message?.id ?? ""}`,
			idOfEntity: (m) => `${m.chatMid}:${m.id}`,
			create: (raw, { partial }) => new SquareMessage({ client, raw, partial }),
			patch: (m, raw, { partial }) => m._patch(raw, { partial }),
			isPartial: (m) => m.partial,
			onPersist: persist("squareMessages", (raw: SquareMessageStruct) => ({
				chatMid: raw.message?.to ?? "",
				createdAt: Number(raw.message?.createdTime ?? 0),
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
			// Only completed members reach onPersist (base class checks
			// isPartial); partials from getSquareChatMembers stay in
			// memory. Persist the entity's full raw, not the incoming
			// raw, which may be a chat-scoped patch.
			onPersist: async (member) => {
				if (!this.#storage || this.#restoring) return;
				await this.#storage.putRecord("squareMembers", {
					key: member.mid,
					raw: member.raw.$serialize(),
					squareMid: member.squareMid,
				} as CacheRecord);
			},
			onDeletePersist: deletePersist("squareMembers"),
			onPersistError: (e) => this.#reportPersistError(e),
			fetchOne: async (squareMemberMid) =>
				(await client.base.square.getSquareMember({ squareMemberMid })).squareMember,
			fetchMany: async (mids) => {
				const out: SquareMemberStruct[] = [];
				// getSquareMembers takes one mids list; batch to stay
				// within request limits.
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
	async #persistChatMeta(
		kind: string,
		mid: string,
		entity: { unreadCount: number; lastMessageAt: number },
	): Promise<void> {
		await this.#storage?.set(`cache:chatMeta:${kind}:${mid}`, {
			unreadCount: entity.unreadCount,
			lastMessageAt: entity.lastMessageAt,
		});
	}

	#idOf(store: string, raw: ThriftStructLike): string {
		switch (store) {
			case "users":
				return (raw as GetContactV3ResponseStruct).targetUserMid ?? "";
			case "chats":
				return (raw as ChatStruct).chatMid ?? "";
			case "messages": {
				const m = raw as MessageStruct;
				return `${m.to ?? ""}:${m.id ?? ""}`;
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
	 * Account check + restore + bootstrap.
	 * Account mismatch throws and leaves storage untouched.
	 */
	async init(options: CacheOptions = {}): Promise<void> {
		const mid = this.#client.base.profile?.mid;
		if (this.#storage) {
			if (!mid) {
				throw new Error(
					"cache storage requires a logged-in profile (account check); refusing to restore",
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
				for (const store of [
					"users",
					"chats",
					"messages",
					"squares",
					"squareChats",
					"squareMessages",
					"squareMembers",
				]) {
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
		const restored = await this.#restore();
		const bootstrapDone = this.#storage
			? (await this.#storage.get("cache:bootstrapComplete")) === true
			: false;
		if ((!restored || !bootstrapDone) && !options.skipBootstrap) {
			await this.bootstrap();
			await this.#storage?.set("cache:bootstrapComplete", true);
		}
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
			) => {
				for await (const record of this.#storage!.scan(store)) {
					try {
						const raw = fromEnvelope(record.raw as ThriftEnvelope) as unknown as R;
						const id = this.#idOf(
							store === "squareMembers" ? "squareMembers" : store,
							raw as ThriftStructLike,
						);
						// squareMembers idOf falls through to squareMessage shape; use raw mid there.
						const expected =
							store === "squareMembers"
								? ((raw as unknown as { squareMemberMid?: string }).squareMemberMid ?? "")
								: id;
						if (expected !== record.key) {
							throw new Error(
								`cache record key mismatch in ${store}: ${record.key} !== ${expected}`,
							);
						}
						manager._add(raw);
						count++;
					} catch (error) {
						// Quarantine one corrupt record instead of failing init.
						this.#reportPersistError(error);
						await this.#storage!.deleteRecord(store, record.key).catch(() => {});
						await this.#storage!.delete("cache:bootstrapComplete").catch(() => {});
					}
				}
			};
			await load("users", this.users);
			await load("chats", this.chats);
			await load("messages", this.messages);
			await load("squares", this.squares);
			await load("squareChats", this.squareChats);
			await load("squareMessages", this.squareMessages);
			// Only completed members were persisted, so restored
			// members are complete; partials are rebuilt on chat open.
			await load("squareMembers", this.squareMembers);
			const rev = await this.#storage.get("cache:talkRevision");
			if (typeof rev === "string" && /^\d+$/.test(rev)) this.talkRevision = BigInt(rev);
			const token = await this.#storage.get("cache:squareContinuation");
			if (typeof token === "string") this.squareContinuationToken = token;
			for (const [kind, manager] of [
				["talk", this.chats],
				["square", this.squareChats],
			] as const) {
				for (const [mid, chat] of manager.cache.entries()) {
					const meta = (await this.#storage.get(`cache:chatMeta:${kind}:${mid}`)) as
						| { unreadCount?: unknown; lastMessageAt?: unknown }
						| undefined;
					if (meta && typeof meta === "object") {
						if (typeof meta.unreadCount === "number") chat.unreadCount = meta.unreadCount;
						if (typeof meta.lastMessageAt === "number") chat.lastMessageAt = meta.lastMessageAt;
					}
				}
			}
		} finally {
			this.#restoring = false;
		}
		return count > 0;
	}

	/** Initial full fetch; only meaningful on empty cache. */
	async bootstrap(): Promise<void> {
		const client = this.#client;
		for (const chat of await client.fetchJoinedChats()) {
			this.chats._add(chat.raw);
		}
		for (const user of await client.fetchUsers()) {
			this.users._add(user.raw);
		}
		// Square list level: fetchMyEvents (NOTIFICATED latest only),
		// following the continuation token to the end (bounded, and a
		// repeated token stops the loop).
		let token: string | undefined;
		for (let page = 0; page < 100; page++) {
			const response = await client.base.square.fetchMyEvents({
				limit: 200,
				...(token ? { continuationToken: token } : {}),
			} as never);
			this.applySquareEvents(response.events ?? [], "myEvents");
			const next = response.continuationToken || undefined;
			if (next) {
				this.squareContinuationToken = next;
				await this.#storage?.set("cache:squareContinuation", next);
			}
			if (!next || next === token) break;
			token = next;
		}
		await this.flush();
	}

	/** Apply a talk operation idempotently. Returns the message if any. */
	async applyTalkOperation(event: Pb1_C13154r6Struct): Promise<TalkMessage | undefined> {
		const revision = event.revision;
		if (revision !== undefined && revision !== null) {
			const rev = BigInt(revision as bigint);
			if (this.talkRevision !== undefined && rev > this.talkRevision + 1n) {
				// Gap: caller should resync; still apply (idempotent).
				this.#client.emit("cache:gap", {
					expected: this.talkRevision + 1n,
					received: rev,
				});
			}
			if (this.talkRevision === undefined || rev > this.talkRevision) {
				this.talkRevision = rev;
				await this.#storage?.set("cache:talkRevision", String(rev));
			}
		}
		if (
			(event.type === "SEND_MESSAGE" ||
				event.type === "RECEIVE_MESSAGE" ||
				event.type === "EDIT_MESSAGE" ||
				event.type === "NOTIFIED_EDIT_MESSAGE") &&
			event.message
		) {
			const raw = await this.#client.base.e2ee.decryptE2EEMessage(event.message);
			const key = `${raw.to ?? ""}:${raw.id ?? ""}`;
			const isNew = !this.messages.has(key);
			const message = this.messages._add(raw);
			if (isNew && event.type === "RECEIVE_MESSAGE") {
				const chat = this.chats.get(raw.to ?? "");
				if (chat) {
					chat.unreadCount += 1;
					chat.lastMessageAt = Number(raw.createdTime ?? 0);
					void this.#track(this.#persistChatMeta("talk", raw.to ?? "", chat));
				}
			}
			await this.#evict(this.messages, raw.to ?? "");
			return message;
		}
		if (
			(event.type === "DESTROY_MESSAGE" || event.type === "NOTIFIED_DESTROY_MESSAGE") &&
			event.message
		) {
			// unsend: delete event fires before storage removal (_remove order).
			await this.messages._remove(`${event.message.to ?? ""}:${event.message.id ?? ""}`);
		}
		return undefined;
	}

	/**
	 * Apply square events. `myEvents` is list-level (NOTIFICATED latest,
	 * detail may be missing); `chatEvents` is the opened chat's history.
	 */
	applySquareEvents(
		events: Iterable<SquareEventStruct>,
		_source: "myEvents" | "chatEvents",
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
			this.#applySquareMemberEvent(payload);
			const squareMessage =
				payload.notificationMessage?.squareMessage ??
				payload.sendMessage?.squareMessage ??
				payload.receiveMessage?.squareMessage;
			if (squareMessage) {
				const key = `${squareMessage.message?.to ?? ""}:${squareMessage.message?.id ?? ""}`;
				const isNew = !this.squareMessages.has(key);
				out.push(this.squareMessages._add(squareMessage));
				if (isNew) {
					const chat = this.squareChats.get(squareMessage.message?.to ?? "");
					if (chat) {
						// NOTIFICATED and detailed delivery of the same message
						// must not double-count unread: only first sight counts.
						if (event.type === "NOTIFICATION_MESSAGE" || event.type === "RECEIVE_MESSAGE") {
							chat.unreadCount += 1;
						}
						chat.lastMessageAt = Number(squareMessage.message?.createdTime ?? 0);
						void this.#track(
							this.#persistChatMeta("square", squareMessage.message?.to ?? "", chat),
						);
					}
				}
				void this.#track(this.#evict(this.squareMessages, squareMessage.message?.to ?? ""));
			}
			if (payload.notifiedDestroyMessage) {
				const d = payload.notifiedDestroyMessage;
				void this.#track(
					this.squareMessages._remove(`${d.squareChatMid ?? ""}:${d.messageId ?? ""}`),
				);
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
		let continuationToken: string | undefined;
		do {
			const res = await this.#client.base.square.getSquareChatMembers({
				squareChatMid,
				continuationToken,
				limit: 100,
			});
			for (const raw of res.squareChatMembers ?? []) {
				const member = this.squareMembers._add(raw, { partial: true });
				member._noteChat(squareChatMid);
				// Chat-scoped raws carry no squareMid; seed it from the
				// cached chat when known (approve/block need it).
				member._noteSquare(this.squareChats.get(squareChatMid)?.squareMid ?? "");
				out.push(member);
			}
			continuationToken = res.continuationToken || undefined;
		} while (continuationToken);
		return out;
	}

	/** Apply the per-chat limit to every cached chat (restore/limit change). */
	async evictAllChats(): Promise<void> {
		const chatMids = new Set<string>();
		for (const key of this.messages.cache.keys()) chatMids.add(key.split(":")[0]);
		for (const mid of chatMids) await this.#evict(this.messages, mid);
		const squareMids = new Set<string>();
		for (const key of this.squareMessages.cache.keys()) squareMids.add(key.split(":")[0]);
		for (const mid of squareMids) await this.#evict(this.squareMessages, mid);
	}

	async #evict<T extends { chatMid: string; createdTime: number | bigint }>(
		manager: CachedManager<T, any>,
		chatMid: string,
	): Promise<void> {
		const prefix = `${chatMid}:`;
		const inChat = [...manager.cache.entries()]
			.filter(([key]) => key.startsWith(prefix))
			.sort((a, b) => Number(a[1].createdTime) - Number(b[1].createdTime));
		const excess = inChat.length - this.#limit;
		if (excess <= 0) return;
		const store = manager === (this.messages as unknown) ? "messages" : "squareMessages";
		for (const [key] of inChat.slice(0, excess)) {
			// Silent eviction: no delete event (not an unsend). Queued
			// puts for the key land first via the manager chain.
			await manager.flush();
			manager.cache.delete(key);
			await this.#storage?.deleteRecord(store, key);
		}
	}
}
