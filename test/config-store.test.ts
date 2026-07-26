import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const agentDir = mkdtempSync(join(tmpdir(), "pi-agent-notify-config-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
const configStore = await import("../src/config-store.ts");
const debugLog = await import("../src/debug-log.ts");

const { CONFIG_PATH, DEFAULT_CONFIG, normalizeConfig, readConfigFromDisk, resolveProjectConfigPath } = configStore;
const { DEBUG_LOG_PATH, writeDebugLog } = debugLog;

test("version 2 defaults enable desktop and disable bell", () => {
	assert.deepEqual(DEFAULT_CONFIG, {
		version: 2,
		enabled: true,
		debug: false,
		desktop: { enabled: true, sound: true },
		bell: { enabled: false },
		webhook: {
			enabled: false,
			discordUrl: "",
			genericUrl: "",
			mentionOnPermission: false,
			username: "Pi Notify",
			allowLanWebhook: false,
		},
	});
});

test("debug logging and desktop sound accept defaults and boolean-like values", () => {
	assert.equal(normalizeConfig({}).debug, false);
	assert.equal(normalizeConfig({}).desktop.sound, true);
	assert.equal(normalizeConfig({ desktop: { sound: "off" } }).desktop.sound, false);
	assert.equal(normalizeConfig({ debug: "on" }).debug, true);
});

test("debug logger writes JSON Lines in the extension config directory", () => {
	writeDebugLog("test_event", { type: "idle" });
	const entry = JSON.parse(readFileSync(DEBUG_LOG_PATH, "utf-8").trim()) as Record<string, unknown>;
	assert.equal(dirname(DEBUG_LOG_PATH), dirname(CONFIG_PATH));
	assert.equal(entry.event, "test_event");
	assert.equal(entry.type, "idle");
	assert.equal(typeof entry.timestamp, "string");
});

test("legacy voice fields are ignored", () => {
	const config = normalizeConfig({
		version: 1,
		enabled: true,
		enableTts: false,
		enableSound: false,
		aiMessages: { enabled: true },
		reminderEnabled: true,
	});
	assert.deepEqual(config, DEFAULT_CONFIG);
	assert.equal("enableTts" in config, false);
});

test("invalid or URL-less webhook is disabled", () => {
	assert.equal(normalizeConfig({ webhook: { enabled: true } }).webhook.enabled, false);
	assert.equal(normalizeConfig({ webhook: { enabled: true, genericUrl: "file:///tmp/x" } }).webhook.enabled, false);
	assert.equal(normalizeConfig({ webhook: { enabled: true, genericUrl: "https://example.com/hook" } }).webhook.enabled, true);
});

test("missing global config is created and project config overrides channels", () => {
	const project = mkdtempSync(join(tmpdir(), "pi-agent-notify-project-"));
	const projectPath = resolveProjectConfigPath(project);
	mkdirSync(dirname(projectPath), { recursive: true });
	writeFileSync(projectPath, JSON.stringify({ bell: { enabled: false } }), "utf-8");

	const config = readConfigFromDisk(project);
	assert.equal(existsSync(CONFIG_PATH), true);
	assert.equal(config.desktop.enabled, true);
	assert.equal(config.bell.enabled, false);
});

test("old global config self-heals to version 2 without deprecated fields", () => {
	writeFileSync(CONFIG_PATH, JSON.stringify({ enabled: false, enableTts: true, voice: "Zira" }), "utf-8");
	readConfigFromDisk();
	const saved = JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as Record<string, unknown>;
	assert.equal(saved.version, 2);
	assert.equal(saved.enabled, false);
	assert.equal("enableTts" in saved, false);
	assert.equal("voice" in saved, false);
});

test("webhook environment variables override project config", () => {
	process.env.PI_AGENT_NOTIFY_WEBHOOK_ENABLED = "true";
	process.env.PI_AGENT_NOTIFY_WEBHOOK_URL = "https://env.example/hook";
	try {
		const config = readConfigFromDisk();
		assert.equal(config.webhook.enabled, true);
		assert.equal(config.webhook.genericUrl, "https://env.example/hook");
	} finally {
		delete process.env.PI_AGENT_NOTIFY_WEBHOOK_ENABLED;
		delete process.env.PI_AGENT_NOTIFY_WEBHOOK_URL;
	}
});
