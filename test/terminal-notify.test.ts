import assert from "node:assert/strict";
import test from "node:test";

import { createTerminalNotificationSequence, wrapForTmux } from "../src/terminal-notify.ts";

const request = { title: "Task complete", message: "Waiting for input" };

test("uses OSC 9 for iTerm2 without a second BEL notification", () => {
	assert.equal(
		createTerminalNotificationSequence(request, { TERM_PROGRAM: "iTerm.app" }),
		"\x1b]9;Waiting for input\x1b\\",
	);
});

test("uses OSC 99 without overriding Kitty sound settings", () => {
	const sequence = createTerminalNotificationSequence(request, { KITTY_WINDOW_ID: "1" });
	assert.match(sequence, /]99;i=pi:d=0;/);
	assert.match(sequence, /]99;i=pi:p=body;/);
});

test("uses OSC 777 without forcing BEL for generic terminals", () => {
	assert.equal(
		createTerminalNotificationSequence(request, {}),
		"\x1b]777;notify;Task complete;Waiting for input\x1b\\",
	);
});

test("strips protocol delimiters and terminators from notification text", () => {
	assert.equal(
		createTerminalNotificationSequence({
			title: "Task;\x07complete",
			message: "Waiting;\x1bfor input",
		}, {}),
		"\x1b]777;notify;Taskcomplete;Waitingfor input\x1b\\",
	);
});

test("wraps terminal notifications for tmux passthrough", () => {
	assert.equal(wrapForTmux("\x1b]9;done\x1b\\", { TMUX: "/tmp/tmux" }), "\x1bPtmux;\x1b\x1b]9;done\x1b\x1b\\\x1b\\");
});
