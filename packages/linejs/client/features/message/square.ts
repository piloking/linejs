import { enums, type Location, type MessageReactionType } from "@evex-dev/linejs-types/plain";
import type {
	ContentType,
	MessageStruct,
	ReactionStruct,
	SquareEventStruct,
	SquareMessageState,
	SquareMessageStruct,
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
import type { FlexMeta, MentionMeta } from "./internal-types.ts";
import type { DecorationsData, MentionTarget, Mid } from "./types.ts";
import { collectEmojiURLs as collectEmojiURLsFromMetadata, parseTextDecorations } from "./utils.ts";

const hasContents = ["IMAGE", "VIDEO", "AUDIO", "FILE"];
export interface SquareThreadMessageInit {
	client: Client;
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: SquareMessageStruct;
	/** Message id. Required when `raw` is omitted; defaults to `raw.message.id`. */
	id?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
}

export interface SquareMessageInit {
	client: Client;
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: SquareMessageStruct;
	/** Message id. Required when `raw` is omitted; defaults to `raw.message.id`. */
	id?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
}

export interface SquareMessagePatchOptions {
	/**
	 * Field-merge into the current raw instead of replacing it.
	 * Messages are replaced wholesale by default: a newer copy of the
	 * same message is complete, and fields it omits must not linger.
	 * @default false
	 */
	merge?: boolean;
	/**
	 * Force the partial flag after patching. Defaults to clearing it when
	 * the new raw carries anything beyond the message id.
	 */
	partial?: boolean;
}

/** Utilization-type properties tracked for `_patch` change detection. */
const SQUARE_MESSAGE_PROPS = [
	"partial",
	"authorMid",
	"chatMid",
	"text",
	"contentType",
	"createdTime",
	"contentMetadata",
	"relatedMessageId",
	"reactions",
	"state",
	"revision",
] as const;

/**
 * A message for OpenChat.
 */
export class SquareMessage {
	#client: Client;
	raw: SquareMessageStruct;
	#partial: boolean;
	readonly #id: string;

	readonly isSquare = true;
	readonly isTalk = false;
	#authorIsMe?: boolean;

	constructor(init: SquareMessageInit) {
		this.#client = init.client;
		this.#id = init.id ?? init.raw?.message?.id ?? "";
		assertRawId("SquareMessage", this.#id, init.raw?.message?.id);
		this.raw = init.raw
			? replaceStruct(init.raw)
			: createRaw<SquareMessageStruct>("SquareMessage", { message: { id: this.#id } });
		if (!this.raw.message) {
			this.raw.message = createRaw<MessageStruct>("Message", { id: this.#id });
		} else if (!this.raw.message.id && this.#id) {
			this.raw.message.id = this.#id;
		}
		this.#partial = init.partial ?? !SquareMessage.#isCompleteRaw(init.raw);
	}

	static #isCompleteRaw(raw: SquareMessageStruct | undefined): boolean {
		const m = raw?.message;
		return !!(m?.to && m.from && m.contentType && m.createdTime);
	}

	/** Snapshot copy for Manager `update` old-values. */
	_clone(): SquareMessage {
		const copy = new SquareMessage({
			client: this.#client,
			raw: replaceStruct(this.raw),
			id: this.#id,
			partial: this.#partial,
		});
		copy.#authorIsMe = this.#authorIsMe;
		return copy;
	}

	/** ID-only partial instance; complete it via `_patch`. */
	static partial(client: Client, id: string): SquareMessage {
		return new SquareMessage({ client, id, partial: true });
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

	/** Inner message struct, an empty struct when absent (partial). */
	get #message(): MessageStruct {
		return this.raw.message ?? createRaw<MessageStruct>("Message");
	}

	/**
	 * Applies a new raw struct to this instance in place (identity is
	 * preserved for cache Managers; wholesale replacement by default)
	 * and returns the set of utilization-type property names whose
	 * values changed.
	 */
	_patch(raw: SquareMessageStruct, options: SquareMessagePatchOptions = {}): Set<string> {
		assertRawId("SquareMessage", this.#id, raw.message?.id);
		const before = snapshotProps(this, SQUARE_MESSAGE_PROPS);
		this.raw = options.merge ? mergeStructFields(this.raw, raw) : replaceStruct(raw);
		if (!this.raw.message) {
			this.raw.message = createRaw<MessageStruct>("Message", { id: this.#id });
		} else if (!this.raw.message.id && this.#id) {
			this.raw.message.id = this.#id;
		}
		this.#authorIsMe = undefined;
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (SquareMessage.#isCompleteRaw(this.raw)) {
			this.#partial = false;
		}
		return diffProps(before, snapshotProps(this, SQUARE_MESSAGE_PROPS));
	}

	/**
	 * Replys to message.
	 */
	async reply(
		input:
			| string
			| {
					text?: string;
					contentType?: ContentType;
					contentMetadata?: Record<string, string>;
			  },
	): Promise<void> {
		if (typeof input === "string") {
			return this.reply({
				text: input,
			});
		}

		await this.#client.base.square.sendMessage({
			...input,
			relatedMessageId: this.#message.id,
			squareChatMid: this.#message.to!,
		});
	}

	/**
	 * Sends a message to the OpenChat this message belongs to. It does not
	 * quote this message unless `relatedMessageId` is given; use {@link reply}
	 * to quote it.
	 */
	async send(
		input:
			| string
			| {
					text?: string;
					contentType?: ContentType;
					contentMetadata?: Record<string, string>;
					relatedMessageId?: string;
					location?: Location;
			  },
	): Promise<void> {
		if (typeof input === "string") {
			return this.send({
				text: input,
			});
		}

		await this.#client.base.square.sendMessage({
			...input,
			squareChatMid: this.#message.to!,
		});
	}
	/**
	 * Reacts to message.
	 * @param type Reaction type
	 */
	async react(type: MessageReactionType): Promise<void> {
		if (typeof type === "string") {
			type = enums.MessageReactionType[type] as MessageReactionType & number;
		}
		await this.#client.base.square.reactToMessage({
			request: {
				reqSeq: 0,
				reactionType: type,
				messageId: this.#message.id!,
				squareChatMid: this.to.id,
			},
		});
	}

	/**
	 * Read the message.
	 */
	async read(): Promise<void> {
		await this.#client.base.square.markAsRead({
			request: {
				messageId: this.#message.id!,
				squareChatMid: this.to.id,
			},
		});
		const cache = this.#client.cache;
		const chat = cache?.squareChats.get(this.to.id);
		if (cache && chat) {
			chat.unreadCount = 0;
			cache.squareChats._persist(chat);
		}
	}

	/**
	 * Pins the message.
	 */
	async announce(): Promise<void> {
		if (!this.#message.text) {
			throw new TypeError("The message is not text message.");
		}
		await this.#client.base.square.createSquareChatAnnouncement({
			squareChatMid: this.to.id,
			senderMid: this.from.id,
			messageId: this.#message.id!,
			text: this.#message.text,
			createdAt: this.#message.createdTime!,
		});
	}

	/**
	 * Unsends the message.
	 */
	async unsend(): Promise<void> {
		if (!(await this.isMyMessage())) {
			throw new TypeError("Cannot unsend the message which is not yours.");
		}
		await this.#client.base.square.unsendMessage({
			messageId: this.#message.id!,
			squareChatMid: this.to.id,
		});
	}

	/**
	 * Deletes the message.
	 */
	async delete(): Promise<void> {
		await this.#client.base.square.destroyMessage({
			messageId: this.#message.id!,
			squareChatMid: this.to.id,
		});
	}

	/**
	 * Gets sticker URL.
	 * @returns Stamp URL
	 */
	getStickerURL(): string {
		if (this.#message.contentType !== "STICKER") {
			throw new TypeError("The message is not sticker.");
		}
		const stickerMetadata = this.#message.contentMetadata;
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
		if (this.#message.contentType !== "NONE") {
			throw new TypeError("The message is not text message.");
		}
		return collectEmojiURLsFromMetadata(this.#message.contentMetadata);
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
		return parseTextDecorations(this.#message.text ?? "", content.metadata);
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
	getReplyTarget(): UnresolvedMessage | null {
		if (
			this.#message.relatedMessageId &&
			(this.#message.messageRelationType === 3 || this.#message.messageRelationType === "REPLY")
		) {
			return new UnresolvedMessage(this.#message.relatedMessageId, this.#client);
		}
		return null;
	}

	/**
	 * Get file info.
	 */
	getFileInfo(): {
		size: number;
		expire: Date;
		name: string;
	} {
		const content = this.#content;
		if (content.type !== "FILE") {
			throw new TypeError("The message does not provide any files.");
		}
		const fileData = content.metadata;
		return {
			size: parseInt(fileData?.get("FILE_SIZE") ?? "0"),
			expire: new Date(parseInt(fileData?.get("FILE_EXPIRE_TIMESTAMP") ?? "0") * 1000),
			name: fileData?.get("FILE_NAME") ?? "",
		};
	}

	/**
	 * @return {Blob} message data
	 */
	async getData(preview?: boolean): Promise<Blob> {
		if (!hasContents.includes(this.#message.contentType as string)) {
			throw new TypeError("message have no contents");
		}
		if (this.#message.contentMetadata?.get("DOWNLOAD_URL")) {
			if (preview) {
				const r = await this.#client.base.fetch(this.#message.contentMetadata.get("PREVIEW_URL")!);
				return await r.blob();
			} else {
				const r_1 = await this.#client.base.fetch(
					this.#message.contentMetadata.get("DOWNLOAD_URL")!,
				);
				return await r_1.blob();
			}
		}
		return this.#client.base.obs.downloadMessageData({
			messageId: this.#message.id!,
			isPreview: preview,
			isSquare: true,
		});
	}

	public async isMyMessage(): Promise<boolean> {
		if (typeof this.#authorIsMe === "boolean") {
			return this.#authorIsMe;
		}
		this.#authorIsMe =
			this.from.id ===
			(
				await this.#client.base.square.getSquareChat({
					squareChatMid: this.to.id,
				})
			).squareChatMember?.squareMemberMid;
		return this.#authorIsMe;
	}

	get to(): Mid {
		return {
			type: this.#message.toType ?? "SQUARE_CHAT",
			id: this.#message.to ?? "",
		};
	}
	get from(): Mid {
		return {
			type: this.raw.fromType ?? "SQUARE_MEMBER",
			id: this.#message.from ?? "",
		};
	}
	/** Sender (square member) mid, `""` when unknown. */
	get authorMid(): string {
		return this.from.id;
	}
	/** Square chat this message belongs to, `""` when unknown. */
	get chatMid(): string {
		return this.to.id;
	}
	get #content() {
		return {
			type: this.#message.contentType,
			metadata: this.#message.contentMetadata,
		};
	}
	/** Message text, `""` for non-text or unknown. */
	get text(): string {
		return this.#message.text ?? "";
	}
	get contentType(): ContentType {
		return this.#message.contentType ?? "NONE";
	}
	get createdTime(): number | bigint {
		return this.#message.createdTime ?? 0;
	}
	get contentMetadata(): ThriftMapLike<string, string> {
		if (!this.raw.message!.contentMetadata) {
			this.raw.message!.contentMetadata = emptyContentMetadata();
		}
		return this.raw.message!.contentMetadata;
	}

	get deliveredTime(): number | bigint {
		return this.#message.deliveredTime ?? 0;
	}
	/** Reply-target message id, `""` when not a reply or unknown. */
	get relatedMessageId(): string {
		return this.#message.relatedMessageId ?? "";
	}
	get reactions(): ReactionStruct[] {
		return [...(this.#message.reactions ?? [])];
	}
	get state(): SquareMessageState | undefined {
		return this.raw.state;
	}
	get revision(): number | bigint {
		return this.raw.squareMessageRevision ?? 0;
	}

	static fromSource(source: SquareEventStruct, client: Client): SquareMessage {
		return new SquareMessage({
			client,
			raw: source.payload?.notificationMessage?.squareMessage,
		});
	}
	static fromRaw(raw: SquareMessageStruct, client: Client): SquareMessage {
		return new SquareMessage({
			client,
			raw,
		});
	}

	/** @deprecated Use {@link fromRaw}. */
	static fromRawTalk(raw: SquareMessageStruct, client: Client): SquareMessage {
		return SquareMessage.fromRaw(raw, client);
	}
}

export class SquareThreadMessage extends SquareMessage {
	#client: Client;

	constructor(init: SquareThreadMessageInit) {
		super(init);
		this.#client = init.client;
	}

	/**
	 * Replys to message.
	 */
	override async reply(
		input:
			| string
			| {
					text?: string;
					contentType?: ContentType;
					contentMetadata?: Record<string, string>;
					location?: Location;
			  },
	): Promise<void> {
		if (typeof input === "string") {
			return this.reply({
				text: input,
			});
		}

		await this.#sendSquareThreadMessage({
			...input,
			relatedMessageId: this.raw.threadInfo?.chatThreadMid ?? "",
		});
	}

	/**
	 * Sends to message.
	 */
	override async send(
		input:
			| string
			| {
					text?: string;
					contentType?: ContentType;
					contentMetadata?: Record<string, string>;
					relatedMessageId?: string;
					location?: Location;
			  },
	): Promise<void> {
		if (typeof input === "string") {
			return this.send({
				text: input,
			});
		}
		await this.#sendSquareThreadMessage(input);
	}

	async #sendSquareThreadMessage(input: {
		text?: string;
		contentType?: ContentType;
		contentMetadata?: Record<string, string>;
		relatedMessageId?: string;
		location?: Location;
	}): Promise<void> {
		await this.#client.base.square.sendSquareThreadMessage({
			request: {
				reqSeq: await this.#client.base.getReqseq("sq"),
				chatMid: this.raw.message?.to ?? "",
				threadMid: this.raw.threadInfo?.chatThreadMid ?? "",
				threadMessage: {
					message: {
						to: this.raw.message?.to ?? "",
						text: input.text,
						contentType: input.contentType ?? "NONE",
						contentMetadata: input.contentMetadata,
						location: input.location,
						toType: "SQUARE_THREAD",
						...(input.relatedMessageId
							? {
									relatedMessageId: input.relatedMessageId,
									relatedMessageServiceCode: "SQUARE",
									messageRelationType: "REPLY",
								}
							: {}),
					},
				},
			},
		});
	}

	/**
	 * Reacts to message.
	 * @param type Reaction type
	 */
	override async react(type: MessageReactionType): Promise<void> {
		if (typeof type === "string") {
			type = enums.MessageReactionType[type] as MessageReactionType & number;
		}
		await this.#client.base.square.reactToMessage({
			request: {
				reqSeq: 0,
				reactionType: type,
				messageId: this.id,
				squareChatMid: this.raw.message?.to ?? "",
				threadMid: this.raw.threadInfo?.chatThreadMid ?? "",
			},
		});
	}

	/**
	 * Read the message.
	 */
	override async read(): Promise<void> {
		await this.#client.base.square.markAsRead({
			request: {
				messageId: this.id,
				squareChatMid: this.raw.message?.to ?? "",
				threadMid: this.raw.threadInfo?.chatThreadMid ?? "",
			},
		});
	}

	/**
	 * Pins the message.
	 */
	override async announce(): Promise<void> {
		throw new Error("SquareThreadMessage.announce is not implemented");
	}

	/**
	 * Unsends the message.
	 */
	override async unsend() {
		if (!(await this.isMyMessage())) {
			throw new TypeError("Cannot unsend the message which is not yours.");
		}
		await this.#client.base.square.unsendMessage({
			messageId: this.id,
			squareChatMid: this.raw.message?.to ?? "",
			threadMid: this.raw.threadInfo?.chatThreadMid ?? "",
		});
	}

	/**
	 * Deletes the message.
	 */
	override async delete() {
		await this.#client.base.square.destroyMessage({
			messageId: this.id,
			squareChatMid: this.raw.message?.to ?? "",
			threadMid: this.raw.threadInfo?.chatThreadMid ?? "",
		});
	}

	static override fromSource(source: SquareEventStruct, client: Client): SquareThreadMessage {
		return new SquareThreadMessage({
			client,
			raw: source.payload?.notificationThreadMessage?.squareMessage,
		});
	}

	static override fromRaw(raw: SquareMessageStruct, client: Client): SquareThreadMessage {
		return new SquareThreadMessage({
			client,
			raw,
		});
	}

	/** @deprecated Use {@link fromRaw}. */
	static override fromRawTalk(raw: SquareMessageStruct, client: Client): SquareThreadMessage {
		return SquareThreadMessage.fromRaw(raw, client);
	}
}

export class UnresolvedMessage {
	readonly id: string;
	readonly #client: Client;
	constructor(id: string, client: Client) {
		this.id = id;
		this.#client = client;
	}

	/** Resolves from the cache when enabled; otherwise undefined. */
	resolve(): SquareMessage | undefined {
		const cache = this.#client.cache;
		if (!cache) return undefined;
		for (const message of cache.squareMessages.cache.values()) {
			if (message.id === this.id) return message;
		}
		return undefined;
	}
}
