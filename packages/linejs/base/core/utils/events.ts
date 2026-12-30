import type { StructOf } from "../../thrift/mod.ts";
import type { SyncData } from "../../polling/mod.ts";
import type { LooseType } from "../../types.ts";
// import type { Operation, SquareMessage, TalkMessage } from "../../event/mod.ts";
// oxlint-disable-next-line ban-types
type LogType = "login" | "request" | "response" | (string & {});

export interface Log {
	type: LogType;
	data: LooseType;
}

export type ClientEvents = {
	pincall: (pincode: string) => void;
	qrcall: (loginUrl: string) => void;
	ready: (user: StructOf<"Profile">) => void;
	end: (user: StructOf<"Profile">) => void;
	"update:authtoken": (authToken: string) => void;
	"update:profile": (profile: StructOf<"Profile">) => void;
	"update:cert": (cert: string) => void;
	"update:qrcert": (qrCert: string) => void;
	"update:syncdata": (sync: SyncData) => void;
	log: (data: Log) => void;
};
