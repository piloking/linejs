import { TypedEventEmitter } from "../../base/core/typed-event-emitter/index.ts";
import type { ThriftStructLike } from "../../base/thrift/mod.ts";
import { Collection } from "./collection.ts";

/**
 * Events emitted by {@link CachedManager} (設計 §7)。
 *
 * - `create`: 新規instanceがcacheに入った後。
 * - `update`: 既存instanceがpatchされた後。instanceは同一なので旧状態は
 *   snapshot (`clone` hook、無ければ浅いコピー) で渡す。`changed` は
 *   利用型プロパティ名のSet (例: `new Set(["text", "reactions"])`)。
 * - `delete`: storage削除・cache除去の**前** (設計 §6 unsend要件)。
 *   ハンドラ時点ではcacheにもstorageにも残っている。
 */
export type CachedManagerEvents<T> = {
	create: (entity: T) => void;
	update: (oldEntity: T, newEntity: T, changed: ReadonlySet<string>) => void;
	delete: (entity: T) => void;
};

export interface CachedManagerAddOptions {
	/**
	 * false のときcacheに一切触らない: 新規instanceを入れず、永続化も
	 * `create`/`update` 発火もせず、既存instanceもpatchしない
	 * (切り離された新規instanceを返す)。
	 * @default true
	 */
	cache?: boolean;
	/**
	 * IDだけ判明している等の不完全なraw (設計 §5)。
	 * partialなentityは永続化しない。完全な既存instanceへのpartialな
	 * `_add` は上書きせず既存をそのまま返す (`isPartial` hookがある場合)。
	 * 省略時はentity側がrawの完全性から判定する。
	 */
	partial?: boolean;
}

export interface CachedManagerFetchOptions {
	/** cacheに完全なinstanceがあっても取得し直す。 */
	force?: boolean;
}

/** `create` / `patch` hookに渡す文脈。 */
export interface CachedManagerHookContext {
	/**
	 * 今回のrawがpartialか (`_add` の `partial` オプション)。
	 * `undefined` は「呼び出し側が完全性を保証しない」で、entity側が
	 * rawの必須fieldから判定する。
	 */
	partial: boolean | undefined;
}

/**
 * エンティティ固有の振る舞い。Manager基底はこれらに委譲するだけで、
 * raw structの形や利用型classを知らない。rawは常にThriftStruct
 * (plain objectの受け口は無い。永続化は `$serialize()` envelope、
 * 復元は `fromEnvelope` を経て `_add` へ渡す)。
 */
export interface CachedManagerHooks<T, Raw extends ThriftStructLike> {
	/** rawから主キーを取り出す。純粋で安価であること (複数回呼ばれる)。 */
	idOf(raw: Raw): string;
	/**
	 * entityから主キーを取り出す。`resolve(entity)` でcache内の同一ID
	 * instanceへ寄せるために使う。無ければ `resolve` は渡された
	 * instanceをそのまま返す。
	 */
	idOfEntity?(entity: T): string;
	/** 新規instanceを作る。`ctx.partial` でpartial状態を初期化する。 */
	create(raw: Raw, ctx: CachedManagerHookContext): T;
	/**
	 * 既存instanceへrawを適用し、変わった利用型プロパティ名のSetを返す。
	 * 全置換かfieldマージかはエンティティ毎にここで決める (設計 §2)。
	 * `ctx.partial` が false ならpartial状態を解除すること。
	 * 空Setを返せば `update` は発火しない。
	 */
	patch(entity: T, raw: Raw, ctx: CachedManagerHookContext): ReadonlySet<string>;
	/**
	 * `update` の旧snapshotを作る。無ければprototypeを保持したown propertyの
	 * 浅いコピーで代替する (raw参照を差し替えるpatchなら旧値が読めるが、
	 * rawをin-placeで書き換えるpatchでは旧値が残らないため、その場合は必須)。
	 */
	clone?(entity: T): T;
	/** entityがpartialか。fetch要否・永続化可否・partial上書き防止に使う。 */
	isPartial?(entity: T): boolean;
	/**
	 * cache適用後の永続化。`_add` は同期APIなので完了は待たないが、
	 * 同一IDの書き込み/削除は呼び出し順に直列化されるため、古い
	 * 書き込みが新しい状態を上書きしたり削除後に復活したりしない。
	 * 完了待ちは `flush()`。イベントは書き込み開始後に出る。
	 * 失敗 (同期throw・reject) は `onPersistError` へ渡す。
	 */
	onPersist?(entity: T, raw: Raw): Promise<void> | void;
	/**
	 * 削除時の永続化側の削除。`delete` イベントの後、同一IDの
	 * 永続化キュー上で実行される。失敗は `_remove` の呼び出し側へ
	 * 伝播するが、cacheからは除去される。
	 */
	onDeletePersist?(id: string, entity: T): Promise<void> | void;
	/**
	 * `onPersist` の失敗通知。無ければ握り潰す
	 * (cacheは再構築可能という前提で動作を継続する、設計 §6)。
	 */
	onPersistError?(error: unknown, entity: T): void;
	/** 1件取得。見つからなければ undefined。結果は `_add` でcacheへ入る。 */
	fetchOne?(id: string): Promise<Raw | undefined>;
	/**
	 * 複数件取得。渡されるのは不足分 (未cache・partial・force) のIDだけ。
	 * 結果は `_addMany` でcacheへ入る。無ければ `fetchOne` をID毎に呼ぶ。
	 */
	fetchMany?(ids: string[]): Promise<Iterable<Raw>>;
}

/**
 * identity保持cacheを持つManager基底 (設計 §2)。
 *
 * 同一IDは常に同一instance。取得経路が増えても `_add` が既存instanceを
 * patchするので、利用側が保持した参照は常に最新状態を指す。
 *
 * chat別message一覧のような絞り込みビューは基底では持たず、
 * `cache.filter(...)` か派生Manager側のindexで作る
 * (設計 §2: 全体1本+indexビュー)。
 */
export class CachedManager<T, Raw extends ThriftStructLike> extends TypedEventEmitter<
	CachedManagerEvents<T>
> {
	readonly cache: Collection<string, T> = new Collection();
	readonly #hooks: CachedManagerHooks<T, Raw>;
	/** Per-id persist/delete serialization chains (D-8). */
	readonly #persistChains = new Map<string, Promise<void>>();
	readonly #fetchInFlight = new Map<string, Promise<T>>();

	constructor(hooks: CachedManagerHooks<T, Raw>) {
		super();
		this.#hooks = hooks;
	}

	/** cacheのみ、同期。 */
	get(id: string): T | undefined {
		return this.cache.get(id);
	}

	has(id: string): boolean {
		return this.cache.has(id);
	}

	/**
	 * IDかinstanceをcache内のinstanceへ寄せる。
	 * instanceが渡され `idOfEntity` があれば同一IDのcache内instanceを返し
	 * (無ければ渡されたinstance自体)、無ければinstanceをそのまま返す。
	 */
	resolve(resolvable: string | T): T | undefined {
		if (typeof resolvable === "string") {
			return this.cache.get(resolvable);
		}
		const id = this.#hooks.idOfEntity?.(resolvable);
		if (id !== undefined) {
			return this.cache.get(id) ?? resolvable;
		}
		return resolvable;
	}

	/**
	 * rawをcacheへ適用する内部API。
	 * 既存があればpatchして同一instanceを返し、`changed` が非空なら
	 * `update` を発火する。新規なら作成してcacheへ入れ `create` を発火する
	 * (`cache: false` のときは入れず発火もしない)。
	 * partialでないentityは `onPersist` で永続化を開始する (完了は待たない)。
	 */
	_add(rawInput: Raw, options: CachedManagerAddOptions = {}): T {
		// Clone so later caller-side mutation of the raw cannot silently
		// change the cached entity (D-12).
		const raw = (rawInput.$clone?.() ?? rawInput) as Raw;
		const id = this.#hooks.idOf(raw);
		const partial = options.partial;
		if (options.cache === false) {
			return this.#hooks.create(raw, { partial });
		}
		const existing = this.cache.get(id);
		if (existing !== undefined) {
			// partialなrawで完全な既存を上書きしない (設計 §5)。
			if (partial && this.#hooks.isPartial && !this.#hooks.isPartial(existing)) {
				return existing;
			}
			// changed が空でもsnapshotはpatch前に取るしかない。
			const oldSnapshot = this.#snapshot(existing);
			const changed = this.#hooks.patch(existing, raw, { partial });
			if (!this.#isPartial(existing, partial ?? false)) {
				this.#persist(existing, raw);
			}
			if (changed.size > 0) {
				this.emit("update", oldSnapshot, existing, changed);
			}
			return existing;
		}
		const entity = this.#hooks.create(raw, { partial });
		this.cache.set(id, entity);
		if (!this.#isPartial(entity, partial ?? false)) {
			this.#persist(entity, raw);
		}
		this.emit("create", entity);
		return entity;
	}

	/**
	 * Re-persist an entity whose non-raw state changed (unread count,
	 * syncToken, membership notes). No-op for partial entities.
	 */
	_persist(entity: T): void {
		if (this.#hooks.isPartial?.(entity)) return;
		const id = this.#hooks.idOfEntity?.(entity);
		if (id === undefined || this.cache.get(id) !== entity) return;
		this.#persist(entity, (entity as { raw: Raw }).raw);
	}

	/** Silent eviction: cache + storage removal without a delete event. */
	async _evict(id: string): Promise<void> {
		const entity = this.cache.get(id);
		if (entity === undefined) return;
		this.cache.delete(id);
		await this.#enqueuePersist(id, async () => {
			await this.#hooks.onDeletePersist?.(id, entity);
		});
	}

	/** `_add` の一括版。結果をID引きの Collection で返す。 */
	_addMany(raws: Iterable<Raw>, options: CachedManagerAddOptions = {}): Collection<string, T> {
		const result = new Collection<string, T>();
		for (const raw of raws) {
			result.set(this.#hooks.idOf(raw), this._add(raw, options));
		}
		return result;
	}

	/**
	 * cacheから除去する内部API。順序を保証する (設計 §6 unsend要件):
	 * `delete` イベント発火 → cache除去 → `onDeletePersist`
	 * (同一IDの永続化キュー上)。イベント時点ではcacheにもstorageにも
	 * 残っており、購読側は削除前の内容を読める。
	 * 存在しないIDでは何もせず undefined。
	 */
	async _remove(id: string): Promise<T | undefined> {
		const entity = this.cache.get(id);
		if (entity === undefined) {
			return undefined;
		}
		this.emit("delete", entity);
		// Remove from cache before awaiting storage so a re-add during
		// the await creates a fresh instance instead of patching the
		// doomed one; the delete itself is serialized behind any
		// in-flight persist for this id, and a later re-add's persist
		// queues behind the delete (D-8).
		if (this.cache.get(id) === entity) {
			this.cache.delete(id);
		}
		await this.#enqueuePersist(id, () => this.#hooks.onDeletePersist?.(id, entity));
		return entity;
	}

	/**
	 * 1件取得。完全なinstanceがcacheにあればそれを返し、無ければ
	 * (またはpartial・forceなら) `fetchOne` hookで取得して `_add` する。
	 * hookが無ければcacheのみ: cacheにあれば返し、無ければthrowする。
	 * `fetchOne` が undefined を返した場合 (見つからない) もthrowする。
	 */
	async fetch(id: string, options: CachedManagerFetchOptions = {}): Promise<T> {
		const cached = this.cache.get(id);
		const needsFetch =
			cached === undefined || options.force === true || (this.#hooks.isPartial?.(cached) ?? false);
		if (!needsFetch) {
			return cached;
		}
		if (!this.#hooks.fetchOne) {
			if (cached !== undefined) {
				return cached;
			}
			throw new Error(`CachedManager.fetch: no fetchOne hook and id not in cache: ${id}`);
		}
		const inFlight = this.#fetchInFlight.get(id);
		if (inFlight) return inFlight;
		const promise = (async () => {
			const raw = await this.#hooks.fetchOne!(id);
			if (raw === undefined) {
				throw new Error(`CachedManager.fetch: not found: ${id}`);
			}
			const rawId = this.#hooks.idOf(raw);
			if (rawId !== id) {
				throw new Error(`CachedManager.fetch: id mismatch (wanted ${id}, got ${rawId})`);
			}
			return this._add(raw, { partial: false });
		})();
		this.#fetchInFlight.set(id, promise);
		try {
			return await promise;
		} finally {
			if (this.#fetchInFlight.get(id) === promise) this.#fetchInFlight.delete(id);
		}
	}

	/**
	 * 複数件取得。不足分だけ `fetchMany` hook (無ければID毎の `fetchOne`)
	 * で取得し、結果をID引きの Collection で返す。hookが両方無ければ
	 * cacheのみで、不足分は結果に含まれない (throwしない)。
	 * 取得できなかったIDも結果から欠ける。
	 */
	async fetchMany(
		ids: Iterable<string>,
		options: CachedManagerFetchOptions = {},
	): Promise<Collection<string, T>> {
		const uniqueIds = [...new Set(ids)];
		const toFetch = uniqueIds.filter((id) => {
			if (options.force) return true;
			const cached = this.cache.get(id);
			return cached === undefined || (this.#hooks.isPartial?.(cached) ?? false);
		});
		if (toFetch.length > 0) {
			const fetchManyHook = this.#hooks.fetchMany;
			const fetchOneHook = this.#hooks.fetchOne;
			if (fetchManyHook) {
				const wanted = new Set(toFetch);
				for (const raw of await fetchManyHook(toFetch)) {
					// Ignore raws for ids nobody asked for.
					if (wanted.has(this.#hooks.idOf(raw))) {
						this._add(raw, { partial: false });
					}
				}
			} else if (fetchOneHook) {
				await Promise.all(
					toFetch.map(async (id) => {
						const raw = await fetchOneHook(id);
						if (raw !== undefined && this.#hooks.idOf(raw) === id) {
							this._add(raw, { partial: false });
						}
					}),
				);
			}
			// hookが無ければcacheのみ。
		}
		const result = new Collection<string, T>();
		for (const id of uniqueIds) {
			const entity = this.cache.get(id);
			if (entity !== undefined) {
				result.set(id, entity);
			}
		}
		return result;
	}

	#isPartial(entity: T, fallback: boolean): boolean {
		return this.#hooks.isPartial ? this.#hooks.isPartial(entity) : fallback;
	}

	#snapshot(entity: T): T {
		if (this.#hooks.clone) {
			return this.#hooks.clone(entity);
		}
		// clone hookが無い場合の代替 (判断): prototypeを保持したown propertyの
		// 浅いコピー。getterはコピー側のown property (raw参照等) に対して働く
		// ため、patchがraw参照を差し替える実装では旧値が読める。rawを
		// in-placeで書き換えるpatchでは旧値が残らないので、その場合は
		// clone hookを渡すこと。
		return Object.assign(Object.create(Object.getPrototypeOf(entity)), entity) as T;
	}

	/** Wait for all queued persistence writes/deletes to settle. */
	async flush(): Promise<void> {
		while (this.#persistChains.size > 0) {
			await Promise.allSettled([...this.#persistChains.values()]);
		}
	}

	#persist(entity: T, raw: Raw): void {
		const id = this.#hooks.idOf(raw);
		void this.#enqueuePersist(id, () => this.#hooks.onPersist?.(entity, raw)).catch(
			(error: unknown) => {
				this.#hooks.onPersistError?.(error, entity);
			},
		);
	}

	/**
	 * Runs `task` after earlier persist/delete work for the same id.
	 * When nothing is in flight the task starts synchronously, so
	 * synchronous hooks keep their old timing.
	 */
	#enqueuePersist(id: string, task: () => Promise<void> | void): Promise<void> {
		const previous = this.#persistChains.get(id);
		let result: Promise<void>;
		if (previous === undefined) {
			try {
				const returned = task();
				if (returned === undefined) return Promise.resolve();
				result = Promise.resolve(returned);
			} catch (error) {
				return Promise.reject(error);
			}
		} else {
			result = previous.then(task, task);
		}
		this.#persistChains.set(id, result);
		const cleanup = () => {
			if (this.#persistChains.get(id) === result) this.#persistChains.delete(id);
		};
		void result.then(cleanup, cleanup);
		return result;
	}
}
