import { appendFileSync } from "node:fs";
import { join } from "node:path";

import { CONFIG_DIR, ensureConfigDirectory } from "./config-store.ts";

export const DEBUG_LOG_PATH = join(CONFIG_DIR, "debug.log");

export function writeDebugLog(event: string, details: Record<string, unknown> = {}): void {
	try {
		ensureConfigDirectory();
		appendFileSync(DEBUG_LOG_PATH, `${JSON.stringify({
			timestamp: new Date().toISOString(),
			event,
			...details,
		})}\n`, "utf-8");
	} catch {
		// Debug logging must never affect Pi or notification delivery.
	}
}
