import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { playOttyNotificationSound } from "../src/otty-sound.ts";

test("Otty sound is skipped outside macOS", () => {
	assert.equal(playOttyNotificationSound(() => {}, "linux"), false);
});

test("Otty sound reports asynchronous spawn failures", () => {
	const child = Object.assign(new EventEmitter(), { unref: () => {} });
	const errors: string[] = [];
	const started = playOttyNotificationSound(
		(error) => errors.push(error.message),
		"darwin",
		(() => child) as never,
	);

	assert.equal(started, true);
	child.emit("error", new Error("permission denied"));
	assert.deepEqual(errors, ["permission denied"]);
});

test("Otty sound reports synchronous spawn failures", () => {
	const errors: string[] = [];
	const started = playOttyNotificationSound(
		(error) => errors.push(error.message),
		"darwin",
		(() => { throw new Error("spawn failed"); }) as never,
	);

	assert.equal(started, false);
	assert.deepEqual(errors, ["spawn failed"]);
});
