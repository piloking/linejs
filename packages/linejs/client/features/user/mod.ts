import type * as line from "@evex-dev/linejs-types";
import type { Client } from "../../mod.ts";
import type {
	CompactMessageResponse,
	SendCompactMessageOptions,
} from "../../../base/service/talk/mod.ts";

export interface UserInit {
	client?: Client;
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: line.GetContactV3Response;
	/** User mid. Required when `raw` is omitted; defaults to `raw.targetUserMid`. */
	mid?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
}

export interface UserPatchOptions {
	/**
	 * Field-merge into the current raw (fields absent/`undefined` in the
	 * new raw keep their old values) instead of replacing it wholesale.
	 * @default true
	 */
	merge?: boolean;
	/**
	 * Force the partial flag after patching. Defaults to clearing it when
	 * the new raw carries any field beyond the user mid.
	 */
	partial?: boolean;
}

/** Utilization-type properties tracked for `_patch` change detection. */
const USER_PROPS = [
	"partial",
	"displayName",
	"profileName",
	"displayNameOverride",
	"picturePath",
	"statusMessage",
	"isFriend",
	"isBlocked",
	"isFavorite",
	"isHidden",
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

/**
 * Field-merge `next` into `old`: absent/`undefined` fields keep old
 * values, nested structs merge recursively (bounded depth, so map
 * fields like `memberMids` still replace wholesale), arrays replace.
 */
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
 * Legacy `getContactsV2` entries shimmed into the V3 shape (see
 * `Client.fetchUsers`) carry flat contact fields instead of the V3
 * detail structs.
 */
interface LegacyContactFields {
	displayName?: string;
	picturePath?: string;
	statusMessage?: string;
}

export class User {
	#client?: Client;
	readonly mid: string;
	raw: line.GetContactV3Response;
	#partial: boolean;
	constructor(init: UserInit) {
		this.#client = init.client;
		this.mid = init.mid ?? init.raw?.targetUserMid ?? "";
		this.raw = init.raw ?? ({ targetUserMid: this.mid } as line.GetContactV3Response);
		this.#partial = init.partial ?? init.raw === undefined;
	}

	/** ID-only partial instance; complete it with {@link fetch} or `_patch`. */
	static partial(mid: string, client?: Client): User {
		return new User({ client, mid, partial: true });
	}

	/**
	 * `true` while only the mid is known. Utilization getters return
	 * defaults (`""`/`false`) instead of `undefined` either way:
	 * absorbing raw optionality is the client layer's job.
	 */
	get partial(): boolean {
		return this.#partial;
	}

	get #legacy(): LegacyContactFields {
		return this.raw as LegacyContactFields;
	}

	/** Display-name override (友だち編集 → 表示名), `""` when unset. */
	get displayNameOverride(): string {
		return this.raw.friendDetail?.user?.overriddenName ?? "";
	}

	/** Profile name as set by the user themself, `""` when unknown. */
	get profileName(): string {
		return this.raw.targetProfileDetail?.profileName ?? this.#legacy.displayName ?? "";
	}

	/**
	 * Name to show for this user: the display-name override wins over
	 * the profile name. `""` when unknown (partial); any mid-based
	 * fallback display is the caller's choice.
	 */
	get displayName(): string {
		return this.displayNameOverride || this.profileName;
	}

	get picturePath(): string {
		return this.raw.targetProfileDetail?.picturePath ?? this.#legacy.picturePath ?? "";
	}

	get statusMessage(): string {
		return this.raw.targetProfileDetail?.statusMessage?.content ?? this.#legacy.statusMessage ?? "";
	}

	get isFriend(): boolean {
		const detail = this.raw.friendDetail;
		return !!(detail?.user || detail?.bot);
	}

	get isBlocked(): boolean {
		const detail = this.raw.blockDetail;
		return !!(detail?.user || detail?.bot);
	}

	get isFavorite(): boolean {
		return Number(this.raw.friendDetail?.user?.favoriteTime ?? 0) > 0;
	}

	get isHidden(): boolean {
		return (
			this.raw.friendDetail?.user?.hidden ?? this.raw.targetProfileDetail?.hiddenFromList ?? false
		);
	}

	/**
	 * Applies a new raw struct to this instance in place (identity is
	 * preserved for cache Managers) and returns the set of
	 * utilization-type property names whose values changed.
	 */
	_patch(raw: Partial<line.GetContactV3Response>, options: UserPatchOptions = {}): Set<string> {
		const before = snapshotProps(this, USER_PROPS);
		if (options.merge === false) {
			this.raw = { ...raw } as line.GetContactV3Response;
		} else {
			this.raw = mergeFields(this.raw, raw);
		}
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (Object.keys(raw).some((key) => key !== "targetUserMid")) {
			this.#partial = false;
		}
		return diffProps(before, snapshotProps(this, USER_PROPS));
	}

	/**
	 * Fetches the full contact struct via `relation.getContactsV3` and
	 * patches this instance in place, completing a partial.
	 * Returns `this`. Requires a Client.
	 */
	async fetch(): Promise<User> {
		const client = this.#requireClient("fetch");
		const res = await client.base.relation.getContactsV3({ mids: [this.mid] });
		const raw = res.responses.find((r) => r.targetUserMid === this.mid) ?? res.responses[0];
		if (!raw) {
			throw new Error(`User.fetch(): no contact returned for ${this.mid}`);
		}
		this._patch(raw, { partial: false });
		return this;
	}

	/**
	 * Fetches this user's contact calendar events (e.g. birthday) via
	 * `getContactCalendarEvents`.  Requires the User to have been
	 * constructed with a Client.
	 */
	async fetchCalendarEvents(
		eventKinds?: line.GetContactCalendarEventsRequest["requiredContactCalendarEvents"],
	): Promise<line.ContactCalendarEvent[]> {
		const client = this.#requireClient("fetchCalendarEvents");
		const res = await client.base.relation.getContactCalendarEvents({
			request: {
				targetUsers: [{ targetUserMid: this.mid }],
				requiredContactCalendarEvents: eventKinds,
			},
		});
		const entry = res.responses.find((r) => r.targetUserMid === this.mid);
		const events = entry?.ContactCalendarEvents?.events;
		if (!events) return [];
		return Object.values(events);
	}

	/**
	 * Sends a compact talk message through `/CA5` or `/ECA5`.
	 */
	sendCompactMessage(
		input: string | Omit<SendCompactMessageOptions, "to">,
	): Promise<CompactMessageResponse> {
		const client = this.#requireClient("sendCompactMessage");
		if (typeof input === "string") {
			return client.base.talk.sendCompactMessage({
				to: this.mid,
				text: input,
			});
		}
		return client.base.talk.sendCompactMessage({
			...input,
			to: this.mid,
		});
	}

	/**
	 * Sets a display-name override (the "rename friend" feature in LINE
	 * Android: 友だち編集 → 表示名).  Pass `null` to clear the override.
	 *
	 * Backed by `talk.updateContactSetting` with flag =
	 * `CONTACT_SETTING_DISPLAY_NAME_OVERRIDE`.
	 */
	async rename(displayNameOverride: string | null): Promise<void> {
		const client = this.#requireClient("rename");
		await client.base.talk.updateContactSetting({
			reqSeq: await client.base.getReqseq(),
			mid: this.mid,
			flag: "CONTACT_SETTING_DISPLAY_NAME_OVERRIDE",
			value: displayNameOverride ?? "",
		});
	}

	/** Toggles favorite (☆) on this contact. */
	async setFavorite(favorite: boolean): Promise<void> {
		const client = this.#requireClient("setFavorite");
		await client.base.talk.updateContactSetting({
			reqSeq: await client.base.getReqseq(),
			mid: this.mid,
			flag: "CONTACT_SETTING_FAVORITE",
			value: favorite ? "true" : "false",
		});
	}

	/** Mutes notifications for this contact's chats. */
	async setNotificationDisabled(disabled: boolean): Promise<void> {
		const client = this.#requireClient("setNotificationDisabled");
		await client.base.talk.updateContactSetting({
			reqSeq: await client.base.getReqseq(),
			mid: this.mid,
			flag: "CONTACT_SETTING_NOTIFICATION_DISABLE",
			value: disabled ? "true" : "false",
		});
	}

	/** Hides this contact from the friend list. */
	async setHidden(hidden: boolean): Promise<void> {
		const client = this.#requireClient("setHidden");
		await client.base.talk.updateContactSetting({
			reqSeq: await client.base.getReqseq(),
			mid: this.mid,
			flag: "CONTACT_SETTING_CONTACT_HIDE",
			value: hidden ? "true" : "false",
		});
	}

	#requireClient(method: string): Client {
		if (!this.#client) {
			throw new Error(
				`User.${method}() requires a Client. ` +
					`Construct User with { client, raw } to enable RPC helpers.`,
			);
		}
		return this.#client;
	}
}
