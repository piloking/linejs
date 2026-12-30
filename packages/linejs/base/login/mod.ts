import { getRSACrypto } from "./rsa-verify.ts";
import { EMAIL_REGEX, PASSWORD_REGEX } from "./regex.ts";
import { type Device, isV3Support } from "../core/utils/devices.ts";
import { InternalError } from "../core/mod.ts";
import type * as LINETypes from "@evex-dev/linejs-types/plain";
import { base64ToBytes } from "../core/bytes.ts";
import {
	createStruct,
	type ProtocolKey,
	type StructInit,
	type StructOf,
	ThriftStruct,
	thriftEnumValue,
} from "../thrift/mod.ts";
import type { BaseClient } from "../core/mod.ts";
import type { LooseType } from "../types.ts";
import { type AuthTokenInput, parseAuthTokenInput } from "../request/auth_token.ts";
import { abortReason, isAbortError, throwIfAborted } from "../core/utils/abort.ts";

export type LoginOption =
	| PasswordLoginOption
	| QrCodeLoginOption
	| {
			authToken: AuthTokenInput;
			email?: undefined;
			qr?: undefined;
			v3?: undefined;
			/** Cancellation is only supported on the QR login path. */
			signal?: undefined;
			skipCheck?: boolean;
	  };

/** Options accepted by the individual QR login steps. */
export interface QrCodeLoginRequestOptions {
	/**
	 * Cancels the step. Aborting rejects with the signal's reason
	 * unchanged; the QR flow checks it before every step and before
	 * applying side effects (certificate registration, token
	 * installation), so an aborted login does not install an
	 * auth token.
	 */
	signal?: AbortSignal;
}

export function registrationAuthEndpoint(device: Device): "/api/v3p/rs" | "/api/v4p/rs" {
	return device === "ANDROID" || device === "ANDROIDSECONDARY" ? "/api/v4p/rs" : "/api/v3p/rs";
}

export function registrationAuthProtocol(device: Device): ProtocolKey {
	return registrationAuthEndpoint(device) === "/api/v4p/rs" ? 4 : 3;
}

export interface PasswordLoginOption {
	/**
	 * account e-mail address
	 */
	email: string;
	/**
	 * account password
	 */
	password: string;
	/**
	 * Custom pin-code. It have to be 6-digit.
	 */
	pincode?: string;
	/**
	 * use v3 login or not.
	 */
	v3?: boolean;
	/**
	 * use e2ee login or not.
	 * @default true
	 */
	e2ee?: boolean;
	qr?: undefined;
	/** Skip the getProfile() check after login and keep the current profile. */
	skipCheck?: boolean;
	/** Cancellation is only supported on the QR login path. */
	signal?: undefined;

	authToken?: undefined;
}

export interface QrCodeLoginOption {
	email?: undefined;
	authToken?: undefined;
	qr?: true;
	/**
	 * use v3 login or not.
	 */
	v3?: boolean;
	/** Skip the getProfile() check after login and keep the current profile. */
	skipCheck?: boolean;
	/**
	 * Cancels the QR login. Aborting while waiting for the QR/PIN
	 * scan (or at any other step) rejects with the signal's reason
	 * and leaves `client.authToken` unset.
	 */
	signal?: AbortSignal;
}

function requireString(value: unknown, name: string): string {
	if (typeof value !== "string" || !value) {
		throw new InternalError("LoginError", `Login response missing ${name}`);
	}
	return value;
}
function credentialMessage(sessionKey: string, email: string, password: string): string {
	for (const [name, value] of [
		["sessionKey", sessionKey],
		["email", email],
		["password", password],
	] as const) {
		if (!value || value.length > 255 || !/^[\x00-\x7f]*$/.test(value)) {
			throw new InternalError("LoginError", `Invalid ${name} for RSA credential message`);
		}
	}
	return (
		String.fromCharCode(sessionKey.length) +
		sessionKey +
		String.fromCharCode(email.length) +
		email +
		String.fromCharCode(password.length) +
		password
	);
}
function isCertificateError(error: unknown): boolean {
	const e = error as {
		message?: string;
		data?: { code?: string; status?: number };
		status?: number;
	};
	const text = `${e?.data?.code ?? ""} ${e?.message ?? String(error)}`;
	if (/cert/i.test(text)) return true;
	const status = e?.data?.status ?? e?.status;
	return status === 400 || status === 401 || status === 403 || status === 404;
}
function validPollParams(maxCount: unknown, intervalSec: unknown): [number, number] {
	const count =
		typeof maxCount === "number" && Number.isInteger(maxCount) && maxCount >= 1 && maxCount <= 100
			? maxCount
			: 12;
	const interval =
		typeof intervalSec === "number" &&
		Number.isFinite(intervalSec) &&
		intervalSec >= 1 &&
		intervalSec <= 300
			? intervalSec
			: 30;
	return [count, interval];
}

export class Login {
	readonly client: BaseClient;
	constructor(client: BaseClient) {
		this.client = client;
	}

	/**
	 * @description Registers a certificate to be used for login.
	 *
	 * @param {string | null} cert - The certificate to register. If null, the certificate will be cleared.
	 */
	public async registerCert(cert: string | null, email: string): Promise<void> {
		if (cert === null) await this.client.storage.delete("cert:" + email);
		else await this.client.storage.set("cert:" + email, cert);
	}

	/**
	 * @description Reads the certificate from the registered path, if it exists.
	 *
	 * @return {Promise<string | undefined>} The certificate, or undefined if it does not exist or an error occurred.
	 */
	public async getCert(email: string): Promise<string | undefined> {
		const value = await this.client.storage.get("cert:" + email);
		return typeof value === "string" && value ? value : undefined;
	}

	/**
	 * @description Registers a certificate to be used for login.
	 *
	 * @param {string | null} qrCert - The certificate to register. If null, the certificate will be cleared.
	 */
	public async registerQrCert(qrCert: string | null): Promise<void> {
		if (qrCert === null) await this.client.storage.delete("qrCert");
		else await this.client.storage.set("qrCert", qrCert);
	}

	/**
	 * @description Reads the certificate from the registered path, if it exists.
	 *
	 * @return {Promise<string | undefined>} The certificate, or undefined if it does not exist or an error occurred.
	 */
	public async getQrCert(): Promise<string | undefined> {
		const value = await this.client.storage.get("qrCert");
		return typeof value === "string" && value ? value : undefined;
	}

	/**
	 * Marks the client ready.
	 *
	 * By default this calls `talk.getProfile()` so that `client.profile` is
	 * populated and the token is validated. Pass `{ skipCheck: true }` to reuse
	 * an already populated `client.profile` without an extra network request.
	 * The caller is responsible for setting `client.profile` in that case.
	 */
	async ready(options: { skipCheck?: boolean } = {}): Promise<void> {
		if (!this.client.authToken) {
			throw new InternalError("NotAuthorized", "try login first");
		}
		// A fresh login re-enables a client disabled by logoutZ.
		this.client.disabled = false;
		if (options.skipCheck) {
			if (this.client.profile) this.client.emit("ready", this.client.profile);
			return;
		}
		this.client.profile = await this.client.talk.getProfile();
		this.client.emit("ready", this.client.profile as StructOf<"Profile">);
	}

	/**
	 * Logs in the user using the provided options.
	 *
	 * Depending on the options provided, this method will:
	 * - Use QR code authentication if no options are provided or if `options.qr` is true.
	 * - Use an authentication token if `options.authToken` is provided.
	 * - Use email and password authentication if `options.email` is provided.
	 *
	 * @param {LoginOption} [options] - The login options.
	 * @param {boolean} [options.qr] - Whether to use QR code authentication.
	 * @param {boolean} [options.v3] - Whether to use version 3 of QR code authentication.
	 * @param {string} [options.authToken] - The authentication token.
	 * @param {string} [options.email] - The user's email.
	 * @param {string} [options.password] - The user's password.
	 * @param {boolean} [options.skipCheck] - Skip the getProfile() check after login.
	 *
	 * @example
	 * // Login with QR code
	 * await login();
	 *
	 * @example
	 * // Login with authentication token
	 * await login({ authToken: 'your-auth-token' });
	 *
	 * @example
	 * // Login with email and password
	 * await login({ email: 'user@example.com', password: 'your-password' });
	 */
	#installToken(authToken: string): void {
		this.client.emit("update:authtoken", authToken);
		this.client.authToken = authToken;
		this.client.obs?.clearEncryptedAccessTokens?.();
	}
	async #installAndVerify(authToken: string): Promise<void> {
		const previous = this.client.authToken;
		this.#installToken(authToken);
		try {
			await this.client.e2ee.verifyLoginKey();
		} catch (error) {
			this.client.authToken = previous;
			this.client.obs?.clearEncryptedAccessTokens?.();
			throw error;
		}
	}
	async #storeTokenInfo(tokenInfo: LooseType): Promise<string> {
		const accessToken = requireString(tokenInfo?.accessToken ?? tokenInfo?.[1], "accessToken");
		const refreshToken = tokenInfo?.refreshToken ?? tokenInfo?.[2];
		if (typeof refreshToken === "string" && refreshToken) {
			await this.client.storage.set("refreshToken", refreshToken);
		}
		const duration = Number(tokenInfo?.durationUntilRefreshInSec ?? tokenInfo?.[3] ?? NaN);
		const issued = Number(tokenInfo?.tokenIssueTimeEpochSec ?? tokenInfo?.[6] ?? NaN);
		if (Number.isFinite(duration) && Number.isFinite(issued) && duration > 0 && issued > 0) {
			await this.client.storage.set("expire", duration + issued);
		}
		return accessToken;
	}
	#validateTokenInfo(tokenInfo: LooseType): void {
		if (!tokenInfo || typeof tokenInfo !== "object") {
			throw new InternalError("LoginError", "Login response missing tokenV3IssueResult");
		}
		requireString(tokenInfo.accessToken ?? tokenInfo[1], "accessToken");
	}
	async #fetchLoginJson(url: string, headers: Record<string, string>): Promise<LooseType> {
		const res = await this.client.fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
		if (!res.ok)
			throw new InternalError("LoginError", `Login helper request failed: HTTP ${res.status}`, {
				status: res.status,
			});
		let body: LooseType;
		try {
			body = await res.json();
		} catch {
			throw new InternalError("LoginError", "Login helper response is not JSON");
		}
		if (!body || typeof body !== "object" || body.result === undefined || body.result === null) {
			throw new InternalError("LoginError", "Login helper response missing result");
		}
		if (body.code !== undefined && body.code !== 0 && body.code !== "0") {
			throw new InternalError("LoginError", `Login helper error code ${body.code}`);
		}
		return body.result;
	}
	async #pinFlow(
		sqr: string,
		maxCount: number | undefined,
		intervalSec: number | undefined,
		signal?: AbortSignal,
	): Promise<void> {
		const pinResponse = await this.createPinCode(sqr, { signal });
		const pincode = requireString(
			(pinResponse as LooseType).pinCode ?? (pinResponse as LooseType)[1],
			"pinCode",
		);
		throwIfAborted(signal);
		this.client.emit("pincall", pincode);
		const verified = await this.checkPinCodeVerified(sqr, maxCount, intervalSec, { signal });
		if (!verified) throw new InternalError("TimeoutError", "checkPinCodeVerified timed out");
	}
	async #verifyCertOrPin(
		sqr: string,
		maxCount: number | undefined,
		intervalSec: number | undefined,
		signal?: AbortSignal,
	): Promise<void> {
		const cert = await this.getQrCert();
		if (!cert) {
			await this.#pinFlow(sqr, maxCount, intervalSec, signal);
			return;
		}
		try {
			await this.verifyCertificate(sqr, cert, { signal });
		} catch (error) {
			if (signal?.aborted) throw abortReason(signal);
			if (isAbortError(error)) throw error;
			if (!isCertificateError(error)) throw error;
			await this.#pinFlow(sqr, maxCount, intervalSec, signal);
		}
	}

	async login(options?: LoginOption) {
		const previousToken = this.client.authToken;
		const previousProfile = this.client.profile;
		try {
			if (!options) {
				await this.withQrCode();
			} else if (options.qr) {
				await this.withQrCode({ v3: options.v3, signal: options.signal });
			} else if (options.authToken) {
				const credential = parseAuthTokenInput(options.authToken);
				this.#installToken(credential.accessToken);
				if (credential.refreshToken) {
					await this.client.storage.set("refreshToken", credential.refreshToken);
				}
				if (credential.expire !== undefined) {
					await this.client.storage.set("expire", credential.expire);
				}
			} else if (options.email) {
				await this.withPassword(options);
			} else {
				await this.withQrCode({ v3: options.v3, signal: options.signal });
			}
			await this.ready({ skipCheck: options?.skipCheck });
		} catch (error) {
			this.client.authToken = previousToken;
			this.client.profile = previousProfile;
			this.client.obs?.clearEncryptedAccessTokens?.();
			throw error;
		}
	}
	/**
	 * Login with qrcode.
	 * @param options.v3 use v3 login or not.
	 * @param options.signal cancels the login; see {@link QrCodeLoginOption.signal}.
	 */
	async withQrCode(options?: QrCodeLoginOption): Promise<void> {
		const signal = options?.signal;
		throwIfAborted(signal);
		const v3 = options?.v3 ?? isV3Support(this.client.device);
		const authToken = v3 ? await this.requestSQR2({ signal }) : await this.requestSQR({ signal });
		// Token installation is the commit point: an abort that landed
		// during the flow (e.g. right after the QR scan) must not
		// install the token or emit it.
		throwIfAborted(signal);
		await this.#installAndVerify(authToken);
	}

	public async requestSQR(options: QrCodeLoginRequestOptions = {}): Promise<string> {
		const { signal } = options;
		throwIfAborted(signal);
		const sqr = requireString((await this.createSession({ signal })).sessionId, "sessionId");
		throwIfAborted(signal);
		let url = requireString((await this.createQrCode(sqr, { signal })).$get(1), "callbackUrl");
		throwIfAborted(signal);
		const [secret, secretUrl] = await this.client.e2ee.createSqrSecret();
		url = url + secretUrl;
		throwIfAborted(signal);
		this.client.emit("qrcall", url);
		if (await this.checkQrCodeVerified(sqr, undefined, undefined, { signal })) {
			throwIfAborted(signal);
			await this.#verifyCertOrPin(sqr, undefined, undefined, signal);
			throwIfAborted(signal);
			const response = await this.qrCodeLogin(sqr, true, { signal });
			// qrCodeLogin_result is not in the schema: fid access.
			const pem = response.$get(1) as string | undefined;
			const authToken = requireString(response.$get(2), "authToken");
			const e2eeInfo = response.$get(4) as LooseType;
			throwIfAborted(signal);
			if (pem) {
				this.client.emit("update:qrcert", pem);
				await this.registerQrCert(pem);
			}
			let e2eeKeyResult: LooseType = undefined;
			if (e2eeInfo) {
				throwIfAborted(signal);
				e2eeKeyResult = await this.client.e2ee.decodeE2EEKeyV1(e2eeInfo, secret);
			}
			if (!e2eeKeyResult) {
				throwIfAborted(signal);
				if (!(await this.client.e2ee.registerE2EEKeyPair()))
					throw new InternalError("LoginError", "E2EE key registration failed");
			}
			throwIfAborted(signal);
			return authToken;
		}
		throw new InternalError("TimeoutError", "checkQrCodeVerified timed out");
	}

	public async requestSQR2(options: QrCodeLoginRequestOptions = {}): Promise<string> {
		const { signal } = options;
		throwIfAborted(signal);
		const sqr = requireString((await this.createSession({ signal })).sessionId, "sessionId");
		throwIfAborted(signal);
		const forSecure = await this.createQrCodeForSecure(sqr, { signal });
		throwIfAborted(signal);
		// Response shape per `oc4.i` (CreateQrCodeForSecureResponse):
		//   1: callbackUrl, 2: longPollingMaxCount,
		//   3: longPollingIntervalSec, 4: nonce
		let url: string = requireString(forSecure.callbackUrl, "callbackUrl");
		// Generous fallbacks: if the server omits these (older builds, or
		// future protocol drift), we still get up to 6 minutes of total
		// poll budget instead of immediately giving up.
		const [longPollingMaxCount, longPollingIntervalSec] = validPollParams(
			forSecure.longPollingMaxCount,
			forSecure.longPollingIntervalSec,
		);
		const nonce: string = typeof forSecure.nonce === "string" ? forSecure.nonce : "";
		this.client.log("login", {
			method: "qr_v3",
			longPollingMaxCount,
			longPollingIntervalSec,
			nonceLength: nonce.length,
		});
		const [secret, secretUrl] = await this.client.e2ee.createSqrSecret();
		url = url + secretUrl;
		throwIfAborted(signal);
		this.client.emit("qrcall", url);
		// The ForSecure flow expects us to long-poll: the server holds
		// each `checkQrCodeVerified` request open for `longPollingIntervalSec`
		// and retries up to `longPollingMaxCount` times.  A single
		// non-long-polling call (the legacy behaviour) makes the server
		// expire the session almost immediately.
		if (
			await this.checkQrCodeVerified(sqr, longPollingMaxCount, longPollingIntervalSec, {
				signal,
			})
		) {
			throwIfAborted(signal);
			await this.#verifyCertOrPin(sqr, longPollingMaxCount, longPollingIntervalSec, signal);
			throwIfAborted(signal);
			const response = await this.qrCodeLoginV2ForSecure(
				sqr,
				nonce,
				undefined,
				undefined,
				undefined,
				{ signal },
			);
			// QrCodeLoginV2Response (schema): 1: certificate,
			// 2: accessTokenV2, 3: tokenV3IssueResult, 4: mid,
			// 9: lastBindTimestamp, 10: metaData (map<string,string>)
			const pem = response.certificate;
			const tokenInfo = response.tokenV3IssueResult as StructOf<"TokenV3IssueResult">;
			this.#validateTokenInfo(tokenInfo);
			throwIfAborted(signal);
			if (pem) {
				this.client.emit("update:qrcert", pem);
				await this.registerQrCert(pem);
			}
			// E2EE info arrives as metaData["e2eeInfo"] (fid 10 map).
			const e2eeInfo = response.metaData?.get("e2eeInfo");
			let e2eeKeyResult: LooseType = undefined;
			if (e2eeInfo) {
				throwIfAborted(signal);
				e2eeKeyResult = await this.client.e2ee.decodeE2EEKeyV1(e2eeInfo, secret);
			}
			if (!e2eeKeyResult) {
				throwIfAborted(signal);
				if (!(await this.client.e2ee.registerE2EEKeyPair()))
					throw new InternalError("LoginError", "E2EE key registration failed");
			}
			throwIfAborted(signal);
			const accessToken = await this.#storeTokenInfo(tokenInfo);
			throwIfAborted(signal);
			return accessToken;
		}
		throw new InternalError("TimeoutError", "checkQrCodeVerified timed out");
	}

	/**
	 * Login with email and password.
	 * @param options.email account e-mail address
	 * @param options.password account password
	 * @param options.pincode Custom pin-code. It have to be 6-digit.
	 * @param options.v3 use v3 login or not.
	 * @param options.e2ee use e2ee login or not.
	 */
	async withPassword(options: PasswordLoginOption): Promise<void> {
		let authToken: string;
		if (!EMAIL_REGEX.test(options.email)) {
			throw new InternalError("RegExpUnmatch", "invalid email");
		}
		if (!PASSWORD_REGEX.test(options.password)) {
			throw new InternalError("RegExpUnmatch", "invalid password");
		}

		if (typeof options.v3 === "undefined") {
			if (isV3Support(this.client.device)) {
				authToken = await this.requestEmailLoginV2(
					options.email,
					options.password,
					options.pincode,
				);
			} else {
				authToken = await this.requestEmailLogin(
					options.email,
					options.password,
					options.pincode,
					options.e2ee,
				);
			}
		} else {
			if (options.v3) {
				authToken = await this.requestEmailLoginV2(
					options.email,
					options.password,
					options.pincode,
				);
			} else {
				authToken = await this.requestEmailLogin(
					options.email,
					options.password,
					options.pincode,
					options.e2ee,
				);
			}
		}
		await this.#installAndVerify(authToken);
	}

	/**
	 * @description Login to LINE server with email and password.
	 *
	 * @param {string} [email] The email to login with.
	 * @param {string} [password] The password to login with.
	 * @param {boolean} [enableE2EE=false] Enable E2EE Login or not.
	 * @param {string} [constantPincode="114514"] The constant pincode.
	 * @returns {Promise<string>} The auth token.
	 * @throws {InternalError} If the system is not setup yet.
	 * @throws {InternalError} If the login type is not supported.
	 * @throws {InternalError} If the constant pincode is not valid.
	 * @emits pincall
	 * @emits update:cert
	 */
	public async requestEmailLogin(
		email: string,
		password: string,
		constantPincode: string = "114514",
		enableE2EE: boolean = true,
	): Promise<string> {
		if (!/^\d{6}$/.test(constantPincode)) {
			throw new InternalError(
				"Invalid constant pincode",
				"The constant pincode should be 6 digits",
			);
		}

		this.client.log("login", { method: "email", passwordLength: password.length });

		const rsaKey = await this.getRSAKeyInfo();
		const keynm = requireString(rsaKey.keynm, "keynm");
		const sessionKey = requireString(rsaKey.sessionKey, "sessionKey");
		const message = credentialMessage(sessionKey, email, password);

		let e2eeData: Uint8Array | undefined,
			secret: Uint8Array | undefined,
			secretPK: string | undefined;

		if (enableE2EE) {
			[secret, secretPK] = await this.client.e2ee.createSqrSecret(true);
			e2eeData = await this.client.e2ee.encryptAESECB(
				await this.client.e2ee.getSHA256Sum(constantPincode),
				base64ToBytes(secretPK),
			);
		}

		const encryptedMessage = (await getRSACrypto(message, rsaKey)).credentials;

		const cert = (await this.getCert(email)) || undefined;

		let response = await this.loginV2(
			keynm,
			encryptedMessage,
			this.client.device,
			undefined,
			e2eeData,
			cert,
			"loginZ",
		);

		if (!response.authToken) {
			requireString(response.verifier, "verifier");
			this.client.emit("pincall", response.pinCode || constantPincode);
			if (enableE2EE && secret) {
				const headers = {
					"user-agent": this.client.request.userAgent,
					"x-line-application": this.client.request.systemType,
					"x-line-access": response.verifier as string,
					"x-lal": "ja_JP",
					"x-lpv": "1",
					"x-lhm": "GET",
					"accept-encoding": "gzip",
				};
				const verifier = requireString(response.verifier, "verifier");
				const e2eeInfo = await this.#fetchLoginJson(
					`https://${this.client.request.endpoint}/LF1`,
					headers,
				);
				if (!e2eeInfo?.metadata?.publicKey || !e2eeInfo?.metadata?.encryptedKeyChain) {
					throw new InternalError("LoginError", "E2EE login info missing metadata");
				}
				if (!(await this.client.e2ee.decodeE2EEKeyV1(e2eeInfo.metadata, secret))) {
					throw new InternalError("LoginError", "E2EE keychain could not be decoded");
				}
				const deviceSecret = await this.client.e2ee.encryptDeviceSecret(
					base64ToBytes(e2eeInfo.metadata.publicKey),
					secret,
					base64ToBytes(e2eeInfo.metadata.encryptedKeyChain),
				);
				const e2eeLogin = await this.confirmE2EELogin(response.verifier as string, deviceSecret);
				response = await this.loginV2(
					keynm,
					encryptedMessage,
					this.client.device,
					e2eeLogin,
					e2eeData,
					cert,
					"loginZ",
				);
			} else {
				const headers = {
					accept: "application/x-thrift",
					"user-agent": this.client.request.userAgent,
					"x-line-application": this.client.request.systemType,
					"x-line-access": response.verifier as string,
					"x-lal": "ja_JP",
					"x-lpv": "1",
					"x-lhm": "GET",
					"accept-encoding": "gzip",
				};
				const qResult = await this.#fetchLoginJson(
					`https://${this.client.request.endpoint}/Q`,
					headers,
				);
				response = await this.loginV2(
					keynm,
					encryptedMessage,
					this.client.device,
					requireString(qResult?.verifier, "verifier"),
					e2eeData,
					cert,
					"loginZ",
				);
			}
		}
		const authToken = requireString(response.authToken, "authToken");
		if (response.certificate) {
			this.client.emit("update:cert", response.certificate);
			await this.registerCert(response.certificate, email);
		}
		return authToken;
	}

	public async requestEmailLoginV2(
		email: string,
		password: string,
		constantPincode: string = "114514",
	): Promise<string> {
		if (!/^\d{6}$/.test(constantPincode)) {
			throw new InternalError(
				"Invalid constant pincode",
				"The constant pincode should be 6 digits",
			);
		}

		this.client.log("login", { method: "email", passwordLength: password.length });

		const rsaKey = await this.getRSAKeyInfo();
		const keynm = requireString(rsaKey.keynm, "keynm");
		const sessionKey = requireString(rsaKey.sessionKey, "sessionKey");
		const message = credentialMessage(sessionKey, email, password);

		const [secret, secretPK] = await this.client.e2ee.createSqrSecret(true);
		const e2eeData = await this.client.e2ee.encryptAESECB(
			await this.client.e2ee.getSHA256Sum(constantPincode),
			base64ToBytes(secretPK),
		);

		const encryptedMessage = (await getRSACrypto(message, rsaKey)).credentials;

		const cert = (await this.getCert(email)) || undefined;

		let response = await this.loginV2(
			keynm,
			encryptedMessage,
			this.client.device,
			undefined,
			e2eeData,
			cert,
			"loginV2",
		);

		if (!response.tokenV3IssueResult) {
			requireString(response.verifier, "verifier");
			this.client.emit("pincall", constantPincode);
			const headers = {
				accept: "application/x-thrift",
				"user-agent": this.client.request.userAgent,
				"x-line-application": this.client.request.systemType,
				"x-line-access": response.verifier as string,
				"x-lal": "ja_JP",
				"x-lpv": "1",
				"x-lhm": "GET",
				"accept-encoding": "gzip",
			};
			const verifier = requireString(response.verifier, "verifier");
			const e2eeInfo = await this.#fetchLoginJson(
				`https://${this.client.request.endpoint}/LF1`,
				headers,
			);
			if (!e2eeInfo?.metadata?.publicKey || !e2eeInfo?.metadata?.encryptedKeyChain) {
				throw new InternalError("LoginError", "E2EE login info missing metadata");
			}
			if (!(await this.client.e2ee.decodeE2EEKeyV1(e2eeInfo.metadata, secret))) {
				throw new InternalError("LoginError", "E2EE keychain could not be decoded");
			}
			const deviceSecret = await this.client.e2ee.encryptDeviceSecret(
				base64ToBytes(e2eeInfo.metadata.publicKey),
				secret,
				base64ToBytes(e2eeInfo.metadata.encryptedKeyChain),
			);
			const e2eeLogin = await this.confirmE2EELogin(response.verifier as string, deviceSecret);
			response = await this.loginV2(
				keynm,
				encryptedMessage,
				this.client.device,
				e2eeLogin,
				e2eeData,
				cert,
				"loginV2",
			);
		}
		const tokenInfo = response.tokenV3IssueResult as StructOf<"TokenV3IssueResult">;
		this.#validateTokenInfo(tokenInfo);
		if (response.certificate) {
			this.client.emit("update:cert", response.certificate);
			await this.registerCert(response.certificate, email);
		}
		return await this.#storeTokenInfo(tokenInfo);
	}

	/**
	 * @description Get RSA key info for login.
	 *
	 * @param {number} [provider=0] Provider to get RSA key info from.
	 * @returns {Promise<StructOf<"RSAKey">>} RSA key info.
	 * @throws {FetchError} If failed to fetch RSA key info.
	 */
	public async getRSAKeyInfo(
		provider: LINETypes.IdentityProvider = 0,
	): Promise<StructOf<"RSAKey">> {
		return await this.client.request.request(
			[[12, 1, [[8, 2, thriftEnumValue("IdentityProvider", provider)]]]],
			"getRSAKeyInfo",
			3,
			true,
			"/api/v3/TalkService.do",
		);
	}

	private async loginV2(
		keynm: string,
		encryptedMessage: string,
		deviceName: Device,
		verifier: string | undefined,
		secret: Uint8Array | undefined,
		cert: string | undefined,
		methodName: "loginV2" | "loginZ",
	): Promise<StructOf<"LoginResult">> {
		let loginType = 2;
		if (!secret) loginType = 0;
		if (verifier) {
			loginType = 1;
		}
		return await this.client.request.request(
			[
				[
					12,
					2,
					[
						[8, 1, loginType],
						[8, 2, 1],
						[11, 3, keynm],
						[11, 4, encryptedMessage],
						[2, 5, 0],
						[11, 6, ""],
						[11, 7, deviceName],
						[11, 8, cert],
						[11, 9, verifier],
						[11, 10, secret],
						[8, 11, 1],
						[11, 12, "System Product Name"],
					],
				],
			],
			methodName,
			registrationAuthProtocol(this.client.device),
			// loginZ_result is not in the schema; loginV2_result is.
			methodName === "loginZ" ? "LoginResult" : true,
			registrationAuthEndpoint(this.client.device),
		);
	}

	public async createSession(
		options: QrCodeLoginRequestOptions = {},
	): Promise<StructOf<"CreateSessionResponse">> {
		throwIfAborted(options.signal);
		return await this.client.request.request(
			[],
			"createSession",
			4,
			true,
			"/acct/lgn/sq/v1",
			{},
			undefined,
			{
				signal: options.signal,
			},
		);
	}

	public async createQrCode(
		qrcode: string,
		options: QrCodeLoginRequestOptions = {},
	): Promise<ThriftStruct> {
		// createQrCode_result is not in the schema: the success
		// struct stays unnamed (fid 1 = callback URL).
		throwIfAborted(options.signal);
		return await this.client.request.request(
			[[12, 1, [[11, 1, qrcode]]]],
			"createQrCode",
			4,
			true,
			"/acct/lgn/sq/v1",
			{},
			undefined,
			{ signal: options.signal },
		);
	}

	public async checkQrCodeVerified(
		qrcode: string,
		maxCount: number = 1,
		intervalSec: number = 30,
		options: QrCodeLoginRequestOptions = {},
	): Promise<boolean> {
		const { signal } = options;
		if (
			!Number.isInteger(maxCount) ||
			maxCount < 1 ||
			maxCount > 100 ||
			!Number.isFinite(intervalSec) ||
			intervalSec < 1 ||
			intervalSec > 300
		) {
			throw new InternalError("LoginError", "Invalid long-polling parameters");
		}
		const intervalMs = intervalSec * 1000;
		for (let i = 0; i < maxCount; i++) {
			throwIfAborted(signal);
			try {
				await this.client.request.request(
					[[12, 1, [[11, 1, qrcode]]]],
					"checkQrCodeVerified",
					4,
					true,
					"/acct/lp/lgn/sq/v1",
					{
						"x-lst": intervalMs.toString(),
						"x-line-access": qrcode,
					},
					intervalMs + 5000,
					{ signal },
				);
				throwIfAborted(signal);
				return true;
			} catch (error) {
				// Cancellation exits the long-poll loop immediately; it
				// is not a poll timeout and must not be retried here.
				if (signal?.aborted) throw abortReason(signal);
				if (isAbortError(error)) throw error;
				const msg = error instanceof Error ? error.message : String(error);
				// Long-polling: a timed-out poll just means "no user
				// action yet", keep looping.  Anything else is fatal.
				if (/\bTimeout\b|\btimed out\b|status=(408|410)(?!\d)/i.test(msg) && i < maxCount - 1) {
					continue;
				}
				throw error;
			}
		}
		return false;
	}

	public async verifyCertificate(
		qrcode: string,
		cert?: string | undefined,
		options: QrCodeLoginRequestOptions = {},
	): Promise<StructOf<"VerifyCertificateResponse">> {
		throwIfAborted(options.signal);
		return await this.client.request.request(
			[
				[
					12,
					1,
					[
						[11, 1, qrcode],
						[11, 2, cert],
					],
				],
			],
			"verifyCertificate",
			4,
			true,
			"/acct/lgn/sq/v1",
			{},
			undefined,
			{ signal: options.signal },
		);
	}

	public async createPinCode(
		qrcode: string,
		options: QrCodeLoginRequestOptions = {},
	): Promise<StructOf<"VerifyPinCodeRequest">> {
		throwIfAborted(options.signal);
		return await this.client.request.request(
			[[12, 1, [[11, 1, qrcode]]]],
			"createPinCode",
			4,
			true,
			"/acct/lgn/sq/v1",
			{},
			undefined,
			{ signal: options.signal },
		);
	}

	public async checkPinCodeVerified(
		qrcode: string,
		maxCount: number = 1,
		intervalSec: number = 30,
		options: QrCodeLoginRequestOptions = {},
	): Promise<boolean> {
		const { signal } = options;
		if (
			!Number.isInteger(maxCount) ||
			maxCount < 1 ||
			maxCount > 100 ||
			!Number.isFinite(intervalSec) ||
			intervalSec < 1 ||
			intervalSec > 300
		) {
			throw new InternalError("LoginError", "Invalid long-polling parameters");
		}
		const intervalMs = intervalSec * 1000;
		for (let i = 0; i < maxCount; i++) {
			throwIfAborted(signal);
			try {
				await this.client.request.request(
					[[12, 1, [[11, 1, qrcode]]]],
					"checkPinCodeVerified",
					4,
					true,
					"/acct/lp/lgn/sq/v1",
					{
						"x-lst": intervalMs.toString(),
						"x-line-access": qrcode,
					},
					intervalMs + 5000,
					{ signal },
				);
				throwIfAborted(signal);
				return true;
			} catch (error) {
				// Cancellation exits the long-poll loop immediately; it
				// is not a poll timeout and must not be retried here.
				if (signal?.aborted) throw abortReason(signal);
				if (isAbortError(error)) throw error;
				const msg = error instanceof Error ? error.message : String(error);
				if (/\bTimeout\b|\btimed out\b|status=(408|410)(?!\d)/i.test(msg) && i < maxCount - 1) {
					continue;
				}
				throw error;
			}
		}
		return false;
	}

	public async qrCodeLogin(
		authSessionId: string,
		autoLoginIsRequired: boolean = true,
		options: QrCodeLoginRequestOptions = {},
	): Promise<ThriftStruct> {
		// qrCodeLogin_result is not in the schema: unnamed success.
		throwIfAborted(options.signal);
		return await this.client.request.request(
			[
				[
					12,
					1,
					[
						[11, 1, authSessionId],
						[11, 2, this.client.device],
						[2, 3, autoLoginIsRequired],
					],
				],
			],
			"qrCodeLogin",
			4,
			true,
			"/acct/lgn/sq/v1",
			{},
			undefined,
			{ signal: options.signal },
		);
	}

	public async qrCodeLoginV2(
		authSessionId: string,
		modelName: string = "evex-device",
		systemName: string = "linejs-v2",
		autoLoginIsRequired: boolean = true,
		options: QrCodeLoginRequestOptions = {},
	): Promise<StructOf<"QrCodeLoginV2Response">> {
		throwIfAborted(options.signal);
		return await this.client.request.request(
			[
				[
					12,
					1,
					[
						[11, 1, authSessionId],
						[11, 2, systemName],
						[11, 3, modelName],
						[2, 4, autoLoginIsRequired],
					],
				],
			],
			"qrCodeLoginV2",
			4,
			// qrCodeLoginV2_result is not in the schema.
			"QrCodeLoginV2Response",
			"/acct/lgn/sq/v1",
			{},
			undefined,
			{ signal: options.signal },
		);
	}

	/**
	 * ForSecure variant of {@link createQrCode}.  The newer LINE-Android
	 * login flow (LINE 26+) requires this — the legacy `createQrCode`
	 * RPC still exists but the server marks issued QR sessions
	 * immediately expired, so logins through it fail with `Expired` on
	 * the device side.
	 *
	 * Returns the callback URL, the long-polling parameters
	 * (`longPollingMaxCount`, `longPollingIntervalSec`), and a `nonce`
	 * that {@link qrCodeLoginV2ForSecure} must echo back to complete
	 * the login.
	 *
	 * Schema source: smali `oc4.i.smali` in LINE Android 26.6.2.
	 */
	public async createQrCodeForSecure(
		authSessionId: string,
		options: QrCodeLoginRequestOptions = {},
	): Promise<StructOf<"CreateQrCodeForSecureResponse">> {
		throwIfAborted(options.signal);
		return await this.client.request.request(
			[[12, 1, [[11, 1, authSessionId]]]],
			"createQrCodeForSecure",
			4,
			true,
			"/acct/lgn/sq/v1",
			{},
			undefined,
			{ signal: options.signal },
		);
	}

	/**
	 * ForSecure variant of {@link qrCodeLoginV2}.  Echoes the `nonce`
	 * received from {@link createQrCodeForSecure}.
	 *
	 * Schema source: smali `oc4.p.smali` (QrCodeLoginV2ForSecureRequest)
	 * in LINE Android 26.6.2.  Field map:
	 *   1: authSessionId       (string)
	 *   2: systemName          (string)
	 *   3: modelName           (string)
	 *   4: autoLoginIsRequired (bool)
	 *   5: nonce               (string)
	 */
	public async qrCodeLoginV2ForSecure(
		authSessionId: string,
		nonce: string,
		modelName: string = "evex-device",
		systemName: string = "linejs-v2",
		autoLoginIsRequired: boolean = true,
		options: QrCodeLoginRequestOptions = {},
	): Promise<StructOf<"QrCodeLoginV2Response">> {
		throwIfAborted(options.signal);
		return await this.client.request.request(
			[
				[
					12,
					1,
					[
						[11, 1, authSessionId],
						[11, 2, systemName],
						[11, 3, modelName],
						[2, 4, autoLoginIsRequired],
						[11, 5, nonce],
					],
				],
			],
			"qrCodeLoginV2ForSecure",
			4,
			true,
			"/acct/lgn/sq/v1",
			{},
			undefined,
			{ signal: options.signal },
		);
	}

	public async confirmE2EELogin(verifier: string, deviceSecret: Uint8Array): Promise<string> {
		return await this.client.request.request(
			[
				[11, 1, verifier],
				[11, 2, deviceSecret],
			],
			"confirmE2EELogin",
			registrationAuthProtocol(this.client.device),
			true,
			registrationAuthEndpoint(this.client.device),
		);
	}

	/**
	 * Primary (already-logged-in) device's response to a pending PIN-
	 * authorized login on another device.  The new device sees the PIN,
	 * the user types it here, and this call ships:
	 *   - `verifier`         — the secondary device's auth session id
	 *   - `publicKey`        — secondary device's E2EE public key
	 *   - `encryptedKeyChain`— this device's E2EE keychain, encrypted
	 *                         with the shared secret derived from
	 *                         `publicKey`
	 *   - `hashKeyChain`     — integrity hash over the plaintext chain
	 *   - `errorCode`        — `0` for accept, non-zero rejects
	 *
	 * Schema recovered from LINE Android 26.6.2 smali at
	 * `decompiled/base/smali/smali_classes4/fh8/c1.smali` (the args
	 * struct), filed as evex-dev/linejs#155.
	 *
	 * Companion to {@link confirmE2EELogin}, which the new device
	 * calls after this one approves.
	 */
	public async respondE2EELoginRequest(opts: {
		verifier: string;
		publicKey: StructInit<StructOf<"Pb1_C13097n4">> | StructOf<"Pb1_C13097n4">;
		encryptedKeyChain: Uint8Array;
		hashKeyChain: Uint8Array;
		errorCode?: number;
	}): Promise<void> {
		const { verifier, publicKey, encryptedKeyChain, hashKeyChain } = opts;
		const errorCode = opts.errorCode ?? 0;
		if (
			!verifier ||
			!(encryptedKeyChain instanceof Uint8Array) ||
			!(hashKeyChain instanceof Uint8Array)
		) {
			throw new InternalError("LoginError", "Invalid respondE2EELoginRequest arguments");
		}
		const pk = (
			publicKey instanceof ThriftStruct
				? publicKey
				: createStruct("Pb1_C13097n4", publicKey as never)
		) as StructOf<"Pb1_C13097n4">;
		if (pk.keyData !== undefined && !(pk.keyData instanceof Uint8Array)) {
			throw new InternalError("LoginError", "publicKey.keyData must be binary");
		}
		return await this.client.request.request(
			[
				[11, 1, verifier],
				[12, 2, pk.$toNestedArray() as never],
				[11, 3, encryptedKeyChain],
				[11, 4, hashKeyChain],
				[8, 5, errorCode],
			],
			"respondE2EELoginRequest",
			4,
			true,
			"/S4",
		);
	}
}
