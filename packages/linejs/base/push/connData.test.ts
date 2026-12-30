import { assert, test } from "vite-plus/test";
import { LegyH2Frame, LegyH2PingFrame, LegyH2PushFrame } from "./connData.ts";

// Audit #28: length header truncation and unchecked ack fields.
test("connData requestPacket rejects payloads over the uint16 length", () => {
	const frame = new LegyH2Frame(1);
	assert.throws(() => frame.requestPacket(new Uint8Array(65536)));
	assert.equal(frame.requestPacket(new Uint8Array(65535)).length, 65538);
	assert.throws(() => new LegyH2Frame(256));
});

test("connData ackPacket validates ids", () => {
	assert.throws(() => new LegyH2PingFrame(2).ackPacket());
	assert.throws(() => new LegyH2PingFrame(2, 70000).ackPacket());
	assert.deepEqual([...new LegyH2PingFrame(2, 0x1234).ackPacket()], [0, 3, 1, 1, 0x12, 0x34]);
	assert.throws(() => new LegyH2PushFrame(2, 300, 1).ackPacket());
	assert.throws(() => new LegyH2PushFrame(2, 1, 2 ** 31).ackPacket());
});
