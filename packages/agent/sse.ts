/** Shared Server-Sent Events block parser (LF and CRLF boundaries). */

export interface SseBlock {
	event?: string;
	/** Joined `data:` lines. */
	data: string;
}

export async function* parseSseBlocks(
	stream: ReadableStream<Uint8Array>,
): AsyncGenerator<SseBlock> {
	const reader = stream
		.pipeThrough(
			new TextDecoderStream() as unknown as ReadableWritablePair<
				string,
				Uint8Array<ArrayBufferLike>
			>,
		)
		.getReader();
	let buffer = "";
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += value;
			let match: RegExpExecArray | null;
			// Blank-line boundary: "\n\n", "\r\n\r\n", or mixed.
			while ((match = /\r?\n\r?\n/.exec(buffer)) !== null) {
				const raw = buffer.slice(0, match.index);
				buffer = buffer.slice(match.index + match[0].length);
				const block = parseSseBlock(raw);
				if (block) yield block;
			}
		}
		if (buffer.trim().length) {
			const block = parseSseBlock(buffer);
			if (block) yield block;
		}
	} finally {
		reader.releaseLock();
	}
}

export function parseSseBlock(raw: string): SseBlock | null {
	let event: string | undefined;
	const dataLines: string[] = [];
	for (const line of raw.split(/\r?\n/)) {
		if (line.startsWith(":")) continue; // comment
		if (line.startsWith("event:")) event = line.slice(6).trim();
		else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
	}
	if (!dataLines.length) return null;
	return { event, data: dataLines.join("\n") };
}
