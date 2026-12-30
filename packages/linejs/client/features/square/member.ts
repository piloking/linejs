import type * as LINETypes from "@evex-dev/linejs-types/plain";
import type {
	SquareChatMemberStruct,
	SquareChatMembershipState,
	SquareMemberRelationStruct,
	SquareMemberRole,
	SquareMemberStruct,
	SquareMembershipState,
} from "@evex-dev/linejs-types/struct_types";
import {
	applyPlainFields,
	assertRawId,
	createRaw,
	diffProps,
	mergeStructFields,
	replaceStruct,
	snapshotProps,
} from "../../struct-utils.ts";
import type { Client } from "../../client.ts";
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
export type SquareMemberRaw = SquareMemberStruct | SquareChatMemberStruct;

export function isSquareChatMemberRaw(raw: SquareMemberRaw): raw is SquareChatMemberStruct {
	return (
		raw.$structName === "SquareChatMember" ||
		raw.$fields().some((field) => field.name === "squareChatMid")
	);
}

export interface SquareMemberInit {
	client: Client;
	/** Full member struct. Omit for a partial. */
	raw?: SquareMemberStruct;
	/** Chat-scoped membership (partial source). */
	chatMember?: SquareChatMemberStruct;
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
	"chatNotifications",
	"chatMids",
] as const;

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
	raw: SquareMemberStruct;
	#partial: boolean;
	/** Chat-scoped membership by squareChatMid (from SquareChatMember). */
	#chatMembers = new Map<string, SquareChatMemberStruct>();
	/** Chats this member was seen in (getSquareChatMembers etc.). */
	#chatMids = new Set<string>();
	/** My relation to this member (block state), when known. */
	#relation?: SquareMemberRelationStruct;

	constructor(init: SquareMemberInit) {
		this.#client = init.client;
		this.mid = init.mid ?? init.raw?.squareMemberMid ?? init.chatMember?.squareMemberMid ?? "";
		assertRawId("SquareMember", this.mid, init.raw?.squareMemberMid);
		assertRawId("SquareMember", this.mid, init.chatMember?.squareMemberMid);
		this.raw = init.raw
			? replaceStruct(init.raw)
			: createRaw<SquareMemberStruct>("SquareMember", {
					squareMemberMid: this.mid,
					...(init.squareMid ? { squareMid: init.squareMid } : {}),
				});
		if (!this.raw.squareMemberMid && this.mid) this.raw.squareMemberMid = this.mid;
		if (init.squareMid && !this.raw.squareMid) this.raw.squareMid = init.squareMid;
		if (init.chatMember?.squareChatMid) {
			this.#chatMembers.set(init.chatMember.squareChatMid, replaceStruct(init.chatMember));
			this.#chatMids.add(init.chatMember.squareChatMid);
		}
		this.#partial = init.partial ?? !SquareMember.#isCompleteRaw(init.raw);
	}

	static #isCompleteRaw(raw: SquareMemberStruct | undefined): boolean {
		// A profile-update event carries little more than the name;
		// completeness needs the square scope and membership too.
		return !!(raw?.displayName && raw.squareMid && raw.membershipState && raw.role);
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
	/** `undefined` while unknown (partial), not a guessed JOINED. */
	get membershipState(): SquareMembershipState | undefined {
		return this.raw.membershipState;
	}
	/** `undefined` while unknown (partial), not a guessed MEMBER. */
	get role(): SquareMemberRole | undefined {
		return this.raw.role;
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
	get relation(): SquareMemberRelationStruct | undefined {
		return this.#relation;
	}

	/** Chat membership states by squareChatMid (seen chats only). */
	get chatMembershipStates(): Record<string, SquareChatMembershipState> {
		const out: Record<string, SquareChatMembershipState> = {};
		for (const [chatMid, chatMember] of this.#chatMembers) {
			if (chatMember.membershipState !== undefined) {
				out[chatMid] = chatMember.membershipState;
			}
		}
		return out;
	}

	/** Notification flags by squareChatMid (seen chats only). */
	get chatNotifications(): Record<string, { message?: boolean; newMember?: boolean }> {
		const out: Record<string, { message?: boolean; newMember?: boolean }> = {};
		for (const [chatMid, chatMember] of this.#chatMembers) {
			out[chatMid] = {
				message: chatMember.notificationForMessage,
				newMember: chatMember.notificationForNewMember,
			};
		}
		return out;
	}

	/** Chats this member was seen in. */
	get chatMids(): string[] {
		return [...this.#chatMids];
	}

	/** Seeds the parent square mid when known before the full struct. */
	_noteSquare(squareMid: string): void {
		if (squareMid && !this.raw.squareMid) this.raw.squareMid = squareMid;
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
			raw: replaceStruct(this.raw),
			partial: this.#partial,
		});
		copy.#chatMembers = new Map(
			[...this.#chatMembers].map(([mid, chatMember]) => [mid, replaceStruct(chatMember)]),
		);
		copy.#chatMids = new Set(this.#chatMids);
		copy.#relation = this.#relation ? replaceStruct(this.#relation) : undefined;
		return copy;
	}

	/** Non-raw state for cache persistence (chat scope + relation). */
	_persistMeta(): {
		chatMids: string[];
		chatMembers: Record<string, unknown>;
		relation?: unknown;
	} {
		return {
			chatMids: [...this.#chatMids],
			chatMembers: Object.fromEntries(
				[...this.#chatMembers].map(([mid, raw]) => [mid, raw.$serialize()]),
			),
			relation: this.#relation?.$serialize(),
		};
	}

	_restoreStructs(
		chatMembers: Iterable<readonly [string, SquareChatMemberStruct]>,
		relation: SquareMemberRelationStruct | undefined,
	): void {
		for (const [mid, raw] of chatMembers) {
			this.#chatMembers.set(mid, replaceStruct(raw));
			this.#chatMids.add(mid);
		}
		if (relation) this.#relation = replaceStruct(relation);
	}

	/** Chat-scoped membership for one chat, when seen via that chat. */
	chatMember(squareChatMid: string): SquareChatMemberStruct | undefined {
		return this.#chatMembers.get(squareChatMid);
	}
	/** Chat membership state, `undefined` when not seen via that chat. */
	chatMembershipState(squareChatMid: string): SquareChatMembershipState | undefined {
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
		assertRawId("SquareMember", this.mid, raw.squareMemberMid);
		const before = snapshotProps(this, MEMBER_PROPS);
		if (isSquareChatMemberRaw(raw)) {
			const chatMid = raw.squareChatMid ?? "";
			if (chatMid) {
				this.#chatMids.add(chatMid);
				const prev = this.#chatMembers.get(chatMid);
				this.#chatMembers.set(chatMid, prev ? mergeStructFields(prev, raw) : replaceStruct(raw));
			}
			if (options.partial !== undefined) this.#partial = options.partial;
		} else {
			this.raw = mergeStructFields(this.raw, raw);
			if (!this.raw.squareMemberMid && this.mid) this.raw.squareMemberMid = this.mid;
			if (options.partial !== undefined) {
				this.#partial = options.partial;
			} else if (SquareMember.#isCompleteRaw(this.raw)) {
				this.#partial = false;
			}
		}
		return diffProps(before, snapshotProps(this, MEMBER_PROPS));
	}

	/** Applies my relation (block state) to this member. */
	_patchRelation(relation: SquareMemberRelationStruct): Set<string> {
		const before = snapshotProps(this, MEMBER_PROPS);
		this.#relation = replaceStruct(relation);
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
		if (!res.squareMember) {
			throw new Error(`SquareMember.fetch(): no member returned for ${this.mid}`);
		}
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
		if (res.squareMember) this.#apply(res.squareMember);
	}

	/** Bans this member from rejoining (`membershipState: BANNED`). */
	async ban(): Promise<void> {
		const res = await this.#client.base.square.banSquareMember(this.#memberArg());
		if (res.squareMember) this.#apply(res.squareMember);
	}

	/** Lifts a rejoin ban (back to `KICK_OUT`). */
	async unban(): Promise<void> {
		const res = await this.#client.base.square.unbanSquareMember(this.#memberArg());
		if (res.squareMember) this.#apply(res.squareMember);
	}

	/** Changes this member's role (`updateSquareMember` ROLE). */
	async setRole(role: LINETypes.SquareMemberRole): Promise<void> {
		const res = await this.#client.base.square.setSquareMemberRole(this.#memberArg(), role);
		if (res.squareMember) this.#apply(res.squareMember);
	}

	/** Approves this member's join request. */
	async approve(): Promise<void> {
		await this.#client.base.square.approveSquareMembers({
			request: {
				squareMid: this.#requireSquareMid("approve"),
				requestedMemberMids: [this.mid],
			},
		});
		this.#apply(applyPlainFields(this.raw, { membershipState: "JOINED" }));
	}

	/** Rejects this member's join request. */
	async reject(): Promise<void> {
		await this.#client.base.square.rejectSquareMembers({
			request: {
				squareMid: this.#requireSquareMid("reject"),
				requestedMemberMids: [this.mid],
			},
		});
		this.#apply(applyPlainFields(this.raw, { membershipState: "REJECTED" }));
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
		this.#applyRelation(res.relation!);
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
				chatMember: applyPlainFields(current, {
					notificationForMessage: flags.message ?? current.notificationForMessage,
					notificationForNewMember: flags.newMember ?? current.notificationForNewMember,
				}),
			},
		});
		if (res.updatedChatMember) this.#apply(res.updatedChatMember);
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
				squareMember: applyPlainFields(this.raw, member as Record<string, unknown>),
			},
		});
		if (res.squareMember) this.#apply(res.squareMember);
	}

	/** Full raw when complete (sent as-is), else the mid (base fetches first). */
	#memberArg(): string | SquareMemberStruct {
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

	#applyRelation(relation: SquareMemberRelationStruct): void {
		const manager = this.#client.cache?.squareMembers;
		if (manager && manager.get(this.mid) === this) {
			manager._patchRelation(this.mid, relation);
		} else {
			this._patchRelation(relation);
		}
	}
}
