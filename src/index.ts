import type {
	AgentEndEvent,
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	SessionShutdownEvent,
} from "@earendil-works/pi-coding-agent";
import { basename } from "node:path";

import {
	CONFIG_PATH,
	DEFAULT_CONFIG,
	EXTENSION_ID,
	normalizeConfig,
	readConfigFromDisk,
	summarizeConfig,
	writeConfigToDisk,
} from "./config-store.ts";
import { writeDebugLog } from "./debug-log.ts";
import { sendDesktopNotification } from "./desktop-notify.ts";
import { isOttyIntegrationActive } from "./otty-integration.ts";
import { playOttyNotificationSound } from "./otty-sound.ts";
import type { NotifierLike } from "./desktop-notify.ts";
import { sendTerminalNotification } from "./terminal-notify.ts";
import {
	registerGotgenesPermissionEvents,
	type PermissionRequest,
} from "./gotgenes-permission-adapter.ts";
import { registerGuardrailsPermissionEvents } from "./guardrails-permission-adapter.ts";
import {
	PermissionForwardingWatcher,
	type PermissionForwardingWatcherConfig,
	type PermissionForwardingWatcherOptions,
} from "./permission-forwarding-watcher.ts";
import { TerminalFocusTracker } from "./terminal-focus.ts";
import type { NotificationType, NotifyLevel, NotifyConfig } from "./types.ts";
import { createWebhookService, type WebhookService } from "./webhook.ts";

const PERMISSION_SYSTEM_EVENT_CHANNEL = "pi-permission-system:permission-request";
const QUESTION_NOTIFICATION_DELAY_MS = 100;

const NOTIFICATIONS: Record<NotificationType, { title: string; message: string }> = {
	idle: { title: "Task complete", message: "Task complete" },
	permission: { title: "Permission required", message: "Permission required" },
	question: { title: "Input needed", message: "Input needed" },
	error: { title: "Task failed", message: "Task failed" },
};

type AgentOutcome = { type: "idle" } | { type: "error" } | { type: "aborted" };
type TerminalWriter = (value: string) => void;
type ForwardingWatcher = Pick<PermissionForwardingWatcher, "startWatching" | "stop">;
type UntypedExtensionHandler = (event: unknown, ctx: ExtensionContext) => void;

function onExtensionEvent(pi: ExtensionAPI, event: string, handler: UntypedExtensionHandler): void {
	(pi.on as unknown as (event: string, handler: UntypedExtensionHandler) => void)(event, handler);
}

export interface NotifyDependencies {
	readConfigFromDisk?: typeof readConfigFromDisk;
	writeConfigToDisk?: typeof writeConfigToDisk;
	writeTerminal?: TerminalWriter;
	writeDebugLog?: typeof writeDebugLog;
	sendTerminalNotification?: typeof sendTerminalNotification;
	sendDesktopNotification?: typeof sendDesktopNotification;
	desktopNotifier?: NotifierLike;
	isOttyIntegrationActive?: typeof isOttyIntegrationActive;
	playOttyNotificationSound?: typeof playOttyNotificationSound;
	createWebhookService?: typeof createWebhookService;
	createPermissionForwardingWatcher?: (options: PermissionForwardingWatcherOptions) => ForwardingWatcher;
	createTerminalFocusTracker?: () => Pick<TerminalFocusTracker, "start" | "stop" | "isFocused">;
}

function toRecord(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: {};
}

function normalizedString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readAgentOutcome(event: AgentEndEvent): AgentOutcome {
	const messages = toRecord(event).messages;
	if (!Array.isArray(messages)) return { type: "idle" };
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = toRecord(messages[index]);
		if (message.role !== "assistant") continue;
		if (message.stopReason === "aborted") return { type: "aborted" };
		const reason = normalizedString(message.errorMessage);
		if (message.stopReason === "error" || reason) return { type: "error" };
		return { type: "idle" };
	}
	return { type: "idle" };
}
function isOmpAgentEndEvent(event: AgentEndEvent): boolean {
	return Object.hasOwn(toRecord(event), "willContinue");
}

function getSessionId(ctx: ExtensionContext): string | null {
	try {
		const value = ctx.sessionManager.getSessionId();
		return typeof value === "string" && value.trim() ? value.trim() : null;
	} catch {
		return null;
	}
}

function isTui(ctx: ExtensionContext): boolean {
	return ctx.mode === "tui";
}

function getTrustedProjectRoot(ctx: ExtensionContext): string | undefined {
	const isProjectTrusted = (ctx as ExtensionContext & { isProjectTrusted?: () => boolean }).isProjectTrusted;
	return typeof isProjectTrusted !== "function" || isProjectTrusted() ? ctx.cwd : undefined;
}

export default function notifyExtension(
	pi: ExtensionAPI,
	dependencies: NotifyDependencies = {},
): void {
	const readConfig = dependencies.readConfigFromDisk ?? readConfigFromDisk;
	const saveConfig = dependencies.writeConfigToDisk ?? writeConfigToDisk;
	const writeTerminal = dependencies.writeTerminal ?? ((value: string) => process.stderr.write(value));
	const appendDebugLog = dependencies.writeDebugLog ?? writeDebugLog;
	const sendTerminal = dependencies.sendTerminalNotification ?? sendTerminalNotification;
	const sendDesktop = dependencies.sendDesktopNotification ?? sendDesktopNotification;
	const ottyIntegrationIsActive = dependencies.isOttyIntegrationActive ?? isOttyIntegrationActive;
	const playOttySound = dependencies.playOttyNotificationSound ?? playOttyNotificationSound;
	const makeWebhook = dependencies.createWebhookService ?? createWebhookService;
	const makeWatcher = dependencies.createPermissionForwardingWatcher
		?? ((options: PermissionForwardingWatcherOptions) => new PermissionForwardingWatcher(options));
	const terminalFocus = (dependencies.createTerminalFocusTracker ?? (() => new TerminalFocusTracker()))();

	let config = readConfig();
	let activeContext: ExtensionContext | null = null;
	let finalOutcome: AgentOutcome = { type: "idle" };
	let webhook: WebhookService | null = null;
	let watcher: ForwardingWatcher | null = null;
	let shuttingDown = false;
	let warnedDesktopFailure = false;
	const questionToolCalls = new Set<string>();
	const ompQuestionToolCalls = new Set<string>();
	const pendingQuestionNotifications = new Map<string, NodeJS.Timeout>();
	let lastCompletedToolWasQuestion = false;
	const permissionIdentitiesByKey = new Map<string, Set<string>>();
	const permissionIdentityToKey = new Map<string, string>();

	const debug = (event: string, details: Record<string, unknown> = {}): void => {
		if (config.debug) appendDebugLog(event, details);
	};

	const webhookConfig = () => ({
		enabled: config.webhook.enabled,
		debug: config.debug,
		discordWebhookUrl: config.webhook.discordUrl,
		genericWebhookUrl: config.webhook.genericUrl,
		discordUsername: config.webhook.username,
		allowLanWebhook: config.webhook.allowLanWebhook,
	});

	const getWebhook = (): WebhookService => {
		if (!webhook) webhook = makeWebhook(webhookConfig());
		return webhook;
	};

	const refreshServices = (): void => {
		webhook?.applyWebhookConfig(webhookConfig());
	};

	const notifyUser = (ctx: ExtensionContext, message: string, level: NotifyLevel = "info"): void => {
		if (ctx.hasUI) ctx.ui.notify(message, level);
	};

	const reportDesktopFailure = (ctx: ExtensionContext, error?: string): void => {
		if (warnedDesktopFailure) return;
		warnedDesktopFailure = true;
		const detail = error?.replace(/\s+/g, " ").trim();
		notifyUser(
			ctx,
			detail ? `Desktop notification failed: ${detail.slice(0, 160)}` : "Desktop notification failed.",
			"warning",
		);
	};

	const dispatchNotification = (
		type: NotificationType,
		ctx: ExtensionContext,
		options: { message?: string; bypassMaster?: boolean; skipTerminal?: boolean } = {},
	): void => {
		if (shuttingDown || (!options.bypassMaster && !config.enabled)) {
			debug("notification_skipped", { type, shuttingDown, enabled: config.enabled });
			return;
		}
		if (!options.bypassMaster && config.onlyWhenTerminalUnfocused && isTui(ctx) && terminalFocus.isFocused()) {
			debug("notification_skipped", { type, reason: "terminal_focused" });
			return;
		}
		const template = NOTIFICATIONS[type];
		const message = options.message?.trim() || template.message;
		const desktopHandledByOtty = !options.bypassMaster
			&& ottyIntegrationIsActive()
			&& (type === "idle" || type === "error");
		const shouldNotifyTerminal = isTui(ctx) && config.terminal.enabled && !desktopHandledByOtty && !options.skipTerminal;
		const shouldPlayOttySound = isTui(ctx) && desktopHandledByOtty;
		debug("notification_dispatch", {
			type,
			terminal: shouldNotifyTerminal,
			ottySound: shouldPlayOttySound,
			desktop: config.desktop.enabled && !desktopHandledByOtty,
			desktopHandledByOtty,
			webhook: config.webhook.enabled,
		});

		if (shouldPlayOttySound) {
			const played = playOttySound((error) => {
				debug("otty_sound_failed", { type, error: error.message });
			});
			debug(played ? "otty_sound_started" : "otty_sound_skipped", { type });
		}
		if (shouldNotifyTerminal) {
			try {
				sendTerminal({ title: template.title, message }, writeTerminal);
				debug("terminal_sent", { type });
			} catch (error) {
				debug("terminal_failed", { type, error: error instanceof Error ? error.message : String(error) });
			}
		}
		if (config.desktop.enabled && !desktopHandledByOtty) {
			try {
				void sendDesktop({ type, message, sound: config.desktop.sound }, dependencies.desktopNotifier)
					.then((result) => {
						debug(result.success ? "desktop_sent" : "desktop_failed", {
							type,
							platform: result.platform,
							error: result.error,
						});
						if (!result.success) reportDesktopFailure(ctx, result.error);
					})
					.catch((error: unknown) => {
						const detail = error instanceof Error ? error.message : String(error);
						debug("desktop_failed", { type, error: detail });
						reportDesktopFailure(ctx, detail);
					});
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				debug("desktop_failed", { type, error: detail });
				reportDesktopFailure(ctx, detail);
			}
		}
		if (config.webhook.enabled) {
			try {
				const result = getWebhook().dispatch({
					type,
					title: template.title,
					message,
					projectName: basename(ctx.cwd) || "project",
					mention: type === "permission" && config.webhook.mentionOnPermission,
				});
				debug("webhook_queued", { type, queued: result.queued, skipped: result.skipped });
			} catch (error) {
				debug("webhook_failed", { type, error: error instanceof Error ? error.message : String(error) });
			}
		}
	};

	const clearPendingQuestionNotifications = (): void => {
		for (const timeout of pendingQuestionNotifications.values()) clearTimeout(timeout);
		pendingQuestionNotifications.clear();
	};

	const permissionIdentity = (request: PermissionRequest): string =>
		`${request.source}:${request.requestId}`;
	const permissionKey = (request: PermissionRequest): string =>
		request.toolCallId ? `tool:${request.toolCallId}` : permissionIdentity(request);

	const onPermissionRequest = (request: PermissionRequest): void => {
		if (!activeContext || !config.enabled) return;
		const identity = permissionIdentity(request);
		const key = permissionKey(request);
		permissionIdentityToKey.set(identity, key);
		const identities = permissionIdentitiesByKey.get(key) ?? new Set<string>();
		const isNewRequest = identities.size === 0;
		identities.add(identity);
		permissionIdentitiesByKey.set(key, identities);
		if (isNewRequest) dispatchNotification("permission", activeContext);
	};

	const onPermissionResolve = (request: PermissionRequest): void => {
		const identity = permissionIdentity(request);
		const key = permissionIdentityToKey.get(identity) ?? permissionKey(request);
		permissionIdentityToKey.delete(identity);
		const identities = permissionIdentitiesByKey.get(key);
		identities?.delete(identity);
		if (!identities || identities.size === 0) permissionIdentitiesByKey.delete(key);
	};

	const permissionAdapter = { onRequest: onPermissionRequest, onResolve: onPermissionResolve };
	registerGotgenesPermissionEvents(pi, permissionAdapter);
	registerGuardrailsPermissionEvents(pi, permissionAdapter);
	onExtensionEvent(pi, "tool_call", (payload, ctx) => {
		const event = toRecord(payload);
		const toolName = normalizedString(event.toolName)?.toLowerCase();
		const toolCallId = normalizedString(event.toolCallId);
		if (toolName !== "ask" || !toolCallId) return;
		ompQuestionToolCalls.add(toolCallId);
		if (questionToolCalls.has(toolCallId)) return;
		activeContext = ctx;
		questionToolCalls.add(toolCallId);
		dispatchNotification("question", ctx, { skipTerminal: true });
	});

	onExtensionEvent(pi, "tool_approval_requested", (payload, ctx) => {
		const event = toRecord(payload);
		const toolCallId = normalizedString(event.toolCallId);
		const toolName = normalizedString(event.toolName);
		if (!toolCallId || !toolName) return;
		activeContext = ctx;
		onPermissionRequest({ source: "omp", requestId: toolCallId, toolCallId });
	});

	onExtensionEvent(pi, "tool_approval_resolved", (payload, ctx) => {
		const event = toRecord(payload);
		const toolCallId = normalizedString(event.toolCallId);
		if (!toolCallId) return;
		activeContext = ctx;
		onPermissionResolve({ source: "omp", requestId: toolCallId, toolCallId });
	});

	pi.events.on(PERMISSION_SYSTEM_EVENT_CHANNEL, (payload: unknown) => {
		const event = toRecord(payload);
		const requestId = normalizedString(event.requestId);
		const state = normalizedString(event.state);
		if (!requestId || (state !== "waiting" && state !== "approved" && state !== "denied")) return;
		const request: PermissionRequest = {
			source: "pi-permission-system",
			requestId,
			toolCallId: normalizedString(event.toolCallId),
		};
		if (state === "waiting") onPermissionRequest(request);
		else onPermissionResolve(request);
	});

	const syncWatcher = (): void => {
		if (!activeContext) {
			watcher?.stop();
			return;
		}
		if (!watcher) {
			watcher = makeWatcher({
				onRequest: (event) => onPermissionRequest({
					source: "forwarded",
					requestId: event.requestId,
				}),
				onResolve: (event) => onPermissionResolve({ source: "forwarded", requestId: event.requestId }),
			});
		}
		const watcherConfig: PermissionForwardingWatcherConfig = {
			enabled: config.enabled,
			targetSessionId: getSessionId(activeContext),
		};
		watcher.startWatching(watcherConfig);
	};

	const runCommand = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
		const [command = "status", typeValue] = args.trim().split(/\s+/, 2);
		if (command === "status" || command === "") {
			notifyUser(ctx, summarizeConfig(config));
			return;
		}
		if (command === "reload") {
			const projectRoot = getTrustedProjectRoot(ctx);
			config = readConfig(projectRoot);
			debug("config_reloaded", { projectConfig: projectRoot !== undefined });
			refreshServices();
			syncWatcher();
			notifyUser(ctx, `Reloaded notification config from ${CONFIG_PATH}.`);
			return;
		}
		if (command === "on" || command === "off") {
			config = normalizeConfig({ ...config, enabled: command === "on" });
			saveConfig(config);
			refreshServices();
			syncWatcher();
			notifyUser(ctx, `Notifications ${config.enabled ? "enabled" : "disabled"}.`);
			return;
		}
		if (command === "test") {
			const type = (typeValue || "idle") as NotificationType;
			if (!(type in NOTIFICATIONS)) {
				notifyUser(ctx, "Usage: /notify test [idle|permission|question|error]", "warning");
				return;
			}
			dispatchNotification(type, ctx, { message: `Test ${type} notification.`, bypassMaster: true });
			return;
		}
		notifyUser(ctx, "Usage: /notify [status|reload|on|off|test <type>]", "warning");
	};

	pi.registerCommand("notify", {
		description: "Configure terminal, desktop, and webhook notifications",
		handler: runCommand,
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		debug("session_shutdown");
		shuttingDown = true;
		activeContext = null;
		watcher?.stop();
		terminalFocus.stop();
		questionToolCalls.clear();
		ompQuestionToolCalls.clear();
		clearPendingQuestionNotifications();
		lastCompletedToolWasQuestion = false;
		permissionIdentitiesByKey.clear();
		permissionIdentityToKey.clear();
		try { await webhook?.flush(ctx.signal); } catch { /* Shutdown continues. */ }
	});

	pi.on("agent_start", () => {
		finalOutcome = { type: "idle" };
		questionToolCalls.clear();
		ompQuestionToolCalls.clear();
		clearPendingQuestionNotifications();
		lastCompletedToolWasQuestion = false;
	});

	pi.on("session_start", (_event, ctx) => {
		shuttingDown = false;
		warnedDesktopFailure = false;
		activeContext = ctx;
		const projectRoot = getTrustedProjectRoot(ctx);
		config = readConfig(projectRoot);
		debug("session_start", { mode: ctx.mode, project: basename(ctx.cwd) || "project" });
		finalOutcome = { type: "idle" };
		questionToolCalls.clear();
		ompQuestionToolCalls.clear();
		clearPendingQuestionNotifications();
		lastCompletedToolWasQuestion = false;
		permissionIdentitiesByKey.clear();
		permissionIdentityToKey.clear();
		refreshServices();
		syncWatcher();
		if (isTui(ctx)) terminalFocus.start();
	});

	const settleAgent = (ctx: ExtensionContext): void => {
		if (finalOutcome.type === "aborted") return;
		if (finalOutcome.type === "error") {
			lastCompletedToolWasQuestion = false;
			dispatchNotification("error", ctx);
			return;
		}
		if (lastCompletedToolWasQuestion) {
			debug("notification_skipped", { type: "idle", reason: "question_already_notified" });
			lastCompletedToolWasQuestion = false;
			return;
		}
		dispatchNotification("idle", ctx);
	};

	pi.on("agent_end", (event: AgentEndEvent, ctx) => {
		activeContext = ctx;
		finalOutcome = readAgentOutcome(event);
		debug("agent_end", { outcome: finalOutcome.type });
		if (!isOmpAgentEndEvent(event)) return;
		if (toRecord(event).willContinue === true) return;
		settleAgent(ctx);
	});

	pi.on("agent_settled", (_event, ctx) => {
		activeContext = ctx;
		settleAgent(ctx);
	});

	pi.on("tool_execution_start", (event, ctx) => {
		activeContext = ctx;
		const toolName = event.toolName.toLowerCase();
		if (toolName !== "ask" && !toolName.includes("question")) {
			lastCompletedToolWasQuestion = false;
			return;
		}
		if (questionToolCalls.has(event.toolCallId)) return;
		questionToolCalls.add(event.toolCallId);
		const timeout = setTimeout(() => {
			pendingQuestionNotifications.delete(event.toolCallId);
			dispatchNotification("question", ctx, { skipTerminal: ompQuestionToolCalls.has(event.toolCallId) });
		}, QUESTION_NOTIFICATION_DELAY_MS);
		pendingQuestionNotifications.set(event.toolCallId, timeout);
	});
	pi.on("tool_result", (event, ctx) => {
		activeContext = ctx;
		const isQuestion = event.toolName.toLowerCase() === "ask" || event.toolName.toLowerCase().includes("question");
		if (event.isError) {
			lastCompletedToolWasQuestion = false;
			return;
		}
		lastCompletedToolWasQuestion = isQuestion;
		if (!isQuestion || questionToolCalls.has(event.toolCallId)) return;
		dispatchNotification("question", ctx, { skipTerminal: event.toolName.toLowerCase() === "ask" });
	});

	pi.on("tool_execution_end", (event) => {
		const timeout = pendingQuestionNotifications.get(event.toolCallId);
		if (!timeout) return;
		clearTimeout(timeout);
		pendingQuestionNotifications.delete(event.toolCallId);
	});
}
