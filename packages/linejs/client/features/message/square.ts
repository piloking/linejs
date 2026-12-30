import {
	type ContentType,
	enums,
	type Location,
	type MessageReactionType,
	type SquareEvent,
	type SquareMessage as Message,
} from "@evex-dev/linejs-types";
import type { Client } from "../../client.ts";
import type {
	EmojiMeta,
	FileMeta,
	FlexMeta,
	MentionMeta,
	StickerMetadata,
} from "./internal-types.ts";
import type { DecorationsData, MentionTarget, Mid } from "./types.ts";

const hasContents = ["IMAGE", "VIDEO", "AUDIO", "FILE"];
export interface SquareThreadMessageInit {
	client: Client;
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: Message;
	/** Message id. Required when `raw` is omitted; defaults to `raw.message.id`. */
	id?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
}

export interface SquareMessageInit {
	client: Client;
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: Message;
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
	"text",
	"contentType",
	"createdTime",
	"contentMetadata",
	"relatedMessageId",
	"reactions",
	"state",
	"revision",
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
 * A message for OpenChat.
 */
export class SquareMessage {
	#client: Client;
	raw: Message;
	#partial: boolean;

	readonly isSquare = true;
	readonly isTalk = false;
	#authorIsMe?: boolean;

	constructor(init: SquareMessageInit) {
		this.#client = init.client;
		this.raw = init.raw ?? ({ message: { id: init.id ?? "" } } as Message);
		this.#partial = init.partial ?? init.raw === undefined;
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
		return this.raw.message?.id ?? "";
	}

	/**
	 * Applies a new raw struct to this instance in place (identity is
	 * preserved for cache Managers; wholesale replacement by default)
	 * and returns the set of utilization-type property names whose
	 * values changed.
	 */
	_patch(raw: Partial<Message>, options: SquareMessagePatchOptions = {}): Set<string> {
		const before = snapshotProps(this, SQUARE_MESSAGE_PROPS);
		if (options.merge) {
			this.raw = mergeFields(this.raw, raw);
		} else {
			this.raw = { ...raw } as Message;
		}
		this.#authorIsMe = undefined;
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (
			Object.keys(raw).some((key) => key !== "message") ||
			Object.keys(raw.message ?? {}).some((key) => key !== "id")
		) {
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
			relatedMessageId: this.raw.message.id,
			squareChatMid: this.raw.message.to,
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
			squareChatMid: this.raw.message.to,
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
				messageId: this.raw.message.id,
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
				messageId: this.raw.message.id,
				squareChatMid: this.to.id,
			},
		});
	}

	/**
	 * Pins the message.
	 */
	async announce(): Promise<void> {
		if (!this.raw.message.text) {
			throw new TypeError("The message is not text message.");
		}
		await this.#client.base.square.createSquareChatAnnouncement({
			squareChatMid: this.to.id,
			senderMid: this.from.id,
			messageId: this.raw.message.id,
			text: this.raw.message.text,
			createdAt: this.raw.message.createdTime,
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
			messageId: this.raw.message.id,
			squareChatMid: this.to.id,
		});
	}

	/**
	 * Deletes the message.
	 */
	async delete(): Promise<void> {
		await this.#client.base.square.destroyMessage({
			messageId: this.raw.message.id,
			squareChatMid: this.to.id,
		});
	}

	/**
	 * Gets sticker URL.
	 * @returns Stamp URL
	 */
	getStickerURL(): string {
		if (this.raw.message.contentType !== "STICKER") {
			throw new TypeError("The message is not sticker.");
		}
		const stickerMetadata = this.raw.message.contentMetadata as unknown as StickerMetadata;
		if (stickerMetadata.STKOPT === "A") {
			return `https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerMetadata.STKID}/android/sticker_animation.png`;
		} else {
			return `https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerMetadata.STKID}/android/sticker.png`;
		}
	}

	/**
	 * Collects emoji URLs in the message.
	 * @returns URLs of emoji
	 */
	collectEmojiURLs(): string[] {
		if (this.raw.message.contentType !== "NONE") {
			throw new TypeError("The message is not text message.");
		}
		const emojiUrls: string[] = [];
		const emojiData = this.raw.message.contentMetadata;
		const replace = emojiData?.REPLACE
			? (JSON.parse(emojiData?.REPLACE) as EmojiMeta["REPLACE"])
			: undefined;
		const emojiResources = replace?.sticon?.resources ?? [];
		for (const emoji of emojiResources) {
			emojiUrls.push(
				`https://stickershop.line-scdn.net/sticonshop/v1/sticon/${emoji.productId}/android/${emoji.sticonId}.png`,
			);
		}
		return emojiUrls;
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
		const mention = mentionData?.MENTION
			? (JSON.parse(mentionData.MENTION) as MentionMeta["MENTION"])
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
		// TODO: refeactering is needed
		const content = this.#content;
		if (content.type !== "NONE") {
			throw new TypeError("Message has no text.");
		}
		const texts: DecorationsData[] = [];
		const splits: {
			start: number;
			end: number;
			mention?: number;
			emoji?: number;
		}[] = [];
		const mentionData = content.metadata;
		const emojiData = content.metadata;
		const mention = mentionData?.MENTION
			? (JSON.parse(mentionData.MENTION) as MentionMeta["MENTION"])
			: undefined;
		const mentions = mention?.MENTIONEES ?? [];
		mentions.forEach((e, i) => {
			splits.push({
				start: parseInt(e.S),
				end: parseInt(e.E),
				mention: i,
			});
		});
		const replace = emojiData?.REPLACE
			? (JSON.parse(emojiData?.REPLACE) as EmojiMeta["REPLACE"])
			: undefined;
		const emojiResources = replace?.sticon?.resources ?? [];
		emojiResources.forEach((e, i) => {
			splits.push({ start: e.S, end: e.E, emoji: i });
		});
		let lastSplit = 0;
		splits
			.sort((a, b) => a.start - b.start)
			.forEach((e) => {
				if (lastSplit - e.start) {
					texts.push({
						text: this.raw.message.text?.substring(lastSplit, e.start) as string,
					});
				}
				const content: DecorationsData = {
					text: this.raw.message.text?.substring(e.start, e.end),
				};
				if (typeof e.emoji === "number") {
					const emoji = emojiResources[e.emoji];
					const url = `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${emoji.productId}/android/${emoji.sticonId}.png`;
					content.emoji = {
						...emoji,
						url,
					};
				} else if (typeof e.mention === "number") {
					const _mention = mentionData?.MENTION
						? (JSON.parse(mentionData.MENTION) as MentionMeta["MENTION"])
						: undefined;
					const mentions = _mention?.MENTIONEES ?? [];
					const mention = mentions[e.mention];
					content.mention = mention.M ? { mid: mention.M } : { all: !!mention.A };
				}
				texts.push(content);
				lastSplit = e.end;
			});
		texts.push({
			text: this.raw.message.text?.substring(lastSplit) as string,
		});
		return texts;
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
		const flexData = content.metadata as unknown as FlexMeta;
		return {
			flexJson: flexData.FLEX_JSON,
			altText: flexData.ALT_TEXT,
			ver: flexData.FLEX_VER,
			tag: flexData.EFFECT_TAG,
		};
	}

	/**
	 * Gets reply target.
	 * If the message is reply, returns reply target id.
	 */
	getReplyTarget(): UnresolvedMessage | null {
		if (
			this.raw.message.relatedMessageId &&
			(this.raw.message.messageRelationType === 3 ||
				this.raw.message.messageRelationType === "REPLY")
		) {
			return new UnresolvedMessage(this.raw.message.relatedMessageId, this.#client);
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
		const fileData = content.metadata as unknown as FileMeta;
		return {
			size: parseInt(fileData.FILE_SIZE),
			expire: new Date(parseInt(fileData.FILE_EXPIRE_TIMESTAMP) * 1000),
			name: fileData.FILE_NAME,
		};
	}

	/**
	 * @return {Blob} message data
	 */
	async getData(preview?: boolean): Promise<Blob> {
		if (!hasContents.includes(this.raw.message.contentType as string)) {
			throw new TypeError("message have no contents");
		}
		if (this.raw.message.contentMetadata?.DOWNLOAD_URL) {
			if (preview) {
				const r = await this.#client.base.fetch(this.raw.message.contentMetadata?.PREVIEW_URL);
				return await r.blob();
			} else {
				const r_1 = await this.#client.base.fetch(this.raw.message.contentMetadata?.DOWNLOAD_URL);
				return await r_1.blob();
			}
		}
		return this.#client.base.obs.downloadMessageData({
			messageId: this.raw.message.id,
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
			).squareChatMember.squareMemberMid;
		return this.#authorIsMe;
	}

	get to(): Mid {
		const { message } = this.raw;
		return {
			type: message?.toType as Mid["type"],
			id: message?.to ?? "",
		};
	}
	get from(): Mid {
		const { message } = this.raw;
		return {
			type: this.raw.fromType,
			id: message?.from ?? "",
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
			type: this.raw.message?.contentType,
			metadata: this.raw.message?.contentMetadata,
		};
	}
	/** Message text, `""` for non-text or unknown. */
	get text(): string {
		return this.raw.message?.text ?? "";
	}
	get contentType(): ContentType {
		return this.raw.message?.contentType ?? "NONE";
	}
	get createdTime(): number | bigint {
		return this.raw.message?.createdTime ?? 0;
	}
	get contentMetadata(): Record<string, string> {
		return this.raw.message?.contentMetadata ?? {};
	}
	/** Reply-target message id, `""` when not a reply or unknown. */
	get relatedMessageId(): string {
		return this.raw.message?.relatedMessageId ?? "";
	}
	get reactions(): Message["message"]["reactions"] {
		return this.raw.message?.reactions ?? [];
	}
	get state(): Message["state"] {
		return this.raw.state;
	}
	get revision(): number | bigint {
		return this.raw.squareMessageRevision ?? 0;
	}

	static fromSource(source: SquareEvent, client: Client): SquareMessage {
		return new SquareMessage({
			client,
			raw: source.payload.notificationMessage.squareMessage,
		});
	}
	static fromRawTalk(raw: Message, client: Client): SquareMessage {
		return new SquareMessage({
			client,
			raw,
		});
	}
}

export class SquareThreadMessage extends SquareMessage {
	#client: Client;
	#authorIsMe?: boolean;

	constructor(init: SquareThreadMessageInit) {
		super(init);
		this.#client = init.client;
	}

	/**
	 * Replys to message.
	 */
	override async reply(input: {
		text?: string;
		contentType?: ContentType;
		contentMetadata?: Record<string, string>;
		location?: Location;
	}): Promise<void> {
		if (typeof input === "string") {
			return this.reply({
				text: input,
			});
		}

		await this.#sendSquareThreadMessage({
			...input,
			relatedMessageId: this.raw.threadInfo.chatThreadMid,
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
				chatMid: this.raw.message.to,
				threadMid: this.raw.threadInfo.chatThreadMid,
				threadMessage: {
					message: {
						to: this.raw.message.to,
						text: input.text,
						contentType: "NONE",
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
				messageId: this.raw.message.id,
				squareChatMid: this.raw.message.to,
				threadMid: this.raw.threadInfo.chatThreadMid,
			},
		});
	}

	/**
	 * Read the message.
	 */
	override async read(): Promise<void> {
		await this.#client.base.square.markAsRead({
			request: {
				messageId: this.raw.message.id,
				squareChatMid: this.raw.message.to,
				threadMid: this.raw.threadInfo.chatThreadMid,
			},
		});
	}

	/**
	 * Pins the message.
	 */
	override async announce() {
		await 0;
		throw new Error("Method not implemented.");
		// if (!this.raw.squareMessage.message.text) {
		// 	throw new TypeError("The message is not text message.");
		// }
		// await this.#client.base.square.createSquareChatAnnouncement({
		// 	squareChatMid: this.to.id,
		// 	senderMid: this.from.id,
		// 	messageId: this.raw.squareMessage.message.id,
		// 	text: this.raw.squareMessage.message.text,
		// 	createdAt: this.raw.squareMessage.message.createdTime,
		// });
	}

	/**
	 * Unsends the message.
	 */
	override async unsend() {
		if (!(await this.isMyMessage())) {
			throw new TypeError("Cannot unsend the message which is not yours.");
		}
		await this.#client.base.square.unsendMessage({
			messageId: this.raw.message.id,
			squareChatMid: this.raw.message.to,
			threadMid: this.raw.threadInfo.chatThreadMid,
		});
	}

	/**
	 * Deletes the message.
	 */
	override async delete() {
		await this.#client.base.square.destroyMessage({
			messageId: this.raw.message.id,
			squareChatMid: this.raw.message.to,
			threadMid: this.raw.threadInfo.chatThreadMid,
		});
	}

	static override fromSource(source: SquareEvent, client: Client): SquareThreadMessage {
		return new SquareThreadMessage({
			client,
			raw: source.payload.notificationThreadMessage.squareMessage,
		});
	}

	static override fromRawTalk(raw: Message, client: Client): SquareThreadMessage {
		return new SquareThreadMessage({
			client,
			raw,
		});
	}
}

export class UnresolvedMessage {
	readonly id: string;
	constructor(id: string, _client: Client) {
		this.id = id;
	}
}
