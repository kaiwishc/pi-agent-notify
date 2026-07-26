import { existsSync, readdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { basename, join } from "node:path";

import { resolvePiAgentDir } from "./agent-dir.ts";

const ROOT = join(resolvePiAgentDir(), "sessions", "permission-forwarding");
const REQUEST_TIMEOUT_MS = 10 * 60 * 1_000;
const RESCAN_INTERVAL_MS = 1_500;

export interface ForwardedPermissionRequestEvent {
	source: "primary";
	requestId: string;
	requesterAgentName: string | null;
	filePath: string;
}

export interface ForwardedPermissionResolutionEvent extends ForwardedPermissionRequestEvent {
	reason: "request_removed" | "watch_disabled" | "watcher_stopped";
}

export interface PermissionForwardingWatcherConfig {
	enabled: boolean;
	targetSessionId?: string | null;
}

export interface PermissionForwardingWatcherOptions {
	onRequest: (event: ForwardedPermissionRequestEvent) => void;
	onResolve: (event: ForwardedPermissionResolutionEvent) => void;
	permissionForwardingRootDir?: string;
}

interface RequestFile {
	id: string;
	createdAt: number;
	targetSessionId: string;
	requesterAgentName: string;
}

function normalizedString(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readRequest(path: string): RequestFile | null {
	try {
		const value = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
		const id = normalizedString(value.id);
		const targetSessionId = normalizedString(value.targetSessionId);
		if (!id || !targetSessionId || typeof value.createdAt !== "number"
			|| typeof value.requesterAgentName !== "string") return null;
		return { id, targetSessionId, createdAt: value.createdAt, requesterAgentName: value.requesterAgentName };
	} catch {
		return null;
	}
}

export class PermissionForwardingWatcher {
	private readonly root: string;
	private readonly onRequest: PermissionForwardingWatcherOptions["onRequest"];
	private readonly onResolve: PermissionForwardingWatcherOptions["onResolve"];
	private config: PermissionForwardingWatcherConfig = { enabled: false, targetSessionId: null };
	private watchers: FSWatcher[] = [];
	private timer: NodeJS.Timeout | null = null;
	private active = new Map<string, ForwardedPermissionRequestEvent>();

	public constructor(options: PermissionForwardingWatcherOptions) {
		this.root = options.permissionForwardingRootDir ?? ROOT;
		this.onRequest = options.onRequest;
		this.onResolve = options.onResolve;
	}

	public startWatching(config: PermissionForwardingWatcherConfig): void {
		const previousSession = normalizedString(this.config.targetSessionId);
		const nextSession = normalizedString(config.targetSessionId);
		if (previousSession !== nextSession) this.deactivate("watch_disabled");
		this.config = { enabled: config.enabled, targetSessionId: nextSession };
		if (!config.enabled || !nextSession) {
			this.deactivate("watch_disabled");
			return;
		}
		this.openWatchers();
		this.scan();
		if (!this.timer) {
			this.timer = setInterval(() => this.scan(), RESCAN_INTERVAL_MS);
			this.timer.unref?.();
		}
	}

	public restart(config: PermissionForwardingWatcherConfig): void {
		this.startWatching(config);
	}

	public stop(): void {
		this.deactivate("watcher_stopped");
		this.config = { enabled: false, targetSessionId: null };
	}

	private sessionDirectories(): { requests: string; responses: string } | null {
		const sessionId = normalizedString(this.config.targetSessionId);
		if (!sessionId) return null;
		const root = join(this.root, "sessions", encodeURIComponent(sessionId));
		return { requests: join(root, "requests"), responses: join(root, "responses") };
	}

	private openWatchers(): void {
		if (this.watchers.length > 0) return;
		const directories = this.sessionDirectories();
		if (!directories) return;
		for (const path of [directories.requests, directories.responses]) {
			if (!existsSync(path)) continue;
			try {
				const watcher = watch(path, { persistent: false }, () => this.scan());
				watcher.on("error", () => watcher.close());
				this.watchers.push(watcher);
			} catch {
				// The interval scan remains as a portable fallback.
			}
		}
	}

	private scan(): void {
		if (!this.config.enabled) return;
		const directories = this.sessionDirectories();
		const sessionId = normalizedString(this.config.targetSessionId);
		if (!directories || !sessionId || !existsSync(directories.requests)) return;
		this.openWatchers();
		const seen = new Set<string>();
		let files: string[];
		try {
			files = readdirSync(directories.requests);
		} catch {
			return;
		}
		for (const file of files) {
			if (!file.endsWith(".json")) continue;
			const path = join(directories.requests, file);
			const request = readRequest(path);
			if (!request || basename(path) !== `${request.id}.json` || request.targetSessionId !== sessionId
				|| Date.now() - request.createdAt >= REQUEST_TIMEOUT_MS
				|| existsSync(join(directories.responses, `${request.id}.json`))) continue;
			seen.add(request.id);
			if (!this.active.has(request.id)) {
				const event: ForwardedPermissionRequestEvent = {
					source: "primary",
					requestId: request.id,
					requesterAgentName: normalizedString(request.requesterAgentName),
					filePath: path,
				};
				this.active.set(request.id, event);
				this.onRequest(event);
			}
		}
		for (const [id, event] of this.active) {
			if (!seen.has(id)) {
				this.active.delete(id);
				this.onResolve({ ...event, reason: "request_removed" });
			}
		}
	}

	private deactivate(reason: ForwardedPermissionResolutionEvent["reason"]): void {
		for (const watcher of this.watchers) watcher.close();
		this.watchers = [];
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		for (const event of this.active.values()) this.onResolve({ ...event, reason });
		this.active.clear();
	}
}
