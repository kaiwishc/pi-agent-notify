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

type ConfigOverrides = Omit<Partial<NotifyConfig>, "desktop" | "bell" | "webhook"> & {
	desktop?: Partial<NotifyConfig["desktop"]>;
	bell?: Partial<NotifyConfig["bell"]>;
	webhook?: Partial<NotifyConfig["webhook"]>;
};

function config(overrides: ConfigOverrides = {}): NotifyConfig {
	return {
		...structuredClone(DEFAULT_CONFIG),
		...overrides,
		desktop: { ...DEFAULT_CONFIG.desktop, ...overrides.desktop },
		bell: { ...DEFAULT_CONFIG.bell, ...overrides.bell },
		webhook: { ...DEFAULT_CONFIG.webhook, ...overrides.webhook },
	};
}

function createHarness(initial = config()) {
	const pi = new FakePi();
	const bell: string[] = [];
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
		writeBell: (value) => bell.push(value),
		writeDebugLog: (event, details = {}) => debugLogs.push({ event, details }),
		sendDesktopNotification: (async (request: { type: NotificationType }) => {
			desktop.push(request.type);
			if (desktopFails) throw new Error("desktop failed");
			return { success: true, platform: "linux" };
		}) as never,
		createWebhookService: (() => fakeWebhook) as never,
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
		pi, ctx, bell, desktop, webhook, ui, debugLogs, saved, watcherConfigs, readProjectRoots,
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

test("completion sends desktop without a TUI bell by default", async () => {
	const harness = createHarness();
	await start(harness);
	await settle(harness);
	assert.deepEqual(harness.desktop, ["idle"]);
	assert.deepEqual(harness.bell, []);
	assert.deepEqual(harness.webhook, []);
	assert.deepEqual(harness.debugLogs, []);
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

test("non-TUI modes do not write BEL but still send desktop and webhook", async () => {
	const harness = createHarness(config({ webhook: {
		...DEFAULT_CONFIG.webhook,
		enabled: true,
		genericUrl: "https://example.com/hook",
	} }));
	harness.ctx.mode = "json";
	await start(harness);
	await settle(harness);
	assert.deepEqual(harness.bell, []);
	assert.deepEqual(harness.desktop, ["idle"]);
	assert.deepEqual(harness.webhook, ["idle"]);
});

test("desktop failure does not block BEL or webhook", async () => {
	const harness = createHarness(config({
		bell: { enabled: true },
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
	assert.deepEqual(harness.bell, ["\x07"]);
	assert.deepEqual(harness.webhook, ["idle"]);
	assert.equal(harness.ui.filter((message) => message.includes("Desktop notification failed")).length, 1);
	await settle(harness);
	await Promise.resolve();
	assert.equal(harness.ui.filter((message) => message.includes("Desktop notification failed")).length, 1);
});

test("channel switches support desktop-only, bell-only, and webhook-only", async () => {
	const cases = [
		{ desktop: true, bell: false, webhook: false, expected: [["idle"], [], []] },
		{ desktop: false, bell: true, webhook: false, expected: [[], ["\x07"], []] },
		{ desktop: false, bell: false, webhook: true, expected: [[], [], ["idle"]] },
	] as const;
	for (const item of cases) {
		const harness = createHarness(config({
			desktop: { enabled: item.desktop },
			bell: { enabled: item.bell },
			webhook: {
				...DEFAULT_CONFIG.webhook,
				enabled: item.webhook,
				genericUrl: item.webhook ? "https://example.com/hook" : "",
			},
		}));
		await start(harness);
		await settle(harness);
		assert.deepEqual([harness.desktop, harness.bell, harness.webhook], item.expected);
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
