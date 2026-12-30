import { bytesToHex } from "../core/bytes.ts";
import type { BaseClient } from "../core/mod.ts";
import {
	LegyH2PingFrame,
	LegyH2PingFrameType,
	LegyH2PushFrame,
	LegyH2PushFrameType,
	LegyH2SignOnResponseFrame,
} from "./connData.ts";
import type { ConnManager, ReadableStreamWriter } from "./connManager.ts";
import type { LooseType } from "../types.ts";

const MAX_NOT_FIN_BYTES = 16 * 1024 * 1024;
const MAX_NOT_FIN_REQUESTS = 1024;

export class Conn {
	manager: ConnManager;

	isNotFinished = false;
	cacheData: Uint8Array = new Uint8Array(0);
	notFinPayloads: Record<number, Uint8Array> = {};
	reqStream?: ReadableStreamWriter<Uint8Array> & { abort: AbortController };
	resStream?: ReadableStream<Uint8Array>;
	private _lastSendTime = 0;
	private _closed = false;
	#abort: AbortController | null = null;
	#connectPromise: Promise<void> | null = null;
	#connectError: unknown = null;
	#reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
	#closePromise: Promise<void> | null = null;

	get closed(): boolean {
		return this._closed;
	}

	constructor(manager: ConnManager) {
		this.manager = manager;
	}

	get client(): BaseClient {
		return this.manager.client;
	}

	createAsyncReadableStream(): {
		stream: ReadableStream<Uint8Array<ArrayBufferLike>>;
		enqueue(chunk: string | Uint8Array): void;
		close(): void;
		error(err: LooseType): void;
		renew(): void;
	} {
		// Single ordered queue: enqueue never overtakes queued chunks,
		// and close flushes what is queued before ending the stream.
		let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
		let stream: ReadableStream<Uint8Array>;
		let closed = false;
		let errored = false;
		const chunks: Uint8Array[] = [];
		const encoder = new TextEncoder();

		// Always go through the queue: direct enqueue while older
		// chunks are queued would reorder the byte stream (audit #16).
		const drain = (): void => {
			if (!controller) return;
			while (chunks.length && (controller.desiredSize ?? 0) > 0) {
				controller.enqueue(chunks.shift()!);
			}
			if (closed && !chunks.length) {
				controller.close();
				controller = null;
			}
		};
		const makeStream = (): ReadableStream<Uint8Array> =>
			new ReadableStream<Uint8Array>(
				{
					start(c) {
						controller = c;
						drain();
					},
					pull() {
						drain();
					},
					cancel() {
						controller = null;
						chunks.length = 0;
					},
				},
				{
					highWaterMark: 200,
					size() {
						return 1;
					},
				},
			);
		stream = makeStream();

		return {
			get stream() {
				return stream;
			},
			enqueue(chunk: string | Uint8Array) {
				// After close/error, drop instead of buffering forever.
				if (closed || errored) return;
				chunks.push(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
				drain();
			},
			close() {
				if (closed || errored) return;
				closed = true;
				drain();
			},
			error(err: LooseType) {
				if (closed || errored) return;
				errored = true;
				chunks.length = 0;
				controller?.error(err);
				controller = null;
			},
			renew() {
				// Replace the stream (readers must re-read `.stream`);
				// queued chunks carry over to the new stream.
				closed = false;
				errored = false;
				controller = null;
				stream = makeStream();
			},
		};
	}

	async new(host: string, _port: number, path: string, headers: Record<string, string> = {}) {
		if (this.#connectPromise) {
			throw new Error("push connection already started");
		}
		if (this._closed) {
			throw new Error("push connection already closed");
		}
		// BaseClient scopes Node's HTTP/2 dispatcher and connect timeout.
		const fetchFn = this.client.fetchPush ?? this.client.fetch;
		const bodystream = this.createAsyncReadableStream();
		const abort = new AbortController();
		// Publish the abort handle and request stream synchronously, before
		// the fetch settles. The previous implementation only assigned
		// `reqStream` after a 300 ms race, so a close/reconnect during the
		// connect window could not abort the in-flight fetch: the request
		// stayed pending in the browser while the reconnect loop issued
		// another /PUSH/1/subs on top of it.
		this.#abort = abort;
		this.reqStream = { ...bodystream, abort };
		const connect = (async () => {
			const socket = await fetchFn(`https://${host}${path}`, {
				method: "POST",
				headers,
				body: bodystream.stream,
				signal: abort.signal,
				// @ts-expect-error: https://github.com/evex-dev/linejs/issues/109
				duplex: "half",
			});
			if (!socket.body) {
				throw new Error("no body");
			}
			this.resStream = socket.body;
			if (this._closed) {
				await socket.body.cancel().catch(() => {});
			}
		})();
		this.#connectPromise = connect.catch((error) => {
			this.#connectError = error;
			// An abort we issued ourselves (close/reconnect) is not a
			// transport failure worth reporting.
			if (this._closed || abort.signal.aborted) return;
			try {
				this.client.log("LegyPusherError", { error });
			} catch {
				// `log` is user-supplied; swallowing its failure keeps this
				// handler from rejecting into an unhandled rejection.
			}
		});
		// The caller writes the status/sign-on frames before response
		// headers necessarily arrive, so do not block it on the full
		// connect; `read()` awaits the connect promise instead of
		// giving up after a fixed grace period.
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				this.#connectPromise,
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, 300);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
	}

	async writeByte(data: Uint8Array) {
		if (this._closed) {
			throw new Error("push connection closed");
		}
		if (!this.reqStream) {
			await new Promise<void>((resolve) => {
				setTimeout(resolve, 500);
			});
			if (!this.reqStream) {
				throw new Error("no reqStream");
			}
		}
		this.manager.log("writeByte", data);
		this._lastSendTime = Date.now() / 1000;
		this.reqStream.enqueue(data);
	}

	async writeRequest(requestType: number, data: Uint8Array) {
		const d = this.manager.buildRequest(requestType, data);
		await this.writeByte(d);
	}

	async read() {
		// Wait for the connect to settle, however long the server takes
		// to send response headers. The previous fixed 500 ms grace
		// period declared a still-pending fetch dead and the reconnect
		// loop sent a fresh /PUSH/1/subs while the old one remained
		// pending (never aborted), stacking up pending requests.
		await this.#connectPromise;
		if (this.#connectError) {
			throw this.#connectError;
		}
		if (!this.resStream) {
			throw new Error("no resStream");
		}
		const reader = this.resStream.getReader();
		this.#reader = reader;
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (value) {
					this.manager.log("readByte", value);
					this.onDataReceived(value);
				}
			}
		} finally {
			this.#reader = null;
			try {
				reader.releaseLock();
			} catch {
				// Already released by cancel.
			}
			// Whatever ended the read (server close, parse error, local
			// close), terminate the fetch so the request does not linger
			// as pending next to its replacement.
			await this.close();
		}
	}

	isAble2Request(): boolean {
		if (this.client.authToken && !this._closed) {
			if (Date.now() / 1000 - this._lastSendTime > 0.5) return true;
		}
		return false;
	}

	readPacketHeader(data: Uint8Array): { dt: number; dd: Uint8Array; dl: number } {
		const dl = (data[0] << 8) | data[1];
		const dt = data[2];
		const dd = data.subarray(3); // WHAT:
		return { dt, dd, dl };
	}

	onDataReceived(data: Uint8Array): void {
		// Frames may split anywhere, including inside the 3-byte
		// header: buffer until a whole frame is present (audit #4).
		let buffer = data;
		if (this.cacheData.length) {
			buffer = new Uint8Array(this.cacheData.length + data.length);
			buffer.set(this.cacheData);
			buffer.set(data, this.cacheData.length);
			this.cacheData = new Uint8Array(0);
		}
		this.manager.log(`[H2][PUSH] receives packet. raw:${bytesToHex(buffer)}`, true);
		for (;;) {
			if (buffer.length < 3) {
				// Copy: a subarray would retain the whole chunk.
				this.cacheData = Uint8Array.from(buffer);
				this.isNotFinished = buffer.length > 0;
				return;
			}
			const { dt, dd, dl } = this.readPacketHeader(buffer);
			if (dl > dd.length) {
				this.cacheData = Uint8Array.from(buffer);
				this.isNotFinished = true;
				return;
			}
			this.isNotFinished = false;
			this.onPacketReceived(dt, dd.subarray(0, dl));
			buffer = dd.subarray(dl);
			if (buffer.length === 0) return;
		}
	}

	onPacketReceived(dt: number, dd: Uint8Array) {
		const debugOnly = true;
		// Framing (length + type) is intact even for frame types this
		// build does not know, so unknown/short frames are logged and
		// dropped instead of tearing down the connection: a server
		// adding a frame type must not break push (audit #4).
		const drop = (why: string): void => {
			this.manager.log(`[PUSH] dropping frame type:${dt} len:${dd.length}: ${why}`, debugOnly);
		};
		const sendAck = (packet: Uint8Array): void => {
			this.writeByte(packet).catch((error) => {
				this.manager.log(`[PUSH] ack failed: ${error}`, debugOnly);
			});
		};
		if (dt === 1) {
			if (dd.length < 3) return drop("short ping frame");
			const pingType = dd[0];
			const pingId = (dd[1] << 8) | dd[2];
			const packet = new LegyH2PingFrame(pingType, pingId);
			this.manager.log(`[PUSH] receives ping frame. pingId:${packet.pingId}`, debugOnly);
			if (packet.pingType === LegyH2PingFrameType.ACK_REQUIRED) {
				sendAck(packet.ackPacket());
				this.manager.log(`[PUSH] send ping ack. pingId:${pingId}`, debugOnly);
				this.manager.onPingCallback(pingId);
			} else if (
				packet.pingType !== LegyH2PingFrameType.ACK &&
				packet.pingType !== LegyH2PingFrameType.NONE
			) {
				drop(`unknown ping type ${pingType}`);
			}
		} else if (dt === 3) {
			if (dd.length < 2) return drop("short sign-on frame");
			const req = (dd[0] << 8) | dd[1];
			const requestId = req & 0x7fff;
			const isFin = (req & 0x8000) !== 0;
			let responsePayload = dd.subarray(2);
			const packet = new LegyH2SignOnResponseFrame(requestId, isFin, responsePayload);
			if (packet.isFin) {
				if (this.notFinPayloads[requestId]) {
					const a = this.notFinPayloads[requestId];
					const newPayload = new Uint8Array(a.length + responsePayload.length);
					newPayload.set(a);
					newPayload.set(responsePayload, a.length);
					responsePayload = newPayload;
					delete this.notFinPayloads[requestId];
				}
				this.manager.onSignOnResponse(requestId, isFin, responsePayload);
			} else {
				this.manager.log(
					`[PUSH] receives long data. requestId: ${requestId}, req=${req}`,
					debugOnly,
				);
				const prev = this.notFinPayloads[requestId] ?? new Uint8Array(0);
				// Bound reassembly: a peer that never sends FIN must
				// not grow memory without limit (audit #16).
				if (
					prev.length + responsePayload.length > MAX_NOT_FIN_BYTES ||
					(this.notFinPayloads[requestId] === undefined &&
						Object.keys(this.notFinPayloads).length >= MAX_NOT_FIN_REQUESTS)
				) {
					delete this.notFinPayloads[requestId];
					return drop(`sign-on reassembly limit for requestId ${requestId}`);
				}
				const combined = new Uint8Array(prev.length + responsePayload.length);
				combined.set(prev);
				combined.set(responsePayload, prev.length);
				this.notFinPayloads[requestId] = combined;
			}
		} else if (dt === 4) {
			if (dd.length < 6) return drop("short push frame");
			const pushType = dd[0];
			const serviceType = dd[1];
			const pushId = (dd[2] << 24) | (dd[3] << 16) | (dd[4] << 8) | dd[5];
			const pushPayload = dd.subarray(6);
			const packet = new LegyH2PushFrame(pushType, serviceType, pushId, pushPayload);
			this.manager.log(`[PUSH] receives push frame. service:${packet.serviceType}`, debugOnly);
			if (
				packet.pushType === LegyH2PushFrameType.NONE ||
				packet.pushType === LegyH2PushFrameType.ACK_REQUIRED
			) {
				if (packet.pushType === LegyH2PushFrameType.ACK_REQUIRED) {
					sendAck(packet.ackPacket());
					this.manager.log(`[PUSH] send push ack. service:${serviceType}`, debugOnly);
				}
				this.manager.onPushResponse(packet);
			} else if (packet.pushType !== LegyH2PushFrameType.ACK) {
				drop(`unknown push type ${pushType}`);
			}
		} else {
			drop("unknown frame type");
		}
	}

	async close(): Promise<void> {
		if (this.#closePromise) return this.#closePromise;
		this._closed = true;
		this.#closePromise = (async () => {
			try {
				this.reqStream?.close();
			} catch {
				// ignore
			}
			// Abort first: this is what actually terminates a fetch whose
			// response headers have not arrived yet.
			try {
				this.#abort?.abort();
			} catch {
				// ignore
			}
			const reader = this.#reader;
			if (reader) {
				await reader.cancel().catch(() => {});
			} else if (this.resStream) {
				await this.resStream.cancel().catch(() => {});
			}
		})();
		await this.#closePromise;
	}
}
