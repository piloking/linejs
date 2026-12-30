import type { LooseType } from "../../types.ts";

type RecordEvent = Record<string, (...args: LooseType[]) => LooseType>;

export class TypedEventEmitter<T extends RecordEvent, E extends keyof T = keyof T> {
	public listeners: Map<E, T[E][]> = new Map();

	public on<E2 extends E>(event: E2, ...listeners: T[E2][]): this {
		if (!this.listeners.has(event)) {
			this.listeners.set(event, []);
		}
		for (const listener of listeners) {
			if (!(listener instanceof Function)) {
				throw new TypeError("listeners is not function");
			}
			this.listeners.get(event)?.push(listener);
		}
		return this;
	}

	public once<E2 extends E>(event: E2, listener: T[E2]): this {
		const wrapped = ((...args: LooseType[]) => {
			this.off(event, wrapped as T[E2]);
			return listener(...(args as Parameters<T[E2]>));
		}) as T[E2];
		return this.on(event, wrapped);
	}

	public off<E2 extends E>(event: E2, ...listeners: T[E2][]): this {
		const registered = this.listeners.get(event);
		if (registered) {
			for (const listener of listeners) {
				const index = registered.indexOf(listener);
				if (index >= 0) registered.splice(index, 1);
			}
		}
		return this;
	}

	/**
	 * Notify a snapshot of the listeners: on/off during emit neither
	 * skips nor repeats listeners in this round. A throwing listener
	 * does not stop the rest; the first error is rethrown afterwards.
	 * Async listener rejections are reported the same way, via a
	 * microtask throw, instead of becoming unhandled rejections.
	 */
	public emit<E2 extends E>(event: E2, ...args: Parameters<T[E2]>): this {
		const snapshot = [...(this.listeners.get(event) ?? [])];
		let firstError: unknown;
		let hasError = false;
		for (const listener of snapshot) {
			try {
				const result = listener(...args) as unknown;
				if (result instanceof Promise) {
					result.catch((error) => {
						queueMicrotask(() => {
							throw error;
						});
					});
				}
			} catch (error) {
				if (!hasError) {
					hasError = true;
					firstError = error;
				}
			}
		}
		if (hasError) throw firstError;
		return this;
	}

	/**
	 * Promise for the next emission's argument tuple. Pass
	 * `timeoutMs` and/or an AbortSignal so a never-arriving event
	 * does not leak the listener.
	 */
	public waitFor<E2 extends E, P = Parameters<T[E2]>>(
		event: E2,
		options: { timeoutMs?: number; signal?: AbortSignal } = {},
	): Promise<P> {
		return new Promise<P>((resolve, reject) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const cleanup = () => {
				this.off(event, listener);
				if (timer !== undefined) clearTimeout(timer);
				options.signal?.removeEventListener("abort", onAbort);
			};
			const onAbort = () => {
				cleanup();
				reject(options.signal?.reason ?? new Error("waitFor aborted"));
			};
			const listener = ((...args: LooseType[]) => {
				cleanup();
				resolve(args as P);
			}) as T[E2];
			if (options.signal?.aborted) {
				onAbort();
				return;
			}
			this.on(event, listener);
			options.signal?.addEventListener("abort", onAbort, { once: true });
			if (options.timeoutMs !== undefined) {
				if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 0) {
					cleanup();
					reject(new RangeError("waitFor timeoutMs must be a finite non-negative number"));
					return;
				}
				timer = setTimeout(() => {
					cleanup();
					reject(new Error(`waitFor("${String(event)}") timed out`));
				}, options.timeoutMs);
			}
		});
	}
}
