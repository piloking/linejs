import type { LegyH2PushFrame } from "./connData.ts";
import { Conn } from "./conn.ts";
import type { BaseClient } from "../mod.ts";
import { TCompactProtocol } from "../thrift/readwrite/protocol.ts";

import {
	createStruct,
	decodeMessage,
	decodeStruct,
	decodeTmcStruct,
	type StructInit,
	type StructOf,
	ThriftStruct,
} from "../thrift/mod.ts";

/** Talk sync operation (`Operation` in line_types is this schema struct). */
export type Operation = StructOf<"Pb1_C13154r6">;
export type SquareEvent = StructOf<"SquareEvent">;
import type { LooseType } from "../types.ts";

function gen_m(ss = [1, 3, 5, 6, 8, 9, 10]) {
	let i = 0;
	for (const s of ss) i |= 1 << (s - 1);
	return i;
}

export interface ReadableStreamWriter<T> {
	stream: ReadableStream<T>;
	enqueue(chunk: T): void;
	close(): void;
	error(err: LooseType): void;
	renew(): void;
}
export class ConnManager {
	client: BaseClient;
	conns: Conn[] = [];
	currPingId = 0;
	subscriptionIds: Record<number, number> = {};
	signOnRequests: Record<number, LooseType[]> = {};
	onPingCallback: (id: number) => void;
	onSignOnResponse: (reqId: number, isFin: boolean, data: Uint8Array) => void;
	onPushResponse: (frame: LegyH2PushFrame) => void;
	_eventSynced = false;
	_pingInterval = 30;
	authToken: string | null = null;
	subscriptionId: number = 0;

	opStream: ReadableStreamWriter<Operation>;
	sqStream: ReadableStreamWriter<SquareEvent>;
	#initializePromise: Promise<Conn> | null = null;
	#initializeArgs: string | null = null;
	#readArgs: string | null = null;
	#nextSignOnId = 1;
	#squareFetchQueue: Promise<void> = Promise.resolve();
	#subscriptionRefresh: Promise<void> | null = null;
	#readPromise: Promise<void> | null = null;

	constructor(base: BaseClient) {
		this.client = base;
		this.onPingCallback = this._OnPingCallback.bind(this);
		this.onSignOnResponse = this._OnSignOnResponse.bind(this);
		this.onPushResponse = this._OnPushResponse.bind(this);
		this.opStream = this.createAsyncReadableStream<Operation>();
		this.sqStream = this.createAsyncReadableStream<SquareEvent>();
	}

	log(text: string, data?: LooseType) {
		this.client.log("[LEGY/PUSH] " + text, data ?? "");
	}

	// Route cursor updates through Polling so they are persisted and
	// announced consistently; fall back to direct assignment for minimal
	// client stubs that only carry `poll.sync`.
	#updateSync(patch: {
		square?: string;
		talk?: Partial<{
			revision: number | bigint;
			globalRev: number | bigint;
			individualRev: number | bigint;
		}>;
	}): void {
		const poll = this.client.poll;
		if (typeof poll.updateSyncData === "function") {
			poll.updateSyncData(patch);
			return;
		}
		if (patch.square !== undefined) poll.sync.square = patch.square;
		if (patch.talk) Object.assign(poll.sync.talk, patch.talk);
		this.client.emit("update:syncdata", poll.sync);
	}

	#noteOperations(operations: Operation[]): void {
		const poll = this.client.poll;
		if (typeof poll.noteOperations === "function") {
			poll.noteOperations(operations);
		}
	}

	createAsyncReadableStream<T>(): ReadableStreamWriter<T> {
		// Single ordered queue (cap 1000, oldest dropped with a log):
		// enqueue never overtakes queued chunks. close() flushes the
		// queue to the current reader before ending it, then renews;
		// error() discards the queue, errors the reader, then renews;
		// renew() ends the previous reader instead of orphaning it;
		// cancel() renews so later enqueues have a live stream.
		const managerLog = (text: string) => this.log(text);
		let controller: ReadableStreamDefaultController<T> | null = null;
		const chunks: T[] = [];
		let closing = false;
		const drain = () => {
			while (controller && chunks.length && (controller.desiredSize ?? 0) > 0) {
				controller.enqueue(chunks.shift()!);
			}
			if (closing && controller && chunks.length === 0) {
				const done = controller;
				controller = null;
				closing = false;
				done.close();
				writer.stream = makeStream();
			}
		};
		const makeStream = () =>
			new ReadableStream<T>(
				{
					start(c) {
						controller = c;
						drain();
					},
					pull() {
						drain();
					},
					cancel() {
						controller = null;
						closing = false;
						writer.stream = makeStream();
					},
				},
				{ highWaterMark: 200, size: () => 1 },
			);
		const writer: ReadableStreamWriter<T> = {
			stream: makeStream(),
			enqueue(chunk: T) {
				if (chunks.length >= 1000) {
					chunks.shift();
					try {
						managerLog("push stream queue full; oldest event dropped");
					} catch {}
				}
				chunks.push(chunk);
				drain();
			},
			close() {
				closing = true;
				drain();
				if (!controller) {
					closing = false;
					chunks.length = 0;
					writer.stream = makeStream();
				}
			},
			error(err: LooseType) {
				chunks.length = 0;
				closing = false;
				controller?.error(err);
				controller = null;
				writer.stream = makeStream();
			},
			renew() {
				chunks.length = 0;
				closing = false;
				try {
					controller?.close();
				} catch {}
				controller = null;
				writer.stream = makeStream();
			},
		};
		return writer;
	}

	/** Closes every push connection. A reconnect loop must be stopped first. */
	closeAll(): void {
		const conns = this.conns;
		this.conns = [];
		for (const conn of conns) {
			void conn.close().catch(() => {});
		}
	}

	async initializeConn(state = 1, initServices = [3, 6, 8, 9, 10]): Promise<Conn> {
		// Single-flight: concurrent callers share one subscription
		// request instead of each issuing their own /PUSH/1/subs.
		// Differing arguments are logged, not silently dropped.
		const argsKey = `${state}:${initServices.join(",")}`;
		if (this.#initializePromise) {
			if (this.#initializeArgs !== argsKey) {
				this.log(
					`initializeConn already running with ${this.#initializeArgs}; ignoring ${argsKey}`,
				);
			}
			return this.#initializePromise;
		}
		this.#initializeArgs = argsKey;
		this._eventSynced = false;
		const initialize = (async (): Promise<Conn> => {
			// Terminate the previous connection before replacing it.
			// Overwriting `conns[0]` without closing left the old fetch
			// pending in the browser while the new one was sent, so
			// pending /PUSH/1/subs requests stacked up across reconnects.
			const previous = this.conns;
			this.conns = [];
			await Promise.all(previous.map((conn) => conn.close?.().catch(() => {})));
			const _conn = new Conn(this);
			this.signOnRequests = {};
			this.conns[0] = _conn;
			this.authToken = this.client.authToken ?? null;
			const tosendHeaders: Record<string, string> = this.client.request.getHeader();
			tosendHeaders["content-type"] = "application/octet-stream";
			tosendHeaders["accept"] = "application/octet-stream";
			const m = gen_m(initServices);
			this.log(`Using \`m=${m}\` on \`/PUSH\``);
			const host = this.client.request.endpoint;
			const port = 443;
			await _conn.new(host, port, `/PUSH/1/subs?m=${m}`, tosendHeaders);
			return _conn;
		})();
		this.#initializePromise = initialize;
		try {
			return await initialize;
		} finally {
			if (this.#initializePromise === initialize) {
				this.#initializePromise = null;
				this.#initializeArgs = null;
			}
		}
	}

	buildRequest(service: number, data: Uint8Array): Uint8Array {
		const len = data.length;
		if (len > 0xffff) {
			throw new RangeError(`push request payload of ${len} bytes exceeds the u16 length field`);
		}
		if (!Number.isInteger(service) || service < 0 || service > 0xff) {
			throw new RangeError("push service type must be a byte");
		}
		const out = new Uint8Array(2 + 1 + len);
		out[0] = (len >> 8) & 0xff;
		out[1] = len & 0xff;
		out[2] = service & 0xff;
		out.set(data, 3);
		return out;
	}

	async buildAndSendSignOnRequest(
		conn: Conn,
		serviceType: number,
		kwargs: Record<string, LooseType> = {},
	): Promise<{ payload: Uint8Array<ArrayBuffer>; id: number }> {
		this.log("buildAndSendSignOnRequest", { serviceType, kwargs });
		const cl = this.client;
		// Request ids are 15-bit on the wire (top bit is isFin).
		let id = this.#nextSignOnId;
		while (id in this.signOnRequests) id = (id % 0x7fff) + 1;
		this.#nextSignOnId = (id % 0x7fff) + 1;
		const idBuf = new Uint8Array(2);
		idBuf[0] = (id >> 8) & 0xff;
		idBuf[1] = id & 0xff;
		let methodName: string | undefined;
		// build payload body depending on serviceType
		let req: Uint8Array = new Uint8Array(0);
		if (serviceType === 3) {
			req = cl.thrift.writeThrift(
				createStruct("SquareService_fetchMyEvents_args", kwargs).$toNestedArray(),
				"fetchMyEvents",
				TCompactProtocol,
			);
			methodName = "fetchMyEvents";
		} else if ([5, 8].includes(serviceType)) {
			req = cl.thrift.writeThrift(
				createStruct("sync_args", kwargs).$toNestedArray(),
				"sync",
				TCompactProtocol,
			);
			methodName = "sync";
		}
		if (req.length > 0xffff) {
			throw new RangeError(`sign-on payload of ${req.length} bytes exceeds the u16 length field`);
		}
		const header = new Uint8Array(2 + 1 + 1 + 2 + req.length);
		header.set(idBuf, 0);
		header[2] = serviceType & 0xff;
		header[3] = 0;
		header[4] = (req.length >> 8) & 0xff;
		header[5] = req.length & 0xff;
		header.set(req, 6);
		this.signOnRequests[id] = [serviceType, methodName, conn];
		this.log(`[H2][PUSH] send sign-on-request. requestId:${id}, service:${serviceType}`);
		await conn.writeRequest(2, header);
		return { payload: header, id };
	}

	async _OnSignOnResponse(
		reqId: number,
		isFin: boolean,
		data: Uint8Array,
	): Promise<false | undefined> {
		// data = data.slice(5);
		const cl = this.client;
		if (!(reqId in this.signOnRequests)) {
			this.log(`[PUSH] unknown sign-on-response requestId:${reqId}`);
			return;
		}
		const entry = this.signOnRequests[reqId];
		delete this.signOnRequests[reqId];
		if (entry[2] && this.conns[0] && entry[2] !== this.conns[0]) {
			this.log(`[PUSH] sign-on response for a stale connection ignored: ${reqId}`);
			return;
		}
		const serviceType: number = entry[0];
		const methodName: string | undefined = entry[1];

		this.log(
			`receives sign-on-response frame. requestId:${reqId}, service:${serviceType}, isFin:${isFin}, payload:${data.length}`,
		);

		try {
			// service 3: Square.fetchMyEvents
			if (serviceType === 3) {
				const resp = decodeMessage(data, "SquareService_fetchMyEvents_result", TCompactProtocol)
					.data as StructOf<"SquareService_fetchMyEvents_result">;

				if (resp.e) {
					this.log(`can't use PUSH for OpenChat:${resp.e.errorCode}`, resp.e);
					return false;
				}

				const success = resp.success;
				if (!success) {
					throw new Error("fetchMyEvents response has no success field");
				}
				const subscriptionId = success.subscription?.subscriptionId;
				const events = success.events;
				const syncToken = success.syncToken;

				this.client.log("SquareService_fetchMyEvents_result", {
					res: success,
				});

				if (!Array.isArray(events)) {
					throw new Error(`events should be list: ${events}`);
				}
				if (typeof syncToken !== "string") {
					throw new Error(`syncToken should be str: ${syncToken}`);
				}
				// subscriptionId is i64: bigint in ThriftStruct form.
				if (typeof subscriptionId !== "bigint" && typeof subscriptionId !== "number") {
					throw new Error(`subscriptionId should be int: ${subscriptionId}`);
				}
				const subscriptionIdNumber = Number(subscriptionId);
				this.log(
					`response fetchMyEvent(${subscriptionIdNumber}) events:${events.length}, syncToken:${syncToken}`,
				);

				this.subscriptionIds[subscriptionIdNumber] = Date.now() / 1000;

				for (const ev of events) {
					this.sqStream.enqueue(ev);
				}

				this.#updateSync({ square: syncToken });
				this.subscriptionId = subscriptionIdNumber;
				if (success.continuationToken) {
					const run = this.#squareFetchQueue.then(() =>
						this.#fetchSquarePages(subscriptionIdNumber, success.continuationToken),
					);
					this.#squareFetchQueue = run.then(
						() => {},
						() => {},
					);
					await run;
				}

				if (!this._eventSynced) {
					this.log(`myEvents start(${subscriptionIdNumber}) : syncToken:${syncToken}`);
					this._eventSynced = true;
				}
				return;
			} else if ([5, 8].includes(serviceType)) {
				// Talk sync sign-on response. The payload is
				// TMoreCompact-encoded; decodeTmcStruct reads the raw
				// field tree (wire ttypes from the Huffman header,
				// unknown fids retained) and applies the schema.
				// Plain compact thrift is the fallback.
				const _conn = this.conns[0];
				let result: StructOf<"sync_result"> | null = null;
				let detectedMethod = methodName;
				try {
					result = decodeTmcStruct(data, "sync_result");
					if (result.e) {
						this.log("sync error:", result.e);
					}
				} catch (e) {
					this.log(`[PUSH] parse error: ${e}`);
					try {
						const decoded = decodeMessage(data, "sync_result", TCompactProtocol);
						result = decoded.data as StructOf<"sync_result">;
						detectedMethod ??= decoded._info.fname;
					} catch (_) {
						return false;
					}
				}

				if (detectedMethod === "sync" && result) {
					const response = result.success;
					if (!response) {
						this.log("sync response has no success field", result);
						return;
					}

					this.client.log("sync_result", { res: result });

					const talk: Partial<{
						revision: number | bigint;
						globalRev: number | bigint;
						individualRev: number | bigint;
					}> = {};
					if (response.fullSyncResponse?.nextRevision) {
						talk.revision = response.fullSyncResponse.nextRevision;
					}
					if (response.operationResponse?.globalEvents?.lastRevision) {
						talk.globalRev = response.operationResponse.globalEvents.lastRevision;
					}
					if (response.operationResponse?.individualEvents?.lastRevision) {
						talk.individualRev = response.operationResponse.individualEvents.lastRevision;
					}
					if (response.operationResponse?.operations) {
						this.#noteOperations(response.operationResponse.operations);
						for (const event of response.operationResponse.operations) {
							if (
								event.revision !== undefined &&
								(talk.revision === undefined || BigInt(event.revision) > BigInt(talk.revision))
							) {
								talk.revision = event.revision;
							}
							this.opStream.enqueue(event);
						}
					}

					this.#updateSync({ talk });

					const ex_val: StructInit<StructOf<"sync_args">> = {
						request: {
							lastRevision: this.client.poll.sync.talk.revision,
							count: 100,
							lastGlobalRevision: this.client.poll.sync.talk.globalRev,
							lastIndividualRevision: this.client.poll.sync.talk.individualRev,
						},
					};

					this.log(`request talk fetcher:`, ex_val);
					if (!response.operationResponse?.operations?.length) {
						// Empty sync answered immediately: pace the
						// next sign-on instead of busy-looping RPCs.
						await new Promise((resolve) => setTimeout(resolve, 1000));
						if (this.conns[0] !== _conn) return;
					}
					await this.buildAndSendSignOnRequest(_conn, serviceType, ex_val);
					return;
				} else {
					this.log("unknown:", result);
					return;
				}
			} else {
				throw new Error(
					`[PUSH] receives invalid sign-on-response frame. requestId:${reqId}, service:${serviceType}`,
				);
			}
		} catch (error) {
			this.log(`[PUSH] sign-on response handling failed: ${error}`, { error });
			return false;
		}
	}

	// Fetch square events page by page (continuationToken included),
	// enqueueing in order and advancing the sync cursor per page.
	async #fetchSquarePages(subscriptionId: number, continuationToken?: string): Promise<void> {
		const seen = new Set<string>();
		for (let page = 0; page < 100; page++) {
			const res = await this.client.square.fetchMyEvents({
				subscriptionId,
				syncToken: this.client.poll.sync.square,
				continuationToken,
				limit: 100,
			});
			const { events, syncToken, subscription } = res;
			if (!events || !syncToken) throw new Error("fetchMyEvents response incomplete");
			for (const ev of events) this.sqStream.enqueue(ev);
			this.#updateSync({ square: syncToken });
			if (subscription?.subscriptionId != null) {
				this.subscriptionId = Number(subscription.subscriptionId);
				this.subscriptionIds[this.subscriptionId] = Date.now() / 1000;
			}
			continuationToken = res.continuationToken;
			if (!continuationToken || seen.has(continuationToken)) break;
			seen.add(continuationToken);
		}
	}

	async _OnPushResponse(pushFrame: LegyH2PushFrame) {
		this.log("_OnPushResponse", pushFrame);
		if (pushFrame.serviceType !== 3 || !pushFrame.pushPayload) return;
		const pushPayload = pushFrame.pushPayload;
		// Serialize square fetches: concurrent frames must not fetch
		// with the same syncToken and duplicate events / rewind it.
		const run = this.#squareFetchQueue.then(async () => {
			try {
				this.subscriptionId = Number(
					decodeStruct(pushPayload, undefined, TCompactProtocol).$get(1) ?? 0,
				);
				await this.#fetchSquarePages(this.subscriptionId);
				this.log("SQ_fetchMyEvents", {
					syncToken: this.client.poll.sync.square,
					subscriptionId: this.subscriptionId,
				});
			} catch (error) {
				try {
					this.log("fetchMyEvents failed", { error });
				} catch {}
			}
		});
		this.#squareFetchQueue = run.then(
			() => {},
			() => {},
		);
		await run;
	}

	_OnPingCallback(pingId: number) {
		this.currPingId = pingId;
		const t1 = Date.now() / 1000;
		const refreshIds: number[] = [];
		for (const k of Object.keys(this.subscriptionIds)) {
			const id = Number(k);
			const t2 = this.subscriptionIds[id];
			if (t1 - t2 >= 3000) refreshIds.push(id);
		}
		if (refreshIds.length && !this.#subscriptionRefresh) {
			// Actually refresh; timestamps advance only on success so
			// a failure is retried on a later ping instead of the
			// subscription silently expiring.
			this.#subscriptionRefresh = (async () => {
				try {
					await this.client.square.refreshSubscriptions({
						request: { subscriptions: refreshIds.map((id) => BigInt(id)) },
					});
					for (const id of refreshIds) {
						this.subscriptionIds[id] = Date.now() / 1000;
					}
					this.log(`refreshed square subscriptionId: ${refreshIds}`);
				} catch (error) {
					this.log("square subscription refresh failed", { error });
				} finally {
					this.#subscriptionRefresh = null;
				}
			})();
		}
		if (pingId % 3 === 0) {
			this.client.talk
				.noop()
				.then(() => {
					const oldToken = this.authToken;
					const newToken = this.client.authToken;
					if (oldToken !== newToken && newToken) {
						this.log("renew push conn for new authToken...");
						this.authToken = newToken;
						void this.conns[0]?.close().catch(() => {});
					}
				})
				.catch((error) => {
					// Nothing awaits this promise, so a timed-out noop used to
					// surface as an unhandled rejection and take the host process
					// down. Report it the way the pusher reports its other errors
					// and keep the connection alive.
					try {
						this.log("noop failed", { error });
					} catch {
						// `log` fans out to user-supplied listeners. Letting one
						// throw here would reject this handler and put back the
						// unhandled rejection.
					}
				});
		}
	}

	async InitAndRead(initServices: number[] = [3, 8]): Promise<void> {
		// Single-flight: a second caller joins the running read instead
		// of writing another sign-on sequence / read loop on the conn.
		const argsKey = initServices.join(",");
		if (this.#readPromise) {
			if (this.#readArgs !== argsKey) {
				this.log(`InitAndRead already running with ${this.#readArgs}; ignoring ${argsKey}`);
			}
			return this.#readPromise;
		}
		this.#readArgs = argsKey;
		const read = this.#initAndRead(initServices);
		this.#readPromise = read;
		try {
			await read;
		} finally {
			if (this.#readPromise === read) {
				this.#readPromise = null;
				this.#readArgs = null;
			}
		}
	}

	async #initAndRead(initServices: number[]): Promise<void> {
		if (!this.conns || this.conns.length === 0) {
			throw new Error("No valid connections found.");
		}
		// Sign-on requests carry the sync cursors; make sure persisted
		// cursors are restored before they are read.
		if (typeof this.client.poll.loadSyncData === "function") {
			await this.client.poll.loadSyncData();
		}
		const _conn = this.conns[0];
		try {
			const FLAG = 0;
			const pingInterval =
				Number.isInteger(this._pingInterval) &&
				this._pingInterval >= 0 &&
				this._pingInterval <= 0xff
					? this._pingInterval
					: 30;
			const statusPayload = new Uint8Array([0, FLAG, pingInterval]);
			await _conn.writeRequest(0, statusPayload);
			this.log(`send status frame. flag:${FLAG}, pi:${this._pingInterval}`);

			for (const service of initServices) {
				this.log(`Init service: ${service}`);
				if (service === 3) {
					const subscriptionId = Math.floor(Date.now());
					const syncToken = this.client.poll.sync.square;
					const ex_val: StructInit<StructOf<"SquareService_fetchMyEvents_args">> = {
						request: {
							subscriptionId,
							syncToken,
							limit: 100,
						},
					};
					this.log(`request fetchMyEvent(${subscriptionId}), syncToken:${syncToken}`);
					// clear tracked subscriptions
					this.subscriptionIds = {};
					await this.buildAndSendSignOnRequest(_conn, service, ex_val);
				} else if ([5, 8].includes(service)) {
					const ex_val: StructInit<StructOf<"sync_args">> = {
						request: {
							lastRevision: this.client.poll.sync.talk.revision,
							count: 100,
							lastGlobalRevision: this.client.poll.sync.talk.globalRev,
							lastIndividualRevision: this.client.poll.sync.talk.individualRev,
						},
					};
					this.log("request talk fetcher:", ex_val);
					await this.buildAndSendSignOnRequest(_conn, service, ex_val);
				} else {
					// await this.buildAndSendSignOnRequest(_conn, service, {});
				}
			}

			this.log("CONN start read push.");
			const readResult = await _conn.read();
			this.log(`CONN died on PingId=${this.currPingId}`, readResult);
		} finally {
			const idx = this.conns.indexOf(_conn);
			if (idx >= 0) this.conns.splice(idx, 1);
			// Always terminate the fetch before the reconnect loop may
			// issue the next subscription, even when the read ended via
			// a parse error with the response stream still open.
			await _conn.close?.().catch(() => {});
		}
	}
}
