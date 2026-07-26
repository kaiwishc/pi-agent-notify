import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { TerminalFocusTracker } from "../src/terminal-focus.ts";

test("terminal focus tracker enables reports and follows focus sequences", () => {
	const stdin = Object.assign(new EventEmitter(), { isTTY: true }) as NodeJS.ReadStream;
	const writes: string[] = [];
	const stdout = {
		isTTY: true,
		write: (value: string) => { writes.push(value); return true; },
	} as unknown as NodeJS.WriteStream;
	const tracker = new TerminalFocusTracker({ stdin, stdout });

	tracker.start();
	assert.equal(tracker.isFocused(), false);
	stdin.emit("data", "\x1b[I");
	assert.equal(tracker.isFocused(), true);
	stdin.emit("data", "\x1b[O");
	assert.equal(tracker.isFocused(), false);
	tracker.stop();

	assert.deepEqual(writes, ["\x1b[?1004h", "\x1b[?1004l"]);
	assert.equal(stdin.listenerCount("data"), 0);
});

test("terminal focus tracker fails open when focus reporting is unavailable", () => {
	const stdin = Object.assign(new EventEmitter(), { isTTY: false }) as NodeJS.ReadStream;
	const writes: string[] = [];
	const stdout = {
		isTTY: true,
		write: (value: string) => { writes.push(value); return true; },
	} as unknown as NodeJS.WriteStream;
	const tracker = new TerminalFocusTracker({ stdin, stdout });

	tracker.start();
	assert.equal(tracker.isFocused(), false);
	assert.deepEqual(writes, []);
	assert.equal(stdin.listenerCount("data"), 0);
});

test("terminal focus tracker handles reports split across input chunks", () => {
	const stdin = Object.assign(new EventEmitter(), { isTTY: true }) as NodeJS.ReadStream;
	const stdout = { isTTY: true, write: () => true } as unknown as NodeJS.WriteStream;
	const tracker = new TerminalFocusTracker({ stdin, stdout });

	tracker.start();
	stdin.emit("data", "\x1b[");
	stdin.emit("data", "I");
	assert.equal(tracker.isFocused(), true);
	stdin.emit("data", "\x1b");
	stdin.emit("data", "[O");
	assert.equal(tracker.isFocused(), false);
	tracker.stop();
});
