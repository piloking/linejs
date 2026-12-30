import type { StructOf } from "../thrift/mod.ts";
import { bytesToHex, utf8Encode } from "../core/bytes.ts";
import { InternalError } from "../core/utils/error.ts";
import { rsaPkcs1V15Encrypt } from "../crypto/rsa.ts";

/**
 * Encrypt login credentials with the server-provided RSA public key
 * (RSAES-PKCS1-v1_5).  `nvalue` / `evalue` are hex strings.
 * Previously used `node-bignumber`; WebCrypto cannot do PKCS1-v1_5
 * encryption, so this uses the in-house implementation behind an
 * async interface.
 */
export async function getRSACrypto(message: string, json: StructOf<"RSAKey">) {
	const nvalue = (json as { nvalue?: unknown }).nvalue;
	const evalue = (json as { evalue?: unknown }).evalue;
	if (
		typeof nvalue !== "string" ||
		!/^[0-9a-fA-F]+$/.test(nvalue) ||
		typeof evalue !== "string" ||
		!/^[0-9a-fA-F]+$/.test(evalue)
	) {
		throw new InternalError("LoginError", "Invalid RSA key from server");
	}
	const modulus = BigInt("0x" + nvalue);
	const exponent = BigInt("0x" + evalue);
	if (modulus <= 0n || exponent <= 1n || (exponent & 1n) === 0n) {
		throw new InternalError("LoginError", "Invalid RSA key from server");
	}
	const size = Math.ceil(modulus.toString(16).length / 2);
	const encrypted = await rsaPkcs1V15Encrypt({ modulus, exponent, size }, utf8Encode(message));
	return { credentials: bytesToHex(encrypted) };
}
