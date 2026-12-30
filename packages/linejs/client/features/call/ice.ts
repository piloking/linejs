// ICE (RFC 8445) — minimal candidate gathering and SDP serialization.
// Implements `host` candidates (local interface) and `srflx`
// candidates (via STUN). TURN/relay candidates are out of scope.
// NOTE: not wired into the live call path; standalone public utility.

import dgram from "node:dgram";
import { Buffer } from "node:buffer";
import { buildBindingRequest, CLASS_SUCCESS, parseStun, readMappedAddress } from "./stun.ts";
import { randomBytes } from "node:crypto";

export type IceCandidateType = "host" | "srflx" | "prflx" | "relay";

export interface IceCandidate {
	foundation: string;
	componentId: number;
	transport: "udp" | "tcp";
	priority: number;
	address: string;
	port: number;
	type: IceCandidateType;
	relatedAddress?: string;
	relatedPort?: number;
}

/** Compute the standard ICE priority for a candidate. */
export function icePriority(
	type: IceCandidateType,
	componentId: number,
	localPref = 65535,
): number {
	if (!Number.isInteger(componentId) || componentId < 1 || componentId > 256) {
		throw new Error("ICE componentId out of range");
	}
	if (!Number.isInteger(localPref) || localPref < 0 || localPref > 65535) {
		throw new Error("ICE localPref out of range");
	}
	const typePref = type === "host" ? 126 : type === "srflx" ? 100 : type === "prflx" ? 110 : 0;
	return ((typePref << 24) | (localPref << 8) | (256 - componentId)) >>> 0;
}

/** Format a candidate as the `candidate:` line value (the bit after `a=`). */
export function formatCandidate(c: IceCandidate): string {
	let s = `candidate:${c.foundation} ${c.componentId} ${c.transport} ${c.priority} ${c.address} ${c.port} typ ${c.type}`;
	if (c.relatedAddress && c.relatedPort !== undefined) {
		s += ` raddr ${c.relatedAddress} rport ${c.relatedPort}`;
	}
	return s;
}

export function parseCandidate(value: string): IceCandidate | null {
	const v = value.startsWith("candidate:") ? value.slice(10) : value;
	const parts = v.trim().split(/\s+/);
	if (parts.length < 8 || parts[6] !== "typ") return null;
	const transport = parts[2].toLowerCase();
	if (transport !== "udp" && transport !== "tcp") return null;
	const componentId = Number(parts[1]);
	const priority = Number(parts[3]);
	const port = Number(parts[5]);
	const type = parts[7] as IceCandidateType;
	if (!parts[0] || !parts[4]) return null;
	if (!Number.isInteger(componentId) || componentId < 1 || componentId > 256) return null;
	if (!Number.isInteger(priority) || priority < 0 || priority > 0xffffffff) return null;
	if (!Number.isInteger(port) || port < 0 || port > 65535) return null;
	if (!["host", "srflx", "prflx", "relay"].includes(type)) return null;
	const c: IceCandidate = {
		foundation: parts[0],
		componentId,
		transport,
		priority,
		address: parts[4],
		port,
		type,
	};
	for (let i = 8; i + 1 < parts.length; i += 2) {
		if (parts[i] === "raddr") c.relatedAddress = parts[i + 1];
		else if (parts[i] === "rport") {
			const rport = Number(parts[i + 1]);
			if (!Number.isInteger(rport) || rport < 0 || rport > 65535) return null;
			c.relatedPort = rport;
		}
	}
	return c;
}

/** Gather a host candidate for the local UDP socket. */
export async function gatherHost(sock: dgram.Socket): Promise<IceCandidate> {
	const addr = sock.address() as { address: string; port: number };
	// Try to pick a non-loopback interface address.
	let host = addr.address;
	if (host === "0.0.0.0" || host === "127.0.0.1") {
		const os = await import("node:os");
		const ifaces = os.networkInterfaces();
		for (const list of Object.values(ifaces)) {
			for (const i of list ?? []) {
				if (i.family === "IPv4" && !i.internal) {
					host = i.address;
					break;
				}
			}
			if (host !== "0.0.0.0" && host !== "127.0.0.1") break;
		}
	}
	return {
		foundation: "1",
		componentId: 1,
		transport: "udp",
		priority: icePriority("host", 1),
		address: host,
		port: addr.port,
		type: "host",
	};
}

/** Gather a server-reflexive candidate by Binding-Request the STUN server. */
export async function gatherSrflx(
	sock: dgram.Socket,
	stunHost: string,
	stunPort = 3478,
	timeoutMs = 5000,
): Promise<IceCandidate | null> {
	const transactionId = new Uint8Array(randomBytes(12));
	const req = buildBindingRequest({ transactionId });
	const buf = await new Promise<Uint8Array | null>((resolve, reject) => {
		let settled = false;
		const finish = (value: Uint8Array | null, error?: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			sock.off("message", onMsg);
			if (error) reject(error);
			else resolve(value);
		};
		const timer = setTimeout(() => finish(null), timeoutMs);
		const onMsg = (data: Buffer, rinfo: dgram.RemoteInfo) => {
			if (rinfo.port !== stunPort) return;
			let msg;
			try {
				msg = parseStun(new Uint8Array(data));
			} catch {
				return;
			}
			if (msg.class !== CLASS_SUCCESS || msg.method !== 0x001) return;
			if (!msg.transactionId.every((b, i) => b === transactionId[i])) return;
			finish(new Uint8Array(data));
		};
		sock.on("message", onMsg);
		sock.send(Buffer.from(req), stunPort, stunHost, (e) => {
			if (e) finish(null, e);
		});
	});
	if (!buf) return null;
	const addr = readMappedAddress(parseStun(buf));
	if (!addr) return null;
	const local = sock.address() as { address: string; port: number };
	return {
		foundation: "2",
		componentId: 1,
		transport: "udp",
		priority: icePriority("srflx", 1),
		address: addr.host,
		port: addr.port,
		type: "srflx",
		relatedAddress: local.address,
		relatedPort: local.port,
	};
}

/** Gather both host + srflx candidates on a fresh UDP socket. */
export async function gatherIceCandidates(opts?: {
	stunHost?: string;
	stunPort?: number;
	localPort?: number;
}): Promise<{ socket: dgram.Socket; candidates: IceCandidate[] }> {
	const sock = dgram.createSocket("udp4");
	try {
		await new Promise<void>((resolve, reject) => {
			const onError = (e: Error) => reject(e);
			sock.once("error", onError);
			sock.bind({ address: "0.0.0.0", port: opts?.localPort ?? 0 }, () => {
				sock.off("error", onError);
				resolve();
			});
		});
		const candidates: IceCandidate[] = [];
		candidates.push(await gatherHost(sock));
		if (opts?.stunHost) {
			const srflx = await gatherSrflx(sock, opts.stunHost, opts.stunPort);
			if (srflx) candidates.push(srflx);
		}
		return { socket: sock, candidates };
	} catch (error) {
		try {
			sock.close();
		} catch {
			/* already closed */
		}
		throw error;
	}
}

/** Default STUN servers (public, free). */
export const DEFAULT_STUN_HOSTS = ["stun.l.google.com", "stun1.l.google.com"];
