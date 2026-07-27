import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import {
	ProxyAgent,
	fetch as undiciFetch,
	getGlobalDispatcher,
	setGlobalDispatcher,
} from "undici";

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

test("IP webhook bypasses a global proxy with its pinned dispatcher", async () => {
	let received = "";
	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
		request.on("end", () => {
			received = Buffer.concat(chunks).toString("utf8");
			response.writeHead(204);
			response.end();
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	assert.ok(address && typeof address === "object");
	const previousDispatcher = getGlobalDispatcher();
	const proxy = new ProxyAgent("http://127.0.0.1:1");
	setGlobalDispatcher(proxy);
	try {
		const service = createWebhookService({
			enabled: true,
			genericWebhookUrl: `http://127.0.0.1:${address.port}/hook`,
			allowLanWebhook: true,
			minIntervalMs: 0,
			maxRetries: 0,
			requestTimeoutMs: 1_000,
			fetch: undiciFetch,
		});
		service.dispatch({ type: "idle", title: "Done", message: "Finished" });
		await service.flush();
		assert.match(received, /"event":"idle"/);
	} finally {
		setGlobalDispatcher(previousDispatcher);
		await proxy.close();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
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
