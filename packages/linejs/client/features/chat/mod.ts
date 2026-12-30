import type { Client } from "../../mod.ts";
import type * as line from "@evex-dev/linejs-types";
import type {
	ChatRoomBGMStruct,
	ChatStruct,
	MessageBoxV2MessageIdStruct,
	MessageStruct,
	Pb1_J5Struct,
	Pb1_M3Struct,
	Pb1_ZcStruct,
} from "@evex-dev/linejs-types/struct_types";
import {
	createRaw,
	diffProps,
	hasFieldBeyond,
	mergeStructFields,
	replaceStruct,
	snapshotProps,
} from "../../struct-utils.ts";
import { TalkMessage } from "../message/talk.ts";
import type {
	CompactMessageResponse,
	SendCompactMessageOptions,
} from "../../../base/service/talk/mod.ts";

export interface ChatInit {
	client: Client;
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: ChatStruct;
	/** Chat mid. Required when `raw` is omitted; defaults to `raw.chatMid`. */
	mid?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
}

export interface ChatPatchOptions {
	/**
	 * Field-merge into the current raw (fields absent in the
	 * new raw keep their old values) instead of replacing it wholesale.
	 * Chat raws differ in completeness by fetch path (e.g. `getChats`
	 * may omit the member list), so merging is the default.
	 * @default true
	 */
	merge?: boolean;
	/**
	 * Force the partial flag after patching. Defaults to clearing it when
	 * the new raw carries any field beyond the chat mid.
	 */
	partial?: boolean;
}

/** Utilization-type properties tracked for `_patch` change detection. */
const CHAT_PROPS = [
	"partial",
	"name",
	"picturePath",
	"createdTime",
	"notificationDisabled",
	"favoriteTimestamp",
	"memberMids",
	"inviteeMids",
	"creatorMid",
	"lastMessageAt",
	"unreadCount",
] as const;

/**
 * Talk chat(group) class (not a OpenChat)
 */
export class Chat {
	#client: Client;
	raw: ChatStruct;
	readonly mid: string;
	#partial: boolean;
	#lastMessageAt = 0;
	#unreadCount = 0;
	constructor(init: ChatInit) {
		this.#client = init.client;
		this.mid = init.mid ?? init.raw?.chatMid ?? "";
		this.raw = init.raw ?? createRaw<ChatStruct>("Chat", { chatMid: this.mid });
		this.#partial = init.partial ?? init.raw === undefined;
	}

	/** ID-only partial instance; complete it with {@link fetch} or `_patch`. */
	static partial(client: Client, mid: string): Chat {
		return new Chat({ client, mid, partial: true });
	}

	/**
	 * `true` while only the mid is known. Utilization getters return
	 * defaults (`""`/`0`/`false`/`[]`) instead of `undefined` either way:
	 * absorbing raw optionality is the client layer's job.
	 */
	get partial(): boolean {
		return this.#partial;
	}

	/** Chat name, `""` when unknown (partial or unset). */
	get name(): string {
		return this.raw.chatName ?? "";
	}
	set name(name: string) {
		this.raw.chatName = name;
	}

	get picturePath(): string {
		return this.raw.picturePath ?? "";
	}

	get createdTime(): number | bigint {
		return this.raw.createdTime ?? 0;
	}

	get notificationDisabled(): boolean {
		return this.raw.notificationDisabled ?? false;
	}

	get favoriteTimestamp(): number | bigint {
		return this.raw.favoriteTimestamp ?? 0;
	}

	/** Group member mids, `[]` when the raw carries no member list. */
	get memberMids(): string[] {
		return [...(this.raw.extra?.groupExtra?.memberMids?.keys() ?? [])];
	}

	/** Invited (not yet joined) mids, `[]` when unknown. */
	get inviteeMids(): string[] {
		return [...(this.raw.extra?.groupExtra?.inviteeMids?.keys() ?? [])];
	}

	get creatorMid(): string {
		return this.raw.extra?.groupExtra?.creator ?? "";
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
	_patch(raw: ChatStruct, options: ChatPatchOptions = {}): Set<string> {
		const before = snapshotProps(this, CHAT_PROPS);
		this.raw = options.merge === false ? replaceStruct(raw) : mergeStructFields(this.raw, raw);
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (hasFieldBeyond(raw, "chatMid")) {
			this.#partial = false;
		}
		return diffProps(before, snapshotProps(this, CHAT_PROPS));
	}

	/**
	 * Fetches the full chat struct and patches this instance in place,
	 * completing a partial. Returns `this`.
	 */
	async fetch(): Promise<Chat> {
		const raw = await this.#client.base.talk.getChat({
			chatMid: this.mid,
			withInvitees: true,
			withMembers: true,
		});
		if (!raw) throw new Error(`chat not found: ${this.mid}`);
		this._patch(raw, { partial: false });
		return this;
	}

	/**
	 * Sends message to the chat(group).
	 */
	async sendMessage(
		input:
			| string
			| {
					text?: string;
					/**
					 * If true, end2end encryption will be enabled.
					 * @default true
					 */
					e2ee?: boolean;
					/**
					 * Related message mid. This is used for reply.
					 */
					relatedMessageId?: string;

					contentType?: line.ContentType;
					contentMetadata?: Record<string, string>;
					location?: line.Location;
					chunk?: string[];
			  },
	): Promise<TalkMessage> {
		if (typeof input === "string") {
			return this.sendMessage({ text: input });
		}
		const sent = await this.#client.base.talk.sendMessage({
			to: this.mid,
			text: input.text,
			e2ee: input.e2ee !== false, // undefined -> true
			chunks: input.chunk,
			contentMetadata: input.contentMetadata,
			contentType: input.contentType,
			relatedMessageId: input.relatedMessageId,
			location: input.location,
		});
		const raw = replaceStruct(sent as MessageStruct);
		raw.to = this.mid;
		return TalkMessage.fromRawTalk(raw, this.#client);
	}

	/**
	 * Sends a compact talk message through `/CA5` or `/ECA5`.
	 */
	sendCompactMessage(
		input: string | Omit<SendCompactMessageOptions, "to">,
	): Promise<CompactMessageResponse> {
		if (typeof input === "string") {
			return this.#client.base.talk.sendCompactMessage({
				to: this.mid,
				text: input,
			});
		}
		return this.#client.base.talk.sendCompactMessage({
			...input,
			to: this.mid,
		});
	}

	/**
	 * @description Update chat(group) status.
	 */
	async updateChat(options: {
		chat: Partial<line.Chat>;
		updatedAttribute: line.Pb1_O2;
	}): Promise<Pb1_ZcStruct> {
		return await this.#client.base.talk.updateChat({
			request: {
				updatedAttribute: options.updatedAttribute,
				chat: options.chat,
				reqSeq: await this.#client.base.getReqseq(),
			},
		});
	}

	/**
	 * @description Update chat(group) name.
	 */
	public async updateName(name: string): Promise<Pb1_ZcStruct> {
		return await this.updateChat({
			chat: { chatName: name },
			updatedAttribute: "NAME",
		});
	}

	/**
	 * @description Invite user.
	 */
	public async invite(mids: string[]): Promise<Pb1_J5Struct> {
		return await this.#client.base.talk.inviteIntoChat({
			targetUserMids: mids,
			chatMid: this.mid,
		});
	}

	/**
	 * @description Kickout user.
	 */
	public kick(mid: string): Promise<Pb1_M3Struct> {
		return this.#client.base.talk.deleteOtherFromChat({
			request: {
				targetUserMids: [mid],
				chatMid: this.mid,
			},
		});
	}
	/**
	 * @description Leave chat.
	 */
	public leave(): Promise<Pb1_M3Struct> {
		return this.#client.base.talk.deleteSelfFromChat({
			request: {
				chatMid: this.mid,
			},
		});
	}

	/**
	 * Fetches messages from the chat(group).
	 *
	 * @param limit The number of messages to fetch. Defaults to 10.
	 * @returns A promise that resolves to an array of TalkMessage instances.
	 */
	async fetchMessages(limit: number = 10): Promise<TalkMessage[]> {
		const boxes = await this.#client.base.talk.getMessageBoxes({
			messageBoxListRequest: {},
		});
		const box = boxes.messageBoxes?.find((box) => box.id === this.mid);
		if (!box) {
			throw new Error("Message box not found.");
		}
		const messages = await this.#client.base.talk.getPreviousMessagesV2WithRequest({
			request: {
				messageBoxId: box.id,
				endMessageId: {
					messageId: box.lastDeliveredMessageId?.messageId,
					deliveredTime: box.lastDeliveredMessageId?.deliveredTime,
				},
				messagesCount: limit,
			},
		});

		return await Promise.all(
			messages.map((message) => TalkMessage.fromRawTalk(message, this.#client)),
		);
	}

	/**
	 * Fetches a page of messages older than the oldest known one.
	 *
	 * Single-shot replacement for the removed `messageFetcher()`:
	 * no cursor object is kept. With the cache enabled, paging starts
	 * from the oldest cached message of this chat and the fetched page
	 * is added to the Manager (so the next call continues further back,
	 * also across restarts when persisted). Without the cache (or with
	 * nothing cached for this chat yet) it starts from the message
	 * box's last delivered message and keeps no cursor.
	 *
	 * @param limit The number of messages to fetch. Defaults to 10.
	 * @returns The fetched page, newest first. Empty at end of history.
	 */
	async fetchOlderMessages(limit: number = 10): Promise<TalkMessage[]> {
		const cache = this.#client.cache;
		let endMessageId: MessageBoxV2MessageIdStruct | undefined;
		if (cache) {
			// Oldest cached message of this chat is the paging cursor.
			let oldest: TalkMessage | undefined;
			for (const message of cache.messages.cache.values()) {
				if (message.chatMid !== this.mid || !message.id || !message.deliveredTime) {
					continue;
				}
				if (
					!oldest ||
					BigInt(message.deliveredTime) < BigInt(oldest.deliveredTime) ||
					(BigInt(message.deliveredTime) === BigInt(oldest.deliveredTime) &&
						BigInt(message.id) < BigInt(oldest.id))
				) {
					oldest = message;
				}
			}
			if (oldest) {
				// Message ids are 64-bit values far beyond
				// Number.MAX_SAFE_INTEGER; parseInt silently rounds them
				// and corrupts the pagination cursor.
				endMessageId = createRaw<MessageBoxV2MessageIdStruct>("MessageBoxV2MessageId", {
					deliveredTime: oldest.deliveredTime,
					messageId: BigInt(oldest.id),
				});
			}
		}
		if (!endMessageId) {
			const boxes = await this.#client.base.talk.getMessageBoxes({
				messageBoxListRequest: {},
			});
			const box = boxes.messageBoxes?.find((box) => box.id === this.mid);
			if (!box) {
				throw new Error("Message box not found.");
			}
			endMessageId =
				box.lastDeliveredMessageId ??
				createRaw<MessageBoxV2MessageIdStruct>("MessageBoxV2MessageId");
		}
		const messages = await this.#client.base.talk.getPreviousMessagesV2WithRequest({
			request: {
				messageBoxId: this.mid,
				endMessageId,
				messagesCount: limit,
			},
		});
		if (cache) {
			const result: TalkMessage[] = [];
			for (const raw of messages) {
				const decrypted = raw.contentMetadata?.get("e2eeVersion")
					? await this.#client.base.e2ee.decryptE2EEMessage(raw)
					: raw;
				result.push(cache.messages._add(decrypted));
			}
			return result;
		}
		return await Promise.all(
			messages.map((message) => TalkMessage.fromRawTalk(message, this.#client)),
		);
	}

	/**
	 * Fetches the BGM (chat background music) currently set on this chat,
	 * or `undefined` if none is set.
	 *
	 * Backed by `Talk.getChatRoomBGMs`, which is a batch RPC; this is the
	 * single-chat convenience.
	 */
	async getBgm(): Promise<ChatRoomBGMStruct | undefined> {
		const res = await this.#client.base.talk.getChatRoomBGMs({
			chatRoomMids: [this.mid],
		});
		return res?.get(this.mid);
	}

	/**
	 * Sets (or clears) the BGM on this chat.  Pass a string `bgmInfo` to
	 * set, or `null` to clear.  The `bgmInfo` encoding (LINE MUSIC track
	 * id etc.) is opaque to linejs and is round-tripped to the server as-
	 * is.
	 */
	async setBgm(bgmInfo: string | null): Promise<ChatRoomBGMStruct> {
		return await this.#client.base.talk.updateChatRoomBGM({
			reqSeq: await this.#client.base.getReqseq(),
			chatRoomMid: this.mid,
			chatRoomBGMInfo: bgmInfo ?? "",
		});
	}
}
