import type * as LINETypes from "@evex-dev/linejs-types";
import type { SyncData } from "../../polling/mod.ts";
import type { LooseType } from "../../types.ts";
// oxlint-disable-next-line ban-types
type LogType =
	| "login"
	| "request"
	| "response"
	| "writeThrift"
	| "readThrift"
	| (string & {});

export interface Log {
	type: LogType;
	data: LooseType;
}

export type ClientEvents = {
	pincall: (pincode: string) => void;
	qrcall: (loginUrl: string) => void;
	ready: (user: LINETypes.Profile) => void;
	end: (user: LINETypes.Profile | undefined) => void;
	"update:authtoken": (authToken: string) => void;
	"update:profile": (profile: LINETypes.Profile) => void;
	"update:cert": (cert: string) => void;
	"update:qrcert": (qrCert: string) => void;
	"update:syncdata": (sync: SyncData) => void;
	log: (data: Log) => void;
};
