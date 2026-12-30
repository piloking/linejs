// STUN client (RFC 8489) — Binding requests + ICE attributes (RFC 8445).
// Minimal: enough for ICE-Lite + connectivity checks, server-reflexive
// candidate discovery, USERNAME/MESSAGE-INTEGRITY/FINGERPRINT.
// NOTE: not wired into the live call path (andromeda/planet do not use
// ICE/STUN); this is a standalone public utility.

import { Buffer } from "node:buffer";
import { createHmac, randomBytes as nodeRandomBytes } from "node:crypto";

const STUN_MAGIC_COOKIE = 0x2112a442;
const METHOD_BINDING = 0x001;
const CLASS_REQUEST = 0x000;
const CLASS_INDICATION = 0x010;
const CLASS_SUCCESS = 0x100;
const CLASS_ERROR = 0x110;

const ATTR_MAPPED_ADDR = 0x0001;
const ATTR_USERNAME = 0x0006;
const ATTR_MESSAGE_INTEGRITY = 0x0008;
const ATTR_ERROR_CODE = 0x0009;
const ATTR_UNKNOWN_ATTRIBUTES = 0x000a;
const ATTR_REALM = 0x0014;
const ATTR_NONCE = 0x0015;
const ATTR_XOR_MAPPED_ADDR = 0x0020;
const ATTR_PRIORITY = 0x0024;
const ATTR_USE_CANDIDATE = 0x0025;
const ATTR_FINGERPRINT = 0x8028;
const ATTR_ICE_CONTROLLED = 0x8029;
const ATTR_ICE_CONTROLLING = 0x802a;

export interface StunMessage {
	type: number;
	method: number;
	class: number;
	transactionId: Uint8Array;
	attrs: Map<number, Uint8Array>;
}

export interface StunBindingResult {
	mappedAddress?: { family: 4 | 6; host: string; port: number };
}

/** Build a STUN Binding Request. */
export function buildBindingRequest(opts: {
	transactionId?: Uint8Array;
	username?: string;
	password?: string;
	priority?: number;
	iceControlling?: bigint;
	iceControlled?: bigint;
	useCandidate?: boolean;
}): Uint8Array {
	const txId = opts.transactionId ?? new Uint8Array(nodeRandomBytes(12));
	if (txId.length !== 12) throw new Error("STUN transactionId must be 12 bytes");
	if (
		opts.priority !== undefined &&
		(!Number.isInteger(opts.priority) || opts.priority < 0 || opts.priority > 0xffffffff)
	)
		throw new Error("STUN priority out of range");
	const attrs: { type: number; data: Uint8Array }[] = [];
	if (opts.username) {
		attrs.push({ type: ATTR_USERNAME, data: new TextEncoder().encode(opts.username) });
	}
	if (opts.priority !== undefined) {
		const b = new Uint8Array(4);
		new DataView(b.buffer).setUint32(0, opts.priority >>> 0, false);
		attrs.push({ type: ATTR_PRIORITY, data: b });
	}
	if (opts.iceControlling !== undefined) {
		attrs.push({ type: ATTR_ICE_CONTROLLING, data: bigU64(opts.iceControlling) });
	}
	if (opts.iceControlled !== undefined) {
		attrs.push({ type: ATTR_ICE_CONTROLLED, data: bigU64(opts.iceControlled) });
	}
	if (opts.useCandidate) {
		attrs.push({ type: ATTR_USE_CANDIDATE, data: new Uint8Array(0) });
	}
	return encodeStun({
		method: METHOD_BINDING,
		class: CLASS_REQUEST,
		transactionId: txId,
		attrs,
		password: opts.password,
	});
}

/** Parse a STUN message. `class` is the class bits as they appear in
 *  the type field (CLASS_REQUEST/INDICATION/SUCCESS/ERROR). */
export function parseStun(buf: Uint8Array): StunMessage {
	if (buf.length < 20) throw new Error("STUN: too short");
	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const type = dv.getUint16(0, false);
	if ((type & 0xc000) !== 0) throw new Error("STUN: top bits must be zero");
	const method = ((type & 0x3e00) >> 2) | ((type & 0xe0) >> 1) | (type & 0xf);
	const cls = type & 0x110;
	const length = dv.getUint16(2, false);
	if (length % 4 !== 0) throw new Error("STUN: length not multiple of 4");
	if (20 + length > buf.length) throw new Error("STUN: length exceeds buffer");
	const magic = dv.getUint32(4, false);
	if (magic !== STUN_MAGIC_COOKIE) throw new Error("STUN: bad magic");
	const transactionId = buf.slice(8, 20);
	const attrs = new Map<number, Uint8Array>();
	let off = 20;
	const end = 20 + length;
	while (off < end) {
		if (off + 4 > end) throw new Error("STUN: truncated attribute header");
		const attrType = dv.getUint16(off, false);
		const attrLen = dv.getUint16(off + 2, false);
		const padded = attrLen + ((4 - (attrLen % 4)) % 4);
		if (off + 4 + padded > end) throw new Error("STUN: attribute exceeds message");
		if (!attrs.has(attrType)) {
			attrs.set(attrType, buf.slice(off + 4, off + 4 + attrLen));
		}
		off += 4 + padded;
	}
	return { type, method, class: cls, transactionId, attrs };
}

/** Pull XOR-MAPPED-ADDRESS (or MAPPED-ADDRESS) out of a Binding Success. */
export function readMappedAddress(m: StunMessage): StunBindingResult["mappedAddress"] | undefined {
	let raw = m.attrs.get(ATTR_XOR_MAPPED_ADDR);
	let xor = !!raw;
	if (!raw) {
		raw = m.attrs.get(ATTR_MAPPED_ADDR);
		xor = false;
	}
	if (!raw || raw.length < 4) return undefined;
	const family = raw[1];
	const port = ((raw[2] << 8) | raw[3]) ^ (xor ? 0x2112 : 0);
	if (family === 0x01) {
		if (raw.length < 8) return undefined;
		const cookie = xor ? STUN_MAGIC_COOKIE : 0;
		const octets = [0, 1, 2, 3].map((i) => raw[4 + i] ^ ((cookie >>> (24 - 8 * i)) & 0xff));
		return { family: 4, host: octets.join("."), port };
	}
	if (family === 0x02) {
		if (raw.length < 20) return undefined;
		const mask = new Uint8Array(16);
		if (xor) {
			new DataView(mask.buffer).setUint32(0, STUN_MAGIC_COOKIE, false);
			mask.set(m.transactionId.subarray(0, 12), 4);
		}
		const bytes = Array.from({ length: 16 }, (_, i) => raw[4 + i] ^ mask[i]);
		const groups: string[] = [];
		for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
		return { family: 6, host: groups.join(":"), port };
	}
	return undefined;
}

function encodeStun(opts: {
	method: number;
	class: number;
	transactionId: Uint8Array;
	attrs: { type: number; data: Uint8Array }[];
	password?: string;
}): Uint8Array {
	const m = opts.method;
	if (!Number.isInteger(m) || m < 0 || m > 0xfff) throw new Error("STUN method out of range");
	if (![CLASS_REQUEST, CLASS_INDICATION, CLASS_SUCCESS, CLASS_ERROR].includes(opts.class)) {
		throw new Error(`STUN class invalid: ${opts.class}`);
	}
	if (opts.transactionId.length !== 12) throw new Error("STUN transactionId must be 12 bytes");
	// Method bits are interleaved with the two class bits (RFC 8489 §5).
	const type = (m & 0x000f) | ((m & 0x0070) << 1) | ((m & 0x0f80) << 2) | opts.class;
	// Calculate body length (including MI/FP if present)
	let attrsLen = 0;
	for (const a of opts.attrs) {
		attrsLen += 4 + a.data.length;
		attrsLen += (4 - (a.data.length % 4)) % 4;
	}
	const miLen = opts.password ? 4 + 20 : 0;
	const fpLen = 4 + 4;
	const totalAttrs = attrsLen + miLen + fpLen;
	const out = new Uint8Array(20 + totalAttrs);
	const dv = new DataView(out.buffer);
	dv.setUint16(0, type, false);
	dv.setUint16(2, totalAttrs, false);
	dv.setUint32(4, STUN_MAGIC_COOKIE, false);
	out.set(opts.transactionId, 8);
	let off = 20;
	for (const a of opts.attrs) {
		dv.setUint16(off, a.type, false);
		dv.setUint16(off + 2, a.data.length, false);
		out.set(a.data, off + 4);
		off += 4 + a.data.length;
		off += (4 - (a.data.length % 4)) % 4;
	}
	if (opts.password) {
		dv.setUint16(off, ATTR_MESSAGE_INTEGRITY, false);
		dv.setUint16(off + 2, 20, false);
		// Compute MI over message-so-far with adjusted length field
		// excluding the FINGERPRINT attr but including the MI attr itself
		const lenIncludingMi = attrsLen + miLen;
		dv.setUint16(2, lenIncludingMi, false);
		const macInput = out.subarray(0, off);
		// HMAC-SHA1 with key=password (short-term creds); long-term would
		// use HA1 = MD5(user:realm:password).
		out.set(syncHmacSha1(opts.password, macInput), off + 4);
		dv.setUint16(2, totalAttrs, false); // restore final length
		off += 24;
	}
	// FINGERPRINT
	dv.setUint16(off, ATTR_FINGERPRINT, false);
	dv.setUint16(off + 2, 4, false);
	const crcInput = out.subarray(0, off);
	const crc = crc32(crcInput) ^ 0x5354554e; // RFC 5389
	dv.setUint32(off + 4, crc >>> 0, false);
	return out;
}

function syncHmacSha1(password: string, data: Uint8Array): Uint8Array {
	const h = createHmac("sha1", Buffer.from(password, "utf-8"));
	h.update(Buffer.from(data));
	return new Uint8Array(h.digest());
}

/** @deprecated buildBindingRequest is synchronous and self-contained. */
export async function buildBindingRequestAsync(
	opts: Parameters<typeof buildBindingRequest>[0],
): Promise<Uint8Array> {
	return buildBindingRequest(opts);
}

// CRC32 (IEEE polynomial 0xedb88320) — used by STUN FINGERPRINT.
const CRC32_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[i] = c >>> 0;
	}
	return t;
})();

function crc32(buf: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function bigU64(v: bigint): Uint8Array {
	const out = new Uint8Array(8);
	new DataView(out.buffer).setBigUint64(0, v, false);
	return out;
}

export {
	ATTR_USE_CANDIDATE,
	ATTR_USERNAME,
	ATTR_XOR_MAPPED_ADDR,
	CLASS_ERROR,
	CLASS_INDICATION,
	CLASS_REQUEST,
	CLASS_SUCCESS,
};
