/**
 * linejs client.
 * @module
 */

import { BaseClient, type ClientInit } from "../base/mod.ts";
import { type AuthTokenInput, parseAuthTokenInput } from "../base/request/auth_token.ts";
import { Client } from "./client.ts";

/** Base client init options (single source: {@link ClientInit}). */
export type InitOptions = ClientInit;

const createBaseClient = (init: InitOptions) => new BaseClient(init);

export interface WithQROptions {
	onReceiveQRUrl(url: string): Promise<void> | void;
	onPincodeRequest(pin: string): void | Promise<void>;
}
export const loginWithQR = async (opts: WithQROptions, init: InitOptions): Promise<Client> => {
	const base = createBaseClient(init);
	base.on("qrcall", opts.onReceiveQRUrl);
	base.on("pincall", opts.onPincodeRequest);
	try {
		await base.loginProcess.withQrCode({});
		await base.loginProcess.ready();
	} finally {
		base.off("qrcall", opts.onReceiveQRUrl);
		base.off("pincall", opts.onPincodeRequest);
	}
	return new Client(base);
};

export interface WithPasswordOptions {
	email: string;
	password: string;
	/** @default 114514 */
	pincode?: string;

	onPincodeRequest(pin: string): void | Promise<void>;
}
export const loginWithPassword = async (
	opts: WithPasswordOptions,
	init: InitOptions,
): Promise<Client> => {
	const base = createBaseClient(init);
	base.on("pincall", opts.onPincodeRequest);
	try {
		await base.loginProcess.withPassword({
			email: opts.email,
			password: opts.password,
			pincode: opts.pincode,
		});
		await base.loginProcess.ready();
	} finally {
		base.off("pincall", opts.onPincodeRequest);
	}
	return new Client(base);
};

export const loginWithAuthToken = async (
	authToken: AuthTokenInput,
	init: InitOptions,
): Promise<Client> => {
	const base = createBaseClient(init);
	const credential = parseAuthTokenInput(authToken);
	base.authToken = credential.accessToken;
	// ready() may need the refresh token in storage, but a failed
	// login must not leave the new credential behind: restore the
	// previous storage values on failure.
	const previousRefresh = credential.refreshToken
		? await base.storage.get("refreshToken")
		: undefined;
	const previousExpire =
		credential.expire !== undefined ? await base.storage.get("expire") : undefined;
	try {
		if (credential.refreshToken) {
			await base.storage.set("refreshToken", credential.refreshToken);
		}
		if (credential.expire !== undefined) {
			await base.storage.set("expire", credential.expire);
		}
		await base.loginProcess.ready();
	} catch (e) {
		if (credential.refreshToken) {
			if (previousRefresh === undefined) await base.storage.delete("refreshToken");
			else await base.storage.set("refreshToken", previousRefresh);
		}
		if (credential.expire !== undefined) {
			if (previousExpire === undefined) await base.storage.delete("expire");
			else await base.storage.set("expire", previousExpire);
		}
		throw e;
	}
	return new Client(base);
};
