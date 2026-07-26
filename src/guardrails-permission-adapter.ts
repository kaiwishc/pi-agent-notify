import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { PermissionAdapterDependencies } from "./gotgenes-permission-adapter.ts";

function toRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null;
}

function readPromptId(payload: Record<string, unknown>): string | null {
	const prompt = toRecord(payload.prompt);
	return typeof prompt?.id === "string" && prompt.id.trim() ? prompt.id.trim() : null;
}

export function registerGuardrailsPermissionEvents(
	pi: ExtensionAPI,
	dependencies: PermissionAdapterDependencies,
): void {
	pi.events.on("guardrails:prompt:opened", (payload: unknown) => {
		const event = toRecord(payload);
		if (!event || event.source !== "guardrails") return;
		const prompt = toRecord(event.prompt);
		const context = toRecord(event.context);
		const requestId = readPromptId(event);
		if (!requestId || (prompt?.kind !== "confirmation" && prompt?.kind !== "permission")) return;
		dependencies.onRequest({
			source: "guardrails",
			requestId,
			toolCallId: typeof context?.toolCallId === "string" ? context.toolCallId : undefined,
		});
	});

	pi.events.on("guardrails:prompt:closed", (payload: unknown) => {
		const event = toRecord(payload);
		if (!event || event.source !== "guardrails") return;
		const requestId = readPromptId(event);
		if (requestId) dependencies.onResolve({ source: "guardrails", requestId });
	});
}
