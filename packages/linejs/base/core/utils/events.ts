import type { StructOf } from "../../thrift/mod.ts";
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
	ready: (user: StructOf<"Profile">) => void;
	end: (user: StructOf<"Profile"> | undefined) => void;
	"update:authtoken": (authToken: string) => void;
	"update:profile": (profile: StructOf<"Profile">) => void;
	"update:cert": (cert: string) => void;
	"update:qrcert": (qrCert: string) => void;
	"update:syncdata": (sync: SyncData) => void;
	log: (data: Log) => void;
};
