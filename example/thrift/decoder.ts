import { readFileSync } from "node:fs";
import { Protocols, Thrift } from "@evex-dev/linejs/thrift";
import { Buffer } from "node:buffer";

const thriftClient = new Thrift();
console.log(thriftClient.readThrift(readFileSync("./http-body.bin"), Protocols[4]));
