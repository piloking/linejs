import type { Client } from "../../client.ts";
import type { Chat } from "./mod.ts";
import type { MessageBoxV2MessageIdStruct } from "@evex-dev/linejs-types/struct_types";
import { createRaw } from "../../struct-utils.ts";
import { TalkMessage } from "../message/mod.ts";

export interface MessageFetcher {
	fetch: (limit: number) => Promise<TalkMessage[]>;
}
export const createMessageFetcher = async (client: Client, chat: Chat) => {
	const boxes = await client.base.talk.getMessageBoxes({
		messageBoxListRequest: {},
	});
	const box = boxes.messageBoxes?.find((box) => box.id === chat.mid);
	if (!box) {
		throw new Error("Message box not found.");
	}

	let lastMessageId: MessageBoxV2MessageIdStruct =
		box.lastDeliveredMessageId ?? createRaw<MessageBoxV2MessageIdStruct>("MessageBoxV2MessageId");
	return {
		async fetch(limit: number) {
			const messages = await client.base.talk.getPreviousMessagesV2WithRequest({
				request: {
					messageBoxId: box.id,
					endMessageId: lastMessageId,
					messagesCount: limit,
				},
			});
			if (!messages.length) {
				return [];
			}
			const lastMessage = messages.at(-1)!;
			// Message ids are 64-bit values far beyond Number.MAX_SAFE_INTEGER;
			// parseInt silently rounds them and corrupts the pagination cursor.
			lastMessageId = createRaw<MessageBoxV2MessageIdStruct>("MessageBoxV2MessageId", {
				deliveredTime: lastMessage.deliveredTime,
				messageId: BigInt(lastMessage.id ?? "0"),
			});

			return await Promise.all(messages.map((message) => TalkMessage.fromRawTalk(message, client)));
		},
	};
};
