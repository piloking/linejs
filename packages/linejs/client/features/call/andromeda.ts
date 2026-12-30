// SIP-over-UDP transport for LINE call media plane.
// Uses node:dgram for UDP (works in Node and Deno without flags).

import { Buffer } from "node:buffer";
import type { Socket as DgramSocket } from "node:dgram";
import type { CallRouteStruct } from "@evex-dev/linejs-types/struct_types";
import type { CallTransport } from "./session.ts";
import {
	buildSip,
	digestResponse,
	getStatusCode,
	newBranch,
	parseDigestChallenge,
	parseSip,
	randomCallId,
} from "./sip.ts";
import { buildAudioOffer, buildAudioOfferMikey, parseSdp, readCrypto, readKeyMgmt } from "./sdp.ts";
import { buildMikeyPke, mikeyFromBase64, mikeyToBase64, parseMikey } from "./mikey.ts";
import {
	buildRtp,
	deriveSrtpContext,
	parseRtp,
	type SrtpCryptoContext,
	srtpDecrypt,
	srtpEncrypt,
	SRTP_KEYING_LEN,
} from "./srtp.ts";

export interface AndromedaTransportOpts {
	localMid: string;
	userAgent?: string;
	timeoutMs?: number;
}

type UdpSocket = DgramSocket;

/** Endpoint extracted from a CallRoute. SIP signaling + media live on
 *  the same UDP host:port for LINE; SRTP packets flow back over RTP-
 *  established socket pairs after the SDP answer. */
interface CallRouteEndpoint {
	host: string;
	port: number;
	tcpPort?: number;
	host6?: string;
	fromToken: string;
	stnpk?: Uint8Array;
}

/** Decode a base64 string to Uint8Array. */
function b64decode(s: string): Uint8Array {
	const normalized = s.replace(/\s/g, "").replace(/-/g, "+").replace(/_/g, "/");
	const bin = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

/** Resolve the SIP/SRTP endpoint + credentials from a CallRoute. */
function routeEndpoint(r: CallRouteStruct): CallRouteEndpoint {
	if (!r.voipAddress) throw new Error("CallRoute: no voipAddress");
	if (!r.voipUdpPort) throw new Error("CallRoute: no voipUdpPort");
	if (!r.fromToken) throw new Error("CallRoute: no fromToken");
	// Snapshot plain values; later mutation of the route must not
	// change an in-flight dialog.
	return {
		host: r.voipAddress.split(",")[0]!.trim(),
		port: r.voipUdpPort,
		tcpPort: r.voipTcpPort,
		host6: r.voipAddress6?.split(",")[0]?.trim() || undefined,
		fromToken: r.fromToken,
		stnpk: r.stnpk ? b64decode(r.stnpk) : undefined,
	};
}

/** Strip characters that would break out of a SIP header value. */
function sipSafe(value: string): string {
	return value.replace(/[\r\n<>;"]/g, "");
}

export class AndromedaTransport implements CallTransport {
	#opts: AndromedaTransportOpts;
	#sock?: UdpSocket;
	#route?: CallRouteStruct;
	#cseq = 0;
	#pending: { resolve: (msg: Uint8Array) => void; reject: (e: Error) => void }[] = [];
	#sipQueue: Uint8Array[] = [];
	#closed = false;
	#sendChain: Promise<void> = Promise.resolve();
	#sipFrom?: string;
	#sipFromTag?: string;
	#callId?: string;
	#peerTarget?: string;
	#peerToTag?: string;
	#refreshTimer?: ReturnType<typeof setTimeout>;
	#keepaliveTimer?: ReturnType<typeof setTimeout>;
	#localKey?: Uint8Array;
	#remoteKey?: Uint8Array;
	#srtpSend?: SrtpCryptoContext;
	#srtpRecv?: SrtpCryptoContext;
	#rtp?: {
		host: string;
		port: number;
		ssrc: number;
		seq: number;
		timestamp: number;
	};
	#rtpQueue: Uint8Array[] = [];
	#rtpWaiters: ((b: Uint8Array | null) => void)[] = [];
	#endpoint?: CallRouteEndpoint;

	constructor(opts: AndromedaTransportOpts) {
		this.#opts = opts;
	}

	async connect(opts: { route: CallRouteStruct }): Promise<void> {
		if (this.#sock) throw new Error("AndromedaTransport: already connected");
		this.#closed = false;
		this.#route = opts.route;
		const ep = routeEndpoint(opts.route);
		this.#endpoint = ep;
		const dgram = await import("node:dgram");
		const sock: UdpSocket = dgram.createSocket("udp4");
		this.#sock = sock;
		try {
			await new Promise<void>((res, rej) => {
				const onError = (e: Error) => rej(e);
				sock.once("error", onError);
				sock.bind({ address: "0.0.0.0", port: 0 }, () => {
					sock.off("error", onError);
					res();
				});
			});
			sock.on("message", (buf, rinfo) => {
				const u8 = new Uint8Array(buf);
				// SIP text vs RTP (version 2). Anything else is dropped,
				// never fed to a SIP waiter.
				const text = new TextDecoder().decode(u8.subarray(0, Math.min(u8.length, 16)));
				const isSip =
					/^(SIP\/2\.0|[A-Z]+ [^ ]+ SIP\/2\.0)/.test(text) ||
					/^(INVITE|ACK|BYE|CANCEL|OPTIONS|REGISTER) /.test(text);
				if (isSip) {
					if (rinfo.port !== ep.port) return;
					const w = this.#pending.shift();
					if (w) w.resolve(u8);
					else if (this.#sipQueue.length < 16) this.#sipQueue.push(u8);
				} else if (
					this.#rtp &&
					rinfo.port === this.#rtp.port &&
					rinfo.address === this.#rtp.host &&
					u8.length >= 12 &&
					u8[0]! >> 6 === 2
				) {
					this.#enqueueRtp(u8);
				}
			});
			const status = await this.register();
			if (status !== 200) throw new Error(`REGISTER failed: ${status}`);
			this.#scheduleRefresh();
		} catch (error) {
			await this.#closeSocket();
			throw error;
		}
	}

	#scheduleRefresh() {
		if (this.#refreshTimer !== undefined) clearTimeout(this.#refreshTimer);
		// Expires: 300 — re-register before expiry.
		this.#refreshTimer = setTimeout(() => {
			this.register()
				.then(() => this.#scheduleRefresh())
				.catch(() => {
					/* next invite/close surfaces the failure */
				});
		}, 240_000);
		this.#refreshTimer.unref?.();
	}

	async #closeSocket(): Promise<void> {
		const sock = this.#sock;
		this.#sock = undefined;
		if (sock) await new Promise<void>((res) => sock.close(() => res()));
	}

	#enqueueRtp(p: Uint8Array) {
		const w = this.#rtpWaiters.shift();
		if (w) w(p);
		else {
			if (this.#rtpQueue.length >= 256) this.#rtpQueue.shift();
			this.#rtpQueue.push(p);
		}
	}
	#takeRtp(): Promise<Uint8Array | null> {
		if (this.#rtpQueue.length) return Promise.resolve(this.#rtpQueue.shift()!);
		return new Promise((res) => this.#rtpWaiters.push(res));
	}

	async close(): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		try {
			await this.bye();
		} catch {
			/* dialog may not exist */
		}
		if (this.#refreshTimer !== undefined) clearTimeout(this.#refreshTimer);
		if (this.#keepaliveTimer !== undefined) clearTimeout(this.#keepaliveTimer);
		this.#refreshTimer = undefined;
		this.#keepaliveTimer = undefined;
		for (const w of this.#pending.splice(0)) w.reject(new Error("transport closed"));
		this.#sipQueue = [];
		for (const w of this.#rtpWaiters.splice(0)) w(null);
		this.#rtpQueue = [];
		this.#localKey?.fill(0);
		this.#remoteKey?.fill(0);
		this.#localKey = undefined;
		this.#remoteKey = undefined;
		await this.#closeSocket();
	}

	/** Send SIP BYE to terminate an established dialog. Best-effort. */
	async bye(): Promise<void> {
		if (!this.#callId || !this.#peerTarget || !this.#peerToTag) return;
		const ep = routeEndpoint(this.#route!);
		const ua = this.#opts.userAgent ?? "Line/26.18.2";
		this.#cseq++;
		await this.#sendTo(
			{ host: ep.host, port: ep.port },
			{
				startLine: `BYE ${this.#peerTarget} SIP/2.0`,
				headers: {
					Via: `SIP/2.0/UDP ${this.#opts.localMid}.invalid;branch=${newBranch()};rport`,
					"Max-Forwards": "70",
					From: `${this.#sipFrom};tag=${this.#sipFromTag}`,
					To: `<${this.#peerTarget}>;tag=${this.#peerToTag}`,
					"Call-ID": this.#callId,
					CSeq: `${this.#cseq} BYE`,
					"User-Agent": ua,
					"Content-Length": "0",
				},
				body: "",
			},
		);
		// Best-effort: ignore the 200 reply
	}

	/**
	 * Wait for an incoming INVITE on the registered transport, answer
	 * with 100 Trying → 180 Ringing → 200 OK + SDP answer, then ACK.
	 * Sets up SRTP contexts the same way `invite()` does.
	 */
	async answer(
		opts: {
			localHost?: string;
			localPort?: number;
			decryptKey?: Uint8Array;
			ringMs?: number;
		} = {},
	): Promise<{ remoteKey: Uint8Array; mix: { host: string; port: number } }> {
		const ep = routeEndpoint(this.#route!);
		const invite = parseSip(await this.#receive());
		if (!invite.startLine.startsWith("INVITE")) {
			throw new Error(`answer: expected INVITE, got ${invite.startLine}`);
		}
		const via = invite.headers["Via"];
		const from = invite.headers["From"];
		const to = invite.headers["To"];
		const callId = invite.headers["Call-ID"];
		const cseq = invite.headers["CSeq"];
		if (!via || !from || !to || !callId || !cseq) {
			throw new Error("answer: INVITE missing required headers");
		}
		const toTag = newBranch().slice(7, 15);
		const respHeaders = (): Record<string, string> => ({
			Via: via,
			From: from,
			To: `${to};tag=${toTag}`,
			"Call-ID": callId,
			CSeq: cseq,
			"User-Agent": this.#opts.userAgent ?? "Line/26.18.2",
			"Content-Length": "0",
		});
		// 100 Trying immediately
		await this.#sendTo(
			{ host: ep.host, port: ep.port },
			{
				startLine: "SIP/2.0 100 Trying",
				headers: respHeaders(),
				body: "",
			},
		);
		// 180 Ringing
		await this.#sendTo(
			{ host: ep.host, port: ep.port },
			{
				startLine: "SIP/2.0 180 Ringing",
				headers: respHeaders(),
				body: "",
			},
		);
		if (opts.ringMs) await new Promise((r) => setTimeout(r, opts.ringMs));
		try {
			return await this.#answerAfterRinging(ep, invite, respHeaders, opts);
		} catch (error) {
			// Final response so the peer does not wait for timeout.
			await this.#sendTo(
				{ host: ep.host, port: ep.port },
				{ startLine: "SIP/2.0 488 Not Acceptable Here", headers: respHeaders(), body: "" },
			).catch(() => {});
			throw error;
		}
	}

	async #answerAfterRinging(
		ep: CallRouteEndpoint,
		invite: ReturnType<typeof parseSip>,
		respHeaders: () => Record<string, string>,
		opts: { localHost?: string; localPort?: number; decryptKey?: Uint8Array },
	): Promise<{ remoteKey: Uint8Array; mix: { host: string; port: number } }> {
		const from = invite.headers["From"]!;
		const to = invite.headers["To"]!;
		const callId = invite.headers["Call-ID"]!;
		const toTag = /tag=([^;>\s]+)/.exec(respHeaders().To)?.[1] ?? "";
		// Parse offer SDP, build answer
		const offer = parseSdp(invite.body);
		const audio = offer.media.find((m) => m.type === "audio");
		if (!audio) throw new Error("answer: no audio in offer");

		// Recover remote key (SDES or MIKEY)
		let remoteKey: Uint8Array | null = null;
		const sdes = readCrypto(audio)[0];
		if (sdes) remoteKey = sdes.key;
		else {
			const km = readKeyMgmt(offer) ?? readKeyMgmt(audio);
			if (km && km.proto === "mikey") {
				const mk = parseMikey(mikeyFromBase64(km.data));
				if (mk.kemacEncrypted && opts.decryptKey) {
					remoteKey = await decryptMikeyKemac(mk, opts.decryptKey);
				}
			}
		}
		if (!remoteKey) throw new Error("answer: no recoverable remote key in offer");

		const localKey = new Uint8Array(SRTP_KEYING_LEN);
		crypto.getRandomValues(localKey);
		const localHost = opts.localHost ?? this.#sock?.address().address ?? "0.0.0.0";
		const localPort = opts.localPort ?? this.#sock?.address().port ?? 0;
		const answerSdp = buildAudioOffer({
			host: localHost,
			port: localPort,
			crypto: { suite: "AES_CM_128_HMAC_SHA1_80", key: localKey },
			username: this.#opts.localMid,
		});

		await this.#sendTo(
			{ host: ep.host, port: ep.port },
			{
				startLine: "SIP/2.0 200 OK",
				headers: {
					...respHeaders(),
					"Content-Type": "application/sdp",
					"Content-Length": String(answerSdp.length),
				},
				body: answerSdp,
			},
		);

		// Wait for ACK (skip retransmissions/other requests).
		for (;;) {
			const ack = parseSip(await this.#receive());
			if (ack.startLine.startsWith("ACK")) break;
		}

		this.#srtpSend = await deriveSrtpContext(localKey);
		this.#srtpRecv = await deriveSrtpContext(remoteKey);
		const offerC = audio.c ?? offer.c ?? "";
		const offerHost = offerC.split(/\s+/)[2] ?? ep.host;
		this.#rtp = {
			host: offerHost,
			port: audio.port || ep.port,
			ssrc: Math.floor(Math.random() * 0xffffffff) >>> 0,
			seq: Math.floor(Math.random() * 0x10000),
			timestamp: Math.floor(Math.random() * 0x10000),
		};
		this.#callId = callId;
		this.#sipFrom = to;
		this.#sipFromTag = toTag;
		const fromTagMatch = from.match(/tag=([^;>\s]+)/);
		if (fromTagMatch) this.#peerToTag = fromTagMatch[1];
		const targetMatch = from.match(/<([^>]+)>/);
		if (targetMatch) this.#peerTarget = targetMatch[1];
		return { remoteKey, mix: { host: this.#rtp.host, port: this.#rtp.port } };
	}

	/** Send SIP OPTIONS as a keep-alive ping to the cscf. */
	async optionsPing(): Promise<void> {
		const ep = routeEndpoint(this.#route!);
		const ua = this.#opts.userAgent ?? "Line/26.18.2";
		this.#cseq++;
		await this.#sendTo(
			{ host: ep.host, port: ep.port },
			{
				startLine: `OPTIONS sip:${ep.host} SIP/2.0`,
				headers: {
					Via: `SIP/2.0/UDP ${this.#opts.localMid}.invalid;branch=${newBranch()};rport`,
					"Max-Forwards": "70",
					From: `${this.#sipFrom};tag=${this.#sipFromTag}`,
					To: `<sip:${ep.host}>`,
					"Call-ID": this.#callId ?? randomCallId(this.#opts.localMid),
					CSeq: `${this.#cseq} OPTIONS`,
					"User-Agent": ua,
					"Content-Length": "0",
				},
				body: "",
			},
		);
	}

	async send(opusPacket: Uint8Array, samples = 960): Promise<void> {
		if (!this.#srtpSend || !this.#rtp) {
			throw new Error("AndromedaTransport.send: call not established (INVITE first)");
		}
		// Serialize so seq order matches UDP send order.
		const run = this.#sendChain.then(async () => {
			const rtp = buildRtp({
				payloadType: 96,
				seq: this.#rtp!.seq++ & 0xffff,
				timestamp: (this.#rtp!.timestamp += samples) >>> 0,
				ssrc: this.#rtp!.ssrc,
				payload: opusPacket,
			});
			const wire = await srtpEncrypt(this.#srtpSend!, rtp);
			await new Promise<void>((res, rj) => {
				this.#sock!.send(wire, this.#rtp!.port, this.#rtp!.host, (e) => (e ? rj(e) : res()));
			});
		});
		this.#sendChain = run.catch(() => {});
		await run;
	}

	async *receive(): AsyncIterable<Uint8Array> {
		if (!this.#srtpRecv) {
			throw new Error("AndromedaTransport.receive: call not established (INVITE first)");
		}
		while (true) {
			const wire = await this.#takeRtp();
			if (!wire) return;
			try {
				const rtp = await srtpDecrypt(this.#srtpRecv, wire);
				const parsed = parseRtp(rtp);
				if (parsed.payloadType !== 96) continue;
				yield parsed.payload;
			} catch {
				/* drop bad packet */
			}
		}
	}

	/** REGISTER against cscf. Returns final SIP status (200 = registered). */
	async register(): Promise<number> {
		const ep = routeEndpoint(this.#route!);
		const token = ep.fromToken;
		const target = `sip:${ep.host}`;
		const callId = this.#callId ?? randomCallId(this.#opts.localMid);
		const fromTag = this.#sipFromTag ?? newBranch().slice(7, 15);
		this.#callId = callId;
		this.#sipFromTag = fromTag;
		this.#sipFrom = `<sip:${this.#opts.localMid}@${ep.host}>`;
		const ua = this.#opts.userAgent ?? "Line/26.18.2";

		const baseHeaders = (cseq: number, auth?: string): Record<string, string> => ({
			Via: `SIP/2.0/UDP ${this.#opts.localMid}.invalid;branch=${newBranch()};rport`,
			"Max-Forwards": "70",
			From: `<sip:${this.#opts.localMid}@${ep.host}>;tag=${fromTag}`,
			To: `<sip:${this.#opts.localMid}@${ep.host}>`,
			"Call-ID": callId,
			CSeq: `${cseq} REGISTER`,
			"User-Agent": ua,
			Contact: `<sip:${this.#opts.localMid}@invalid:0>`,
			Expires: "300",
			"Content-Length": "0",
			...(auth ? { Authorization: auth } : {}),
		});

		const dst = { host: ep.host, port: ep.port };
		this.#cseq++;
		await this.#sendTo(dst, {
			startLine: `REGISTER ${target} SIP/2.0`,
			headers: baseHeaders(this.#cseq),
			body: "",
		});
		let challenge = parseSip(await this.#receive());
		while ((getStatusCode(challenge.startLine) ?? 0) < 200 && getStatusCode(challenge.startLine)) {
			challenge = parseSip(await this.#receive());
		}
		const status = getStatusCode(challenge.startLine);
		if (status === 200) return 200;
		if (status !== 401 && status !== 407) {
			throw new Error(`REGISTER unexpected status: ${challenge.startLine}`);
		}
		const wwwAuth =
			challenge.headers["WWW-Authenticate"] ?? challenge.headers["Proxy-Authenticate"] ?? "";
		const d = parseDigestChallenge(wwwAuth);
		const auth = await digestResponse({
			username: this.#opts.localMid,
			password: token,
			realm: d.realm ?? ep.host,
			nonce: d.nonce ?? "",
			uri: target,
			method: "REGISTER",
			qop: d.qop || undefined,
			opaque: d.opaque,
			algorithm: d.algorithm,
		});

		this.#cseq++;
		await this.#sendTo(dst, {
			startLine: `REGISTER ${target} SIP/2.0`,
			headers: baseHeaders(this.#cseq, auth),
			body: "",
		});
		let final = parseSip(await this.#receive());
		while ((getStatusCode(final.startLine) ?? 0) < 200 && getStatusCode(final.startLine)) {
			final = parseSip(await this.#receive());
		}
		return getStatusCode(final.startLine) ?? 0;
	}

	/**
	 * INVITE the peer via cscf. Returns the SDP answer from the 200 OK,
	 * and configures the SRTP send/receive contexts for media exchange.
	 * When `stnpk` is set on the route, the SDP offer uses MIKEY-PKE
	 * (LINE's actual wire format) instead of SDES `a=crypto:`.
	 */
	async invite(opts: {
		to: string;
		localHost?: string;
		localPort?: number;
		/** Optional RSA private key (SPKI/PKCS8) used to decrypt a MIKEY
		 *  answer from the peer. Required to fully complete a MIKEY-PKE
		 *  call; without it the answer's KEMAC is opaque. */
		decryptKey?: Uint8Array;
	}): Promise<{ status: number; remoteKey: Uint8Array; mix: { host: string; port: number } }> {
		const ep = routeEndpoint(this.#route!);

		// Generate local SRTP key (16-byte key + 14-byte salt = 30 bytes)
		const localKey = new Uint8Array(SRTP_KEYING_LEN);
		crypto.getRandomValues(localKey);
		this.#localKey = localKey;

		const localHost = opts.localHost ?? this.#sock?.address().address ?? "0.0.0.0";
		const localPort = opts.localPort ?? this.#sock?.address().port ?? 0;
		const stnpk = ep.stnpk;
		const offerSdp = stnpk
			? buildAudioOfferMikey({
					host: localHost,
					port: localPort,
					mikeyBase64: mikeyToBase64(
						await buildMikeyPke({
							peerPublicKey: stnpk,
							tgk: localKey,
							initiatorId: this.#opts.localMid,
							responderId: opts.to,
						}),
					),
					username: this.#opts.localMid,
				})
			: buildAudioOffer({
					host: localHost,
					port: localPort,
					crypto: { suite: "AES_CM_128_HMAC_SHA1_80", key: localKey },
					username: this.#opts.localMid,
				});

		const target = `sip:${opts.to}@${ep.host}`;
		this.#cseq++;
		const ua = this.#opts.userAgent ?? "Line/26.18.2";
		await this.#sendTo(
			{ host: ep.host, port: ep.port },
			{
				startLine: `INVITE ${target} SIP/2.0`,
				headers: {
					Via: `SIP/2.0/UDP ${this.#opts.localMid}.invalid;branch=${newBranch()};rport`,
					"Max-Forwards": "70",
					From: `${this.#sipFrom};tag=${this.#sipFromTag}`,
					To: `<${target}>`,
					"Call-ID": this.#callId!,
					CSeq: `${this.#cseq} INVITE`,
					"User-Agent": ua,
					Contact: `<sip:${this.#opts.localMid}@invalid:0>`,
					"Content-Type": "application/sdp",
					"Content-Length": String(offerSdp.length),
				},
				body: offerSdp,
			},
		);

		// Read responses until we get a final (not 1xx).
		let response = parseSip(await this.#receive());
		while (true) {
			const status = getStatusCode(response.startLine) ?? 0;
			if (status >= 200) break;
			response = parseSip(await this.#receive());
		}
		const finalStatus = getStatusCode(response.startLine) ?? 0;
		if (finalStatus !== 200) {
			// ACK the non-2xx final response (same CSeq as INVITE).
			await this.#sendTo(
				{ host: ep.host, port: ep.port },
				{
					startLine: `ACK ${target} SIP/2.0`,
					headers: {
						Via: `SIP/2.0/UDP ${this.#opts.localMid}.invalid;branch=${newBranch()};rport`,
						"Max-Forwards": "70",
						From: `${this.#sipFrom};tag=${this.#sipFromTag}`,
						To: response.headers["To"] ?? `<${target}>`,
						"Call-ID": this.#callId!,
						CSeq: `${this.#cseq} ACK`,
						"User-Agent": ua,
						"Content-Length": "0",
					},
					body: "",
				},
			).catch(() => {});
			throw new Error(`INVITE failed: ${response.startLine}`);
		}
		// Parse SDP answer — handle both SDES (a=crypto:) and MIKEY (a=key-mgmt:mikey)
		const answer = parseSdp(response.body);
		const audio = answer.media.find((m) => m.type === "audio");
		if (!audio) throw new Error("INVITE: no audio in SDP answer");
		let remoteKey: Uint8Array | null = null;
		const sdes = readCrypto(audio)[0];
		if (sdes) {
			remoteKey = sdes.key;
		} else {
			const km = readKeyMgmt(answer) ?? readKeyMgmt(audio);
			if (km && km.proto === "mikey") {
				const mk = parseMikey(mikeyFromBase64(km.data));
				if (!mk.kemacEncrypted) throw new Error("INVITE: MIKEY answer has no KEMAC");
				if (!opts.decryptKey) {
					throw new Error("INVITE: peer sent MIKEY-PKE answer but no decryptKey supplied");
				}
				remoteKey = await decryptMikeyKemac(mk, opts.decryptKey);
			}
		}
		if (!remoteKey) throw new Error("INVITE: no crypto/key-mgmt in SDP answer");
		this.#remoteKey = remoteKey;
		this.#srtpSend = await deriveSrtpContext(localKey);
		this.#srtpRecv = await deriveSrtpContext(remoteKey);
		// SRTP flows to the SDP-answer's connection address + media port.
		const answerC = audio.c ?? answer.c ?? "";
		const ansHost = answerC.split(/\s+/)[2] ?? ep.host;
		this.#rtp = {
			host: ansHost,
			port: audio.port || ep.port,
			ssrc: Math.floor(Math.random() * 0xffffffff) >>> 0,
			seq: Math.floor(Math.random() * 0x10000),
			timestamp: Math.floor(Math.random() * 0x10000),
		};
		// Capture dialog identifiers for BYE
		this.#peerTarget = target;
		const toHdr = response.headers["To"] ?? "";
		const tagMatch = toHdr.match(/tag=([^;>\s]+)/);
		if (tagMatch) this.#peerToTag = tagMatch[1];

		// ACK to complete the 3-way handshake. For 2xx the ACK carries
		// the INVITE's CSeq number (RFC 3261 §17.1.1.3).
		await this.#sendTo(
			{ host: ep.host, port: ep.port },
			{
				startLine: `ACK ${target} SIP/2.0`,
				headers: {
					Via: `SIP/2.0/UDP ${this.#opts.localMid}.invalid;branch=${newBranch()};rport`,
					"Max-Forwards": "70",
					From: `${this.#sipFrom};tag=${this.#sipFromTag}`,
					To: response.headers["To"] ?? `<${target}>`,
					"Call-ID": this.#callId!,
					CSeq: `${this.#cseq} ACK`,
					"User-Agent": ua,
					"Content-Length": "0",
				},
				body: "",
			},
		);

		return {
			status: finalStatus,
			remoteKey,
			mix: { host: this.#rtp.host, port: this.#rtp.port },
		};
	}

	#sendTo(
		dst: { host: string; port: number },
		msg: { startLine: string; headers: Record<string, string>; body: string },
	) {
		return new Promise<void>((res, rj) => {
			this.#sock!.send(buildSip(msg), dst.port, dst.host, (e) => (e ? rj(e) : res()));
		});
	}

	#receive(): Promise<Uint8Array> {
		const queued = this.#sipQueue.shift();
		if (queued) return Promise.resolve(queued);
		if (this.#closed) return Promise.reject(new Error("transport closed"));
		const timeout = this.#opts.timeoutMs ?? 5000;
		return new Promise<Uint8Array>((res, rj) => {
			const waiter = {
				resolve: (buf: Uint8Array) => {
					clearTimeout(t);
					res(buf);
				},
				reject: (e: Error) => {
					clearTimeout(t);
					rj(e);
				},
			};
			const t = setTimeout(() => {
				const index = this.#pending.indexOf(waiter);
				if (index !== -1) this.#pending.splice(index, 1);
				rj(new Error("SIP receive timeout"));
			}, timeout);
			this.#pending.push(waiter);
		});
	}
}

/** Decrypt a peer's MIKEY-PKE KEMAC to recover the SRTP master key. */
async function decryptMikeyKemac(
	parsed: ReturnType<typeof parseMikey>,
	pkcs8PrivateKey: Uint8Array,
): Promise<Uint8Array> {
	if (!parsed.pkeBody) throw new Error("MIKEY answer: missing PKE body");
	if (!parsed.kemacEncrypted) throw new Error("MIKEY answer: missing KEMAC");
	if (!parsed.kemacMac || !parsed.macInput) throw new Error("MIKEY answer: missing MAC");
	const priv = await crypto.subtle.importKey(
		"pkcs8",
		toArrayBuffer(pkcs8PrivateKey),
		{ name: "RSA-OAEP", hash: "SHA-1" },
		false,
		["decrypt"],
	);
	const envKey = new Uint8Array(
		await crypto.subtle.decrypt({ name: "RSA-OAEP" }, priv, toArrayBuffer(parsed.pkeBody)),
	);
	const { createHmac, createCipheriv, timingSafeEqual } = await import("node:crypto");
	const derive = (label: number) => {
		const info = new Uint8Array(8);
		new DataView(info.buffer).setUint32(0, parsed.csbId, false);
		new DataView(info.buffer).setUint32(4, label, false);
		return createHmac("sha1", Buffer.from(envKey)).update(Buffer.from(info)).digest();
	};
	// Verify KEMAC MAC (auth label 1) before trusting the key material.
	const expectedMac = createHmac("sha1", derive(1).subarray(0, 16))
		.update(Buffer.from(parsed.macInput))
		.digest();
	if (
		parsed.kemacMac.length !== expectedMac.length ||
		!timingSafeEqual(Buffer.from(parsed.kemacMac), expectedMac)
	) {
		throw new Error("MIKEY answer: KEMAC MAC verification failed");
	}
	const encrKey = new Uint8Array(derive(0)).subarray(0, 16);
	const iv = new Uint8Array(16);
	const c = createCipheriv("aes-128-ctr", Buffer.from(encrKey), Buffer.from(iv));
	const inner = Buffer.concat([c.update(Buffer.from(parsed.kemacEncrypted)), c.final()]);
	if (inner.length < 5 + 30) throw new Error("MIKEY answer: KEMAC too short");
	const keyLen = inner.readUInt16BE(3);
	if (keyLen !== 30 || inner.length < 5 + keyLen) {
		throw new Error("MIKEY answer: unexpected KEY_DATA length");
	}
	return new Uint8Array(inner.subarray(5, 5 + 30));
}

/** Strict ArrayBuffer slice — avoids the SharedArrayBuffer ambiguity on
 *  Uint8Array.buffer when calling WebCrypto. */
function toArrayBuffer(u: Uint8Array): ArrayBuffer {
	const ab = new ArrayBuffer(u.byteLength);
	new Uint8Array(ab).set(u);
	return ab;
}
