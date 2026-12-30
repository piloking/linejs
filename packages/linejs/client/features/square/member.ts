import type * as LINETypes from "@evex-dev/linejs-types";
import type { Client } from "../../mod.ts";
import type { Square } from "./mod.ts";

/**
 * Raw shapes a {@link SquareMember} can be built/patched from.
 *
 * - `SquareMember`: the full member struct (display name, role, ...).
 *   Applying one completes the entity.
 * - `SquareChatMember`: chat-scoped membership only (mid, membership
 *   state, notification flags). This is all `getSquareChatMembers`
 *   returns, so members created from it stay partial until fetched.
 */
export type SquareMemberRaw = LINETypes.SquareMember | LINETypes.SquareChatMember;

export function isSquareChatMemberRaw(raw: SquareMemberRaw): raw is LINETypes.SquareChatMember {
	return "squareChatMid" in raw && raw.squareChatMid !== undefined;
}

export interface SquareMemberInit {
	client: Client;
	/** Full member struct. Omit for a partial. */
	raw?: LINETypes.SquareMember;
	/** Chat-scoped membership (partial source). */
	chatMember?: LINETypes.SquareChatMember;
	/** squareMemberMid (p…). Required when neither raw form is given. */
	mid?: string;
	/** Parent square mid, when known before the full struct arrives. */
	squareMid?: string;
	/** Force the partial flag. Defaults to `true` unless `raw` is given. */
	partial?: boolean;
}

export interface SquareMemberPatchOptions {
	/** Force the partial flag after patching. */
	partial?: boolean;
}

/** Utilization-type properties tracked for `_patch` change detection. */
const MEMBER_PROPS = [
	"partial",
	"squareMid",
	"displayName",
	"profileImageObsHash",
	"ableToReceiveMessage",
	"membershipState",
	"role",
	"revision",
	"joinMessage",
	"createdAt",
	"selfIntroduction",
	"isBlocked",
	"chatMembershipStates",
	"chatMids",
] as const;

function snapshotProps(obj: object, props: readonly string[]): Map<string, unknown> {
	const out = new Map<string, unknown>();
	for (const prop of props) {
		out.set(prop, (obj as Record<string, unknown>)[prop]);
	}
	return out;
}

function diffProps(before: Map<string, unknown>, after: Map<string, unknown>): Set<string> {
	const changed = new Set<string>();
	for (const [prop, value] of after) {
		const old = before.get(prop);
		if (Object.is(old, value)) continue;
		const encode = (v: unknown) =>
			JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `bigint:${x}` : x));
		if (encode(old) !== encode(value)) changed.add(prop);
	}
	return changed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const proto: unknown = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function mergeFields<T extends object>(old: T, next: Partial<T>, levels = 3): T {
	const merged: Record<string, unknown> = { ...(old as Record<string, unknown>) };
	for (const [key, value] of Object.entries(next)) {
		if (value === undefined) continue;
		const oldValue = merged[key];
		merged[key] =
			levels > 1 && isPlainObject(oldValue) && isPlainObject(value)
				? mergeFields(oldValue, value, levels - 1)
				: value;
	}
	return merged as unknown as T;
}

/**
 * A member of one Square (OpenChat). Identity is `squareMemberMid`
 * (p…), distinct from the talk `User` (u…): display name, icon and
 * role are Square-scoped and never resolved through the user cache.
 *
 * Partial instances come from `getSquareChatMembers` (membership only,
 * no display name) or from an ID seen in a message/event. Complete
 * them with {@link fetch}. Only completed members are persisted by the
 * cache layer; partials live in memory only.
 */
export class SquareMember {
	#client: Client;
	readonly mid: string;
	raw: LINETypes.SquareMember;
	#partial: boolean;
	/** Chat-scoped membership by squareChatMid (from SquareChatMember). */
	#chatMembers = new Map<string, LINETypes.SquareChatMember>();
	/** Chats this member was seen in (getSquareChatMembers etc.). */
	#chatMids = new Set<string>();
	/** My relation to this member (block state), when known. */
	#relation?: LINETypes.SquareMemberRelation;

	constructor(init: SquareMemberInit) {
		this.#client = init.client;
		this.mid = init.mid ?? init.raw?.squareMemberMid ?? init.chatMember?.squareMemberMid ?? "";
		this.raw =
			init.raw ??
			({
				squareMemberMid: this.mid,
				squareMid: init.squareMid ?? "",
			} as LINETypes.SquareMember);
		if (init.chatMember) {
			this.#chatMembers.set(init.chatMember.squareChatMid, init.chatMember);
		}
		this.#partial = init.partial ?? init.raw === undefined;
	}

	/** ID-only partial instance; complete it with {@link fetch}. */
	static partial(client: Client, mid: string, squareMid?: string): SquareMember {
		return new SquareMember({ client, mid, squareMid, partial: true });
	}

	/**
	 * `true` until the full `SquareMember` struct has been applied.
	 * Utilization getters return defaults (`""`/`false`) either way:
	 * absorbing raw optionality is the client layer's job.
	 */
	get partial(): boolean {
		return this.#partial;
	}

	get squareMid(): string {
		return this.raw.squareMid ?? "";
	}
	/** Parent Square from the cache, when the cache layer is enabled. */
	get square(): Square | undefined {
		return this.squareMid ? this.#client.cache?.squares.get(this.squareMid) : undefined;
	}
	/** Square-scoped display name, `""` while partial/unknown. */
	get displayName(): string {
		return this.raw.displayName ?? "";
	}
	get profileImageObsHash(): string {
		return this.raw.profileImageObsHash ?? "";
	}
	get ableToReceiveMessage(): boolean {
		return this.raw.ableToReceiveMessage ?? false;
	}
	get membershipState(): LINETypes.SquareMembershipState {
		return this.raw.membershipState ?? "JOINED";
	}
	get role(): LINETypes.SquareMemberRole {
		return this.raw.role ?? "MEMBER";
	}
	get revision(): number | bigint {
		return this.raw.revision ?? 0;
	}
	get joinMessage(): string {
		return this.raw.joinMessage ?? "";
	}
	get createdAt(): number | bigint {
		return this.raw.createdAt ?? 0;
	}
	get selfIntroduction(): string {
		return this.raw.selfIntroduction ?? "";
	}
	/** Whether I have blocked this member (relation state), if known. */
	get isBlocked(): boolean {
		return this.#relation?.state === "BLOCKED";
	}
	get relation(): LINETypes.SquareMemberRelation | undefined {
		return this.#relation;
	}

	/** Chat membership states by squareChatMid (seen chats only). */
	get chatMembershipStates(): Record<string, LINETypes.SquareChatMembershipState> {
		const out: Record<string, LINETypes.SquareChatMembershipState> = {};
		for (const [chatMid, chatMember] of this.#chatMembers) {
			out[chatMid] = chatMember.membershipState;
		}
		return out;
	}

	/** Chats this member was seen in. */
	get chatMids(): string[] {
		return [...this.#chatMids];
	}

	/** Records that this member belongs to a chat; returns changed keys. */
	_noteChat(squareChatMid: string): Set<string> {
		if (this.#chatMids.has(squareChatMid)) return new Set();
		this.#chatMids.add(squareChatMid);
		return new Set(["chatMids"]);
	}

	/** Snapshot copy for Manager `update` old-values. */
	_clone(): SquareMember {
		const copy = new SquareMember({
			client: this.#client,
			raw: { ...this.raw },
			partial: this.#partial,
		});
		copy.#chatMembers = new Map(this.#chatMembers);
		copy.#chatMids = new Set(this.#chatMids);
		copy.#relation = this.#relation;
		return copy;
	}

	/** Chat-scoped membership for one chat, when seen via that chat. */
	chatMember(squareChatMid: string): LINETypes.SquareChatMember | undefined {
		return this.#chatMembers.get(squareChatMid);
	}
	/** Chat membership state, `undefined` when not seen via that chat. */
	chatMembershipState(squareChatMid: string): LINETypes.SquareChatMembershipState | undefined {
		return this.#chatMembers.get(squareChatMid)?.membershipState;
	}

	/**
	 * Applies a raw struct to this instance in place (identity is
	 * preserved for cache Managers) and returns the set of
	 * utilization-type property names whose values changed.
	 * A `SquareChatMember` only updates chat-scoped membership and
	 * never completes a partial; a full `SquareMember` field-merges
	 * and completes it (unless `partial` is forced).
	 */
	_patch(raw: SquareMemberRaw, options: SquareMemberPatchOptions = {}): Set<string> {
		const before = snapshotProps(this, MEMBER_PROPS);
		if (isSquareChatMemberRaw(raw)) {
			this.#chatMids.add(raw.squareChatMid);
			const prev = this.#chatMembers.get(raw.squareChatMid);
			this.#chatMembers.set(raw.squareChatMid, prev ? mergeFields(prev, raw) : { ...raw });
			if (options.partial !== undefined) this.#partial = options.partial;
		} else {
			this.raw = mergeFields(this.raw, raw);
			this.#partial = options.partial ?? false;
		}
		return diffProps(before, snapshotProps(this, MEMBER_PROPS));
	}

	/** Applies my relation (block state) to this member. */
	_patchRelation(relation: LINETypes.SquareMemberRelation): Set<string> {
		const before = snapshotProps(this, MEMBER_PROPS);
		this.#relation = relation;
		return diffProps(before, snapshotProps(this, MEMBER_PROPS));
	}

	/**
	 * Fetches the full member struct via `getSquareMember` and patches
	 * this instance in place, completing a partial. When the cache
	 * layer is enabled the result goes through the Manager, so the
	 * completed member is persisted and update events fire.
	 */
	async fetch(): Promise<SquareMember> {
		const res = await this.#client.base.square.getSquareMember({
			squareMemberMid: this.mid,
		});
		this.#apply(res.squareMember);
		if (res.relation) this.#applyRelation(res.relation);
		return this;
	}

	/**
	 * Force-removes this member from the Square while still allowing
	 * rejoin (`membershipState: KICK_OUT` via `updateSquareMember`
	 * MEMBERSHIP_STATE; see base `kickSquareMember` for the
	 * real-server verification status).
	 */
	async kick(): Promise<void> {
		const res = await this.#client.base.square.kickSquareMember(this.#memberArg());
		this.#apply(res.squareMember);
	}

	/** Bans this member from rejoining (`membershipState: BANNED`). */
	async ban(): Promise<void> {
		const res = await this.#client.base.square.banSquareMember(this.#memberArg());
		this.#apply(res.squareMember);
	}

	/** Lifts a rejoin ban (back to `KICK_OUT`). */
	async unban(): Promise<void> {
		const res = await this.#client.base.square.unbanSquareMember(this.#memberArg());
		this.#apply(res.squareMember);
	}

	/** Changes this member's role (`updateSquareMember` ROLE). */
	async setRole(role: LINETypes.SquareMemberRole): Promise<void> {
		const res = await this.#client.base.square.setSquareMemberRole(this.#memberArg(), role);
		this.#apply(res.squareMember);
	}

	/** Approves this member's join request. */
	async approve(): Promise<void> {
		await this.#client.base.square.approveSquareMembers({
			request: {
				squareMid: this.#requireSquareMid("approve"),
				requestedMemberMids: [this.mid],
			},
		});
		this.#apply({ ...this.raw, membershipState: "JOINED" });
	}

	/** Rejects this member's join request. */
	async reject(): Promise<void> {
		await this.#client.base.square.rejectSquareMembers({
			request: {
				squareMid: this.#requireSquareMid("reject"),
				requestedMemberMids: [this.mid],
			},
		});
		this.#apply({ ...this.raw, membershipState: "REJECTED" });
	}

	/**
	 * Blocks this member (`updateSquareMemberRelation`, relation state
	 * BLOCKED). Requires the parent square mid to be known.
	 */
	async block(): Promise<void> {
		await this.#setRelation("BLOCKED");
	}

	/** Unblocks this member (relation state NONE). */
	async unblock(): Promise<void> {
		await this.#setRelation("NONE");
	}

	async #setRelation(state: LINETypes.SquareMemberRelationState): Promise<void> {
		const res = await this.#client.base.square.updateSquareMemberRelation({
			request: {
				squareMid: this.#requireSquareMid(state === "BLOCKED" ? "block" : "unblock"),
				targetSquareMemberMid: this.mid,
				// SquareMemberRelationAttribute.BLOCKED = 1
				updatedAttrs: [1],
				relation: { state, revision: this.#relation?.revision ?? 0 },
			},
		});
		this.#applyRelation(res.relation);
	}

	/**
	 * Sets my notification flags for one chat this member belongs to
	 * (`updateSquareChatMember` NOTIFICATION_MESSAGE /
	 * NOTIFICATION_NEW_MEMBER). Only meaningful for my own member;
	 * the chat membership must have been seen (chat open / fetch).
	 */
	async setChatNotification(
		squareChatMid: string,
		flags: { message?: boolean; newMember?: boolean },
	): Promise<void> {
		const current = this.#chatMembers.get(squareChatMid);
		if (!current) {
			throw new Error(
				`SquareMember.setChatNotification(): chat membership for ${squareChatMid} ` +
					`not known; open the chat or fetch its members first`,
			);
		}
		const updatedAttrs: LINETypes.SquareChatMemberAttribute[] = [];
		if (flags.message !== undefined) updatedAttrs.push("NOTIFICATION_MESSAGE");
		if (flags.newMember !== undefined) updatedAttrs.push("NOTIFICATION_NEW_MEMBER");
		const res = await this.#client.base.square.updateSquareChatMember({
			request: {
				updatedAttrs,
				chatMember: {
					...current,
					notificationForMessage: flags.message ?? current.notificationForMessage,
					notificationForNewMember: flags.newMember ?? current.notificationForNewMember,
				},
			},
		});
		this.#apply(res.updatedChatMember);
	}

	/**
	 * Generic `updateSquareMember` escape hatch: sends the given
	 * updatedAttrs with a copy of the current raw merged with `member`.
	 */
	async update(
		updatedAttrs: LINETypes.SquareMemberAttribute[],
		member: Partial<LINETypes.SquareMember>,
		updatedPreferenceAttrs: LINETypes.SquarePreferenceAttribute[] = [],
	): Promise<void> {
		const res = await this.#client.base.square.updateSquareMember({
			request: {
				updatedAttrs,
				updatedPreferenceAttrs,
				squareMember: { ...this.raw, ...member },
			},
		});
		this.#apply(res.squareMember);
	}

	/** Full raw when complete (sent as-is), else the mid (base fetches first). */
	#memberArg(): string | LINETypes.SquareMember {
		return this.#partial ? this.mid : this.raw;
	}

	#requireSquareMid(method: string): string {
		if (!this.squareMid) {
			throw new Error(`SquareMember.${method}(): squareMid not known; fetch() the member first`);
		}
		return this.squareMid;
	}

	/** Route through the Manager when cached (persist + events), else patch. */
	#apply(raw: SquareMemberRaw): void {
		const manager = this.#client.cache?.squareMembers;
		if (manager && manager.get(this.mid) === this) {
			manager._add(raw, { partial: isSquareChatMemberRaw(raw) ? this.#partial : false });
		} else {
			this._patch(raw);
		}
	}

	#applyRelation(relation: LINETypes.SquareMemberRelation): void {
		const manager = this.#client.cache?.squareMembers;
		if (manager && manager.get(this.mid) === this) {
			manager._patchRelation(this.mid, relation);
		} else {
			this._patchRelation(relation);
		}
	}
}
