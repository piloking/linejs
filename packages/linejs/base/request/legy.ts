import {
	bytesToBase64,
	concatBytes,
	hexToBytes,
	randomBytes,
	utf8Decode,
	utf8Encode,
} from "../core/bytes.ts";
import { aesCbcDecrypt, aesCbcEncrypt } from "../crypto/aes.ts";
import { parseRsaPublicKeyPem, rsaOaepSha1Encrypt } from "../crypto/rsa.ts";
import { resolveLineAccessToken } from "./auth_token.ts";

export interface LegyEncryptedFetchOptions {
	endpoint?: string;
	application: string;
	userAgent: string;
}

// Default LEGY endpoint: /enc on the same host as the RPC request
// (legy host unification; gf.line.naver.jp/enc is no longer used
// unless explicitly configured via legy.endpoint).
const LEGY_LE = "7";
const LEGY_LAP = "5";
const LEGY_LCS_PREFIX = "0008";
const LEGY_IV = Uint8Array.from([
	78, 9, 72, 62, 56, 245, 255, 114, 128, 18, 123, 158, 251, 92, 45, 51,
]);
const LINE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsMC6HAYeMq4R59e2yRw6
W1OWT2t9aepiAp4fbSCXzRj7A29BOAFAvKlzAub4oxN13Nt8dbcB+ICAufyDnN5N
d3+vXgDxEXZ/sx2/wuFbC3B3evSNKR4hKcs80suRs8aL6EeWi+bAU2oYIc78Bbqh
Nzx0WCzZSJbMBFw1VlsU/HQ/XdiUufopl5QSa0S246XXmwJmmXRO0v7bNvrxaNV0
cbviGkOvTlBt1+RerIFHMTw3SwLDnCOolTz3CuE5V2OrPZCmC0nlmPRzwUfxoxxs
/6qFdpZNoORH/s5mQenSyqPkmH8TBOlHJWPH3eN1k6aZIlK5S54mcUb/oNRRq9wD
1wIDAQAB
-----END PUBLIC KEY-----`;

export class LegyEncryptedTransport {
	readonly endpoint?: string;
	#aesKey = randomBytes(16);
	#xLcs?: string;

	constructor(endpoint?: string) {
		this.endpoint = endpoint;
	}

	async fetch(
		request: Request,
		fetcher: (request: Request) => Promise<Response>,
		options: LegyEncryptedFetchOptions,
	): Promise<Response> {
		const url = new URL(request.url);
		const body = new Uint8Array(await request.arrayBuffer());
		const path = `${url.pathname}${url.search}`;
		const access = request.headers.get("x-line-access");
		const innerHeaders: Record<string, string> = { "x-lpqs": path };
		if (access) {
			innerHeaders["x-lt"] = await resolveLineAccessToken(access);
		}
		const plaintext = concatBytes([encodeLegyHeaders(innerHeaders), body]);
		const leInt = Number.parseInt(LEGY_LE, 10);
		const payload = (leInt & 4) === 4 ? concatBytes([Uint8Array.of(leInt), plaintext]) : plaintext;
		let encrypted = await this.#encrypt(payload);
		if ((leInt & 2) === 2) {
			encrypted = concatBytes([encrypted, legyHmac(this.#aesKey, encrypted)]);
		}

		const response = await fetcher(
			new Request(options.endpoint ?? this.endpoint ?? `${url.origin}/enc`, {
				method: "POST",
				headers: await this.#outerHeaders(request, options),
				// The outer request is the one that reaches the network, so it has
				// to carry the caller's signal. Without it the
				// `AbortSignal.timeout()` set in packages/linejs/base/request/mod.ts
				// never applied to encrypted calls, and a keep-alive connection that
				// died while the host was suspended hung the call for the whole TCP
				// retry window.
				signal: request.signal,
				body: encrypted.slice().buffer,
			}),
		);
		const responseBody = new Uint8Array(await response.arrayBuffer());
		if (!responseBody.length) {
			return new Response(responseBody.slice().buffer, {
				status: response.status,
				statusText: response.statusText,
				headers: response.headers,
			});
		}

		let decrypted = await this.#decrypt(responseBody);
		if ((leInt & 4) === 4) decrypted = decrypted.subarray(1);
		const decoded = decodeLegyHeaders(decrypted);
		const parsedStatus = Number.parseInt(decoded.headers["x-lc"] ?? "", 10);
		const status =
			decoded.headers["x-lc"] &&
			decoded.headers["x-lc"] !== "200" &&
			Number.isInteger(parsedStatus) &&
			parsedStatus >= 200 &&
			parsedStatus <= 599
				? parsedStatus
				: response.status;
		const headers = new Headers(response.headers);
		for (const [key, value] of Object.entries(decoded.headers)) {
			headers.set(key, value);
		}
		headers.set("content-type", "application/x-thrift");
		return new Response(decoded.data.slice().buffer, {
			status,
			headers,
		});
	}

	async #outerHeaders(request: Request, options: LegyEncryptedFetchOptions): Promise<Headers> {
		const headers = new Headers();
		headers.set("x-line-application", options.application);
		headers.set("x-le", LEGY_LE);
		headers.set("x-lap", LEGY_LAP);
		headers.set("x-lpv", request.headers.get("x-lpv") ?? "1");
		headers.set("x-lcs", await this.#getXLcs());
		headers.set("user-agent", options.userAgent);
		headers.set("content-type", request.headers.get("content-type") ?? "application/x-thrift");
		headers.set("x-lal", request.headers.get("x-lal") ?? "ja_JP");
		headers.set("x-lhm", request.headers.get("x-lhm") ?? request.method);
		headers.set("accept", request.headers.get("accept") ?? "*/*");
		headers.set("accept-encoding", "gzip, deflate");
		headers.set("connection", "keep-alive");
		return headers;
	}

	async #getXLcs(): Promise<string> {
		if (!this.#xLcs) {
			// RSA-OAEP-SHA1 via WebCrypto.
			this.#xLcs =
				LEGY_LCS_PREFIX +
				bytesToBase64(
					await rsaOaepSha1Encrypt(parseRsaPublicKeyPem(LINE_PUBLIC_KEY), this.#aesKey),
				);
		}
		return this.#xLcs;
	}

	async #encrypt(plaintext: Uint8Array): Promise<Uint8Array> {
		return await aesCbcEncrypt(this.#aesKey, LEGY_IV, plaintext);
	}

	async #decrypt(ciphertext: Uint8Array): Promise<Uint8Array> {
		const padded = pkcs7Pad(ciphertext, 16);
		const decrypted = await aesCbcDecrypt(this.#aesKey, LEGY_IV, padded, {
			padding: false,
		});
		return pkcs7Unpad(decrypted.subarray(0, decrypted.length - 16));
	}
}

export function encodeLegyHeaders(headers: Record<string, string>): Uint8Array {
	const parts: Uint8Array[] = [];
	const entries = Object.entries(headers);
	parts.push(u16be(entries.length));
	for (const [key, value] of entries) {
		const keyBuf = utf8Encode(key);
		const valueBuf = utf8Encode(value);
		parts.push(u16be(keyBuf.length), keyBuf, u16be(valueBuf.length), valueBuf);
	}
	const body = concatBytes(parts);
	return concatBytes([u16be(body.length), body]);
}

export function decodeLegyHeaders(data: Uint8Array): {
	headers: Record<string, string>;
	data: Uint8Array;
} {
	let offset = 0;
	const readU16 = () => {
		if (offset + 2 > data.length) throw new Error("legy headers are truncated");
		const value = (data[offset] << 8) | data[offset + 1];
		offset += 2;
		return value;
	};
	const readBytes = (length: number) => {
		if (offset + length > data.length) throw new Error("legy headers are truncated");
		const value = data.subarray(offset, offset + length);
		offset += length;
		return value;
	};
	const dataLength = readU16() + 2;
	if (dataLength > data.length) throw new Error("legy header length exceeds the payload");
	const count = readU16();
	const headers: Record<string, string> = {};
	for (let i = 0; i < count; i++) {
		const key = utf8Decode(readBytes(readU16()));
		const value = utf8Decode(readBytes(readU16()));
		// defineProperty so a "__proto__" header is stored, not swallowed
		// by the prototype setter.
		Object.defineProperty(headers, key, {
			value,
			enumerable: true,
			writable: true,
			configurable: true,
		});
	}
	if (offset !== dataLength) {
		throw new Error("legy header length does not match the decoded headers");
	}
	return { headers, data: data.subarray(dataLength) };
}

export function xxhash32(data: Uint8Array, seed = 0): number {
	const PRIME1 = 0x9e3779b1;
	const PRIME2 = 0x85ebca77;
	const PRIME3 = 0xc2b2ae3d;
	const PRIME4 = 0x27d4eb2f;
	const PRIME5 = 0x165667b1;
	const len = data.length;
	let offset = 0;
	let h32: number;
	if (len >= 16) {
		let v1 = (seed + PRIME1 + PRIME2) >>> 0;
		let v2 = (seed + PRIME2) >>> 0;
		let v3 = seed >>> 0;
		let v4 = (seed - PRIME1) >>> 0;
		const limit = len - 16;
		while (offset <= limit) {
			v1 = xxhRound(v1, readU32LE(data, offset));
			offset += 4;
			v2 = xxhRound(v2, readU32LE(data, offset));
			offset += 4;
			v3 = xxhRound(v3, readU32LE(data, offset));
			offset += 4;
			v4 = xxhRound(v4, readU32LE(data, offset));
			offset += 4;
		}
		h32 = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) >>> 0;
	} else {
		h32 = (seed + PRIME5) >>> 0;
	}
	h32 = (h32 + len) >>> 0;
	while (offset <= len - 4) {
		h32 =
			Math.imul(rotl((h32 + Math.imul(readU32LE(data, offset), PRIME3)) >>> 0, 17), PRIME4) >>> 0;
		offset += 4;
	}
	while (offset < len) {
		h32 = Math.imul(rotl((h32 + Math.imul(data[offset], PRIME5)) >>> 0, 11), PRIME1) >>> 0;
		offset++;
	}
	h32 ^= h32 >>> 15;
	h32 = Math.imul(h32, PRIME2) >>> 0;
	h32 ^= h32 >>> 13;
	h32 = Math.imul(h32, PRIME3) >>> 0;
	h32 ^= h32 >>> 16;
	return h32 >>> 0;
}

function legyHmac(key: Uint8Array, data: Uint8Array): Uint8Array {
	const opad = new Uint8Array(16);
	const ipad = new Uint8Array(16);
	for (let i = 0; i < 16; i++) {
		opad[i] = 0x5c ^ key[i];
		ipad[i] = 0x36 ^ key[i];
	}
	const innerHex = xxhash32(concatBytes([ipad, data]))
		.toString(16)
		.padStart(8, "0");
	const outerHex = xxhash32(concatBytes([opad, hexToBytes(innerHex)]))
		.toString(16)
		.padStart(8, "0");
	return hexToBytes(outerHex);
}

function xxhRound(acc: number, input: number): number {
	return Math.imul(rotl((acc + Math.imul(input, 0x85ebca77)) >>> 0, 13), 0x9e3779b1) >>> 0;
}

function readU32LE(data: Uint8Array, offset: number): number {
	return (
		(data[offset] |
			(data[offset + 1] << 8) |
			(data[offset + 2] << 16) |
			(data[offset + 3] << 24)) >>>
		0
	);
}

function rotl(value: number, bits: number): number {
	return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

function pkcs7Pad(buf: Uint8Array, blockSize: number): Uint8Array {
	const size = blockSize - (buf.length % blockSize);
	return concatBytes([buf, new Uint8Array(size).fill(size)]);
}

function pkcs7Unpad(buf: Uint8Array): Uint8Array {
	const size = buf[buf.length - 1];
	if (!size || size > 16 || size > buf.length) {
		throw new Error("invalid PKCS#7 padding in legy response");
	}
	for (let i = buf.length - size; i < buf.length; i++) {
		if (buf[i] !== size) throw new Error("invalid PKCS#7 padding in legy response");
	}
	return buf.subarray(0, buf.length - size);
}

function u16be(value: number): Uint8Array {
	if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
		throw new RangeError(`legy header field length ${value} does not fit in u16`);
	}
	return Uint8Array.of((value >> 8) & 0xff, value & 0xff);
}
