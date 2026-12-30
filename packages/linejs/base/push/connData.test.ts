import { assert, test } from "vite-plus/test";
import { LegyH2Frame, LegyH2PingFrame, LegyH2PushFrame } from "./connData.ts";

test("connData validates ranges instead of truncating", () => {
	assert.throws(() => new LegyH2Frame(256), RangeError);
	assert.throws(() => new LegyH2Frame(1).requestPacket(new Uint8Array(0x10000)), RangeError);
	assert.throws(() => new LegyH2PingFrame(2).ackPacket(), /Missing pingId/);
	assert.throws(() => new LegyH2PingFrame(2, 0x10000).ackPacket(), RangeError);
	assert.throws(() => new LegyH2PushFrame(2, 3, -1).ackPacket(), RangeError);
	const ack = new LegyH2PingFrame(2, 0x1234).ackPacket();
	assert.deepEqual([...ack], [0, 3, 1, 1, 0x12, 0x34]);
});
