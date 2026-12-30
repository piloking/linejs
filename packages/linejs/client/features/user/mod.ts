import type * as line from "@evex-dev/linejs-types/plain";
import type {
	ContactCalendarEventStruct,
	GetContactV3ResponseStruct,
} from "@evex-dev/linejs-types/struct_types";
import {
	assertRawId,
	createRaw,
	diffProps,
	mergeStructFields,
	replaceStruct,
	snapshotProps,
} from "../../struct-utils.ts";
import type { Client } from "../../client.ts";
import type {
	CompactMessageResponse,
	SendCompactMessageOptions,
} from "../../../base/service/talk/mod.ts";

export interface UserInit {
	client?: Client;
	/** Full (or partial-field) raw struct. Omit for an ID-only partial. */
	raw?: GetContactV3ResponseStruct;
	/** User mid. Required when `raw` is omitted; defaults to `raw.targetUserMid`. */
	mid?: string;
	/** Force the partial flag. Defaults to `true` iff `raw` is omitted. */
	partial?: boolean;
}

export interface UserPatchOptions {
	/**
	 * Field-merge into the current raw (fields absent in the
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

export class User {
	#client?: Client;
	readonly mid: string;
	raw: GetContactV3ResponseStruct;
	#partial: boolean;
	constructor(init: UserInit) {
		this.#client = init.client;
		this.mid = init.mid ?? init.raw?.targetUserMid ?? "";
		assertRawId("User", this.mid, init.raw?.targetUserMid);
		this.raw = init.raw
			? replaceStruct(init.raw)
			: createRaw<GetContactV3ResponseStruct>("GetContactV3Response", {
					targetUserMid: this.mid,
				});
		if (!this.raw.targetUserMid && this.mid) this.raw.targetUserMid = this.mid;
		this.#partial = init.partial ?? !User.#isCompleteRaw(init.raw);
	}

	static #isCompleteRaw(raw: GetContactV3ResponseStruct | undefined): boolean {
		// V2-converted raws carry only targetProfileDetail; friend/block
		// detail is what makes isFriend/isFavorite meaningful.
		return !!raw?.targetProfileDetail && !!(raw.friendDetail || raw.blockDetail);
	}

	/** Snapshot copy for Manager `update` old-values. */
	_clone(): User {
		return new User({
			client: this.#client,
			raw: replaceStruct(this.raw),
			mid: this.mid,
			partial: this.#partial,
		});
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

	/** Display-name override (友だち編集 → 表示名), `""` when unset. */
	get displayNameOverride(): string {
		return this.raw.friendDetail?.user?.overriddenName ?? "";
	}

	/** Profile name as set by the user themself, `""` when unknown. */
	get profileName(): string {
		return this.raw.targetProfileDetail?.profileName ?? "";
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
		return this.raw.targetProfileDetail?.picturePath ?? "";
	}

	get statusMessage(): string {
		return this.raw.targetProfileDetail?.statusMessage?.content ?? "";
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
	_patch(raw: GetContactV3ResponseStruct, options: UserPatchOptions = {}): Set<string> {
		assertRawId("User", this.mid, raw.targetUserMid);
		const before = snapshotProps(this, USER_PROPS);
		this.raw = options.merge === false ? replaceStruct(raw) : mergeStructFields(this.raw, raw);
		if (!this.raw.targetUserMid && this.mid) this.raw.targetUserMid = this.mid;
		if (options.partial !== undefined) {
			this.#partial = options.partial;
		} else if (User.#isCompleteRaw(this.raw)) {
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
		const manager = client.cache?.users;
		if (manager) return manager.fetch(this.mid, { force: true });
		const res = await client.base.relation.getContactsV3({ mids: [this.mid] });
		const raw = res.responses?.find((r) => r.targetUserMid === this.mid);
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
	): Promise<ContactCalendarEventStruct[]> {
		const client = this.#requireClient("fetchCalendarEvents");
		const res = await client.base.relation.getContactCalendarEvents({
			request: {
				targetUsers: [{ targetUserMid: this.mid }],
				requiredContactCalendarEvents: eventKinds,
			},
		});
		const entry = res.responses?.find((r) => r.targetUserMid === this.mid);
		const events = entry?.ContactCalendarEvents?.events;
		if (!events) return [];
		return [...events.values()];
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

	#applyLocal(mutate: (raw: GetContactV3ResponseStruct) => void): void {
		const raw = replaceStruct(this.raw);
		mutate(raw);
		const manager = this.#client?.cache?.users;
		if (manager && manager.get(this.mid) === this) {
			manager._add(raw, { partial: this.#partial });
		} else {
			this._patch(raw, { partial: this.#partial });
		}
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
		this.#applyLocal((raw) => {
			const friend = raw.friendDetail as { user?: Record<string, unknown> } | undefined;
			if (friend?.user) friend.user.overriddenName = displayNameOverride ?? undefined;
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
		this.#applyLocal((raw) => {
			const friend = raw.friendDetail as { user?: Record<string, unknown> } | undefined;
			if (friend?.user) friend.user.favoriteTime = favorite ? BigInt(Date.now()) : 0n;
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
		this.#applyLocal((raw) => {
			const friend = raw.friendDetail as { user?: Record<string, unknown> } | undefined;
			if (friend?.user) friend.user.hidden = hidden;
			if (raw.targetProfileDetail) raw.targetProfileDetail.hiddenFromList = hidden;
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
