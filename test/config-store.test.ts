import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { resolveConfigDirName, resolvePiAgentDir } from "../src/agent-dir.ts";

const agentDir = mkdtempSync(join(tmpdir(), "pi-agent-notify-config-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
const configStore = await import("../src/config-store.ts");
const debugLog = await import("../src/debug-log.ts");

const { CONFIG_PATH, DEFAULT_CONFIG, normalizeConfig, readConfigFromDisk, resolveProjectConfigPath } = configStore;
const { DEBUG_LOG_PATH, writeDebugLog } = debugLog;

test("version 4 defaults enable terminal and disable desktop notifications", () => {
	assert.deepEqual(DEFAULT_CONFIG, {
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
	});
});

test("channel settings accept defaults and boolean-like values", () => {
	assert.equal(normalizeConfig({}).debug, false);
	assert.equal(normalizeConfig({}).onlyWhenTerminalUnfocused, false);
	assert.equal(normalizeConfig({ onlyWhenTerminalUnfocused: "off" }).onlyWhenTerminalUnfocused, false);
	assert.equal(normalizeConfig({ terminal: { enabled: "on" } }).terminal.enabled, true);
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

test("version 2 bell settings migrate to the terminal channel", () => {
	const config = normalizeConfig({
		version: 2,
		bell: { enabled: true },
		desktop: { enabled: false, sound: false, ottyTaskCompleteSound: true },
	});
	assert.deepEqual(config.terminal, { enabled: true });
	assert.deepEqual(config.desktop, { enabled: false, sound: false });
	assert.equal("bell" in config, false);
	assert.equal("ottyTaskCompleteSound" in config.desktop, false);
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

test("Pi and OMP config paths follow their runtime markers", () => {
	const project = "/repo/project";
	assert.equal(resolveConfigDirName({}, ["node", "/usr/local/bin/pi"]), ".pi");
	assert.equal(resolvePiAgentDir({}, "/home/test", ["node", "/usr/local/bin/pi"]), "/home/test/.pi/agent");
	assert.equal(resolveConfigDirName({}, ["bun", "/path/@oh-my-pi/pi-coding-agent/dist/cli.js"]), ".omp");
	assert.equal(resolvePiAgentDir({}, "/home/test", ["bun", "/path/@oh-my-pi/pi-coding-agent/dist/cli.js"]), "/home/test/.omp/agent");
	assert.equal(resolveProjectConfigPath(project), "/repo/project/.pi/extensions/pi-agent-notify/config.json");
	process.env.PI_CONFIG_DIR = ".omp";
	try {
		assert.equal(resolveProjectConfigPath(project), "/repo/project/.omp/extensions/pi-agent-notify/config.json");
	} finally {
		delete process.env.PI_CONFIG_DIR;
	}
});


test("missing global config is created and project config overrides channels", () => {
	const project = mkdtempSync(join(tmpdir(), "pi-agent-notify-project-"));
	const projectPath = resolveProjectConfigPath(project);
	mkdirSync(dirname(projectPath), { recursive: true });
	writeFileSync(projectPath, JSON.stringify({ terminal: { enabled: true } }), "utf-8");

	const config = readConfigFromDisk(project);
	assert.equal(existsSync(CONFIG_PATH), true);
	assert.equal(config.desktop.enabled, false);
	assert.equal(config.terminal.enabled, true);
});

test("old global config self-heals to version 4 without deprecated fields", () => {
	writeFileSync(CONFIG_PATH, JSON.stringify({ enabled: false, enableTts: true, voice: "Zira" }), "utf-8");
	readConfigFromDisk();
	const saved = JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as Record<string, unknown>;
	assert.equal(saved.version, 4);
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
