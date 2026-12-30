import type { StructOf } from "../thrift/mod.ts";
import { bytesToHex, utf8Encode } from "../core/bytes.ts";
import { rsaPkcs1V15Encrypt } from "../crypto/rsa.ts";

/**
 * Encrypt login credentials with the server-provided RSA public key
 * (RSAES-PKCS1-v1_5).  `nvalue` / `evalue` are hex strings.
 * Previously used `node-bignumber`; WebCrypto cannot do PKCS1-v1_5
 * encryption, so this uses the in-house implementation behind an
 * async interface.
 */
export async function getRSACrypto(message: string, json: StructOf<"RSAKey">) {
	const modulus = BigInt("0x" + (json.nvalue as string));
	const exponent = BigInt("0x" + (json.evalue as string));
	const size = Math.ceil((json.nvalue as string).length / 2);
	const encrypted = await rsaPkcs1V15Encrypt({ modulus, exponent, size }, utf8Encode(message));
	return { keyname: json.keynm, credentials: bytesToHex(encrypted), message };
}
