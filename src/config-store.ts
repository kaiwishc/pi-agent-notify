import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { resolveConfigDirName, resolvePiAgentDir } from "./agent-dir.ts";
import type { NotifyConfig } from "./types.ts";

export const EXTENSION_ID = "pi-agent-notify";
export const CONFIG_DIR = join(resolvePiAgentDir(), "extensions", EXTENSION_ID);
export const CONFIG_PATH = join(CONFIG_DIR, "config.json");

export function resolveProjectConfigPath(projectRoot: string): string {
	return join(projectRoot, resolveConfigDirName(), "extensions", EXTENSION_ID, "config.json");
}

export const DEFAULT_CONFIG: NotifyConfig = {
	version: 4,
	enabled: true,
	debug: false,
	onlyWhenTerminalUnfocused: false,
	terminal: { enabled: true },
	desktop: { enabled: false, sound: true },
	webhook: {
		enabled: false,
		discordUrl: "",
		genericUrl: "",
		mentionOnPermission: false,
		username: "Pi",
		allowLanWebhook: false,
	},
};

function toRecord(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: {};
}

function booleanOrDefault(value: unknown, fallback: boolean): boolean {
	if (typeof value === "boolean") return value;
	if (typeof value === "string") {
		const normalized = value.trim().toLowerCase();
		if (["1", "true", "yes", "on"].includes(normalized)) return true;
		if (["0", "false", "no", "off"].includes(normalized)) return false;
	}
	return fallback;
}

function stringOrEmpty(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function stringOrDefault(value: unknown, fallback: string): string {
	const normalized = stringOrEmpty(value);
	return normalized || fallback;
}

function isHttpUrl(value: string): boolean {
	if (!value) return true;
	try {
		const parsed = new URL(value);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

function isDiscordWebhookUrl(value: string): boolean {
	if (!value) return true;
	try {
		const parsed = new URL(value);
		return ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"]
			.includes(parsed.hostname.toLowerCase())
			&& parsed.pathname.includes("/api/webhooks/");
	} catch {
		return false;
	}
}

export function normalizeConfig(raw: unknown): NotifyConfig {
	const record = toRecord(raw);
	const terminal = toRecord(record.terminal);
	const desktop = toRecord(record.desktop);
	const legacyBell = toRecord(record.bell);
	const webhook = toRecord(record.webhook);

	const discordUrl = stringOrEmpty(webhook.discordUrl);
	const genericUrl = stringOrEmpty(webhook.genericUrl);
	const validDiscordUrl = isDiscordWebhookUrl(discordUrl) ? discordUrl : "";
	const validGenericUrl = isHttpUrl(genericUrl) ? genericUrl : "";
	const requestedWebhook = booleanOrDefault(webhook.enabled, DEFAULT_CONFIG.webhook.enabled);

	return {
		version: 4,
		enabled: booleanOrDefault(record.enabled, DEFAULT_CONFIG.enabled),
		debug: booleanOrDefault(record.debug, DEFAULT_CONFIG.debug),
		onlyWhenTerminalUnfocused: booleanOrDefault(
			record.onlyWhenTerminalUnfocused,
			DEFAULT_CONFIG.onlyWhenTerminalUnfocused,
		),
		terminal: {
			enabled: booleanOrDefault(
				terminal.enabled,
				booleanOrDefault(legacyBell.enabled, DEFAULT_CONFIG.terminal.enabled),
			),
		},
		desktop: {
			enabled: booleanOrDefault(desktop.enabled, DEFAULT_CONFIG.desktop.enabled),
			sound: booleanOrDefault(desktop.sound, DEFAULT_CONFIG.desktop.sound),
		},
		webhook: {
			enabled: requestedWebhook && Boolean(validDiscordUrl || validGenericUrl),
			discordUrl: validDiscordUrl,
			genericUrl: validGenericUrl,
			mentionOnPermission: booleanOrDefault(
				webhook.mentionOnPermission,
				DEFAULT_CONFIG.webhook.mentionOnPermission,
			),
			username: stringOrDefault(webhook.username, DEFAULT_CONFIG.webhook.username),
			allowLanWebhook: booleanOrDefault(
				webhook.allowLanWebhook,
				DEFAULT_CONFIG.webhook.allowLanWebhook,
			),
		},
	};
}

function parseEnvironmentBoolean(value: string | undefined): boolean | undefined {
	if (value === undefined) return undefined;
	const normalized = value.trim().toLowerCase();
	if (["1", "true", "yes", "on"].includes(normalized)) return true;
	if (["0", "false", "no", "off"].includes(normalized)) return false;
	return undefined;
}

function firstEnvironmentValue(...keys: string[]): string {
	for (const key of keys) {
		const value = process.env[key]?.trim();
		if (value) return value;
	}
	return "";
}

function applyEnvironmentOverrides(config: NotifyConfig): NotifyConfig {
	const enabled = parseEnvironmentBoolean(
		process.env.PI_AGENT_NOTIFY_WEBHOOK_ENABLED ?? process.env.WEBHOOK_ENABLED,
	);
	const discordUrl = firstEnvironmentValue(
		"PI_AGENT_NOTIFY_DISCORD_WEBHOOK_URL",
		"DISCORD_WEBHOOK_URL",
	);
	const genericUrl = firstEnvironmentValue(
		"PI_AGENT_NOTIFY_WEBHOOK_URL",
		"WEBHOOK_URL",
	);

	return normalizeConfig({
		...config,
		webhook: {
			...config.webhook,
			enabled: enabled ?? config.webhook.enabled,
			discordUrl: discordUrl || config.webhook.discordUrl,
			genericUrl: genericUrl || config.webhook.genericUrl,
		},
	});
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function deepMergeConfigRecords(
	base: Record<string, unknown>,
	override: Record<string, unknown>,
): Record<string, unknown> {
	const result: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(override)) {
		const existing = result[key];
		result[key] = isPlainObject(existing) && isPlainObject(value)
			? deepMergeConfigRecords(existing, value)
			: value;
	}
	return result;
}

export function ensureConfigDirectory(): void {
	if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true });
}

function readConfigRecord(path: string): Record<string, unknown> | null {
	if (!existsSync(path)) return null;
	try {
		return toRecord(JSON.parse(readFileSync(path, "utf-8")) as unknown);
	} catch {
		return null;
	}
}

function loadGlobalConfigRecord(): Record<string, unknown> {
	ensureConfigDirectory();
	if (!existsSync(CONFIG_PATH)) {
		writeConfigToDisk(DEFAULT_CONFIG);
		return structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>;
	}

	const rawRecord = readConfigRecord(CONFIG_PATH);
	const normalized = normalizeConfig(rawRecord ?? DEFAULT_CONFIG);
	writeFileSync(CONFIG_PATH, `${JSON.stringify(normalized, null, 2)}\n`, "utf-8");
	return rawRecord ?? (structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>);
}

export function readConfigFromDisk(projectRoot?: string): NotifyConfig {
	let record = loadGlobalConfigRecord();
	if (projectRoot) {
		const projectRecord = readConfigRecord(resolveProjectConfigPath(projectRoot));
		if (projectRecord) record = deepMergeConfigRecords(record, projectRecord);
	}
	return applyEnvironmentOverrides(normalizeConfig(record));
}

export function writeConfigToDisk(config: NotifyConfig): void {
	ensureConfigDirectory();
	writeFileSync(CONFIG_PATH, `${JSON.stringify(normalizeConfig(config), null, 2)}\n`, "utf-8");
}

export function summarizeConfig(config: NotifyConfig): string {
	return [
		`enabled=${config.enabled}`,
		`debug=${config.debug}`,
		`onlyWhenTerminalUnfocused=${config.onlyWhenTerminalUnfocused}`,
		`terminal=${config.terminal.enabled}`,
		`desktop=${config.desktop.enabled}`,
		`desktopSound=${config.desktop.sound}`,
		`webhook=${config.webhook.enabled}`,
		`config=${CONFIG_PATH}`,
	].join("\n");
}
