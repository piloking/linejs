import { assert, test } from "vite-plus/test";
import { createStruct, decodeStruct, type StructInit, type StructOf } from "../object/mod.ts";
import { type NestedArray, Protocols } from "./declares.ts";
import { encodeStruct } from "../object/mod.ts";

for (const value of [true, false]) {
	test(`PurchaseOrder preserves legacy auto-exchange input (${value}) at fid 12`, () => {
		const input: Pick<StructInit<StructOf<"PurchaseOrder">>, "enableLinePointAutoExchange"> = {
			enableLinePointAutoExchange: value,
		};
		const order = createStruct("PurchaseOrder", input);
		assert.deepEqual(
			order.$toNestedArray().find((field: NestedArray[number]) => field?.[1] === 12),
			[2, 12, value],
		);
		const wire = encodeStruct(order, Protocols[4]);
		const decoded = decodeStruct(wire, "PurchaseOrder", Protocols[4]);
		assert.strictEqual(decoded.$get(12), value);
		assert.strictEqual(decoded.enableLinePointAutoExchange, value);
	});
}
