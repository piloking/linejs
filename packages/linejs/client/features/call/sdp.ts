// Minimal SDP (RFC 4566) build/parse, scoped to LINE's needs.

export interface SdpSession {
	v?: string;
	o?: string;
	s?: string;
	c?: string;
	t?: string;
	attrs: string[];
	media: SdpMedia[];
	/** Session lines not otherwise modelled (b=/i=/k=/…), verbatim. */
	otherLines?: string[];
}

export interface SdpMedia {
	type: string;
	port: number;
	proto: string;
	formats: string[];
	c?: string;
	attrs: string[];
	otherLines?: string[];
}

function checkLine(value: string, what: string): string {
	if (/[\r\n]/.test(value)) throw new Error(`SDP ${what} contains a newline`);
	return value;
}

export function buildSdp(s: SdpSession): string {
	const lines: string[] = [];
	lines.push(`v=${checkLine(s.v ?? "0", "v")}`);
	if (s.o) lines.push(`o=${checkLine(s.o, "o")}`);
	lines.push(`s=${checkLine(s.s ?? "-", "s")}`);
	if (s.c) lines.push(`c=${checkLine(s.c, "c")}`);
	lines.push(`t=${checkLine(s.t ?? "0 0", "t")}`);
	for (const line of s.otherLines ?? []) lines.push(checkLine(line, "session line"));
	for (const a of s.attrs) lines.push(`a=${checkLine(a, "attribute")}`);
	for (const m of s.media) {
		if (!Number.isInteger(m.port) || m.port < 0 || m.port > 65535) {
			throw new Error(`SDP media port out of range: ${m.port}`);
		}
		lines.push(
			`m=${checkLine(m.type, "media type")} ${m.port} ${checkLine(m.proto, "proto")} ${m.formats.map((x) => checkLine(x, "format")).join(" ")}`,
		);
		if (m.c) lines.push(`c=${checkLine(m.c, "c")}`);
		for (const line of m.otherLines ?? []) lines.push(checkLine(line, "media line"));
		for (const a of m.attrs) lines.push(`a=${checkLine(a, "attribute")}`);
	}
	return lines.join("\r\n") + "\r\n";
}

export function parseSdp(text: string): SdpSession {
	const out: SdpSession = { attrs: [], media: [], otherLines: [] };
	let current: SdpMedia | null = null;
	for (const raw of text.split(/\r?\n/)) {
		if (!raw) continue;
		const eq = raw.indexOf("=");
		if (eq !== 1) continue;
		const k = raw[0];
		const v = raw.slice(2);
		if (k === "m") {
			const [type, port, proto, ...formats] = v.split(/\s+/);
			const portNum = Number(port);
			if (!type || !proto || !Number.isInteger(portNum) || portNum < 0 || portNum > 65535) {
				throw new Error(`SDP malformed m= line: ${raw}`);
			}
			current = { type, port: portNum, proto, formats, attrs: [], otherLines: [] };
			out.media.push(current);
		} else if (current) {
			if (k === "c") current.c = v;
			else if (k === "a") current.attrs.push(v);
			else current.otherLines!.push(raw);
		} else {
			if (k === "v") out.v = v;
			else if (k === "o") out.o = v;
			else if (k === "s") out.s = v;
			else if (k === "c") out.c = v;
			else if (k === "t") out.t = v;
			else if (k === "a") out.attrs.push(v);
			else out.otherLines!.push(raw);
		}
	}
	return out;
}

/** Pull `a=rtpmap:<pt> name/rate[/channels]` entries off an SdpMedia. */
export function readRtpmap(m: SdpMedia): {
	pt: number;
	name: string;
	rate: number;
	channels?: number;
}[] {
	const out = [];
	for (const a of m.attrs) {
		const x = a.match(/^rtpmap:(\d+)\s+([^/]+)\/(\d+)(?:\/(\d+))?/);
		if (x) {
			out.push({
				pt: Number(x[1]),
				name: x[2],
				rate: Number(x[3]),
				channels: x[4] ? Number(x[4]) : undefined,
			});
		}
	}
	return out;
}

/** Pull `a=crypto:N <suite> inline:<key>[|...]` (RFC 4568). */
export function readCrypto(m: SdpMedia): {
	tag: number;
	suite: string;
	key: Uint8Array;
}[] {
	const out = [];
	for (const a of m.attrs) {
		const x = a.match(/^crypto:(\d+)\s+(\S+)\s+inline:([A-Za-z0-9+/=]+)/);
		if (x) {
			out.push({
				tag: Number(x[1]),
				suite: x[2],
				key: base64Decode(x[3]),
			});
		}
	}
	return out;
}

function base64Decode(s: string): Uint8Array {
	let b64 = s.replace(/-/g, "+").replace(/_/g, "/");
	while (b64.length % 4) b64 += "=";
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function base64Encode(b: Uint8Array): string {
	let s = "";
	for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
	return btoa(s);
}

/** Build a `a=crypto:` line per RFC 4568. */
export function cryptoAttr(opts: { tag: number; suite: string; key: Uint8Array }): string {
	return `crypto:${opts.tag} ${opts.suite} inline:${base64Encode(opts.key)}`;
}

/**
 * Pull `a=key-mgmt:mikey <base64>` (RFC 4567). Accepts a media section
 * or a whole session; session-level attributes are searched too, since
 * buildAudioOfferMikey emits key-mgmt at session level. Which level the
 * real peer uses is unverified — reading both is the safe side.
 */
export function readKeyMgmt(target: SdpMedia | SdpSession): { proto: string; data: string } | null {
	const attrSets: string[][] =
		"media" in target ? [...target.media.map((m) => m.attrs), target.attrs] : [target.attrs];
	for (const attrs of attrSets) {
		for (const a of attrs) {
			const x = a.match(/^key-mgmt:(\S+)\s+(\S+)/);
			if (x) return { proto: x[1], data: x[2] };
		}
	}
	return null;
}

/** Build `a=key-mgmt:mikey <base64-message>` (RFC 4567). */
export function keyMgmtMikeyAttr(base64Message: string): string {
	return `key-mgmt:mikey ${base64Message}`;
}

function checkOffer(host: string, port: number, pt: number): void {
	if (!host || /[\s\r\n]/.test(host)) throw new Error(`SDP host invalid: ${host}`);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("SDP port out of range");
	if (!Number.isInteger(pt) || pt < 0 || pt > 127) throw new Error("SDP payload type out of range");
}

/** Build a LINE-style audio SDP offer with MIKEY key management.
 *  NOTE: key-mgmt is emitted at session level; whether the real peer
 *  expects session- or media-level placement is unverified (needs a
 *  real-device SDP capture), so readKeyMgmt accepts both. */
export function buildAudioOfferMikey(opts: {
	host: string;
	port: number;
	opusPayloadType?: number;
	mikeyBase64: string;
	username?: string;
	sessionId?: number;
	sessionVer?: number;
}): string {
	const pt = opts.opusPayloadType ?? 96;
	checkOffer(opts.host, opts.port, pt);
	const user = opts.username ?? "-";
	const sid = opts.sessionId ?? Math.floor(Date.now() / 1000);
	const sver = opts.sessionVer ?? sid;
	const ipVer = opts.host.includes(":") ? "IP6" : "IP4";
	return buildSdp({
		o: `${user} ${sid} ${sver} IN ${ipVer} ${opts.host}`,
		s: "-",
		c: `IN ${ipVer} ${opts.host}`,
		t: "0 0",
		attrs: [keyMgmtMikeyAttr(opts.mikeyBase64)],
		media: [
			{
				type: "audio",
				port: opts.port,
				proto: "RTP/SAVP",
				formats: [String(pt)],
				attrs: [
					`rtpmap:${pt} opus/48000/2`,
					`fmtp:${pt} useinbandfec=1;usedtx=1;stereo=0`,
					"sendrecv",
					"ptime:20",
				],
			},
		],
	});
}

/** Build a LINE-style audio SDP offer: Opus on RTP/SAVP with crypto. */
export function buildAudioOffer(opts: {
	host: string;
	port: number;
	opusPayloadType?: number;
	crypto: { suite: string; key: Uint8Array };
	username?: string;
	sessionId?: number;
	sessionVer?: number;
}): string {
	const pt = opts.opusPayloadType ?? 96;
	checkOffer(opts.host, opts.port, pt);
	const user = opts.username ?? "-";
	const sid = opts.sessionId ?? Math.floor(Date.now() / 1000);
	const sver = opts.sessionVer ?? sid;
	const ipVer = opts.host.includes(":") ? "IP6" : "IP4";
	return buildSdp({
		o: `${user} ${sid} ${sver} IN ${ipVer} ${opts.host}`,
		s: "-",
		c: `IN ${ipVer} ${opts.host}`,
		t: "0 0",
		attrs: [],
		media: [
			{
				type: "audio",
				port: opts.port,
				proto: "RTP/SAVP",
				formats: [String(pt)],
				attrs: [
					`rtpmap:${pt} opus/48000/2`,
					`fmtp:${pt} useinbandfec=1;usedtx=1;stereo=0`,
					cryptoAttr({ tag: 1, suite: opts.crypto.suite, key: opts.crypto.key }),
					"sendrecv",
					"ptime:20",
				],
			},
		],
	});
}
