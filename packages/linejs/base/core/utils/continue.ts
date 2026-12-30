import type { LooseType } from "../../types.ts";

export type Continuable = { continuationToken?: string; [k: string]: LooseType };

function isPlainObject(value: unknown): value is Record<string, LooseType> {
	if (typeof value !== "object" || value === null) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

interface StructLike {
	$fields(): { fid: number; name?: string; ttype: number; value: unknown }[];
	$set(key: number | string, value: unknown, options?: { ttype?: number }): unknown;
	$clone(): StructLike;
	$structName?: string;
}
function isStruct(value: unknown): value is StructLike {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as StructLike).$fields === "function" &&
		typeof (value as StructLike).$set === "function" &&
		typeof (value as StructLike).$clone === "function"
	);
}
function cloneValue(value: LooseType): LooseType {
	if (isStruct(value)) return value.$clone();
	if (Array.isArray(value)) {
		const items = value.map(cloneValue);
		const list = value as unknown as { $kind?: string; $etype?: number; $spec?: unknown };
		if (list.$kind && list.$etype !== undefined) {
			const Ctor = value.constructor as new (
				kind: string,
				etype: number,
				spec: unknown,
				items: unknown[],
			) => unknown[];
			return new Ctor(list.$kind, list.$etype, list.$spec, items);
		}
		return items;
	}
	if (value instanceof Map) {
		const entries = [...value].map(([k, v]) => [cloneValue(k), cloneValue(v)] as const);
		const map = value as Map<unknown, unknown> & {
			$ktype?: number;
			$vtype?: number;
			$spec?: unknown;
		};
		if (map.$ktype !== undefined && map.$vtype !== undefined) {
			const Ctor = value.constructor as new (
				ktype: number,
				vtype: number,
				spec: unknown,
				entries: Iterable<readonly [unknown, unknown]>,
			) => Map<unknown, unknown>;
			return new Ctor(map.$ktype, map.$vtype, map.$spec, entries);
		}
		return new Map(entries);
	}
	if (value instanceof Uint8Array) return value.slice();
	if (isPlainObject(value)) {
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneValue(v)]));
	}
	return value;
}

/** Merge a later page into the accumulated value, preserving page order. */
function mergeValue(base: LooseType, add: LooseType): LooseType {
	if (isStruct(base) && isStruct(add)) {
		const out = base.$clone();
		const baseByFid = new Map(out.$fields().map((f) => [f.fid, f]));
		for (const field of add.$fields()) {
			const existing = baseByFid.get(field.fid);
			const value = existing
				? mergeValue(existing.value as LooseType, field.value as LooseType)
				: cloneValue(field.value as LooseType);
			out.$set(field.fid, value, { ttype: field.ttype });
		}
		return out;
	}
	if (Array.isArray(base) && Array.isArray(add)) {
		const merged = cloneValue(base) as unknown[];
		merged.push(...(cloneValue(add) as unknown[]));
		return merged;
	}
	if (base instanceof Map && add instanceof Map) {
		const out = cloneValue(base) as Map<unknown, unknown>;
		for (const [key, value] of add) {
			out.set(key, out.has(key) ? mergeValue(out.get(key) as LooseType, value) : cloneValue(value));
		}
		return out;
	}
	if (isPlainObject(base) && isPlainObject(add)) {
		const out: Record<string, LooseType> = { ...base };
		for (const key of Object.keys(add)) {
			out[key] = key in out ? mergeValue(out[key], add[key]) : add[key];
		}
		return out;
	}
	return add;
}

/**
 * Fetch every page of a continuation-token request and merge the
 * responses in page order (arrays concatenate earliest-first, maps
 * and plain objects merge recursively, scalars take the last page's
 * value). Neither `options.arg` nor any page response is mutated.
 * A repeated continuation token, or more than `maxPages` pages
 * (default 100), throws instead of looping forever. The merged
 * result's `continuationToken` is cleared: paging is complete.
 */
export async function continueRequest<
	P extends Continuable,
	R extends Continuable,
	H extends (param: P) => Promise<R>,
>(options: { handler: H; arg: P; maxPages?: number }): Promise<ReturnType<H>> {
	const maxPages = options.maxPages ?? 100;
	if (!Number.isInteger(maxPages) || maxPages < 1) {
		throw new RangeError("continueRequest maxPages must be a positive integer");
	}
	let responseSum: R | undefined;
	let continuationToken: string | undefined;
	const seenTokens = new Set<string>();
	for (let page = 0; page < maxPages; page++) {
		const response = await options.handler({ ...options.arg, continuationToken });
		if (!response || typeof response !== "object") {
			throw new TypeError("continueRequest handler must return an object");
		}
		responseSum = (
			responseSum === undefined ? cloneValue(response) : mergeValue(responseSum, response)
		) as R;
		const next = response.continuationToken;
		if (!next) {
			if (isStruct(responseSum)) {
				const tokenField = responseSum.$fields().find((f) => f.name === "continuationToken");
				if (tokenField) responseSum.$set(tokenField.fid, undefined);
			} else {
				delete responseSum.continuationToken;
			}
			return responseSum as LooseType;
		}
		if (seenTokens.has(next)) {
			throw new Error("continueRequest: server repeated a continuationToken");
		}
		seenTokens.add(next);
		continuationToken = next;
	}
	throw new Error(`continueRequest: exceeded maxPages (${maxPages})`);
}
