import { type Device, type DeviceDetails, getDeviceDetails } from "./utils/devices.ts";

import { type BaseStorage, MemoryStorage } from "../storage/mod.ts";

import { TypedEventEmitter } from "./typed-event-emitter/index.ts";

import type { ClientEvents, Log } from "./utils/events.ts";
import { InternalError } from "./utils/error.ts";
import { type Continuable, continueRequest } from "./utils/continue.ts";

export type { Continuable, Device, DeviceDetails, Log };
export { continueRequest, InternalError };
export {
	DEVICE_TOKEN_POLICIES,
	type DeviceTokenPolicy,
	formatUserAgent,
	formatXLineApplication,
	getDeviceDetails,
	getDeviceTokenPolicy,
	isV3Support,
	type V3Device,
} from "./utils/devices.ts";
export {
	type ClassifiedError,
	classifyError,
	classifyHttpStatus,
	classifyServerErrorCode,
	type ServerErrorCategory,
} from "./utils/errors.ts";
export {
	DEFAULT_MALFORMED_CHAR_THRESHOLD,
	isMalformedCharCodeUnit,
	SANITIZER_REPLACEMENT,
	type SanitizeOptions,
	sanitizeDisplayText,
	WHITESPACE_RUN_THRESHOLD,
} from "./utils/sanitizer.ts";

import {
	AuthService,
	CallService,
	ChannelService,
	ChatAppService,
	LiffService,
	MoaService,
	RelationService,
	SquareBotService,
	SquareLiveTalkService,
	SquareService,
	TalkService,
} from "../service/mod.ts";

import { Login } from "../login/mod.ts";
import { Thrift } from "../thrift/mod.ts";
import { RequestClient } from "../request/mod.ts";
import type { AuthTokenInput } from "../request/auth_token.ts";
import { E2EE } from "../e2ee/mod.ts";
import { createNodeFetch } from "./node_fetch.ts";
import { LineObs } from "../obs/mod.ts";
import { Timeline } from "../timeline/mod.ts";
export {
	MOA_CHANNEL_ID,
	type Album,
	type AlbumCreateResult,
	type AlbumMedia,
	type AlbumObsResourceId,
	type AlbumPhoto,
	type AlbumPhotoCreateInput,
	type AlbumPhotosResponse,
	type AlbumPhotosResult,
	type AlbumPreviewResult,
	type AlbumUploadResult,
	type MoaAlbum,
	type MoaAlbumsResponse,
	type MoaAlbumsResult,
	type MoaResponse,
} from "../service/moa/mod.ts";
export type { GetSquareBotResponse, SquareBot } from "../service/squarebot/mod.ts";
export { Timeline } from "../timeline/mod.ts";
export {
	HOME_CHANNEL_ID,
	parseHomeCover,
	parseNoteComment,
	parseNotePost,
	SQUARE_NOTE_CHANNEL_ID,
	TIMELINE_CHANNEL_ID,
	type HomeCover,
	type NoteComment,
	type NoteLikeType,
	type NotePost,
	type TimelineResponse,
} from "../timeline/mod.ts";
export {
	EncryptedAccessTokenManager,
	encryptedTokenMarginSeconds,
	LineObs,
	OBS_GENERAL,
	OBS_RINGBACK_TONE,
	OBS_VIDEO,
	parseEncryptedAccessToken,
	type EncryptedAccessTokenManagerOptions,
	type ObsFeatureType,
	type ObsMetadata,
	type ObjType,
	type ParsedEncryptedAccessToken,
} from "../obs/mod.ts";
import { Polling } from "../polling/mod.ts";
import { ConnManager } from "../push/mod.ts";

import { Thrift as def } from "@evex-dev/linejs-types/thrift";

import type * as LINETypes from "@evex-dev/linejs-types";
import type { Fetch, FetchLike } from "../types.ts";
import type { LooseType } from "../types.ts";

export interface LoginOption {
	email?: string;
	password?: string;
	pincode?: string;
	authToken?: AuthTokenInput;
	qr?: boolean;
	e2ee?: boolean;
	v3?: boolean;
}

export interface ClientInit {
	/**
	 * version which LINE App to emulating
	 */
	version?: string;

	/**
	 * API Endpoint
	 * @default "legy.line-apps.com"
	 */
	endpoint?: string;

	/**
	 * Device
	 */
	device: Device;

	/**
	 * Storage
	 * @default MemoryStorage
	 */
	storage?: BaseStorage;

	/**
	 * Custom function to connect network.
	 * @default `globalThis.fetch`
	 */
	fetch?: FetchLike;

	/**
	 * LEGY encrypted gateway options.
	 *
	 * `auto` encrypts requests for modern JWT/primary/auth-key tokens while
	 * keeping legacy opaque auth tokens on the normal endpoint.
	 *
	 * @default { encrypted: "auto" }
	 */
	legy?: {
		encrypted?: boolean | "auto";
		endpoint?: string;
	};
}

export interface Config {
	/**
	 * Request timeout, also used for Node TCP/TLS connection establishment.
	 * @default 30_000
	 */
	timeout: number;

	/**
	 * Long timeout
	 * @default 180_000
	 */
	longTimeout: number;
}

/**
 * LINE.js client, which is entry point.
 */
export class BaseClient extends TypedEventEmitter<ClientEvents> {
	authToken?: string;
	readonly device: Device;
	readonly loginProcess: Login;
	readonly thrift: Thrift;
	readonly request: RequestClient;
	readonly storage: BaseStorage;
	readonly e2ee: E2EE;
	readonly obs: LineObs;
	readonly timeline: Timeline;
	readonly poll: Polling;
	readonly push: ConnManager;

	readonly auth: AuthService;
	readonly call: CallService;
	readonly channel: ChannelService;
	readonly chatApp: ChatAppService;
	readonly liff: LiffService;
	readonly moa: MoaService;
	readonly relation: RelationService;
	readonly livetalk: SquareLiveTalkService;
	readonly square: SquareService;
	readonly squareBot: SquareBotService;
	readonly talk: TalkService;
	#customFetch?: FetchLike;
	#nodeFetch = createNodeFetch(false);
	#nodePushFetch = createNodeFetch(true);
	disabled?: boolean;
	profile?: LINETypes.Profile;
	config: Config;
	readonly deviceDetails: DeviceDetails;
	readonly endpoint: string;
	readonly legy: {
		encrypted: boolean | "auto";
		endpoint?: string;
	};
	/**
	 * Initializes a new instance of the class.
	 *
	 * @param init - The initialization parameters.
	 * @param init.device - The device type.
	 * @param init.version - The version of the device.
	 * @param init.fetch - Optional custom fetch function.
	 * @param init.endpoint - Optional endpoint URL.
	 * @param init.storage - Optional storage mechanism.
	 *
	 * @throws {Error} If the device is unsupported.
	 *
	 * @example
	 * ```typescript
	 * const client = new Client({
	 *   device: 'iOS',
	 *   version: '10.0',
	 *   fetch: customFetchFunction,
	 *   endpoint: 'custom-endpoint.com',
	 *   storage: new FileStorage("./storage.json"),
	 * });
	 * ```
	 */
	constructor(init: ClientInit) {
		super();
		const deviceDetails = getDeviceDetails(init.device, init.version);
		if (!deviceDetails) {
			throw new Error(`Unsupported device: ${init.device}.`);
		}
		if (init.fetch) {
			this.#customFetch = init.fetch;
		}
		this.deviceDetails = deviceDetails;
		this.endpoint = init.endpoint ?? "legy.line-apps.com";
		this.config = {
			timeout: 30_000,
			longTimeout: 180_000,
		};
		this.device = init.device;
		this.legy = {
			encrypted: init.legy?.encrypted ?? "auto",
			endpoint: init.legy?.endpoint,
		};

		this.storage = init.storage ?? new MemoryStorage();
		this.request = new RequestClient(this);
		this.loginProcess = new Login(this);
		this.thrift = new Thrift();
		this.thrift.def = def;
		this.e2ee = new E2EE(this);
		this.obs = new LineObs(this);
		this.timeline = new Timeline(this);
		this.poll = new Polling(this);
		this.push = new ConnManager(this);

		this.auth = new AuthService(this);
		this.call = new CallService(this);
		this.channel = new ChannelService(this);
		this.chatApp = new ChatAppService(this);
		this.liff = new LiffService(this);
		this.livetalk = new SquareLiveTalkService(this);
		this.moa = new MoaService(this);
		this.relation = new RelationService(this);
		this.square = new SquareService(this);
		this.squareBot = new SquareBotService(this);
		this.talk = new TalkService(this);
	}

	log(type: string, data: Record<string, LooseType>) {
		// A throwing log listener must never break the operation
		// being logged (request/push/polling all rely on this).
		try {
			this.emit("log", { type, data });
		} catch {
			// Logging is best-effort.
		}
	}
	getToType(mid: string): number | null {
		const typeMapping: { [key: string]: number } = {
			u: 0,
			r: 1,
			c: 2,
			s: 3,
			m: 4,
			p: 5,
			v: 6,
			t: 7,
		};
		return mid ? (typeMapping[mid[0]] ?? null) : null;
	}
	reqseqs?: Record<string, number>;
	#reqseqQueue: Promise<void> = Promise.resolve();
	async getReqseq(name: string = "talk"): Promise<number> {
		// Serialize initialization and persistence, including the first parallel
		// requests. Otherwise each storage read can reset the counter to zero.
		const next = this.#reqseqQueue.then(async () => {
			if (!this.reqseqs) {
				const stored = await this.storage.get("reqseq");
				this.reqseqs =
					typeof stored === "object" && stored !== null && !Array.isArray(stored)
						? (stored as Record<string, number>)
						: {};
			}
			const storedSeq = this.reqseqs[name];
			if (
				typeof storedSeq !== "number" ||
				!Number.isSafeInteger(storedSeq) ||
				storedSeq < 0
			) {
				this.reqseqs[name] = 0;
			}
			const seq = this.reqseqs[name];
			this.reqseqs[name]++;
			await this.storage.set("reqseq", { ...this.reqseqs });
			return seq;
		});
		// A failed storage operation must not poison subsequent allocations.
		this.#reqseqQueue = next.then(
			() => {},
			() => {},
		);
		return await next;
	}

	// NOTE: use allow function.
	// `const { fetch } = base` is not working if you change to function decorations.
	readonly fetch: Fetch = async (
		info: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> => {
		const req = new Request(info, init);
		const fetchFn =
			this.#customFetch ?? (await this.#nodeFetch(this.config.timeout)) ?? globalThis.fetch;
		const res = await fetchFn(req);
		return res;
	};

	/** Node PUSH requires HTTP/2. Explicit custom transports retain control. */
	readonly fetchPush: Fetch = async (info, init) => {
		if (this.#customFetch) return this.fetch(info, init);
		const fetchFn = (await this.#nodePushFetch(this.config.timeout)) ?? this.fetch;
		return fetchFn(info, init);
	};

	/**
	 * Returns the shared polling client (the same instance as
	 * `this.poll`; despite the name nothing new is created).
	 * @deprecated Use `client.poll` directly.
	 */
	createPolling(): Polling {
		return this.poll;
	}

	/**
	 * JSON replacer to remove mid and authToken, parse bigint to number
	 *
	 * ```
	 * JSON.stringify(data, BaseClient.jsonReplacer);
	 * ```
	 */
	static jsonReplacer(k: LooseType, v: LooseType): LooseType {
		const SECRET_KEYS = new Set([
			"x-line-access",
			"x-lt",
			"x-lcs",
			"x-line-next-access",
			"authtoken",
			"accesstoken",
			"refreshtoken",
			"channelaccesstoken",
			"authorization",
		]);
		if (typeof k === "string" && SECRET_KEYS.has(k.toLowerCase()) && v != null) {
			return "[AuthToken]";
		}
		if (v === null || v === undefined) return v;
		if (typeof v === "bigint") {
			//@ts-expect-error https://developer.mozilla.org/ja/docs/Web/JavaScript/Reference/Global_Objects/JSON/rawJSON
			return JSON.rawJSON(v.toString());
		}
		if (typeof v === "string") {
			const midType = v.match(/^([ucrpmstv])[0123456789abcdef]{32}$/);
			if (midType) return `[${midType[1].toUpperCase()} mid]`;
			return v;
		}
		if (typeof v === "object") {
			if (Array.isArray(v)) {
				return v.map((item) => BaseClient.jsonReplacer("", item));
			}
			if (v instanceof Uint8Array) {
				return `Uint8Array[${v.length}]<${Array.from(v)
					.map((e) => e.toString(16).padStart(2, "0"))
					.join(" ")}>`;
			}
			if (v.type === "Buffer" && Array.isArray(v.data)) {
				return `Buffer[${v.data.length}]<${Array.from(v.data)
					.map((e) => Number(e).toString(16).padStart(2, "0"))
					.join(" ")}>`;
			}
			if (typeof Blob !== "undefined" && v instanceof Blob) {
				return `Blob[${v.size}]@${v.type}`;
			}
			if (v instanceof Map) {
				const out: LooseType = {};
				for (const [key, value] of v) {
					const keyText = String(BaseClient.jsonReplacer("", String(key)));
					out[keyText] = BaseClient.jsonReplacer(keyText, value);
				}
				return out;
			}
			if (v instanceof Set) {
				return [...v].map((item) => BaseClient.jsonReplacer("", item));
			}
			// ThriftStruct (v4): log its plain view instead of {}.
			if (typeof v.$toPlain === "function") {
				return BaseClient.jsonReplacer("", v.$toPlain());
			}
			const newObj: LooseType = {};
			let midCount = 0;
			for (const key of Object.keys(v)) {
				const value = v[key];
				const midType = key.match(/^([ucrpmstv])[0123456789abcdef]{32}$/);
				if (midType) {
					midCount++;
					newObj[`[${midType[1].toUpperCase()} mid ${midCount}]`] = value;
				} else {
					newObj[key] = value;
				}
			}
			return newObj;
		}
		return v;
	}

}
