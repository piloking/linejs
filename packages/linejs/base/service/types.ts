import type { BaseClient } from "../core/mod.ts";
import type { RequestOptions } from "../request/mod.ts";
import type { ProtocolKey } from "../thrift/mod.ts";

/**
 * Per-call request controls accepted by service methods: abort
 * signal, retry policy / idempotency assertion (see RequestOptions),
 * plus a timeout override and extra headers.
 */
export interface ServiceRequestOptions extends RequestOptions {
	timeout?: number;
	headers?: Record<string, string | undefined>;
}

export interface BaseService {
	client: BaseClient;
	protocolType: ProtocolKey;
	requestPath: string;
}
