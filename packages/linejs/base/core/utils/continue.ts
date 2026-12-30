import type { LooseType } from "../../types.ts";

export type Continuable = { continuationToken?: string; [k: string]: LooseType };

function isPlainObject(value: unknown): value is Record<string, LooseType> {
	if (typeof value !== "object" || value === null) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** Merge a later page into the accumulated value, preserving page order. */
function mergeValue(base: LooseType, add: LooseType): LooseType {
	if (Array.isArray(base) && Array.isArray(add)) return [...base, ...add];
	if (base instanceof Map && add instanceof Map) {
		const out = new Map(base);
		for (const [key, value] of add) {
			out.set(key, out.has(key) ? mergeValue(out.get(key), value) : value);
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
			responseSum === undefined ? mergeValue({}, response) : mergeValue(responseSum, response)
		) as R;
		const next = response.continuationToken;
		if (!next) {
			delete responseSum.continuationToken;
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
