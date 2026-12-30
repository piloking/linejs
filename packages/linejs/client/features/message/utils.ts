import type { EmojiMeta, MentionMeta } from "./internal-types.ts";
import type { DecorationsData } from "./types.ts";

/**
 * Builds text + contentMetadata for sending emoji/mention decorations.
 * Inverse of {@link parseTextDecorations}. Does not mutate the input.
 */
export const buildTextDecorations = (
	decorationText: DecorationsData[],
): [
	string,
	{
		REPLACE?: string;
		STICON_OWNERSHIP?: string;
		MENTION?: string;
	},
] => {
	let text = "";
	const resources: EmojiMeta["REPLACE"]["sticon"]["resources"] = [];
	const ownership: string[] = [];
	const mentionees: MentionMeta["MENTION"]["MENTIONEES"] = [];
	for (const e of decorationText) {
		let segment = e.text;
		if (e.emoji) {
			if (!segment) segment = "(linejs)";
			resources.push({
				S: text.length,
				E: text.length + segment.length,
				productId: e.emoji.productId,
				sticonId: e.emoji.sticonId,
				version: e.emoji.version || 1,
				resourceType: e.emoji.resourceType || "STATIC",
			});
			if (!ownership.includes(e.emoji.productId)) {
				ownership.push(e.emoji.productId);
			}
		} else if (e.mention) {
			if (!segment) segment = "@unknown";
			mentionees.push(
				e.mention.all
					? {
							S: text.length.toString(),
							E: (text.length + segment.length).toString(),
							A: "1",
						}
					: {
							S: text.length.toString(),
							E: (text.length + segment.length).toString(),
							M: e.mention.mid,
						},
			);
		}
		text += segment || "";
	}
	const contentMetadata: {
		REPLACE?: string;
		STICON_OWNERSHIP?: string;
		MENTION?: string;
	} = {};
	if (resources.length > 0) {
		contentMetadata.REPLACE = JSON.stringify({ sticon: { resources } });
		contentMetadata.STICON_OWNERSHIP = JSON.stringify(ownership);
	}
	if (mentionees.length > 0) {
		contentMetadata.MENTION = JSON.stringify({ MENTIONEES: mentionees });
	}
	return [text, contentMetadata];
};

/** Minimal map shape shared by talk/square contentMetadata. */
export interface DecorationMetadata {
	get(key: string): string | undefined;
}

function metadataGet(
	metadata: DecorationMetadata | Record<string, string> | undefined,
	key: string,
): string | undefined {
	if (!metadata) return undefined;
	return typeof (metadata as DecorationMetadata).get === "function"
		? (metadata as DecorationMetadata).get(key)
		: (metadata as Record<string, string>)[key];
}

/**
 * Parses emoji/mention decorations out of a text message.
 * Shared by TalkMessage and SquareMessage (previously duplicated,
 * which is how the talk side's REPLACE lookup drifted and broke).
 */
export function parseTextDecorations(
	text: string,
	metadata: DecorationMetadata | Record<string, string> | undefined,
): DecorationsData[] {
	const mention = metadataGet(metadata, "MENTION")
		? (JSON.parse(metadataGet(metadata, "MENTION")!) as MentionMeta["MENTION"])
		: undefined;
	const mentions = mention?.MENTIONEES ?? [];
	const replace = metadataGet(metadata, "REPLACE")
		? (JSON.parse(metadataGet(metadata, "REPLACE")!) as EmojiMeta["REPLACE"])
		: undefined;
	const emojiResources = replace?.sticon?.resources ?? [];
	const splits: { start: number; end: number; mention?: number; emoji?: number }[] = [];
	mentions.forEach((e, i) => {
		splits.push({ start: parseInt(e.S), end: parseInt(e.E), mention: i });
	});
	emojiResources.forEach((e, i) => {
		splits.push({ start: e.S, end: e.E, emoji: i });
	});
	splits.sort((a, b) => a.start - b.start);
	const texts: DecorationsData[] = [];
	let lastSplit = 0;
	for (const e of splits) {
		if (e.start < lastSplit) continue;
		if (lastSplit !== e.start) {
			texts.push({ text: text.substring(lastSplit, e.start) });
		}
		const content: DecorationsData = { text: text.substring(e.start, e.end) };
		if (typeof e.emoji === "number") {
			const emoji = emojiResources[e.emoji];
			content.emoji = {
				...emoji,
				url: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${emoji.productId}/android/${emoji.sticonId}.png`,
			};
		} else if (typeof e.mention === "number") {
			const m = mentions[e.mention];
			content.mention = m.M ? { mid: m.M } : { all: !!m.A };
		}
		texts.push(content);
		lastSplit = e.end;
	}
	texts.push({ text: text.substring(lastSplit) });
	return texts;
}

/** Emoji image URLs from REPLACE metadata. */
export function collectEmojiURLs(
	metadata: DecorationMetadata | Record<string, string> | undefined,
): string[] {
	const replace = metadataGet(metadata, "REPLACE")
		? (JSON.parse(metadataGet(metadata, "REPLACE")!) as EmojiMeta["REPLACE"])
		: undefined;
	return (replace?.sticon?.resources ?? []).map(
		(emoji) =>
			`https://stickershop.line-scdn.net/sticonshop/v1/sticon/${emoji.productId}/android/${emoji.sticonId}.png`,
	);
}
