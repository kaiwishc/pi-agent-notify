import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DEFAULT_CONFIG } from "../src/config-store.ts";
import notifyExtension from "../src/index.ts";
import type { PermissionForwardingWatcherOptions } from "../src/permission-forwarding-watcher.ts";
import type { NotificationType, NotifyConfig } from "../src/types.ts";

interface FakeContext {
	mode: "tui" | "json";
	hasUI: boolean;
	cwd: string;
	signal?: AbortSignal;
	ui: { notify: (message: string, level?: string) => void };
	sessionManager: { getSessionId: () => string };
	isProjectTrusted: () => boolean;
}

type Handler = (event: any, ctx: any) => unknown;

class FakeEventBus {
	private handlers = new Map<string, Array<(payload: unknown) => void>>();
	on(channel: string, handler: (payload: unknown) => void): () => void {
		this.handlers.set(channel, [...(this.handlers.get(channel) ?? []), handler]);
		return () => {};
	}
	emit(channel: string, payload: unknown): void {
		for (const handler of this.handlers.get(channel) ?? []) handler(payload);
	}
}

class FakePi {
	private handlers = new Map<string, Handler[]>();
	private commands = new Map<string, (args: string, ctx: FakeContext) => Promise<void>>();
	readonly events = new FakeEventBus();
	on(name: string, handler: Handler): void {
		this.handlers.set(name, [...(this.handlers.get(name) ?? []), handler]);
	}
	registerCommand(name: string, definition: { handler: (args: string, ctx: FakeContext) => Promise<void> }): void {
		this.commands.set(name, definition.handler);
	}
	async emit(name: string, event: unknown, ctx: FakeContext): Promise<void> {
		for (const handler of this.handlers.get(name) ?? []) await handler(event, ctx);
	}
	async command(args: string, ctx: FakeContext): Promise<void> {
		await this.commands.get("notify")?.(args, ctx);
	}
}

type ConfigOverrides = Omit<Partial<NotifyConfig>, "terminal" | "desktop" | "webhook"> & {
	terminal?: Partial<NotifyConfig["terminal"]>;
	desktop?: Partial<NotifyConfig["desktop"]>;
	webhook?: Partial<NotifyConfig["webhook"]>;
};

function config(overrides: ConfigOverrides = {}): NotifyConfig {
	const baseline: NotifyConfig = {
		...structuredClone(DEFAULT_CONFIG),
		terminal: { enabled: false },
		desktop: { ...DEFAULT_CONFIG.desktop, enabled: true },
	};
	return {
		...baseline,
		...overrides,
		terminal: { ...baseline.terminal, ...overrides.terminal },
		desktop: { ...baseline.desktop, ...overrides.desktop },
		webhook: { ...baseline.webhook, ...overrides.webhook },
	};
}

function createHarness(
	initial = config(),
	ottyIntegrationActive: boolean | (() => boolean) = false,
	terminalFocused = false,
	ottySoundError?: Error,
) {
	const pi = new FakePi();
	const terminal: string[] = [];
	const ottySounds: string[] = [];
	const desktop: NotificationType[] = [];
	const webhook: NotificationType[] = [];
	const ui: string[] = [];
	const debugLogs: Array<{ event: string; details: Record<string, unknown> }> = [];
	const saved: NotifyConfig[] = [];
	const watcherConfigs: unknown[] = [];
	const readProjectRoots: Array<string | undefined> = [];
	let watcherOptions: PermissionForwardingWatcherOptions | null = null;
	let currentConfig = structuredClone(initial);
	let desktopFails = false;
	let projectTrusted = true;
	const fakeWebhook = {
		applyWebhookConfig: () => {},
		dispatch: (event: { type: NotificationType }) => {
			webhook.push(event.type);
			return { queued: 1, skipped: false };
		},
		flush: async () => {},
		isEnabled: () => true,
		getQueueSize: () => 0,
	};

	notifyExtension(pi as unknown as ExtensionAPI, {
		readConfigFromDisk: (projectRoot) => {
			readProjectRoots.push(projectRoot);
			return structuredClone(currentConfig);
		},
		writeConfigToDisk: (next) => {
			currentConfig = structuredClone(next);
			saved.push(structuredClone(next));
		},
		writeTerminal: (value) => terminal.push(value),
		sendTerminalNotification: (_request, write) => { write?.("terminal-notification"); },
		writeDebugLog: (event, details = {}) => debugLogs.push({ event, details }),
		isOttyIntegrationActive: () => typeof ottyIntegrationActive === "function"
			? ottyIntegrationActive()
			: ottyIntegrationActive,
		playOttyNotificationSound: (onError) => {
			ottySounds.push("played");
			if (ottySoundError) onError(ottySoundError);
			return true;
		},
		sendDesktopNotification: (async (request: { type: NotificationType }) => {
			desktop.push(request.type);
			if (desktopFails) throw new Error("desktop failed");
			return { success: true, platform: "linux" };
		}) as never,
		createWebhookService: (() => fakeWebhook) as never,
		createTerminalFocusTracker: () => ({ start: () => {}, stop: () => {}, isFocused: () => terminalFocused }),
		createPermissionForwardingWatcher: (options) => {
			watcherOptions = options;
			return {
				startWatching: (next) => watcherConfigs.push(next),
				stop: () => {},
			};
		},
	});

	const ctx: FakeContext = {
		mode: "tui",
		hasUI: true,
		cwd: "/repo/project",
		ui: { notify: (message) => ui.push(message) },
		sessionManager: { getSessionId: () => "session-1" },
		isProjectTrusted: () => projectTrusted,
	};
	return {
		pi, ctx, terminal, desktop, webhook, ottySounds, ui, debugLogs, saved, watcherConfigs, readProjectRoots,
		get watcherOptions() { return watcherOptions; },
		setDesktopFails(value: boolean) { desktopFails = value; },
		setProjectTrusted(value: boolean) { projectTrusted = value; },
	};
}

async function start(harness: ReturnType<typeof createHarness>): Promise<void> {
	await harness.pi.emit("session_start", { reason: "startup" }, harness.ctx);
}

async function settle(harness: ReturnType<typeof createHarness>, outcome: "idle" | "error" = "idle"): Promise<void> {
	const message = outcome === "error"
		? { role: "assistant", stopReason: "error", errorMessage: "boom" }
		: { role: "assistant", stopReason: "stop" };
	await harness.pi.emit("agent_end", { messages: [message] }, harness.ctx);
	await harness.pi.emit("agent_settled", {}, harness.ctx);
}

test("focused terminal suppresses notifications when the default focus switch is enabled", async () => {
	const harness = createHarness();
	let focused = true;
	// Recreate with a focused tracker because the shared harness defaults to an unfocused terminal.
	const pi = new FakePi();
	const desktop: NotificationType[] = [];
	notifyExtension(pi as unknown as ExtensionAPI, {
		readConfigFromDisk: () => config({ onlyWhenTerminalUnfocused: true }),
		isOttyIntegrationActive: () => false,
		createTerminalFocusTracker: () => ({ start: () => {}, stop: () => {}, isFocused: () => focused }),
		sendDesktopNotification: (async (request: { type: NotificationType }) => {
			desktop.push(request.type);
			return { success: true, platform: "linux" };
		}) as never,
		createPermissionForwardingWatcher: () => ({ startWatching: () => {}, stop: () => {} }),
	});
	await pi.emit("session_start", {}, harness.ctx);
	await pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] }, harness.ctx);
	await pi.emit("agent_settled", {}, harness.ctx);
	assert.deepEqual(desktop, []);
	focused = false;
	await pi.emit("agent_settled", {}, harness.ctx);
	assert.deepEqual(desktop, ["idle"]);
});

test("focused terminal suppresses every configured notification channel", async () => {
	const harness = createHarness(config({
		onlyWhenTerminalUnfocused: true,
		terminal: { enabled: true },
		webhook: {
			...DEFAULT_CONFIG.webhook,
			enabled: true,
			genericUrl: "https://example.com/hook",
		},
	}), false, true);
	await start(harness);
	await settle(harness);
	harness.pi.events.emit("pi-permission-system:permission-request", {
		requestId: "focused-permission",
		state: "waiting",
	});
	assert.deepEqual(harness.terminal, []);
	assert.deepEqual(harness.desktop, []);
	assert.deepEqual(harness.webhook, []);
});

test("focus-only switch can be disabled", async () => {
	const harness = createHarness(config({ onlyWhenTerminalUnfocused: false }));
	await start(harness);
	await settle(harness);
	assert.deepEqual(harness.desktop, ["idle"]);
});

test("test command bypasses focused-terminal and Otty lifecycle suppression", async () => {
	const pi = new FakePi();
	const desktop: NotificationType[] = [];
	const harness = createHarness();
	notifyExtension(pi as unknown as ExtensionAPI, {
		readConfigFromDisk: () => config(),
		isOttyIntegrationActive: () => true,
		createTerminalFocusTracker: () => ({ start: () => {}, stop: () => {}, isFocused: () => true }),
		sendDesktopNotification: (async (request: { type: NotificationType }) => {
			desktop.push(request.type);
			return { success: true, platform: "linux" };
		}) as never,
		createPermissionForwardingWatcher: () => ({ startWatching: () => {}, stop: () => {} }),
	});
	await pi.emit("session_start", {}, harness.ctx);
	await pi.command("test idle", harness.ctx);
	assert.deepEqual(desktop, ["idle"]);
});

test("completion sends a terminal notification without desktop by default", async () => {
	const harness = createHarness(structuredClone(DEFAULT_CONFIG));
	await start(harness);
	await settle(harness);
	assert.deepEqual(harness.desktop, []);
	assert.deepEqual(harness.terminal, ["terminal-notification"]);
	assert.deepEqual(harness.webhook, []);
	assert.deepEqual(harness.debugLogs, []);
});

test("Otty integration suppresses duplicate lifecycle notifications", async () => {
	const harness = createHarness(config({
		terminal: { enabled: true },
		webhook: {
			...DEFAULT_CONFIG.webhook,
			enabled: true,
			genericUrl: "https://example.com/hook",
		},
	}), true);
	await start(harness);
	await settle(harness);
	await settle(harness, "error");
	harness.pi.events.emit("pi-permission-system:permission-request", {
		requestId: "otty-permission",
		state: "waiting",
	});
	assert.deepEqual(harness.desktop, ["permission"]);
	assert.deepEqual(harness.terminal, ["terminal-notification"]);
	assert.deepEqual(harness.ottySounds, ["played", "played"]);
	assert.deepEqual(harness.webhook, ["idle", "error", "permission"]);
});

test("Otty integration is re-evaluated and its sound does not depend on the terminal channel", async () => {
	let active = false;
	const harness = createHarness(config({ terminal: { enabled: false } }), () => active);
	await start(harness);
	await settle(harness);
	assert.deepEqual(harness.desktop, ["idle"]);
	assert.deepEqual(harness.ottySounds, []);

	active = true;
	await settle(harness);
	assert.deepEqual(harness.desktop, ["idle"]);
	assert.deepEqual(harness.ottySounds, ["played"]);
});

test("Otty sound failures are written to the debug log", async () => {
	const harness = createHarness(config({ debug: true }), true, false, new Error("permission denied"));
	await start(harness);
	await settle(harness);
	assert.equal(harness.debugLogs.some((entry) => (
		entry.event === "otty_sound_failed" && entry.details.error === "permission denied"
	)), true);
});

test("debug mode logs lifecycle and notification delivery", async () => {
	const harness = createHarness(config({ debug: true }));
	await start(harness);
	await settle(harness);
	await Promise.resolve();
	assert.equal(harness.debugLogs.some((entry) => entry.event === "session_start"), true);
	assert.equal(harness.debugLogs.some((entry) => entry.event === "notification_dispatch"), true);
	assert.equal(harness.debugLogs.some((entry) => entry.event === "desktop_sent"), true);
});

test("non-TUI modes do not send terminal notifications but still send desktop and webhook", async () => {
	const harness = createHarness(config({ webhook: {
		...DEFAULT_CONFIG.webhook,
		enabled: true,
		genericUrl: "https://example.com/hook",
	} }));
	harness.ctx.mode = "json";
	await start(harness);
	await settle(harness);
	assert.deepEqual(harness.terminal, []);
	assert.deepEqual(harness.desktop, ["idle"]);
	assert.deepEqual(harness.webhook, ["idle"]);
});

test("desktop failure does not block terminal or webhook", async () => {
	const harness = createHarness(config({
		terminal: { enabled: true },
		webhook: {
		...DEFAULT_CONFIG.webhook,
		enabled: true,
			genericUrl: "https://example.com/hook",
		},
	}));
	harness.setDesktopFails(true);
	await start(harness);
	await settle(harness);
	await Promise.resolve();
	assert.deepEqual(harness.terminal, ["terminal-notification"]);
	assert.deepEqual(harness.webhook, ["idle"]);
	assert.equal(harness.ui.filter((message) => message.includes("Desktop notification failed")).length, 1);
	await settle(harness);
	await Promise.resolve();
	assert.equal(harness.ui.filter((message) => message.includes("Desktop notification failed")).length, 1);
});

test("channel switches support desktop-only, terminal-only, and webhook-only", async () => {
	const cases = [
		{ desktop: true, terminal: false, webhook: false, expected: [["idle"], [], []] },
		{ desktop: false, terminal: true, webhook: false, expected: [[], ["terminal-notification"], []] },
		{ desktop: false, terminal: false, webhook: true, expected: [[], [], ["idle"]] },
	] as const;
	for (const item of cases) {
		const harness = createHarness(config({
			desktop: { enabled: item.desktop },
			terminal: { enabled: item.terminal },
			webhook: {
				...DEFAULT_CONFIG.webhook,
				enabled: item.webhook,
				genericUrl: item.webhook ? "https://example.com/hook" : "",
			},
		}));
		await start(harness);
		await settle(harness);
		assert.deepEqual([harness.desktop, harness.terminal, harness.webhook], item.expected);
	}
});

test("normal assistant text is classified as completion, not error", async () => {
	const harness = createHarness();
	await start(harness);
	await harness.pi.emit("agent_end", {
		messages: [{
			role: "assistant",
			stopReason: "stop",
			content: [{ type: "text", text: "Task completed normally." }],
		}],
	}, harness.ctx);
	await harness.pi.emit("agent_settled", {}, harness.ctx);
	assert.deepEqual(harness.desktop, ["idle"]);
});

test("OMP agent_end settles terminal completion without agent_settled", async () => {
	const harness = createHarness();
	await start(harness);
	await harness.pi.emit("agent_end", {
		messages: [{ role: "assistant", stopReason: "stop" }],
		willContinue: undefined,
	}, harness.ctx);
	assert.deepEqual(harness.desktop, ["idle"]);
});

test("OMP continuation agent_end does not notify before the final settle", async () => {
	const harness = createHarness();
	await start(harness);
	await harness.pi.emit("agent_end", {
		messages: [{ role: "assistant", stopReason: "stop" }],
		willContinue: true,
	}, harness.ctx);
	assert.deepEqual(harness.desktop, []);
});


test("error at agent_settled does not also send completion", async () => {
	const harness = createHarness();
	await start(harness);
	await settle(harness, "error");
	assert.deepEqual(harness.desktop, ["error"]);
});

test("question tool notifies while it remains open and result fallback does not duplicate", async () => {
	const harness = createHarness();
	await start(harness);
	await harness.pi.emit("tool_execution_start", { toolCallId: "q1", toolName: "question" }, harness.ctx);
	await new Promise((resolve) => setTimeout(resolve, 120));
	await harness.pi.emit("tool_result", {
		toolCallId: "q1",
		toolName: "question",
		content: [{ type: "text", text: "Please answer" }],
		isError: false,
	}, harness.ctx);
	assert.deepEqual(harness.desktop, ["question"]);
});

test("OMP ask tool notifies while it remains open", async () => {
	const harness = createHarness(config({ terminal: { enabled: true } }));
	await start(harness);
	await harness.pi.emit("tool_call", { toolCallId: "ask-1", toolName: "ask" }, harness.ctx);
	assert.deepEqual(harness.desktop, ["question"]);
	assert.deepEqual(harness.terminal, []);
});


test("question completion does not emit a second idle notification", async () => {
	const harness = createHarness();
	await start(harness);
	await harness.pi.emit("tool_execution_start", { toolCallId: "q-settled", toolName: "ask_user_question" }, harness.ctx);
	await new Promise((resolve) => setTimeout(resolve, 120));
	await harness.pi.emit("tool_result", {
		toolCallId: "q-settled",
		toolName: "ask_user_question",
		content: [{ type: "text", text: "User answered" }],
		isError: false,
	}, harness.ctx);
	await settle(harness);
	assert.deepEqual(harness.desktop, ["question"]);
});

test("failed question tool does not notify when no input prompt opened", async () => {
	const harness = createHarness();
	await start(harness);
	await harness.pi.emit("tool_execution_start", {
		toolCallId: "q-failed",
		toolName: "plan_mode_question",
	}, harness.ctx);
	await harness.pi.emit("tool_result", {
		toolCallId: "q-failed",
		toolName: "plan_mode_question",
		content: [{ type: "text", text: "plan_mode_inactive" }],
		isError: true,
	}, harness.ctx);
	await harness.pi.emit("tool_execution_end", {
		toolCallId: "q-failed",
		toolName: "plan_mode_question",
		isError: true,
	}, harness.ctx);
	await new Promise((resolve) => setTimeout(resolve, 120));
	assert.deepEqual(harness.desktop, []);
});

test("ordinary tool output mentioning questions does not request input", async () => {
	const harness = createHarness();
	await start(harness);
	await harness.pi.emit("tool_result", {
		toolCallId: "search-1",
		toolName: "grep",
		content: [{ type: "text", text: "question: This requires your input." }],
	}, harness.ctx);
	assert.deepEqual(harness.desktop, []);
});

test("permission requests dedupe until resolution and can notify again", async () => {
	const harness = createHarness();
	await start(harness);
	const waiting = { requestId: "r1", state: "waiting", source: "tool_call", toolCallId: "t1", message: "Approve" };
	harness.pi.events.emit("pi-permission-system:permission-request", waiting);
	harness.pi.events.emit("pi-permission-system:permission-request", waiting);
	assert.deepEqual(harness.desktop, ["permission"]);
	harness.pi.events.emit("pi-permission-system:permission-request", { ...waiting, state: "approved" });
	harness.pi.events.emit("pi-permission-system:permission-request", waiting);
	assert.deepEqual(harness.desktop, ["permission", "permission"]);
});

test("OMP approval events notify once and notify again after resolution", async () => {
	const harness = createHarness();
	await start(harness);
	const request = { sessionId: "session-1", toolCallId: "omp-tool-1", toolName: "write", approvalMode: "write" };
	await harness.pi.emit("tool_approval_requested", request, harness.ctx);
	await harness.pi.emit("tool_approval_requested", request, harness.ctx);
	assert.deepEqual(harness.desktop, ["permission"]);
	await harness.pi.emit("tool_approval_resolved", {
		...request,
		approved: true,
	}, harness.ctx);
	await harness.pi.emit("tool_approval_requested", request, harness.ctx);
	assert.deepEqual(harness.desktop, ["permission", "permission"]);
});

test("permission sources sharing a tool call dedupe until every source resolves", async () => {
	const harness = createHarness();
	await start(harness);
	const systemRequest = {
		requestId: "system-1",
		state: "waiting",
		source: "tool_call",
		toolCallId: "shared-tool",
		message: "Approve",
	};
	harness.pi.events.emit("pi-permission-system:permission-request", systemRequest);
	harness.pi.events.emit("permissions:ui_prompt", {
		requestId: "gotgenes-1",
		toolCallId: "shared-tool",
		message: "Approve",
	});
	assert.deepEqual(harness.desktop, ["permission"]);

	harness.pi.events.emit("permissions:decision", {
		requestId: "gotgenes-1",
		toolCallId: "shared-tool",
		decision: "allow",
	});
	harness.pi.events.emit("pi-permission-system:permission-request", systemRequest);
	assert.deepEqual(harness.desktop, ["permission"]);

	harness.pi.events.emit("pi-permission-system:permission-request", { ...systemRequest, state: "approved" });
	harness.pi.events.emit("permissions:ui_prompt", {
		requestId: "gotgenes-1",
		toolCallId: "shared-tool",
		message: "Approve again",
	});
	assert.deepEqual(harness.desktop, ["permission", "permission"]);
});

test("gotgenes, guardrails, and forwarded permission sources remain supported", async () => {
	const harness = createHarness();
	await start(harness);
	harness.pi.events.emit("permissions:ui_prompt", { requestId: "g1", message: "Gotgenes approval" });
	harness.pi.events.emit("guardrails:prompt:opened", {
		source: "guardrails",
		reason: "Dangerous command",
		prompt: { id: "guard1", kind: "confirmation" },
	});
	harness.watcherOptions?.onRequest({
		source: "primary",
		requestId: "forward1",
		requesterAgentName: "Builder",
		filePath: "/tmp/forward1.json",
	});
	assert.deepEqual(harness.desktop, ["permission", "permission", "permission"]);
});

test("project config is read only for trusted projects", async () => {
	const harness = createHarness();
	harness.setProjectTrusted(false);
	await start(harness);
	assert.equal(harness.readProjectRoots.includes("/repo/project"), false);
	harness.setProjectTrusted(true);
	await harness.pi.command("reload", harness.ctx);
	assert.equal(harness.readProjectRoots.includes("/repo/project"), true);
});

test("commands remain available when initially disabled", async () => {
	const harness = createHarness(config({ enabled: false }));
	await start(harness);
	await harness.pi.command("status", harness.ctx);
	await harness.pi.command("on", harness.ctx);
	assert.equal(harness.saved.at(-1)?.enabled, true);
	await harness.pi.command("test idle", harness.ctx);
	assert.deepEqual(harness.desktop, ["idle"]);
	assert.match(harness.ui[0] ?? "", /enabled=false/);
});
