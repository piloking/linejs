import type { BaseClient } from "../core/mod.ts";
import { classifyError } from "../core/utils/errors.ts";
import type { StructOf } from "../thrift/mod.ts";

/** Talk sync operation (`Operation` in line_types is this schema struct). */
export type Operation = StructOf<"Pb1_C13154r6">;
export type SquareEvent = StructOf<"SquareEvent">;
import {
	DEFAULT_SYNC_DATA_KEY,
	detectRevisionGap,
	loadSyncData as loadStoredSyncData,
	type RevisionGap,
	saveSyncData,
} from "./sync_store.ts";

export interface SyncData {
	square?: string;
	talk: {
		revision?: number | bigint;
		globalRev?: number | bigint;
		individualRev?: number | bigint;
	};
}

export interface PollingOptions {
	/**
	 * Persist sync cursors (talk revision / square syncToken) through the
	 * client's storage adapter and restore them when listening starts, so a
	 * restart resumes instead of resyncing from zero. Default true; storage
	 * failures are ignored.
	 */
	persistSync?: boolean;
	/** Storage key for persisted sync cursors. Default `"syncData"`. */
	syncStorageKey?: string;
	/**
	 * When the push (fetch stream) connection fails, fall back to polling
	 * `talk.sync` / `square.fetchMyEvents` and feed the same streams,
	 * retrying push on the reconnect cycle. Default false, which keeps the
	 * historical behavior (initialization failure rejects the streams).
	 * Can also be enabled per listen call.
	 */
	fallbackToPolling?: boolean;
	/**
	 * Interval between fallback polls while push is down. Polling only
	 * runs after a push failure has been detected and stops as soon as
	 * a push connection is established again; it is not a constant
	 * background poll. Default 10000ms.
	 */
	fallbackPollIntervalMs?: number;
	/** Called when a revision jump suggests missed operations. */
	onSyncGap?: (gap: RevisionGap) => void;
	/** Initial delay between push reconnect attempts. Default 4000ms. */
	reconnectDelayMs?: number;
	/**
	 * Cap for the exponential reconnect backoff. When the push
	 * connection dies quickly (e.g. fetch streaming unsupported in the
	 * browser, so /PUSH/1/subs fails within a second), the delay
	 * doubles per consecutive short-lived attempt up to this cap
	 * instead of hammering the endpoint every few seconds.
	 * Default 120000ms. A connection that lived at least
	 * `reconnectResetMs` resets the backoff.
	 */
	reconnectMaxDelayMs?: number;
	/** Connection lifetime that resets reconnect backoff. Default 30000ms. */
	reconnectResetMs?: number;
}

export interface ListenOptions {
	/** Enable the polling fallback for this listen session. */
	fallbackToPolling?: boolean;
}

function sleepUnlessAborted(time: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return Promise.resolve();
	return new Promise<void>((resolve) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, time);
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

export class Polling {
	sync: SyncData = { talk: { revision: 0, globalRev: 0, individualRev: 0 } };
	client: BaseClient;
	islisten: boolean = false;
	listenTarget: number[] = [3, 8];
	readonly options: PollingOptions;
	#squareContinuationToken: string | undefined;
	#syncLoaded = false;
	#syncLoadPromise: Promise<SyncData> | null = null;
	#persistQueue: Promise<void> = Promise.resolve();
	#fallbackToPolling: boolean;
	#fallbackTalk: boolean;
	#fallbackSquare: boolean;
	#fallbackPromise: Promise<void> | null = null;

	constructor(client: BaseClient, options: PollingOptions = {}) {
		this.client = client;
		this.options = options;
		this.#fallbackToPolling = options.fallbackToPolling ?? false;
		this.#fallbackTalk = this.#fallbackToPolling;
		this.#fallbackSquare = this.#fallbackToPolling;
	}

	/**
	 * Restore persisted sync cursors into `this.sync`. Fields the caller
	 * already set (non-zero revision, a square token) are not overwritten.
	 * Safe to call repeatedly; only the first call reads storage.
	 */
	async loadSyncData(): Promise<SyncData> {
		if (this.#syncLoaded) return this.sync;
		// Single-flight: concurrent callers wait for the same storage
		// read instead of proceeding with unrestored (zero) cursors.
		this.#syncLoadPromise ??= this.#loadSyncData().finally(() => {
			this.#syncLoadPromise = null;
		});
		return this.#syncLoadPromise;
	}

	async #loadSyncData(): Promise<SyncData> {
		if (this.options.persistSync === false) {
			this.#syncLoaded = true;
			return this.sync;
		}
		const storage = this.client.storage;
		if (!storage) {
			this.#syncLoaded = true;
			return this.sync;
		}
		let stored;
		try {
			stored = await loadStoredSyncData(
				storage,
				this.options.syncStorageKey ?? DEFAULT_SYNC_DATA_KEY,
			);
		} catch (error) {
			// Visible, and #syncLoaded stays false so a later call
			// retries instead of silently resyncing from zero forever.
			this.#reportFailure("SyncDataLoadError", error);
			return this.sync;
		}
		this.#syncLoaded = true;
		if (!stored) return this.sync;
		if (this.sync.square === undefined && stored.square !== undefined) {
			this.sync.square = stored.square;
		}
		for (const field of ["revision", "globalRev", "individualRev"] as const) {
			const current = this.sync.talk[field];
			if ((current === undefined || current === 0 || current === 0n) && stored.talk[field]) {
				this.sync.talk[field] = stored.talk[field];
			}
		}
		return this.sync;
	}

	/** Persist the current sync cursors through the storage adapter. */
	async persistSyncData(): Promise<void> {
		if (this.options.persistSync === false) return;
		const storage = this.client.storage;
		if (!storage) return;
		const snapshot: SyncData = {
			square: this.sync.square,
			talk: { ...this.sync.talk },
		};
		// Serialize writes so a slow adapter cannot persist stale cursors
		// over newer ones.
		this.#persistQueue = this.#persistQueue
			.then(() =>
				saveSyncData(storage, snapshot, this.options.syncStorageKey ?? DEFAULT_SYNC_DATA_KEY),
			)
			.catch(() => {});
		await this.#persistQueue;
	}

	/**
	 * Merge a sync-cursor update, emit `update:syncdata`, and persist.
	 * Push and polling both route through here so cursors stay consistent.
	 */
	updateSyncData(
		patch: { square?: string; talk?: Partial<SyncData["talk"]> },
		options: { force?: boolean } = {},
	): void {
		if (patch.square !== undefined) this.sync.square = patch.square;
		if (patch.talk) {
			// Talk cursors only move forward (unless forced, e.g. the
			// revision-expired reset): an out-of-order batch or a
			// revision-less operation must not rewind or erase them.
			// Note cursors advance before events are consumed
			// (at-most-once across a crash), by design.
			for (const field of ["revision", "globalRev", "individualRev"] as const) {
				const next = patch.talk[field];
				if (next === undefined) continue;
				const current = this.sync.talk[field];
				if (
					options.force ||
					current === undefined ||
					BigInt(next) > BigInt(current)
				) {
					this.sync.talk[field] = next;
				}
			}
		}
		try {
			this.client.emit?.("update:syncdata", this.sync);
		} catch {
			// A throwing listener must not break sync bookkeeping.
		}
		void this.persistSyncData();
	}

	/**
	 * Check a batch of operations for a revision jump against the current
	 * cursor. Reports via log and `onSyncGap`; returns the gap, if any.
	 * Call before advancing the cursor past the batch.
	 */
	noteOperations(operations: ReadonlyArray<Operation>): RevisionGap | null {
		const gap = detectRevisionGap(this.sync.talk.revision, operations);
		if (gap) {
			try {
				this.client.log("syncGap", { ...gap });
			} catch {
				// Log listeners must not break sync.
			}
			try {
				this.options.onSyncGap?.(gap);
			} catch {
				// Same for the gap callback.
			}
		}
		return gap;
	}

	async #pollSquareOnce(): Promise<SquareEvent[]> {
		const events: SquareEvent[] = [];
		const seenTokens = new Set<string>();
		for (let page = 0; page < 100; page++) {
			const response = await this.client.square.fetchMyEvents({
				syncToken: this.sync.square,
				continuationToken: this.#squareContinuationToken,
				limit: 100,
			});
			events.push(...(response.events ?? []));
			this.#squareContinuationToken = response.continuationToken;
			this.updateSyncData({ square: response.syncToken });
			if (!response.continuationToken) break;
			if (seenTokens.has(response.continuationToken)) break;
			seenTokens.add(response.continuationToken);
		}
		return events;
	}

	async #pollTalkOnce(): Promise<Operation[]> {
		let response;
		try {
			response = await this.client.talk.sync({ ...this.sync.talk, limit: 100 });
		} catch (error) {
			if (classifyError(error).category !== "revision-expired") throw error;
			// The stored revision is too old for incremental sync. Reset the
			// cursors and retry once; syncing from revision 0 is expected to
			// return a fullSyncResponse (estimated from the sync protocol,
			// not verified against the real server).
			this.updateSyncData({ talk: { revision: 0, globalRev: 0, individualRev: 0 } }, { force: true });
			response = await this.client.talk.sync({ ...this.sync.talk, limit: 100 });
		}
		const operations = response.operationResponse?.operations ?? [];
		this.noteOperations(operations);
		const talk: Partial<SyncData["talk"]> = {};
		if (response.fullSyncResponse?.nextRevision) {
			talk.revision = response.fullSyncResponse.nextRevision;
		}
		if (response.operationResponse?.globalEvents?.lastRevision) {
			talk.globalRev = response.operationResponse.globalEvents.lastRevision;
		}
		if (response.operationResponse?.individualEvents?.lastRevision) {
			talk.individualRev = response.operationResponse.individualEvents.lastRevision;
		}
		for (const event of operations) {
			if (
				event.revision !== undefined &&
				(talk.revision === undefined || BigInt(event.revision) > BigInt(talk.revision))
			) {
				talk.revision = event.revision;
			}
		}
		if (Object.keys(talk).length) this.updateSyncData({ talk });
		return operations;
	}

	/**
	 * Catch up talk operations by polling sync until a round returns no
	 * operations (or `maxRounds` is hit). Returns everything received.
	 * Used to fill gaps after a push outage; does not enqueue to streams.
	 */
	async resyncTalk(maxRounds: number = 10): Promise<Operation[]> {
		await this.loadSyncData();
		const received: Operation[] = [];
		for (let round = 0; round < maxRounds; round++) {
			const operations = await this.#pollTalkOnce();
			received.push(...operations);
			if (operations.length === 0) break;
		}
		return received;
	}

	/**
	 * Listens to square events and yields them as they are received.
	 *
	 * @param options - Configuration options for listening to square events.
	 * @param options.signal - An AbortSignal to cancel the polling.
	 * @param options.onError - A callback function to handle errors.
	 * @param options.pollingInterval - The interval in milliseconds between polling requests. Defaults to 1000ms.
	 *
	 * @yields {SquareEvent} - The events received from the square.
	 *
	 * @deprecated
	 */
	async *_listenSquareEvents(
		options: {
			signal?: AbortSignal;
			onError?: (error: unknown) => void;
			pollingInterval?: number;
		} = {},
	): AsyncGenerator<SquareEvent, void, unknown> {
		const { signal, onError, pollingInterval } = {
			pollingInterval: 1000,
			...options,
		};
		await this.loadSyncData();
		while (!signal?.aborted) {
			try {
				for (const event of await this.#pollSquareOnce()) {
					yield event;
				}
			} catch (error) {
				try {
					onError?.(error);
				} catch {
					// A throwing onError must not kill the generator.
				}
			}
			await sleepUnlessAborted(pollingInterval, signal);
		}
	}

	/**
	 * Listens for talk events by polling the server at a specified interval.
	 *
	 * @param {Object} [options] - Configuration options for the polling.
	 * @param {AbortSignal} [options.signal] - An AbortSignal to cancel the polling.
	 * @param {(error: unknown) => void} [options.onError] - A callback function to handle errors.
	 * @param {number} [options.pollingInterval=1000] - The interval in milliseconds between each poll.
	 *
	 * @yields {Operation} - Yields each operation event received from the server.
	 *
	 * @returns {AsyncGenerator<Operation, void, unknown>} - An async generator that yields operation events.
	 *
	 * @deprecated
	 */
	async *_listenTalkEvents(
		options: {
			signal?: AbortSignal;
			onError?: (error: unknown) => void;
			pollingInterval?: number;
		} = {},
	): AsyncGenerator<Operation, void, unknown> {
		const { signal, onError, pollingInterval } = {
			pollingInterval: 100,
			...options,
		};
		await this.loadSyncData();
		while (!signal?.aborted) {
			try {
				// Only iterate operations when present; falling through to the
				// shared sleep/abort tail is required — an early `continue` here
				// used to busy-loop without delay and made the AbortSignal
				// unobservable.
				for (const event of await this.#pollTalkOnce()) {
					yield event;
				}
			} catch (error) {
				try {
					onError?.(error);
				} catch {
					// A throwing onError must not kill the generator.
				}
			}
			await sleepUnlessAborted(pollingInterval, signal);
		}
	}

	#pusherStopped = false;
	#reconnectFailures = 0;
	#pusherGeneration = 0;
	#pusherLoop: Promise<void> | null = null;
	#pusherLoopGeneration = 0;
	#stopWaiters = new Set<() => void>();

	// Reconnect sleep that stopLegyPusher can cut short, so a stopped
	// loop exits (and a restarted one can take over) immediately
	// instead of lingering through the backoff with islisten still set.
	async #sleepUnlessStopped(time: number, generation: number): Promise<void> {
		if (this.#pusherStopped || generation !== this.#pusherGeneration) return;
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				this.#stopWaiters.delete(wake);
				resolve();
			}, time);
			const wake = () => {
				clearTimeout(timer);
				resolve();
			};
			this.#stopWaiters.add(wake);
		});
	}

	#nextReconnectDelay(livedMs: number): number {
		const base = this.options.reconnectDelayMs ?? 4000;
		const cap = Math.max(base, this.options.reconnectMaxDelayMs ?? 120000);
		if (livedMs >= (this.options.reconnectResetMs ?? 30000)) {
			this.#reconnectFailures = 0;
			return base;
		}
		const delay = Math.min(cap, base * 2 ** this.#reconnectFailures);
		this.#reconnectFailures++;
		return delay;
	}

	/**
	 * Stops the push reconnect loop and closes its connection, so nothing keeps
	 * the host process alive after listening ends. A later listen call restarts it.
	 */
	stopLegyPusher(): void {
		this.#pusherStopped = true;
		// Invalidate the running loop even if it is parked in the
		// reconnect sleep or a fallback poll: it must not issue another
		// subscription after a restart has taken over.
		this.#pusherGeneration++;
		for (const wake of this.#stopWaiters) wake();
		this.#stopWaiters.clear();
		this.#stopFallbackPolling();
		this.client.push.closeAll();
		// End the shared streams so readers do not wait forever;
		// close() renews them for a later listen.
		try {
			this.client.push.opStream.close();
		} catch {}
		try {
			this.client.push.sqStream.close();
		} catch {}
	}

	#fallbackGeneration = 0;
	#fallbackRunning = false;

	// Start the fallback poll loop (idempotent). It runs only while
	// push is down: the pusher loop starts it on a push failure and
	// stops it when a push connection is established. This mirrors
	// the official clients (push primary, sync only to fill gaps /
	// while push is unavailable) instead of polling SYNC4 constantly.
	#startFallbackPolling(generation: number): void {
		if ((!this.#fallbackTalk && !this.#fallbackSquare) || this.#fallbackRunning) return;
		this.#fallbackRunning = true;
		const fallbackGeneration = ++this.#fallbackGeneration;
		void (async () => {
			try {
				while (
					this.#fallbackRunning &&
					fallbackGeneration === this.#fallbackGeneration &&
					generation === this.#pusherGeneration &&
					!this.#pusherStopped
				) {
					const round = this.#pollFallbackOnce();
					this.#fallbackPromise = round;
					try {
						await round;
					} finally {
						if (this.#fallbackPromise === round) this.#fallbackPromise = null;
					}
					await this.#sleepUnlessStopped(this.options.fallbackPollIntervalMs ?? 10000, generation);
				}
			} finally {
				if (fallbackGeneration === this.#fallbackGeneration) {
					this.#fallbackRunning = false;
				}
			}
		})();
	}

	#stopFallbackPolling(): void {
		this.#fallbackRunning = false;
		this.#fallbackGeneration++;
	}

	// One polling round feeding the push streams. Cursor-based, so events
	// already delivered over push are not repeated. Square and talk poll
	// concurrently so a slow one does not starve the other.
	async #pollFallbackOnce(): Promise<void> {
		const rounds: Promise<void>[] = [];
		if (this.#fallbackSquare && this.listenTarget.includes(3)) {
			rounds.push(
				(async () => {
					try {
					// The pusher awaits this round before sign-on, so
					// enqueueing here cannot duplicate push delivery.
					for (const event of await this.#pollSquareOnce()) {
							this.client.push.sqStream.enqueue(event);
						}
					} catch (error) {
						this.#reportFailure("PollingFallbackError_square", error);
					}
				})(),
			);
		}
		if (
			this.#fallbackTalk &&
			this.listenTarget.some((service) => service === 5 || service === 8)
		) {
			rounds.push(
				(async () => {
					try {
					for (const event of await this.resyncTalk()) {
							this.client.push.opStream.enqueue(event);
						}
					} catch (error) {
						this.#reportFailure("PollingFallbackError_talk", error);
					}
				})(),
			);
		}
		await Promise.all(rounds);
	}

	async initLegyPusher(cb?: () => void): Promise<void> {
		// Single-flight with restart takeover. The previous guard only
		// checked `islisten`, so a stop followed by a start while the old
		// loop was still in its reconnect sleep returned immediately and
		// the old (stopped) loop then exited without any loop running;
		// conversely nothing prevented an old loop from issuing another
		// subscription after a restart. Now a start while the previous
		// loop is exiting waits for it, and generation checks keep the
		// old loop from touching the connection again.
		const existing = this.#pusherLoop;
		if (existing) {
			if (!this.#pusherStopped) {
				return existing;
			}
			await existing.catch(() => {});
			// Another start may have taken over while we waited.
			const takeover = this.#pusherLoop;
			if (takeover && takeover !== existing && !this.#pusherStopped) {
				return takeover;
			}
		}
		const generation = ++this.#pusherGeneration;
		this.#pusherStopped = false;
		// Set synchronously: a second listen call in the same tick must see
		// the loop as running even while sync cursors are still loading.
		this.islisten = true;
		this.#pusherLoopGeneration = generation;
		const loop = this.#runLegyPusher(generation, cb);
		this.#pusherLoop = loop;
		try {
			await loop;
		} finally {
			if (this.#pusherLoop === loop) {
				this.#pusherLoop = null;
			}
		}
	}

	async #runLegyPusher(generation: number, cb?: () => void): Promise<void> {
		const stopped = () => this.#pusherStopped || generation !== this.#pusherGeneration;
		try {
			await this.loadSyncData();
			while (this.client.authToken && !stopped()) {
				const attemptStart = Date.now();
				try {
					await this.client.push.initializeConn(1, this.listenTarget);
				} catch (error) {
					if (stopped()) break;
					this.#reportFailure("LegyPusherError_cannot_init", error);
					if (!this.#fallbackToPolling) throw error;
					// Push stream unavailable (e.g. fetch streaming not
					// supported in this environment): keep events flowing
					// via polling and retry push next cycle.
					await this.#pollFallbackOnce();
					if (stopped()) break;
					this.client.push.closeAll();
					await this.#sleepUnlessStopped(
						this.#nextReconnectDelay(Date.now() - attemptStart),
						generation,
					);
					continue;
				}
				if (stopped()) {
					this.client.push.closeAll();
					break;
				}
				// Push connection established: polling fallback is no
				// longer needed. The sign-on sync inside InitAndRead
				// fills any gap left while push was down.
				this.#stopFallbackPolling();
				// Wait out an in-flight fallback round so its events
				// cannot interleave with the sign-on sync below.
				await this.#fallbackPromise?.catch(() => {});
				if (stopped()) {
					this.client.push.closeAll();
					break;
				}
				try {
					cb && cb();
					await this.client.push.InitAndRead(this.listenTarget);
				} catch (error) {
					if (!stopped()) this.#reportFailure("LegyPusherError", error);
				}
				if (stopped()) break;
				// Terminate the old subscription fetch before any fallback
				// poll / reconnect, so at most one /PUSH/1/subs is ever
				// pending at a time.
				this.client.push.closeAll();
				// Push dropped: poll to fill the gap until the next
				// push connection is established.
				this.#startFallbackPolling(generation);
				await this.#sleepUnlessStopped(
					this.#nextReconnectDelay(Date.now() - attemptStart),
					generation,
				);
			}
		} finally {
			if (generation === this.#pusherLoopGeneration) {
				this.#stopFallbackPolling();
			}
			// stopLegyPusher bumps the generation, so compare against the
			// last started loop instead: only clear when no newer loop
			// has taken over.
			if (generation === this.#pusherLoopGeneration) {
				this.islisten = false;
			}
		}
	}

	#reportFailure(type: string, error: unknown): void {
		try {
			this.client.log(type, { error });
		} catch {
			// A synchronous log listener must not replace the original error.
		}
	}

	// The pusher loop outlives the call that starts it and nobody awaits it, so
	// its rejection — `initializeConn` failing on the first connect rethrows
	// one — used to surface as an unhandled rejection and take the host process
	// down. Terminate both shared streams with the original error so pending
	// readers can observe failure, then report it. A new listen call may retry.
	#startLegyPusher(): void {
		this.initLegyPusher().catch((error) => {
			for (const stream of [this.client.push.opStream, this.client.push.sqStream]) {
				try {
					stream.error(error);
				} catch {
					// Failure to terminate one stream must not strand the other.
				}
			}
			this.#reportFailure("LegyPusherError", error);
		});
	}

	listenSquareEvents(options: ListenOptions = {}): ReadableStream<SquareEvent> {
		if (options.fallbackToPolling !== undefined) {
			this.#fallbackSquare = options.fallbackToPolling;
			this.#fallbackToPolling = this.#fallbackTalk || this.#fallbackSquare;
			if (!this.#fallbackSquare && !this.#fallbackTalk) this.#stopFallbackPolling();
		}
		if (!this.listenTarget.includes(3)) this.listenTarget = [...this.listenTarget, 3];
		this.client.push.sqStream.renew();
		if (!this.client.authToken) {
			const stream = this.client.push.sqStream.stream;
			this.client.push.sqStream.error(
				new Error("listenSquareEvents requires a logged-in client (no authToken)"),
			);
			return stream;
		}
		this.#startLegyPusher();
		return this.client.push.sqStream.stream;
	}

	listenTalkEvents(options: ListenOptions = {}): ReadableStream<Operation> {
		if (options.fallbackToPolling !== undefined) {
			this.#fallbackTalk = options.fallbackToPolling;
			this.#fallbackToPolling = this.#fallbackTalk || this.#fallbackSquare;
			if (!this.#fallbackSquare && !this.#fallbackTalk) this.#stopFallbackPolling();
		}
		if (!this.listenTarget.some((service) => service === 5 || service === 8)) {
			this.listenTarget = [...this.listenTarget, 8];
		}
		this.client.push.opStream.renew();
		if (!this.client.authToken) {
			const stream = this.client.push.opStream.stream;
			this.client.push.opStream.error(
				new Error("listenTalkEvents requires a logged-in client (no authToken)"),
			);
			return stream;
		}
		this.#startLegyPusher();
		return this.client.push.opStream.stream;
	}

}
