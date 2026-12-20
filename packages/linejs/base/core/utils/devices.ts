export type Device =
	| "DESKTOPWIN"
	| "DESKTOPMAC"
	// CHROMEOS is deliberately not supported: LINE for Chrome is a separate
	// client (chrome_gw JSON gateway, Token V3 only) and is not emulated here.
	//| "CHROMEOS"
	| "ANDROID"
	| "ANDROIDSECONDARY"
	| "IOS"
	| "IOSIPAD"
	| "WATCHOS"
	| "WEAROS";

export interface DeviceDetails {
	device: Device;
	appVersion: string;
	systemName: string;
	systemVersion: string;
}

/**
 * Devices whose login defaults to Token V3 (JWT) in linejs.
 *
 * The remaining devices (IOSIPAD / WATCHOS / WEAROS) default to the legacy
 * opaque token. Forcing `v3: true` for them is possible through the login
 * options, but whether the server accepts Token V3 for those device types
 * has not been verified against the real server, so the default is kept.
 * See {@link DEVICE_TOKEN_POLICIES}.
 */
export type V3Device = "DESKTOPWIN" | "DESKTOPMAC" | "IOS" | "ANDROID" | "ANDROIDSECONDARY";

export function isV3Support(device: Device): device is V3Device {
	return ["DESKTOPWIN", "DESKTOPMAC", "IOS", "ANDROID", "ANDROIDSECONDARY"].includes(device);
}

export interface DeviceTokenPolicy {
	device: Device;
	/** Whether login uses Token V3 when the caller does not specify `v3`. */
	v3ByDefault: boolean;
	/**
	 * Whether Token V3 acceptance by the server is established for this
	 * device type. `"unverified"` means linejs can request it, but no real
	 * server login has confirmed that it is accepted.
	 */
	v3ServerAcceptance: "established" | "unverified";
	note: string;
}

/**
 * Token V3 conditions per device, as currently understood.
 *
 * This table only documents the existing defaults; it does not change any
 * login behavior. Devices with `v3ServerAcceptance: "unverified"` keep the
 * legacy opaque token by default until server acceptance is confirmed.
 */
export const DEVICE_TOKEN_POLICIES: Record<Device, DeviceTokenPolicy> = {
	DESKTOPWIN: {
		device: "DESKTOPWIN",
		v3ByDefault: true,
		v3ServerAcceptance: "established",
		note: "Desktop secondary device; Token V3 is the normal path.",
	},
	DESKTOPMAC: {
		device: "DESKTOPMAC",
		v3ByDefault: true,
		v3ServerAcceptance: "established",
		note: "Desktop secondary device; Token V3 is the normal path.",
	},
	ANDROID: {
		device: "ANDROID",
		v3ByDefault: true,
		v3ServerAcceptance: "established",
		note: "Primary device; Token V3 is assumed by the current Android client.",
	},
	ANDROIDSECONDARY: {
		device: "ANDROIDSECONDARY",
		v3ByDefault: true,
		v3ServerAcceptance: "established",
		note: "Android secondary device; Token V3 by default.",
	},
	IOS: {
		device: "IOS",
		v3ByDefault: true,
		v3ServerAcceptance: "established",
		note: "Primary device; Token V3 by default.",
	},
	IOSIPAD: {
		device: "IOSIPAD",
		v3ByDefault: false,
		v3ServerAcceptance: "unverified",
		note: "iPad secondary device; legacy opaque token by default. Forcing v3 is untested against the server.",
	},
	WATCHOS: {
		device: "WATCHOS",
		v3ByDefault: false,
		v3ServerAcceptance: "unverified",
		note: "Watch secondary device; legacy opaque token by default. Forcing v3 is untested against the server.",
	},
	WEAROS: {
		device: "WEAROS",
		v3ByDefault: false,
		v3ServerAcceptance: "unverified",
		note: "Wear OS secondary device; legacy opaque token by default. Forcing v3 is untested against the server.",
	},
};

export function getDeviceTokenPolicy(device: Device): DeviceTokenPolicy {
	return DEVICE_TOKEN_POLICIES[device];
}

/**
 * Default device profiles, checked 2026-12-20.
 *
 * - ANDROID / ANDROIDSECONDARY: LINE Android 26.18.2 (the analyzed APK;
 *   26.19.2 also exists but the profile follows the analyzed build).
 * - IOS / IOSIPAD / WATCHOS: 26.20.0 (App Store, 2026-12-17; the watch app
 *   is bundled with the iOS app and shares its version). systemVersion is
 *   the minimum supported OS (iOS 18.0 / watchOS 11.0).
 * - DESKTOPMAC: 26.7.0 (Mac App Store), requiring macOS 14.0 or later.
 * - DESKTOPWIN: 26.6.0.4004, the latest full build string confirmed
 *   (2026-12-02). 26.7.0 exists, but its build suffix is unconfirmed, so
 *   the confirmed four-part version is kept instead of inventing one.
 * - WEAROS: kept at 13.4.1; the current Wear OS app version could not be
 *   confirmed from public listings (it is versioned separately from the
 *   phone app), so it is not guessed.
 *
 * `version` overrides the app version only; system name/version stay at the
 * profile defaults.
 */
export function getDeviceDetails(device: Device, version?: string): DeviceDetails | null {
	let appVersion;
	let systemName;
	let systemVersion;

	switch (device) {
		case "DESKTOPWIN":
			appVersion = version || "26.6.0.4004";
			systemName = "WINDOWS";
			systemVersion = "10.0.0-NT-x64";
			break;
		case "DESKTOPMAC":
			appVersion = version || "26.7.0";
			systemName = "MAC";
			systemVersion = "14.0.0";
			break;
		case "ANDROID":
			appVersion = version || "26.18.2";
			systemName = "Android OS";
			systemVersion = "16";
			break;
		case "ANDROIDSECONDARY":
			appVersion = version || "26.18.2";
			systemName = "Android OS";
			systemVersion = "16";
			break;
		case "IOS":
			appVersion = version || "26.20.0";
			systemName = "iOS";
			systemVersion = "18.0";
			break;
		case "IOSIPAD":
			appVersion = version || "26.20.0";
			systemName = "iOS";
			systemVersion = "18.0";
			break;
		case "WATCHOS":
			appVersion = version || "26.20.0";
			systemName = "Watch OS";
			systemVersion = "11.0";
			break;
		case "WEAROS":
			appVersion = version || "13.4.1";
			systemName = "Wear OS";
			systemVersion = "3.0";
			break;
		default:
			return null;
	}

	return { device, appVersion, systemName, systemVersion };
}

/** The `x-line-application` header value for a device profile. */
export function formatXLineApplication(details: DeviceDetails): string {
	return `${details.device}\t${details.appVersion}\t${details.systemName}\t${details.systemVersion}`;
}

/** The `user-agent` header value for a device profile. */
export function formatUserAgent(details: DeviceDetails): string {
	return `Line/${details.appVersion}`;
}
