import { assert, test } from "vite-plus/test";
import { Buffer } from "node:buffer";
import { Login, registrationAuthEndpoint, registrationAuthProtocol } from "./mod.ts";
import type { BaseClient } from "../mod.ts";
import type { Device } from "../core/utils/devices.ts";
import { createStruct } from "../thrift/mod.ts";

function makeRegistrationClient(device: Device) {
	const calls: { methodName: string; protocol: number; path: string }[] = [];
	const client = {
		device,
		request: {
			request: (
				_value: unknown,
				methodName: string,
				protocol: number,
				_parse: unknown,
				path: string,
			) => {
				calls.push({ methodName, protocol, path });
				return Promise.resolve({});
			},
		},
	} as unknown as BaseClient;
	return { calls, login: new Login(client) };
}

function callLoginV2(login: Login, device: Device) {
	return (login as unknown as { loginV2: (...args: unknown[]) => Promise<unknown> }).loginV2(
		"keynm",
		"encrypted",
		device,
		undefined,
		undefined,
		undefined,
		"loginV2",
	);
}

test("registration auth protocol is compact on /api/v4p/rs and binary on /api/v3p/rs", () => {
	assert.deepEqual(registrationAuthProtocol("ANDROID"), 4);
	assert.deepEqual(registrationAuthProtocol("ANDROIDSECONDARY"), 4);
	assert.deepEqual(registrationAuthProtocol("DESKTOPWIN"), 3);
	assert.deepEqual(registrationAuthProtocol("DESKTOPMAC"), 3);
	assert.deepEqual(registrationAuthProtocol("IOS"), 3);
	assert.deepEqual(registrationAuthProtocol("IOSIPAD"), 3);
});

for (const [device, path, protocol] of [
	["ANDROID", "/api/v4p/rs", 4],
	["ANDROIDSECONDARY", "/api/v4p/rs", 4],
	["DESKTOPWIN", "/api/v3p/rs", 3],
	["IOS", "/api/v3p/rs", 3],
] as const) {
	test(`registration auth calls on ${device} use ${path} with protocol ${protocol}`, async () => {
		const { calls, login } = makeRegistrationClient(device);
		await callLoginV2(login, device);
		await login.confirmE2EELogin("verifier", Buffer.from("secret"));
		assert.deepEqual(calls, [
			{ methodName: "loginV2", protocol, path },
			{ methodName: "confirmE2EELogin", protocol, path },
		]);
	});
}

test("registration auth endpoint uses v4 for Android devices", () => {
	assert.deepEqual(registrationAuthEndpoint("ANDROID"), "/api/v4p/rs");
	assert.deepEqual(registrationAuthEndpoint("ANDROIDSECONDARY"), "/api/v4p/rs");
});

test("registration auth endpoint keeps v3 for existing desktop and iOS logins", () => {
	assert.deepEqual(registrationAuthEndpoint("DESKTOPWIN"), "/api/v3p/rs");
	assert.deepEqual(registrationAuthEndpoint("DESKTOPMAC"), "/api/v3p/rs");
	assert.deepEqual(registrationAuthEndpoint("IOS"), "/api/v3p/rs");
	assert.deepEqual(registrationAuthEndpoint("IOSIPAD"), "/api/v3p/rs");
});

test("ready({ skipCheck: true }) keeps the cached profile without getProfile", async () => {
	const { Login } = await import("./mod.ts");
	const cached = createStruct("Profile", { mid: "ucached", displayName: "Cached" });
	let fetched = false;
	let emitted: unknown;
	const client = {
		authToken: "token",
		profile: cached,
		talk: {
			getProfile: async () => {
				fetched = true;
				return { mid: "userver" } as never;
			},
		},
		emit: (_event: string, value: unknown) => {
			emitted = value;
		},
	} as unknown as import("../core/mod.ts").BaseClient;
	const login = new Login(client);
	await login.ready({ skipCheck: true });
	assert.equal(fetched, false);
	assert.equal(client.profile, cached);
	assert.equal(emitted, cached);
});

test("ready() checks getProfile by default", async () => {
	const { Login } = await import("./mod.ts");
	let fetched = false;
	const client = {
		authToken: "token",
		talk: {
			getProfile: async () => {
				fetched = true;
				return { mid: "userver" } as never;
			},
		},
		emit: () => {},
	} as unknown as import("../core/mod.ts").BaseClient;
	const login = new Login(client);
	await login.ready();
	assert.equal(fetched, true);
	assert.equal((client.profile as unknown as { mid: string }).mid, "userver");
});

type QrStepHandler = (options: { signal?: AbortSignal }) => Promise<unknown>;

/** Login over a fake client whose QR steps are dispatched by method name. */
function makeQrClient(handlers: Record<string, QrStepHandler>) {
	const calls: { methodName: string; signal?: AbortSignal }[] = [];
	const emitted: [string, unknown][] = [];
	const stored = new Map<string, unknown>();
	const client = {
		device: "DESKTOPWIN",
		authToken: undefined as string | undefined,
		profile: undefined,
		request: {
			request: (
				_value: unknown,
				methodName: string,
				_protocol: number,
				_parse: unknown,
				_path: string,
				_headers: unknown,
				_timeout: unknown,
				options: { signal?: AbortSignal } = {},
			) => {
				calls.push({ methodName, signal: options.signal });
				const handler = handlers[methodName];
				if (!handler) return Promise.reject(new Error(`unexpected ${methodName}`));
				return handler(options);
			},
		},
		e2ee: {
			createSqrSecret: () => Promise.resolve([new Uint8Array([1]), "?secret=x"]),
			decodeE2EEKeyV1: () => Promise.resolve({ keyId: 1 }),
			registerE2EEKeyPair: () => Promise.resolve({ keyId: 1 }),
			verifyLoginKey: () => Promise.resolve(),
		},
		storage: {
			get: (key: string) => Promise.resolve(stored.get(key)),
			delete: (key: string) => {
				stored.delete(key);
				return Promise.resolve();
			},
			set: (key: string, value: unknown) => {
				stored.set(key, value);
				return Promise.resolve();
			},
		},
		emit: (event: string, value: unknown) => {
			emitted.push([event, value]);
		},
		log: () => {},
		obs: { clearEncryptedAccessTokens: () => {} },
	};
	return { calls, emitted, stored, client, login: new Login(client as unknown as BaseClient) };
}

/** A QR step that only settles when its signal aborts. */
function hangUntilAbort(onCall?: () => void): QrStepHandler {
	return ({ signal }) =>
		new Promise((_resolve, reject) => {
			onCall?.();
			if (!signal) return;
			if (signal.aborted) reject(signal.reason);
			else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		});
}

for (const method of ["checkQrCodeVerified", "checkPinCodeVerified"] as const) {
	test(`${method} rejects immediately on abort instead of long-polling`, async () => {
		const controller = new AbortController();
		const reason = new Error("user cancelled QR login");
		const { calls, login } = makeQrClient({
			[method]: hangUntilAbort(() => queueMicrotask(() => controller.abort(reason))),
		});
		const started = Date.now();
		let caught: unknown;
		try {
			await login[method]("sqr", 12, 30, { signal: controller.signal });
		} catch (error) {
			caught = error;
		}
		assert.strictEqual(caught, reason);
		assert.deepEqual(calls.length, 1);
		assert.strictEqual(calls[0].signal, controller.signal);
		assert.isBelow(Date.now() - started, 5_000);
	});
}

test("withQrCode abort while waiting for the scan leaves authToken unset", async () => {
	const controller = new AbortController();
	const reason = new Error("user cancelled QR login");
	const { calls, emitted, client, login } = makeQrClient({
		createSession: () =>
			Promise.resolve(createStruct("CreateSessionResponse", { sessionId: "sqr" })),
		createQrCodeForSecure: () =>
			Promise.resolve(
				createStruct("CreateQrCodeForSecureResponse", {
					callbackUrl: "https://example.invalid/qr",
					longPollingMaxCount: 12,
					longPollingIntervalSec: 30,
					nonce: "nonce",
				}),
			),
		checkQrCodeVerified: hangUntilAbort(() => queueMicrotask(() => controller.abort(reason))),
	});
	let caught: unknown;
	try {
		await login.withQrCode({ signal: controller.signal });
	} catch (error) {
		caught = error;
	}
	assert.strictEqual(caught, reason);
	assert.deepEqual(client.authToken, undefined);
	assert.deepEqual(
		emitted.map(([event]) => event),
		["qrcall"],
	);
	// Every step received the caller's signal.
	assert.deepEqual(
		calls.map((call) => call.methodName),
		["createSession", "createQrCodeForSecure", "checkQrCodeVerified"],
	);
	for (const call of calls) assert.strictEqual(call.signal, controller.signal);
});

test("withQrCode abort after the scan does not fall through to PIN or install a token", async () => {
	const controller = new AbortController();
	const reason = new Error("cancelled after scan");
	const { calls, emitted, stored, client, login } = makeQrClient({
		createSession: () =>
			Promise.resolve(createStruct("CreateSessionResponse", { sessionId: "sqr" })),
		createQrCodeForSecure: () =>
			Promise.resolve(
				createStruct("CreateQrCodeForSecureResponse", {
					callbackUrl: "https://example.invalid/qr",
					longPollingMaxCount: 12,
					longPollingIntervalSec: 30,
					nonce: "nonce",
				}),
			),
		checkQrCodeVerified: () => Promise.resolve({}),
		// The abort lands during verifyCertificate; its rejection must
		// not be mistaken for a certificate failure (PIN fallback).
		verifyCertificate: hangUntilAbort(() => queueMicrotask(() => controller.abort(reason))),
		createPinCode: () =>
			Promise.resolve(createStruct("VerifyPinCodeRequest", { pinCode: "123456" })),
		qrCodeLoginV2ForSecure: () =>
			Promise.resolve(
				createStruct("QrCodeLoginV2Response", {
					certificate: "pem",
					tokenV3IssueResult: { accessToken: "token", refreshToken: "refresh" },
				}),
			),
	});
	stored.set("qrCert", "existing-cert");
	let caught: unknown;
	try {
		await login.withQrCode({ signal: controller.signal });
	} catch (error) {
		caught = error;
	}
	assert.strictEqual(caught, reason);
	assert.deepEqual(client.authToken, undefined);
	assert.deepEqual(
		calls.map((call) => call.methodName),
		["createSession", "createQrCodeForSecure", "checkQrCodeVerified", "verifyCertificate"],
	);
	assert.isOk(String(emitted[0][1]).startsWith("https://example.invalid/qr?secret="));
	assert.deepEqual(
		emitted.map(([event]) => event),
		["qrcall"],
	);
	assert.equal(stored.get("qrCert"), "existing-cert");
	assert.equal(stored.has("refreshToken"), false);
});

test("login({ signal }) without qr still forwards the signal to the QR flow", async () => {
	const controller = new AbortController();
	const reason = new Error("cancelled");
	const { client, login } = makeQrClient({
		createSession: hangUntilAbort(() => queueMicrotask(() => controller.abort(reason))),
	});
	let caught: unknown;
	try {
		await login.login({ signal: controller.signal });
	} catch (error) {
		caught = error;
	}
	assert.strictEqual(caught, reason);
	assert.deepEqual(client.authToken, undefined);
});
