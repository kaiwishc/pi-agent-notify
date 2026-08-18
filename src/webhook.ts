import { lookup as lookupDns } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, type Dispatcher } from "undici";

import type { NotificationType } from "./types.ts";
import { writeDebugLog } from "./debug-log.ts";

export type WebhookFetch = typeof fetch;
export type WebhookDnsLookup = (hostname: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;

export interface WebhookEvent {
	type: NotificationType;
	title: string;
	message: string;
	projectName?: string;
	mention?: boolean;
}

export interface WebhookConfig {
	enabled: boolean;
	debug?: boolean;
	discordWebhookUrl?: string;
	genericWebhookUrl?: string;
	discordUsername?: string;
	allowLanWebhook?: boolean;
	// Test seams; runtime callers use the fixed defaults below.
	minIntervalMs?: number;
	maxRetries?: number;
	requestTimeoutMs?: number;
	dnsLookup?: WebhookDnsLookup;
	fetch?: WebhookFetch;
}

export interface WebhookDispatchResult {
	queued: number;
	skipped: boolean;
}

type Provider = "discord" | "generic";
interface Target { provider: Provider; url: string }
interface QueueItem { target: Target; event: WebhookEvent }
interface Destination { allowed: boolean; dispatcher?: Dispatcher }

const DEFAULT_MIN_INTERVAL_MS = 1_500;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_RETRY_DELAY_MS = 700;
const MAX_QUEUE_SIZE = 100;
const DISCORD_HOSTS = new Set(["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"]);

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function defaultDnsLookup(hostname: string): Promise<Array<{ address: string; family: 4 | 6 }>> {
	const addresses = await lookupDns(hostname, { all: true, verbatim: true });
	return addresses.filter(
		(entry): entry is { address: string; family: 4 | 6 } => entry.family === 4 || entry.family === 6,
	);
}

function normalizeHostname(hostname: string): string {
	return hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
}

function isPrivateIPv4(address: string): boolean {
	const parts = address.split(".").map(Number);
	if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
	const [a = 0, b = 0] = parts;
	return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
		|| (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
		|| (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

function isPrivateIPv6(address: string): boolean {
	const value = address.toLowerCase();
	if (value === "::" || value === "::1") return true;
	const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
	if (mapped) return isPrivateIPv4(mapped);
	return value.startsWith("fc") || value.startsWith("fd") || /^fe[89ab]/.test(value) || value.startsWith("ff");
}

function isPrivateAddress(address: string): boolean {
	const family = isIP(address);
	return family === 4 ? isPrivateIPv4(address) : family === 6 ? isPrivateIPv6(address) : true;
}

function isInternalHostname(hostname: string): boolean {
	const value = normalizeHostname(hostname);
	return value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local")
		|| value.endsWith(".internal") || value.endsWith(".lan") || value.endsWith(".home.arpa");
}

export function isWebhookUrlAllowed(value: string, allowLan = false): boolean {
	try {
		const parsed = new URL(value);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
		if (allowLan) return true;
		const hostname = normalizeHostname(parsed.hostname);
		return !isInternalHostname(hostname) && (isIP(hostname) === 0 || !isPrivateAddress(hostname));
	} catch {
		return false;
	}
}

function isDiscordUrl(value: string): boolean {
	try {
		const parsed = new URL(value);
		return DISCORD_HOSTS.has(parsed.hostname.toLowerCase()) && parsed.pathname.includes("/api/webhooks/");
	} catch {
		return false;
	}
}

function createPinnedDispatcher(hostname: string, addresses: Array<{ address: string; family: 4 | 6 }>): Dispatcher {
	const expected = normalizeHostname(hostname);
	return new Agent({
		connect: {
			lookup: (lookupHostname: string, options: unknown, callback: (...args: unknown[]) => void): void => {
				if (normalizeHostname(lookupHostname) !== expected) {
					callback(new Error("Webhook DNS pinning rejected an unexpected host."));
					return;
				}
				const all = Boolean(options && typeof options === "object" && "all" in options && (options as { all?: boolean }).all);
				if (all) {
					callback(null, addresses);
					return;
				}
				const family = options && typeof options === "object" && "family" in options
					? (options as { family?: unknown }).family
					: options;
				const selected = addresses.find((entry) => entry.family === family) ?? addresses[0]!;
				callback(null, selected.address, selected.family);
			},
		},
	} as never);
}

async function validateDestination(
	url: string,
	allowLan: boolean,
	dnsLookup: WebhookDnsLookup,
): Promise<Destination> {
	if (!isWebhookUrlAllowed(url, allowLan)) return { allowed: false };
	const parsed = new URL(url);
	const hostname = normalizeHostname(parsed.hostname);
	if (isIP(hostname)) {
		return {
			allowed: true,
			dispatcher: createPinnedDispatcher(hostname, [{
				address: hostname,
				family: isIP(hostname) as 4 | 6,
			}]),
		};
	}
	try {
		const addresses = await dnsLookup(hostname);
		if (addresses.length === 0 || (!allowLan && addresses.some((entry) => isPrivateAddress(entry.address)))) {
			return { allowed: false };
		}
		return { allowed: true, dispatcher: createPinnedDispatcher(hostname, addresses) };
	} catch {
		return { allowed: false };
	}
}

function discordPayload(event: WebhookEvent, username: string): unknown {
	const colors: Record<NotificationType, number> = {
		idle: 0x2ecc71,
		permission: 0xf39c12,
		question: 0x3498db,
		error: 0xe74c3c,
	};
	return {
		username,
		content: event.mention ? "@everyone" : undefined,
		embeds: [{
			title: event.title,
			description: event.message,
			color: colors[event.type],
			timestamp: new Date().toISOString(),
			fields: event.projectName ? [{ name: "Project", value: event.projectName, inline: true }] : undefined,
			footer: { text: "pi-agent-notify" },
		}],
	};
}

function genericPayload(event: WebhookEvent): unknown {
	return {
		event: event.type,
		title: event.title,
		message: event.message,
		projectName: event.projectName,
		timestamp: new Date().toISOString(),
	};
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(new Error("Aborted"));
		const onAbort = (): void => {
			clearTimeout(timer);
			reject(new Error("Aborted"));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

async function delayUnlessAborted(ms: number, signal?: AbortSignal): Promise<boolean> {
	try {
		await abortableDelay(ms, signal);
		return true;
	} catch {
		return false;
	}
}

export class WebhookService {
	private config: WebhookConfig;
	private queue: QueueItem[] = [];
	private processingPromise: Promise<void> | null = null;
	private lastSentAt = new Map<string, number>();

	public constructor(config: WebhookConfig) {
		this.config = { ...config };
	}

	public applyWebhookConfig(config: WebhookConfig): void {
		this.config = { ...config };
	}

	public isEnabled(): boolean {
		return this.config.enabled && this.targets().length > 0;
	}

	public dispatch(event: WebhookEvent): WebhookDispatchResult {
		if (!this.isEnabled()) return { queued: 0, skipped: true };
		const targets = this.targets();
		for (const target of targets) {
			if (this.queue.length >= MAX_QUEUE_SIZE) this.queue.shift();
			this.queue.push({ target, event });
		}
		queueMicrotask(() => void this.processQueue());
		return { queued: targets.length, skipped: targets.length === 0 };
	}

	public async flush(signal?: AbortSignal): Promise<void> {
		await this.processQueue(signal);
	}

	public getQueueSize(): number {
		return this.queue.length;
	}

	private targets(): Target[] {
		const targets: Target[] = [];
		const allowLan = this.config.allowLanWebhook === true;
		if (this.config.discordWebhookUrl && isDiscordUrl(this.config.discordWebhookUrl)
			&& isWebhookUrlAllowed(this.config.discordWebhookUrl, allowLan)) {
			targets.push({ provider: "discord", url: this.config.discordWebhookUrl });
		}
		if (this.config.genericWebhookUrl && isWebhookUrlAllowed(this.config.genericWebhookUrl, allowLan)) {
			targets.push({ provider: "generic", url: this.config.genericWebhookUrl });
		}
		return targets;
	}

	private async processQueue(signal?: AbortSignal): Promise<void> {
		if (this.processingPromise) {
			await this.processingPromise;
			if (this.queue.length > 0 && !signal?.aborted) await this.processQueue(signal);
			return;
		}
		const work = (async () => {
			while (this.queue.length > 0 && !signal?.aborted) {
				const item = this.queue.shift();
				if (item) await this.sendWithRetry(item, signal);
			}
			if (signal?.aborted) this.queue.length = 0;
		})();
		this.processingPromise = work;
		try {
			await work;
		} finally {
			if (this.processingPromise === work) this.processingPromise = null;
		}
	}

	private async sendWithRetry(item: QueueItem, signal?: AbortSignal): Promise<void> {
		const retries = Math.max(0, this.config.maxRetries ?? DEFAULT_MAX_RETRIES);
		for (let attempt = 0; attempt <= retries && !signal?.aborted; attempt += 1) {
			const minInterval = Math.max(0, this.config.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
			const wait = (this.lastSentAt.get(item.target.url) ?? 0) + minInterval - Date.now();
			if (wait > 0 && !await delayUnlessAborted(wait, signal)) return;

			const response = await this.sendOnce(item, signal);
			if (response.ok) return;
			if (response.status !== 408 && response.status !== 429 && response.status < 500) return;
			if (attempt >= retries) return;

			const retryAfterSeconds = response.status === 429
				? Number.parseFloat(response.headers.get("Retry-After") ?? "0")
				: 0;
			const retryAfterMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
				? retryAfterSeconds * 1_000
				: 0;
			const delayMs = Math.max(DEFAULT_RETRY_DELAY_MS * 2 ** attempt, retryAfterMs);
			if (!await delayUnlessAborted(delayMs, signal)) return;
		}
	}

	private logSend(event: string, details: Record<string, unknown>): void {
		if (this.config.debug !== true) return;
		writeDebugLog(event, details);
	}

	private async sendOnce(item: QueueItem, signal?: AbortSignal): Promise<Response> {
		const destination = await validateDestination(
			item.target.url,
			this.config.allowLanWebhook === true,
			this.config.dnsLookup ?? defaultDnsLookup,
		);
		if (!destination.allowed) {
			this.logSend("webhook_send_skipped", { url: item.target.url, reason: "not_allowed" });
			return new Response(null, { status: 400 });
		}

		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), this.config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS);
		const abort = (): void => controller.abort();
		signal?.addEventListener("abort", abort, { once: true });
		this.lastSentAt.set(item.target.url, Date.now());
		try {
			const init: RequestInit & { dispatcher?: Dispatcher } = {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(item.target.provider === "discord"
					? discordPayload(item.event, this.config.discordUsername ?? "Pi")
					: genericPayload(item.event)),
				signal: controller.signal,
			};
			if (destination.dispatcher) init.dispatcher = destination.dispatcher;
			this.logSend("webhook_send_start", { url: item.target.url, provider: item.target.provider });
			const response = await (this.config.fetch ?? fetch)(item.target.url, init);
			this.logSend("webhook_send_status", {
				url: item.target.url,
				provider: item.target.provider,
				status: response.status,
				statusText: response.statusText,
			});
			return response;
		} catch (error) {
			this.logSend("webhook_send_error", {
				url: item.target.url,
				provider: item.target.provider,
				error: errorMessage(error),
			});
			return new Response(errorMessage(error), { status: 599 });
		} finally {
			clearTimeout(timeout);
			signal?.removeEventListener("abort", abort);
			const dispatcher = destination.dispatcher;
			if (typeof dispatcher?.close === "function") {
				await Promise.resolve(dispatcher.close()).catch(() => undefined);
			}
		}
	}
}

export function createWebhookService(config: WebhookConfig): WebhookService {
	return new WebhookService(config);
}
