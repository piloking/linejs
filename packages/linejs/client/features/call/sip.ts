// Minimal SIP message + RFC 2617/7616 Digest auth (MD5, MD5-sess,
// SHA-256, SHA-256-sess; qop=auth only).

export interface SipMessage {
	startLine: string;
	headers: Record<string, string>;
	body: string;
}

const CANONICAL_HEADERS: Record<string, string> = {
	"via": "Via", "v": "Via", "from": "From", "f": "From", "to": "To", "t": "To",
	"call-id": "Call-ID", "i": "Call-ID", "cseq": "CSeq",
	"content-length": "Content-Length", "l": "Content-Length",
	"content-type": "Content-Type", "c": "Content-Type",
	"www-authenticate": "WWW-Authenticate", "proxy-authenticate": "Proxy-Authenticate",
	"authorization": "Authorization", "proxy-authorization": "Proxy-Authorization",
	"contact": "Contact", "m": "Contact", "max-forwards": "Max-Forwards",
	"expires": "Expires", "user-agent": "User-Agent", "allow": "Allow",
	"supported": "Supported", "k": "Supported", "require": "Require",
	"record-route": "Record-Route", "route": "Route",
};

function canonicalHeader(name: string): string {
	return CANONICAL_HEADERS[name.trim().toLowerCase()] ?? name.trim();
}

export function buildSip(msg: SipMessage): Uint8Array {
	if (/[\r\n]/.test(msg.startLine)) throw new Error("SIP start line contains a newline");
	const headers: Record<string, string> = {};
	for (const [k, v] of Object.entries(msg.headers)) {
		if (/[\r\n:]/.test(k) || /[\r\n]/.test(v)) {
			throw new Error(`SIP header injection via ${k}`);
		}
		headers[canonicalHeader(k)] = v;
	}
	const bodyBytes = new TextEncoder().encode(msg.body);
	const declared = headers["Content-Length"];
	if (declared !== undefined && Number(declared) !== bodyBytes.length) {
		throw new Error("SIP Content-Length does not match body");
	}
	headers["Content-Length"] = String(bodyBytes.length);
	const headerLines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`);
	const head = [msg.startLine, ...headerLines, "", ""].join("\r\n");
	const headBytes = new TextEncoder().encode(head);
	const out = new Uint8Array(headBytes.length + bodyBytes.length);
	out.set(headBytes, 0);
	out.set(bodyBytes, headBytes.length);
	return out;
}

export function parseSip(bytes: Uint8Array): SipMessage {
	const text = new TextDecoder().decode(bytes);
	const crlf = text.indexOf("\r\n\r\n");
	const lf = text.indexOf("\n\n");
	let head: string;
	let body: string;
	if (crlf >= 0 && (lf < 0 || crlf <= lf)) {
		head = text.slice(0, crlf);
		body = text.slice(crlf + 4);
	} else if (lf >= 0) {
		head = text.slice(0, lf);
		body = text.slice(lf + 2);
	} else {
		head = text;
		body = "";
	}
	// Unfold continuation lines (leading SP/HTAB).
	const lines: string[] = [];
	for (const line of head.split(/\r?\n/)) {
		if (/^[ \t]/.test(line) && lines.length > 0) {
			lines[lines.length - 1] += " " + line.trim();
		} else {
			lines.push(line);
		}
	}
	const [startLine, ...headerLines] = lines;
	const headers: Record<string, string> = {};
	for (const line of headerLines) {
		const c = line.indexOf(":");
		if (c < 0) continue;
		const name = canonicalHeader(line.slice(0, c));
		const value = line.slice(c + 1).trim();
		// Repeated headers combine per RFC 3261 §7.3.1.
		headers[name] = headers[name] === undefined ? value : `${headers[name]}, ${value}`;
	}
	const contentLength = headers["Content-Length"];
	if (contentLength !== undefined) {
		const n = Number(contentLength);
		if (!Number.isInteger(n) || n < 0) throw new Error("SIP Content-Length invalid");
		const bodyBytes = new TextEncoder().encode(body);
		if (bodyBytes.length < n) throw new Error("SIP body shorter than Content-Length");
		body = new TextDecoder().decode(bodyBytes.subarray(0, n));
	}
	return { startLine, headers, body };
}

/** Parse e.g. `Digest realm="X", nonce="Y", qop="auth", algorithm=MD5`. */
export function parseDigestChallenge(value: string): Record<string, string> {
	const m = value.match(/^Digest\s+(.+)$/i);
	const body = m ? m[1] : value;
	const out: Record<string, string> = {};
	for (const pair of body.match(/(\w+)\s*=\s*"([^"]*)"|(\w+)\s*=\s*([^,\s]+)/g) ?? []) {
		const eq = pair.indexOf("=");
		const k = pair.slice(0, eq).trim();
		let v = pair.slice(eq + 1).trim();
		if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
		out[k] = v;
	}
	return out;
}

async function hashHex(algorithm: string, s: string): Promise<string> {
	const { createHash } = await import("node:crypto");
	return createHash(algorithm).update(s).digest("hex");
}

export interface DigestParams {
	username: string;
	password: string;
	realm: string;
	nonce: string;
	uri: string;
	method: string;
	qop?: string;
	cnonce?: string;
	nc?: string;
	opaque?: string;
	algorithm?: string;
}

export async function digestResponse(p: DigestParams): Promise<string> {
	for (const v of [p.username, p.realm, p.nonce, p.uri, p.method]) {
		if (/[\r\n]/.test(v)) throw new Error("SIP digest field contains a newline");
	}
	const algorithm = (p.algorithm ?? "MD5").trim();
	const lower = algorithm.toLowerCase();
	const sess = lower.endsWith("-sess");
	const base = sess ? lower.slice(0, -5) : lower;
	const nodeAlgorithm = base === "md5" ? "md5"
		: base === "sha-256" ? "sha256"
		: base === "sha-512-256" ? "sha512-256"
		: null;
	if (!nodeAlgorithm) throw new Error(`SIP digest algorithm unsupported: ${algorithm}`);
	let qop: string | undefined;
	if (p.qop) {
		const offered = p.qop.split(",").map((x) => x.trim().toLowerCase());
		if (offered.includes("auth")) qop = "auth";
		else throw new Error(`SIP digest qop unsupported: ${p.qop}`);
	}
	const nc = p.nc ?? "00000001";
	const cnonce = p.cnonce ?? "0a4f113b";
	let ha1 = await hashHex(nodeAlgorithm, `${p.username}:${p.realm}:${p.password}`);
	if (sess) ha1 = await hashHex(nodeAlgorithm, `${ha1}:${p.nonce}:${cnonce}`);
	const ha2 = await hashHex(nodeAlgorithm, `${p.method}:${p.uri}`);
	const response = qop
		? await hashHex(nodeAlgorithm, `${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
		: await hashHex(nodeAlgorithm, `${ha1}:${p.nonce}:${ha2}`);
	const quote = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
	const parts = [
		`username=${quote(p.username)}`,
		`realm=${quote(p.realm)}`,
		`nonce=${quote(p.nonce)}`,
		`uri=${quote(p.uri)}`,
		`response=${quote(response)}`,
	];
	if (p.algorithm) parts.push(`algorithm=${algorithm}`);
	if (qop) {
		parts.push(`qop=${qop}`);
		parts.push(`nc=${nc}`);
		parts.push(`cnonce=${quote(cnonce)}`);
	}
	if (p.opaque) parts.push(`opaque=${quote(p.opaque)}`);
	return `Digest ${parts.join(", ")}`;
}

let branchCounter = 0;
export function newBranch(): string {
	branchCounter++;
	return `z9hG4bK-${Date.now().toString(36)}-${branchCounter}`;
}

export function randomCallId(host = "invalid"): string {
	const r = Array.from(crypto.getRandomValues(new Uint8Array(8)))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
	return `${r}@${host}`;
}

export function getStatusCode(startLine: string): number | null {
	const m = startLine.match(/^SIP\/2\.0\s+(\d{3})\b/);
	return m ? Number(m[1]) : null;
}
