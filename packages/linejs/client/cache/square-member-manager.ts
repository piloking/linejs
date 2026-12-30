import type { SquareMemberRelationStruct } from "@evex-dev/linejs-types/struct_types";
import {
	isSquareChatMemberRaw,
	type SquareMember,
	type SquareMemberRaw,
} from "../features/square/member.ts";
import { Collection } from "./collection.ts";
import { CachedManager, type CachedManagerAddOptions, type CachedManagerHooks } from "./manager.ts";

/**
 * Manager for {@link SquareMember} (設計 §2/§5).
 *
 * Two raw shapes flow in: full `SquareMember` (completes the entity,
 * persisted) and chat-scoped `SquareChatMember` from
 * `getSquareChatMembers` (partial, memory only). A chat-scoped raw
 * must still patch an already-complete member's chat membership, so
 * it bypasses the base class's partial-overwrite guard; it never
 * completes a partial and is never persisted by itself. Persistence
 * happens exactly when a member becomes complete (base class checks
 * `isPartial`), so storage holds completed members only.
 */
export class SquareMemberManager extends CachedManager<SquareMember, SquareMemberRaw> {
	constructor(hooks: CachedManagerHooks<SquareMember, SquareMemberRaw>) {
		super(hooks);
	}

	override _add(raw: SquareMemberRaw, options: CachedManagerAddOptions = {}): SquareMember {
		if (isSquareChatMemberRaw(raw)) {
			const existing = this.cache.get(raw.squareMemberMid ?? "");
			if (existing !== undefined && options.cache !== false) {
				const oldSnapshot = existing._clone();
				const changed = existing._patch(raw);
				if (changed.size > 0) {
					this.emit("update", oldSnapshot, existing, changed);
				}
				return existing;
			}
			return super._add(raw, { ...options, partial: true });
		}
		return super._add(raw, options);
	}

	/**
	 * Applies my relation (block state) to a cached member, firing
	 * `update` with `changed` when it differs. Unknown members are
	 * ignored (fetchMyEvents member events for uncached members are
	 * dropped; they are re-fetched on chat open).
	 */
	_patchRelation(
		squareMemberMid: string,
		relation: SquareMemberRelationStruct,
	): SquareMember | undefined {
		const existing = this.cache.get(squareMemberMid);
		if (existing === undefined) return undefined;
		const oldSnapshot = existing._clone();
		const changed = existing._patchRelation(relation);
		if (changed.size > 0) {
			this._persist(existing);
			this.emit("update", oldSnapshot, existing, changed);
		}
		return existing;
	}

	/**
	 * Records chat membership / parent square on a cached member,
	 * firing `update` and persisting (when complete) instead of the
	 * silent mutation the old `_noteChat`/`_noteSquare` calls did.
	 */
	_noteMembership(member: SquareMember, squareChatMid: string, squareMid: string): SquareMember {
		if (this.cache.get(member.mid) !== member) {
			member._noteChat(squareChatMid);
			member._noteSquare(squareMid);
			return member;
		}
		const oldSnapshot = member._clone();
		const changed = member._noteChat(squareChatMid);
		const beforeSquare = member.squareMid;
		member._noteSquare(squareMid);
		if (member.squareMid !== beforeSquare) changed.add("squareMid");
		if (changed.size > 0) {
			this._persist(member);
			this.emit("update", oldSnapshot, member, changed);
		}
		return member;
	}

	/** Members of one Square (index view over the single cache). */
	bySquare(squareMid: string): Collection<string, SquareMember> {
		return this.cache.filter((member) => member.squareMid === squareMid);
	}

	/** Members seen as belonging to one chat (index view). */
	byChat(squareChatMid: string): Collection<string, SquareMember> {
		return this.cache.filter((member) => member.chatMids.includes(squareChatMid));
	}
}
