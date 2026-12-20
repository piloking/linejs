import { assert, test } from "vite-plus/test";
import {
	DEVICE_TOKEN_POLICIES,
	type Device,
	formatUserAgent,
	formatXLineApplication,
	getDeviceDetails,
	getDeviceTokenPolicy,
	isV3Support,
} from "./devices.ts";

test("getDeviceDetails returns current default app profiles", () => {
	assert.deepEqual(getDeviceDetails("DESKTOPWIN"), {
		device: "DESKTOPWIN",
		appVersion: "26.6.0.4004",
		systemName: "WINDOWS",
		systemVersion: "10.0.0-NT-x64",
	});
	assert.deepEqual(getDeviceDetails("DESKTOPMAC"), {
		device: "DESKTOPMAC",
		appVersion: "26.7.0",
		systemName: "MAC",
		systemVersion: "14.0.0",
	});
	assert.deepEqual(getDeviceDetails("ANDROID"), {
		device: "ANDROID",
		appVersion: "26.18.2",
		systemName: "Android OS",
		systemVersion: "16",
	});
	assert.deepEqual(getDeviceDetails("ANDROIDSECONDARY"), {
		device: "ANDROIDSECONDARY",
		appVersion: "26.18.2",
		systemName: "Android OS",
		systemVersion: "16",
	});
	assert.deepEqual(getDeviceDetails("IOS"), {
		device: "IOS",
		appVersion: "26.20.0",
		systemName: "iOS",
		systemVersion: "18.0",
	});
	assert.deepEqual(getDeviceDetails("IOSIPAD"), {
		device: "IOSIPAD",
		appVersion: "26.20.0",
		systemName: "iOS",
		systemVersion: "18.0",
	});
	assert.deepEqual(getDeviceDetails("WATCHOS"), {
		device: "WATCHOS",
		appVersion: "26.20.0",
		systemName: "Watch OS",
		systemVersion: "11.0",
	});
	// WEAROS stays at the last confirmed value; the current Wear OS app
	// version is not confirmed from public listings.
	assert.deepEqual(getDeviceDetails("WEAROS"), {
		device: "WEAROS",
		appVersion: "13.4.1",
		systemName: "Wear OS",
		systemVersion: "3.0",
	});
});

test("getDeviceDetails keeps explicit version overrides", () => {
	assert.deepEqual(getDeviceDetails("IOSIPAD", "15.19.0")?.appVersion, "15.19.0");
	assert.deepEqual(getDeviceDetails("CHROMEOS" as Device), null);
});

test("header values follow the device profile", () => {
	const details = getDeviceDetails("ANDROID")!;
	assert.deepEqual(formatXLineApplication(details), "ANDROID\t26.18.2\tAndroid OS\t16");
	assert.deepEqual(formatUserAgent(details), "Line/26.18.2");
	const overridden = getDeviceDetails("ANDROID", "1.2.3")!;
	assert.deepEqual(formatUserAgent(overridden), "Line/1.2.3");
	assert.include(formatXLineApplication(overridden), "\t1.2.3\t");
});

test("token policies document the V3 defaults without changing them", () => {
	const devices = Object.keys(DEVICE_TOKEN_POLICIES) as Device[];
	assert.deepEqual(devices.sort(), [
		"ANDROID",
		"ANDROIDSECONDARY",
		"DESKTOPMAC",
		"DESKTOPWIN",
		"IOS",
		"IOSIPAD",
		"WATCHOS",
		"WEAROS",
	]);
	for (const device of devices) {
		const policy = getDeviceTokenPolicy(device);
		assert.deepEqual(policy.device, device);
		assert.deepEqual(policy.v3ByDefault, isV3Support(device), device);
		if (!policy.v3ByDefault) {
			assert.deepEqual(policy.v3ServerAcceptance, "unverified", device);
		}
	}
});
