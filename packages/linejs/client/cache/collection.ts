/**
 * Map extension used as the cache container of {@link CachedManager}.
 *
 * discord.js Collection 相当の最小サブセット (filter/find/map/first/last)。
 * 挿入順を保持する Map の性質はそのままなので、chat別message一覧のような
 * indexビューは `cache.filter(...)` で都度作るか、派生Managerが別途indexを
 * 保持する (設計 §2: messageは全体1本+indexビュー)。
 */
export class Collection<K, V> extends Map<K, V> {
	/** 条件に合う要素だけの新しい Collection を返す。 */
	filter(fn: (value: V, key: K, collection: this) => boolean): Collection<K, V> {
		const result = new Collection<K, V>();
		for (const [key, value] of this) {
			if (fn(value, key, this)) {
				result.set(key, value);
			}
		}
		return result;
	}

	/** 条件に合う最初の要素。無ければ undefined。 */
	find(fn: (value: V, key: K, collection: this) => boolean): V | undefined {
		for (const [key, value] of this) {
			if (fn(value, key, this)) {
				return value;
			}
		}
		return undefined;
	}

	/** 全要素を変換した配列を返す (Map ではなく Array)。 */
	map<T>(fn: (value: V, key: K, collection: this) => T): T[] {
		const result: T[] = [];
		for (const [key, value] of this) {
			result.push(fn(value, key, this));
		}
		return result;
	}

	/** 挿入順で最初の要素。引数 n を渡すと先頭 n 件の配列。 */
	first(): V | undefined;
	first(n: number): V[];
	first(n?: number): V | V[] | undefined {
		if (n === undefined) {
			for (const value of this.values()) {
				return value;
			}
			return undefined;
		}
		if (!Number.isFinite(n) || n <= 0) return [];
		n = Math.floor(n);
		const result: V[] = [];
		for (const value of this.values()) {
			if (result.length >= n) break;
			result.push(value);
		}
		return result;
	}

	/** 挿入順で最後の要素。引数 n を渡すと末尾 n 件の配列 (挿入順)。 */
	last(): V | undefined;
	last(n: number): V[];
	last(n?: number): V | V[] | undefined {
		if (n === undefined) {
			let result: V | undefined;
			for (const value of this.values()) {
				result = value;
			}
			return result;
		}
		if (!Number.isFinite(n) || n <= 0) return [];
		return [...this.values()].slice(-Math.floor(n));
	}
}
