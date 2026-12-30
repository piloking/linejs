import type { LooseType } from "../../types.ts";

export class InternalError extends Error {
	readonly type: string;
	override readonly message: string;
	/**
	 * Error detail. For thrift request failures this is the exception
	 * `ThriftStruct` (fname access, e.g. `error.data.code`), or the
	 * whole `_result` struct when the exception field is not named
	 * `e` (e.g. `error.data.liffException`).
	 */
	readonly data: LooseType;

	constructor(type: string, message: string, data: LooseType = {}) {
		super(message);
		this.name = type;
		this.type = type;
		this.message = message;
		this.data = data;
	}
}
