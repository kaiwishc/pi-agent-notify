import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface PermissionRequest {
	source: string;
	requestId: string;
	toolCallId?: string;
}

export interface PermissionAdapterDependencies {
	onRequest: (request: PermissionRequest) => void;
	onResolve: (request: PermissionRequest) => void;
}

function toRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null;
}

export function registerGotgenesPermissionEvents(
	pi: ExtensionAPI,
	dependencies: PermissionAdapterDependencies,
): void {
	pi.events.on("permissions:ui_prompt", (payload: unknown) => {
		const event = toRecord(payload);
		if (!event || typeof event.requestId !== "string" || typeof event.message !== "string") return;
		dependencies.onRequest({
			source: "gotgenes",
			requestId: event.requestId,
			toolCallId: typeof event.toolCallId === "string" ? event.toolCallId : undefined,
		});
	});

	pi.events.on("permissions:decision", (payload: unknown) => {
		const event = toRecord(payload);
		if (!event || typeof event.requestId !== "string"
			|| (event.decision !== "allow" && event.decision !== "deny")) return;
		dependencies.onResolve({
			source: "gotgenes",
			requestId: event.requestId,
			toolCallId: typeof event.toolCallId === "string" ? event.toolCallId : undefined,
		});
	});
}
