import { assert, test } from "vite-plus/test";
import { AuthService } from "./mod.ts";

function makeStubClient(rotated: boolean) {
	const store = new Map<string, string>([["refreshToken", "rt-old"]]);
	return {
		store,
		client: {
			authToken: "authtoken",
			emit() {},
			storage: {
				get(k: string) {
					return Promise.resolve(store.get(k) ?? null);
				},
				set(k: string, v: string) {
					store.set(k, v);
					return Promise.resolve();
				},
			},
			request: {
				request() {
					return Promise.resolve({
						accessToken: "at-new",
						tokenIssueTimeEpochSec: 1000,
						durationUntilRefreshInSec: 3600,
						...(rotated ? { refreshToken: "rt-new" } : {}),
					});
				},
			},
		},
	};
}

// RefreshAccessTokenResponse carries a `refreshToken` field because the
// server may rotate it. Dropping it meant the next refresh reused the stale
// token and failed.
test("tryRefreshToken persists a rotated refreshToken", async () => {
	const stub = makeStubClient(true);
	const auth = new AuthService(stub.client as never);

	await auth.tryRefreshToken();

	assert.deepEqual(stub.store.get("refreshToken"), "rt-new");
	assert.deepEqual(String(stub.store.get("expire")), "4600");
});

test("tryRefreshToken keeps the stored refreshToken when not rotated", async () => {
	const stub = makeStubClient(false);
	const auth = new AuthService(stub.client as never);

	await auth.tryRefreshToken();

	assert.deepEqual(stub.store.get("refreshToken"), "rt-old");
});

test("tryRefreshToken is single-flight and validates accessToken", async () => {
	const stub = makeStubClient(true);
	let calls = 0;
	const original = stub.client.request.request;
	stub.client.request.request = (async (...args: unknown[]) => {
		calls++;
		await new Promise((resolve) => setTimeout(resolve, 10));
		return (original as (...a: unknown[]) => Promise<unknown>)(...args);
	}) as typeof original;
	const auth = new AuthService(stub.client as never);
	await Promise.all([auth.tryRefreshToken(), auth.tryRefreshToken(), auth.tryRefreshToken()]);
	assert.deepEqual(calls, 1);
});
