import type { LegyH2PushFrame } from "./connData.ts";
import { Conn } from "./conn.ts";
import type { BaseClient } from "../mod.ts";
import { TCompactProtocol } from "../thrift/readwrite/protocol.ts";

import { TMoreCompactProtocol } from "../thrift/readwrite/tmc.ts";

import {
	createStruct,
	decodeMessage,
	decodeStruct,
	type StructInit,
	type StructOf,
	structFromFidObject,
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
	onSignReqResp: Record<number, LooseType> = {};
	onSignOnResponse: (reqId: number, isFin: boolean, data: Uint8Array) => void;
	onPushResponse: (frame: LegyH2PushFrame) => void;
	_eventSynced = false;
	_pingInterval = 30;
	authToken: string | null = null;
	subscriptionId: number = 0;

	opStream: ReadableStreamWriter<Operation>;
	sqStream: ReadableStreamWriter<SquareEvent>;
	#initializePromise: Promise<Conn> | null = null;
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
		let controller: ReadableStreamDefaultController<T> | null = null;

		const chunks: T[] = [];
		const stream = new ReadableStream<T>(
			{
				start(c) {
					controller = c;
				},
				pull(c) {
					if (chunks.length) {
						c.enqueue(chunks.shift()!);
					}
				},
				cancel() {
					controller = null;
					writer.renew();
				},
			},
			{
				highWaterMark: 200,
				size() {
					return 1;
				},
			},
		);

		const writer = {
			stream,
			enqueue(chunk: T) {
				const data = chunk;
				if (controller && (controller.desiredSize ?? 0) > 0) {
					controller.enqueue(data);
				} else {
					chunks.push(data);
				}
			},
			close() {
				controller?.close();
				controller = null;
				this.renew();
			},
			error(err: LooseType) {
				controller?.error(err);
				controller = null;
				this.renew();
			},
			renew() {
				this.stream = new ReadableStream<T>(
					{
						start(c) {
							controller = c;
						},
						pull(c) {
							if (chunks.length) {
								c.enqueue(chunks.shift()!);
							}
						},
						cancel() {
							controller = null;
						},
					},
					{
						highWaterMark: 200,
						size() {
							return 1;
						},
					},
				);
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
		if (this.#initializePromise) return this.#initializePromise;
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
			if (state === 1) {
				this.conns[0] = _conn;
				this.authToken = this.client.authToken!;
			}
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
			}
		}
	}

	buildRequest(service: number, data: Uint8Array): Uint8Array {
		const len = data.length;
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
		const id = Object.keys(this.signOnRequests).length + 1;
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
		const header = new Uint8Array(2 + 1 + 1 + 2 + req.length);
		header.set(idBuf, 0);
		header[2] = serviceType & 0xff;
		header[3] = 0;
		header[4] = (req.length >> 8) & 0xff;
		header[5] = req.length & 0xff;
		header.set(req, 6);
		this.signOnRequests[id] = [serviceType, methodName, null];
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

				if (!this._eventSynced) {
					this.log(`myEvents start(${subscriptionIdNumber}) : syncToken:${syncToken}`);
					this._eventSynced = true;
				}
				return;
			} else if ([5, 8].includes(serviceType)) {
				// Talk sync sign-on response. The payload is
				// TMoreCompact-encoded; its decoder yields a fid-keyed
				// plain object, converted to a ThriftStruct through
				// the schema (structFromFidObject). Plain compact
				// thrift is the fallback.
				const _conn = this.conns[0];
				let result: StructOf<"sync_result"> | null = null;
				let detectedMethod = methodName;
				try {
					const proto = new TMoreCompactProtocol(data);
					result = structFromFidObject(
						"sync_result",
						proto.res as Record<string, unknown>,
					) as StructOf<"sync_result">;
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
							talk.revision = event.revision;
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
		} catch (_e) {
			return;
		}
	}

	async _OnPushResponse(pushFrame: LegyH2PushFrame) {
		this.log("_OnPushResponse", pushFrame);
		if (pushFrame.serviceType === 3 && pushFrame.pushPayload) {
			try {
				this.subscriptionId = Number(
					decodeStruct(pushFrame.pushPayload, undefined, TCompactProtocol).$get(1) ?? 0,
				);
				const res = await this.client.square.fetchMyEvents({
					subscriptionId: this.subscriptionId,
					syncToken: this.client.poll.sync.square,
					limit: 100,
				});
				const { events, syncToken, subscription } = res;
				if (!events || !syncToken) throw new Error("fetchMyEvents response incomplete");

				for (const ev of events) {
					this.sqStream.enqueue(ev);
				}
				this.#updateSync({ square: syncToken });

				this.subscriptionId = Number(subscription?.subscriptionId ?? 0);

				this.log("SQ_fetchMyEvents", {
					syncToken,
					subscriptionId: this.subscriptionId,
				});
			} catch (error) {
				// Conn calls this handler without awaiting it, so a failed
				// fetchMyEvents (e.g. a request timeout) used to surface as an
				// unhandled rejection and take the host process down. Report it
				// the way the pusher reports its other errors; the next push
				// frame for service 3 retries the fetch.
				try {
					this.log("fetchMyEvents failed", { error });
				} catch {
					// `log` fans out to user-supplied listeners. Letting one
					// throw here would reject this handler and put back the
					// unhandled rejection.
				}
			}
		}
	}

	_OnPingCallback(pingId: number) {
		this.currPingId = pingId;
		const t1 = Date.now() / 1000;
		const refreshIds: number[] = [];
		for (const k of Object.keys(this.subscriptionIds)) {
			const id = Number(k);
			const t2 = this.subscriptionIds[id];
			if (t1 - t2 >= 3000) {
				this.subscriptionIds[id] = Date.now() / 1000;
				refreshIds.push(id);
			}
		}
		if (refreshIds.length) {
			this.log(`?refresh square subscriptionId: ${refreshIds}`);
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

	async InitAndRead(initServices: number[] = [3, 5]): Promise<void> {
		// Single-flight: a second caller joins the running read instead
		// of writing another sign-on sequence / read loop on the conn.
		if (this.#readPromise) return this.#readPromise;
		const read = this.#initAndRead(initServices);
		this.#readPromise = read;
		try {
			await read;
		} finally {
			if (this.#readPromise === read) {
				this.#readPromise = null;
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
			const statusPayload = new Uint8Array([0, FLAG, this._pingInterval]);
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
