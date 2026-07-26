import assert from "node:assert/strict";
import test from "node:test";

import {
	buildNotifierOptions,
	checkDesktopNotificationSupport,
	sendDesktopNotification,
	type NotifierLike,
} from "../src/desktop-notify.ts";

test("desktop notifications support macOS, Windows, and Linux", () => {
	assert.equal(checkDesktopNotificationSupport("darwin"), true);
	assert.equal(checkDesktopNotificationSupport("win32"), true);
	assert.equal(checkDesktopNotificationSupport("linux"), true);
	assert.equal(checkDesktopNotificationSupport("freebsd"), false);
});

test("notifier options use Pi as the app identity and let macOS retain notifications", () => {
	const linux = buildNotifierOptions({ type: "permission", message: "Permission required" }, "linux");
	const windows = buildNotifierOptions({ type: "idle", message: "Task complete" }, "win32");
	const macOS = buildNotifierOptions({ type: "question", message: "Input needed" }, "darwin");

	assert.equal(linux.title, "Pi");
	assert.equal(linux.sound, true);
	assert.equal(linux["app-name"], "Pi");
	assert.equal(linux.urgency, "critical");
	assert.equal(linux.timeout, 0);
	assert.equal(windows.title, "Pi");
	assert.equal(windows.sound, true);
	assert.equal(windows.appID, "Pi");
	assert.equal(windows.timeout, false);
	assert.equal(macOS.title, "Pi");
	assert.equal(macOS.sound, true);
	assert.equal(buildNotifierOptions({ type: "idle", message: "Done", sound: false }, "darwin").sound, false);
	assert.equal(macOS.subtitle, undefined);
	assert.equal(macOS.timeout, false);
});

test("injected notifier receives all four event types", async () => {
	const titles: unknown[] = [];
	const notifier: NotifierLike = {
		notify(options, callback) {
			titles.push(options.title);
			callback?.(null);
		},
	};
	for (const type of ["idle", "permission", "question", "error"] as const) {
		const result = await sendDesktopNotification({ type, message: type }, notifier, "linux");
		assert.equal(result.success, true);
	}
	assert.equal(titles.length, 4);
});

test("notifier failures are returned instead of thrown", async () => {
	const notifier: NotifierLike = { notify() { throw new Error("unavailable"); } };
	const result = await sendDesktopNotification({ type: "error", message: "Error" }, notifier, "linux");
	assert.equal(result.success, false);
	assert.match(result.error ?? "", /unavailable/);
});
