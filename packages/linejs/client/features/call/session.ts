// CallSession — control plane is real, transport is pluggable.
import type { Client } from "../../mod.ts";
import type * as LINETypes from "@evex-dev/linejs-types";
import type {
	AudioDecoder,
	AudioEncoder,
	AudioSink,
	AudioSource,
	CodecFactory,
	PcmFrame,
} from "./audio.ts";
import { bufferSource, defaultCodecFactory } from "./audio.ts";
import { TypedEventEmitter } from "../../../base/core/typed-event-emitter/index.ts";

export type CallSessionState =
	| "idle"
	| "acquiring"
	| "connecting"
	| "ringing"
	| "in-call"
	| "ending"
	| "ended"
	| "failed";

export type CallKind = "AUDIO" | "VIDEO" | "FACEPLAY";

export interface CallSessionOpts {
	/** Signaling kind. The media pipeline is audio-only (48kHz mono)
	 *  regardless of kind; VIDEO/FACEPLAY do not add a video path. */
	to: string;
	kind?: CallKind;
	fromEnvInfo?: Record<string, string>;
	codecs?: CodecFactory;
	transport?: CallTransport;
}

export interface CallTransport {
	connect(opts: { route: LINETypes.CallRoute }): Promise<void>;
	close(): Promise<void>;
	send(packet: Uint8Array): void | Promise<void>;
	receive(): AsyncIterable<Uint8Array>;
	/** Optional. When present, CallSession.start() drives the full
	 *  signaling dialog after connect() (SIP INVITE → 200 → ACK). */
	invite?(opts: { to: string }): Promise<unknown>;
	/** Optional. PLANET-style transports may enter ringing after INVITE and
	 *  only become media-ready after the peer sends CONN_REQ. */
	waitForAnswer?(opts?: { to: string }): Promise<unknown>;
}

export function createStubTransport(): CallTransport {
	return {
		connect() {
			throw new Error("CallTransport not configured");
		},
		close() {
			return Promise.resolve();
		},
		send() {
			throw new Error("stubTransport.send");
		},
		async *receive() {
			/* */
		},
	};
}

/** @deprecated Shared instance; prefer createStubTransport(). */
export const stubTransport: CallTransport = createStubTransport();

export type CallSessionEvents = {
	state: (newState: CallSessionState, prev: CallSessionState) => void;
	connected: (route: LINETypes.CallRoute) => void;
	ended: (reason: string) => void;
	error: (err: Error) => void;
};

export class CallSession extends TypedEventEmitter<CallSessionEvents> {
	#client: Client;
	#opts: CallSessionOpts;
	#state: CallSessionState = "idle";
	#route?: LINETypes.CallRoute;
	#transport: CallTransport;
	#codecs: CodecFactory;
	#encoder?: AudioEncoder;
	#encoderFormat?: string;
	#decoder?: AudioDecoder;
	#sendAbort?: AbortController;
	#receiveSink?: AudioSink;
	#startPromise?: Promise<LINETypes.CallRoute>;
	#endPromise?: Promise<void>;
	#generation = 0;
	#sending = false;

	constructor(client: Client, opts: CallSessionOpts) {
		super();
		this.#client = client;
		this.#opts = opts;
		this.#transport = opts.transport ?? createStubTransport();
		this.#codecs = opts.codecs ?? defaultCodecFactory;
	}

	get state(): CallSessionState {
		return this.#state;
	}
	get route(): LINETypes.CallRoute | undefined {
		return this.#route;
	}
	get peer(): string {
		return this.#opts.to;
	}
	get kind(): CallKind {
		return this.#opts.kind ?? "AUDIO";
	}

	#setState(s: CallSessionState) {
		if (s === this.#state) return;
		const prev = this.#state;
		this.#state = s;
		this.emit("state", s, prev);
	}

	async start(): Promise<LINETypes.CallRoute> {
		if (this.#state === "in-call" && this.#route) return this.#route;
		if (this.#startPromise) return this.#startPromise;
		if (this.#state !== "idle" && this.#state !== "failed") {
			throw new Error(`start: session cannot start from state=${this.#state}`);
		}
		const generation = ++this.#generation;
		const run = this.#doStart(generation);
		this.#startPromise = run;
		try {
			return await run;
		} finally {
			if (this.#startPromise === run) this.#startPromise = undefined;
		}
	}

	async #doStart(generation: number): Promise<LINETypes.CallRoute> {
		const alive = () => generation === this.#generation;
		this.#setState("acquiring");
		try {
			const route = await this.#client.call.acquireRoute({
				to: this.#opts.to,
				callType: this.#opts.kind ?? "AUDIO",
				fromEnvInfo: this.#opts.fromEnvInfo,
			});
			if (!alive()) throw new Error("session ended during start");
			this.#route = route;
			this.#setState("connecting");
			await this.#transport.connect({ route });
			if (!alive()) throw new Error("session ended during start");
			if (this.#transport.invite) {
				await this.#transport.invite({ to: this.#opts.to });
				if (!alive()) throw new Error("session ended during start");
			}
			if (this.#transport.waitForAnswer) {
				this.#setState("ringing");
				const answer = await this.#transport.waitForAnswer({ to: this.#opts.to });
				if (
					answer &&
					typeof answer === "object" &&
					(answer as { mediaReady?: boolean }).mediaReady === false
				) {
					throw new Error("call media not ready");
				}
				if (!alive()) throw new Error("session ended during start");
			}
			this.#setState("in-call");
			this.emit("connected", route);
			return route;
		} catch (e) {
			if (alive()) {
				this.#route = undefined;
				this.#setState("failed");
				const err = e instanceof Error ? e : new Error(String(e));
				this.emit("error", err);
				throw err;
			}
			throw e instanceof Error ? e : new Error(String(e));
		}
	}

	async sendStream(source: AudioSource, opts: { signal?: AbortSignal } = {}): Promise<void> {
		if (this.#state !== "in-call") {
			throw new Error(`sendStream: session not in-call (state=${this.#state})`);
		}
		if (this.#sending) throw new Error("sendStream: already sending");
		this.#sending = true;
		this.#sendAbort = new AbortController();
		const signal = opts.signal
			? mergeSignals(opts.signal, this.#sendAbort.signal)
			: this.#sendAbort.signal;
		try {
			for await (const frame of source.frames({ signal })) {
				if (signal.aborted) break;
				// Encoder is created for the source's actual format;
				// a mid-stream format change is an error.
				if (!this.#encoder) {
					this.#encoder = this.#codecs.newEncoder({
						sampleRate: frame.sampleRate,
						channels: frame.channels,
					});
					this.#encoderFormat = `${frame.sampleRate}/${frame.channels}`;
				} else if (this.#encoderFormat !== `${frame.sampleRate}/${frame.channels}`) {
					throw new Error(
						`sendStream: frame format changed (${this.#encoderFormat} -> ${frame.sampleRate}/${frame.channels})`,
					);
				}
				const enc = this.#encoder;
				const packet = enc.encode(frame);
				if (packet) await this.#transport.send(packet);
			}
		} finally {
			this.#sending = false;
			this.#sendAbort = undefined;
		}
	}

	async sendBuffer(opts: {
		samples: Int16Array;
		sampleRate: number;
		channels?: number;
	}): Promise<void> {
		await this.sendStream(bufferSource(opts));
	}

	async sendFile(opts: {
		bytes: Uint8Array;
		decode: (b: Uint8Array) =>
			| Promise<{
					samples: Int16Array;
					sampleRate: number;
					channels: number;
			  }>
			| { samples: Int16Array; sampleRate: number; channels: number };
	}): Promise<void> {
		const decoded = await opts.decode(opts.bytes);
		await this.sendBuffer(decoded);
	}

	async receiveInto(sink: AudioSink): Promise<void> {
		if (this.#state !== "in-call") {
			throw new Error(`receiveInto: session not in-call (state=${this.#state})`);
		}
		this.#receiveSink = sink;
		const dec = (this.#decoder ??= this.#codecs.newDecoder({
			sampleRate: 48000,
			channels: 1,
		}));
		try {
			for await (const packet of this.#transport.receive()) {
				const frame = dec.decode(packet);
				if (frame) await sink.write(frame);
			}
		} finally {
			await sink.end?.();
		}
	}

	async *received(): AsyncGenerator<PcmFrame> {
		if (this.#state !== "in-call") {
			throw new Error(`received: session not in-call (state=${this.#state})`);
		}
		const dec = (this.#decoder ??= this.#codecs.newDecoder({
			sampleRate: 48000,
			channels: 1,
		}));
		for await (const packet of this.#transport.receive()) {
			const frame = dec.decode(packet);
			if (frame) yield frame;
		}
	}

	async end(reason = "user-ended"): Promise<void> {
		if (this.#state === "ended") return;
		if (this.#endPromise) return this.#endPromise;
		const run = this.#doEnd(reason);
		this.#endPromise = run;
		try {
			await run;
		} finally {
			if (this.#endPromise === run) this.#endPromise = undefined;
		}
	}

	async #doEnd(reason: string): Promise<void> {
		// Invalidate any in-flight start() so it cannot resurrect the
		// session into in-call after end().
		this.#generation++;
		const wasIdle = this.#state === "idle";
		this.#setState("ending");
		this.#sendAbort?.abort();
		try {
			await this.#transport.close();
		} catch {
			/* */
		}
		this.#encoder?.close?.();
		this.#decoder?.close?.();
		this.#encoder = undefined;
		this.#encoderFormat = undefined;
		this.#decoder = undefined;
		try {
			await this.#receiveSink?.end?.();
		} catch {
			/* sink already ended by receiveInto */
		}
		this.#receiveSink = undefined;
		this.#setState("ended");
		if (!wasIdle) this.emit("ended", reason);
	}
}

function mergeSignals(a: AbortSignal, b: AbortSignal): AbortSignal {
	if (a.aborted) return a;
	if (b.aborted) return b;
	if (typeof AbortSignal.any === "function") return AbortSignal.any([a, b]);
	const c = new AbortController();
	const cleanup = () => {
		a.removeEventListener("abort", onA);
		b.removeEventListener("abort", onB);
	};
	const onA = () => {
		cleanup();
		c.abort(a.reason);
	};
	const onB = () => {
		cleanup();
		c.abort(b.reason);
	};
	a.addEventListener("abort", onA, { once: true });
	b.addEventListener("abort", onB, { once: true });
	return c.signal;
}
