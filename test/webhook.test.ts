import assert from "node:assert/strict";
import test from "node:test";

import { createWebhookService, isWebhookUrlAllowed } from "../src/webhook.ts";

test("webhook URL policy blocks private targets unless LAN is allowed", () => {
	for (const url of [
		"http://localhost/hook",
		"http://127.0.0.1/hook",
		"http://10.0.0.2/hook",
		"http://192.168.1.2/hook",
		"http://service.internal/hook",
	]) assert.equal(isWebhookUrlAllowed(url), false, url);
	assert.equal(isWebhookUrlAllowed("http://192.168.1.2/hook", true), true);
	assert.equal(isWebhookUrlAllowed("https://example.com/hook"), true);
});

test("URL-less or blocked webhook does not enable", () => {
	assert.equal(createWebhookService({ enabled: true }).isEnabled(), false);
	assert.equal(createWebhookService({
		enabled: true,
		genericWebhookUrl: "http://127.0.0.1/hook",
	}).isEnabled(), false);
});

test("generic webhook pins DNS and sends JSON", async () => {
	const calls: Array<{ url: string; init: RequestInit & { dispatcher?: unknown } }> = [];
	const service = createWebhookService({
		enabled: true,
		genericWebhookUrl: "https://example.com/hook",
		minIntervalMs: 0,
		maxRetries: 0,
		dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
		fetch: async (url, init) => {
			calls.push({ url: String(url), init: init as RequestInit & { dispatcher?: unknown } });
			return new Response(null, { status: 204 });
		},
	});
	assert.deepEqual(service.dispatch({ type: "idle", title: "Done", message: "Finished" }), {
		queued: 1,
		skipped: false,
	});
	await service.flush();
	assert.equal(calls.length, 1);
	assert.equal(typeof (calls[0]?.init.dispatcher as { dispatch?: unknown })?.dispatch, "function");
	assert.match(String(calls[0]?.init.body), /"event":"idle"/);
});

test("DNS rebinding to a private address is blocked", async () => {
	let called = false;
	const service = createWebhookService({
		enabled: true,
		genericWebhookUrl: "https://example.com/hook",
		minIntervalMs: 0,
		maxRetries: 0,
		dnsLookup: async () => [{ address: "10.0.0.5", family: 4 }],
		fetch: async () => {
			called = true;
			return new Response(null, { status: 204 });
		},
	});
	service.dispatch({ type: "error", title: "Error", message: "Failed" });
	await service.flush();
	assert.equal(called, false);
});

test("Discord webhook uses embed payload", async () => {
	let body = "";
	const service = createWebhookService({
		enabled: true,
		discordWebhookUrl: "https://discord.com/api/webhooks/123/token",
		discordUsername: "Pi Notify",
		minIntervalMs: 0,
		maxRetries: 0,
		dnsLookup: async () => [{ address: "162.159.128.233", family: 4 }],
		fetch: async (_url, init) => {
			body = String(init?.body);
			return new Response(null, { status: 204 });
		},
	});
	service.dispatch({ type: "permission", title: "Approve", message: "Waiting", mention: true });
	await service.flush();
	assert.match(body, /"embeds"/);
	assert.match(body, /@everyone/);
});
