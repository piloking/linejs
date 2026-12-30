import type { Location, MessageReactionType } from "@evex-dev/linejs-types/plain";
import type {
	ContentType,
	MessageStruct,
	ReactionStruct,
} from "@evex-dev/linejs-types/struct_types";
import type { ThriftMapLike } from "../../../base/thrift/mod.ts";
import {
	assertRawId,
	createRaw,
	diffProps,
	emptyContentMetadata,
	mergeStructFields,
	replaceStruct,
	snapshotProps,
} from "../../struct-utils.ts";
import type { Client } from "../../client.ts";

import type { ContactMeta, FlexMeta, MentionMeta } from "./internal-types.ts";
import type { DecorationsData, MentionTarget, Mid } from "./types.ts";
import { collectEmojiURLs as collectEmojiURLsFromMetadata, parseTextDecorations } from "./utils.ts";
import { InternalError } from "../../../base/core/mod.ts";

export interface TalkMessageInit {
	client: Client;
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: MessageStruct;
	/** Message id. Required when `raw` is omitted; defaults to `raw.id`. */
	id?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
}

export interface TalkMessagePatchOptions {
	/**
	 * Field-merge into the current raw instead of replacing it.
	 * Messages are replaced wholesale by default: a newer copy of the
	 * same message is complete, and fields it omits (e.g. `text` after
	 * unsend) must not linger.
	 * @default false
	 */
	merge?: boolean;
	/**
	 * Force the partial flag after patching. Defaults to clearing it when
	 * the new raw carries any field beyond the message id.
	 */
	partial?: boolean;
}

/** Utilization-type properties tracked for `_patch` change detection. */
const TALK_MESSAGE_PROPS = [
	"partial",
	"authorMid",
	"chatMid",
	"text",
	"contentType",
	"createdTime",
	"deliveredTime",
	"contentMetadata",
	"relatedMessageId",
	"reactions",
	"isEdited",
	"updatedTime",
] as const;

const hasContents = ["IMAGE", "VIDEO", "AUDIO", "FILE"];

export class TalkMessage {
	#client: Client;
	raw: MessageStruct;
	#partial: boolean;
	readonly #id: string;

	readonly isSquare = false;
	readonly isTalk = true;

	constructor(init: TalkMessageInit) {
		this.#client = init.client;
		this.#id = init.id ?? init.raw?.id ?? "";
		assertRawId("TalkMessage", this.#id, init.raw?.id);
		this.raw = init.raw
			? replaceStruct(init.raw)
			: createRaw<MessageStruct>("Message", { id: this.#id });
		if (!this.raw.id && this.#id) this.raw.id = this.#id;
		this.#partial = init.partial ?? !TalkMessage.#isCompleteRaw(init.raw);
	}

	static #isCompleteRaw(raw: MessageStruct | undefined): boolean {
		return !!(
			raw?.contentType &&
			raw.createdTime &&
			(raw.text !== undefined || (raw.to && raw.from))
		);
	}

	/** Snapshot copy for Manager `update` old-values. */
	_clone(): TalkMessage {
		return new TalkMessage({
			client: this.#client,
			raw: replaceStruct(this.raw),
			id: this.#id,
			partial: this.#partial,
		});
	}

	/** ID-only partial instance; complete it via `_patch`. */
	static partial(client: Client, id: string): TalkMessage {
		return new TalkMessage({ client, id, partial: true });
	}

	/**
	 * `true` while only the id is known. Utilization getters return
	 * defaults (`""`/`0`/`{}`/`[]`) instead of `undefined` either way:
	 * absorbing raw optionality is the client layer's job.
	 */
	get partial(): boolean {
		return this.#partial;
	}

	/** Message id, `""` when unknown. */
	get id(): string {
		return this.#id;
	}

	/**
	 * Applies a new raw struct to this instance in place (identity is
	 * preserved for cache Managers; wholesale replacement by default)
	 * and returns the set of utilization-type property names whose
	 * values changed.
	 */
	_patch(raw: MessageStruct, options: TalkMessagePatchOptions = {}): Set<string> {
		assertRawId("TalkMessage", this.#id, raw.id);
		const before = snapshotProps(this, TALK_MESSAGE_PROPS);
		this.raw = options.merge ? mergeStructFields(this.raw, raw) : replaceStruct(raw);
		if (!this.raw.id && this.#id) this.raw.id = this.#id;
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (TalkMessage.#isCompleteRaw(this.raw)) {
			this.#partial = false;
		}
		return diffProps(before, snapshotProps(this, TALK_MESSAGE_PROPS));
	}

	/**
	 * Replys to message.
	 */
	async reply(
		input:
			| string
			| {
					e2ee?: boolean;
					text?: string;
					contentType?: ContentType;
					contentMetadata?: Record<string, string>;
			  },
	): Promise<TalkMessage> {
		if (typeof input === "string") {
			return this.reply({
				text: input,
			});
		}

		const sent = await this.#client.base.talk.sendMessage({
			to: this.#chatMid,
			text: input.text,
			contentType: input.contentType,
			contentMetadata: input.contentMetadata,
			relatedMessageId: this.id,
			e2ee: this.#e2ee(input.e2ee),
		});
		return this.#materializeSent(sent as MessageStruct);
	}

	#materializeSent(sent: MessageStruct): TalkMessage {
		if (typeof sent.$clone !== "function") {
			// Defensive: a non-struct send result cannot be cached.
			return new TalkMessage({ client: this.#client, raw: sent });
		}
		const raw = replaceStruct(sent);
		if (!raw.to) raw.to = this.#chatMid;
		if (!raw.from) raw.from = this.#client.base.profile?.mid;
		const cache = this.#client.cache;
		if (cache && raw.id) return cache.messages._add(raw);
		return new TalkMessage({ client: this.#client, raw });
	}

	/**
	 * Sends a message to the chat this message belongs to. It does not quote
	 * this message unless `relatedMessageId` is given; use {@link reply} to
	 * quote it.
	 */
	async send(
		input:
			| string
			| {
					e2ee?: boolean;
					text?: string;
					contentType?: ContentType;
					contentMetadata?: Record<string, string>;
					relatedMessageId?: string;
					location?: Location;
			  },
	): Promise<TalkMessage> {
		if (typeof input === "string") {
			return this.send({
				text: input,
			});
		}

		const sent = await this.#client.base.talk.sendMessage({
			to: this.#chatMid,
			text: input.text,
			contentType: input.contentType,
			contentMetadata: input.contentMetadata,
			relatedMessageId: input.relatedMessageId,
			location: input.location,
			e2ee: this.#e2ee(input.e2ee),
		});
		return this.#materializeSent(sent as MessageStruct);
	}

	/** The chat this message belongs to, seen from this account. */
	get #chatMid(): string {
		if (this.to.type === "GROUP" || this.to.type === "ROOM") {
			return this.to.id; // this.to means it is group.
		}
		// Personal chats
		return this.isMyMessage ? this.to.id : this.from.id;
	}

	/**
	 * An explicit choice wins. A message that arrived encrypted is answered
	 * encrypted. Otherwise leave it unset, so `talk.sendMessage` retries
	 * encrypted when the chat requires E2EE.
	 */
	#e2ee(e2ee: boolean | undefined): boolean | undefined {
		if (e2ee !== undefined) return e2ee;
		return this.raw.chunks ? true : undefined;
	}

	/**
	 * Reacts to message.
	 */
	async react(type: MessageReactionType): Promise<void> {
		await this.#client.base.talk.react({
			id: BigInt(this.id),
			reaction: type,
		});
	}

	/**
	 * Read the message.
	 */
	async read(): Promise<void> {
		// `chatMid` must be the chat id. In group/room chats `from` is the
		// sender's USER mid, not the chat, so mark the chat itself read.
		await this.#client.base.talk.sendChatChecked({
			chatMid: this.#chatMid,
			lastMessageId: this.id,
			seq: await this.#client.base.getReqseq(),
		});
		const cache = this.#client.cache;
		const chat = cache?.chats.get(this.#chatMid);
		if (cache && chat) {
			chat.unreadCount = 0;
			cache.chats._persist(chat);
		}
	}

	/**
	 * Pins the message.
	 */
	async announce() {
		if (!this.raw.text) {
			throw new TypeError("The message is not text message.");
		}
		if (this.to.type !== "ROOM" && this.to.type !== "GROUP") {
			throw new TypeError("Cannot announce out of group.");
		}
		await this.#client.base.talk.createChatRoomAnnouncement({
			chatRoomMid: this.to.id,
			type: "MESSAGE",
			contents: {
				text: this.raw.text,
				link: `line://nv/chatMsg?chatId=${this.to.id}&messageId=${this.id}`,
			},
		});
	}

	/**
	 * Unsends the message.
	 */
	async unsend() {
		if (!this.isMyMessage) {
			throw new TypeError("Cannot unsend the message which is not yours.");
		}
		await this.#client.base.talk.unsendMessage({
			messageId: this.id,
		});
	}

	/**
	 * Gets sticker URL.
	 * @returns Stamp URL
	 */
	getStickerURL(): string {
		if (this.raw.contentType !== "STICKER") {
			throw new TypeError("The message is not sticker.");
		}
		const stickerMetadata = this.raw.contentMetadata;
		if (stickerMetadata?.get("STKOPT") === "A") {
			return `https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerMetadata.get("STKID")}/android/sticker_animation.png`;
		} else {
			return `https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerMetadata?.get("STKID")}/android/sticker.png`;
		}
	}

	/**
	 * Collects emoji URLs in the message.
	 * @returns URLs of emoji
	 */
	collectEmojiURLs(): string[] {
		if (this.raw.contentType !== "NONE") {
			throw new TypeError("The message is not text message.");
		}
		return collectEmojiURLsFromMetadata(this.raw.contentMetadata);
	}

	/**
	 * Gets mentions in the message.
	 */
	getMentions(): MentionTarget[] {
		const content = this.#content;
		if (content.type !== "NONE") {
			throw new TypeError("Message has no text.");
		}
		const mentionees: MentionTarget[] = [];
		const mentionData = content.metadata;
		const mention = mentionData?.get("MENTION")
			? (JSON.parse(mentionData.get("MENTION")!) as MentionMeta["MENTION"])
			: undefined;
		const mentions = mention?.MENTIONEES ?? [];
		for (const mention of mentions) {
			mentionees.push(
				mention.A
					? {
							all: true,
						}
					: {
							all: false,
							mid: mention.M as string,
						},
			);
		}
		return mentionees;
	}

	/**
	 * Gets text decorations (emoji, mention)
	 */
	getTextDecorations(): DecorationsData[] {
		const content = this.#content;
		if (content.type !== "NONE") {
			throw new TypeError("Message has no text.");
		}
		return parseTextDecorations(this.raw.text ?? "", content.metadata);
	}

	/**
	 * Gets a shared contact infomation from the message.
	 */
	getSharedContact(): ContactMeta {
		if (this.#content.type !== "CONTACT") {
			throw new TypeError("The message does not share contact infomation.");
		}
		const contactData = this.#content.metadata;
		return {
			mid: contactData?.get("mid") ?? "",
			displayName: contactData?.get("displayName") ?? "",
		} as ContactMeta;
	}

	/**
	 * Gets flex from the message.
	 */
	getFlex(): {
		flexJson: Record<string, unknown>;
		altText: string;
		ver: string;
		tag: string | undefined;
	} {
		const content = this.#content;
		if (content.type !== "FLEX") {
			throw new TypeError("The message has no flex items.");
		}
		const flexData = content.metadata;
		const flexJsonText = flexData?.get("FLEX_JSON");
		return {
			flexJson: flexJsonText ? (JSON.parse(flexJsonText) as FlexMeta["FLEX_JSON"]) : {},
			altText: flexData?.get("ALT_TEXT") ?? "",
			ver: flexData?.get("FLEX_VER") ?? "",
			tag: flexData?.get("EFFECT_TAG"),
		};
	}

	/**
	 * Gets reply target.
	 * If the message is reply, returns reply target id.
	 */
	getReplyTarget(): UnresolvedTalkMessage | null {
		if (
			this.raw.relatedMessageId &&
			(this.raw.messageRelationType === 3 || this.raw.messageRelationType === "REPLY")
		) {
			return new UnresolvedTalkMessage(this.raw.relatedMessageId, this.#client);
		}
		return null;
	}

	/**
	 * @return {Blob} message data
	 */
	async getData(preview?: boolean): Promise<Blob> {
		if (!hasContents.includes(this.#content.type as string)) {
			throw new TypeError("message have no contents");
		}
		if (this.raw.contentMetadata?.get("DOWNLOAD_URL")) {
			if (preview) {
				const r = await this.#client.base.fetch(this.raw.contentMetadata.get("PREVIEW_URL")!);
				return await r.blob();
			} else {
				const r = await this.#client.base.fetch(this.raw.contentMetadata.get("DOWNLOAD_URL")!);
				return await r.blob();
			}
		}
		if (this.raw.chunks) {
			const file = await this.#client.base.obs.downloadMediaByE2EE(this.raw);
			if (!file) {
				throw new InternalError("ObsError", "Download failed");
			}
			return file;
		} else {
			return await this.#client.base.obs.downloadMessageData({
				messageId: this.id,
				isPreview: preview,
				isSquare: false,
			});
		}
	}
	get isMyMessage(): boolean {
		return this.#client.base?.profile?.mid === this.from.id && this.from.id !== "";
	}

	get to(): Mid {
		const message = this.raw;
		return {
			type: message.toType ?? "USER",
			id: message.to ?? "",
		};
	}
	get from(): Mid {
		const message = this.raw;
		return {
			type: "USER",
			id: message.from ?? "",
		};
	}
	/** Sender mid, `""` when unknown. */
	get authorMid(): string {
		return this.from.id;
	}
	/** Chat this message belongs to (seen from this account), `""` when unknown. */
	get chatMid(): string {
		return this.#chatMid;
	}
	get #content() {
		return {
			type: this.raw.contentType,
			metadata: this.raw.contentMetadata,
		};
	}
	/** Message text, `""` for non-text or unknown. */
	get text(): string {
		return this.raw.text ?? "";
	}
	get contentType(): ContentType {
		return this.raw.contentType ?? "NONE";
	}
	get createdTime(): number | bigint {
		return this.raw.createdTime ?? 0;
	}
	get deliveredTime(): number | bigint {
		return this.raw.deliveredTime ?? 0;
	}
	get contentMetadata(): ThriftMapLike<string, string> {
		if (!this.raw.contentMetadata) {
			this.raw.contentMetadata = emptyContentMetadata();
		}
		return this.raw.contentMetadata;
	}
	/** Reply-target message id, `""` when not a reply or unknown. */
	get relatedMessageId(): string {
		return this.raw.relatedMessageId ?? "";
	}
	get reactions(): ReactionStruct[] {
		return [...(this.raw.reactions ?? [])];
	}
	/**
	 * Whether the message has been edited.
	 */
	get isEdited(): boolean {
		// Where the marker lives depends on where the message came from:
		// EDIT_MESSAGE / NOTIFIED_EDIT_MESSAGE operations set both `EDITED` and
		// `UPDATED_TIME` in contentMetadata, while messages fetched from the
		// message box carry only `UPDATED_TIME`. The `updatedTime` field is
		// kept as a fallback. Any edit time means the message was edited, so
		// defer to `updatedTime` rather than repeating its lookup here.
		return this.raw.contentMetadata?.get("EDITED") === "true" || this.updatedTime !== null;
	}
	/**
	 * Time the message was last edited, or `null` when it has never been
	 * edited.
	 */
	get updatedTime(): number | bigint | null {
		const fromMetadata = this.raw.contentMetadata?.get("UPDATED_TIME");
		if (fromMetadata) {
			const parsed = Number(fromMetadata);
			if (!Number.isNaN(parsed)) return parsed;
		}
		return this.raw.updatedTime || null;
	}
	static async fromRawTalk(raw: MessageStruct, client: Client): Promise<TalkMessage> {
		if (raw.contentMetadata?.get("e2eeVersion")) {
			raw = await client.base.e2ee.decryptE2EEMessage(raw);
		}
		return new TalkMessage({
			client,
			raw,
		});
	}
}

export class UnresolvedTalkMessage {
	readonly id: string;
	readonly #client: Client;
	constructor(id: string, client: Client) {
		this.id = id;
		this.#client = client;
	}

	/** Resolves from the cache when enabled; otherwise undefined. */
	resolve(): TalkMessage | undefined {
		const cache = this.#client.cache;
		if (!cache) return undefined;
		for (const message of cache.messages.cache.values()) {
			if (message.id === this.id) return message;
		}
		return undefined;
	}
}
