import type { SyncData } from "./mod.ts";

/**
 * Persistence and gap detection for talk/square sync cursors.
 *
 * Revisions can exceed Number.MAX_SAFE_INTEGER, so they are stored as
 * decimal strings. The storage shape is versioned (`v: 1`) under the
 * `syncData` key by default; see Polling options.
 */

export const DEFAULT_SYNC_DATA_KEY = "syncData";

export interface SyncStorage {
	get(key: string): Promise<unknown>;
	set(key: string, value: string): Promise<void>;
}

function revisionToString(value: number | bigint | undefined): string | undefined {
	if (value === undefined) return undefined;
	return value.toString();
}

function revisionFromString(value: unknown): bigint | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
	if (typeof value === "bigint") return value;
	if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
	return undefined;
}

export function serializeSyncData(sync: SyncData): string {
	return JSON.stringify({
		v: 1,
		square: sync.square,
		talk: {
			revision: revisionToString(sync.talk.revision),
			globalRev: revisionToString(sync.talk.globalRev),
			individualRev: revisionToString(sync.talk.individualRev),
		},
	});
}

/** Parse stored sync data; returns null for anything unrecognized. */
export function parseSyncData(raw: unknown): SyncData | null {
	let value: unknown = raw;
	if (typeof raw === "string") {
		try {
			value = JSON.parse(raw);
		} catch {
			return null;
		}
	}
	if (typeof value !== "object" || value === null) return null;
	const record = value as Record<string, unknown>;
	const talk =
		typeof record.talk === "object" && record.talk !== null
			? (record.talk as Record<string, unknown>)
			: {};
	return {
		square: typeof record.square === "string" ? record.square : undefined,
		talk: {
			revision: revisionFromString(talk.revision),
			globalRev: revisionFromString(talk.globalRev),
			individualRev: revisionFromString(talk.individualRev),
		},
	};
}

export async function loadSyncData(
	storage: SyncStorage,
	key: string = DEFAULT_SYNC_DATA_KEY,
): Promise<SyncData | null> {
	try {
		return parseSyncData(await storage.get(key));
	} catch {
		return null;
	}
}

export async function saveSyncData(
	storage: SyncStorage,
	sync: SyncData,
	key: string = DEFAULT_SYNC_DATA_KEY,
): Promise<void> {
	await storage.set(key, serializeSyncData(sync));
}

export interface RevisionGap {
	/** Revision expected next (previous + 1). */
	expected: bigint;
	/** Revision actually received. */
	received: bigint;
	/** Number of revisions skipped between the two. */
	missing: bigint;
}

/**
 * Detect a revision jump in a batch of operations.
 *
 * Heuristic: operation revisions are expected to increase by one per
 * operation. A jump means some operations were not delivered in this batch
 * (they may still arrive via a follow-up sync from the previous revision,
 * or the server may require a full sync). This only reports the gap; what
 * to do about it is the caller's decision.
 */
export function detectRevisionGap(
	previousRevision: number | bigint | undefined,
	operations: ReadonlyArray<{ revision?: number | bigint }>,
): RevisionGap | null {
	let previous = previousRevision === undefined ? undefined : BigInt(previousRevision);
	for (const operation of operations) {
		if (operation.revision === undefined) continue;
		const revision = BigInt(operation.revision);
		if (previous !== undefined && previous > 0n && revision > previous + 1n) {
			return {
				expected: previous + 1n,
				received: revision,
				missing: revision - previous - 1n,
			};
		}
		if (previous === undefined || revision > previous) {
			previous = revision;
		}
	}
	return null;
}
