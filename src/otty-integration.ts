import { existsSync } from "node:fs";
import { join } from "node:path";

import { resolvePiAgentDir } from "./agent-dir.ts";

interface Environment {
	[name: string]: string | undefined;
}

export function isOttyIntegrationActive(
	env: Environment = process.env,
	integrationExists: (path: string) => boolean = existsSync,
): boolean {
	const isOtty = env.TERM_PROGRAM?.toLowerCase() === "otty"
		|| env.CW_TERM?.toLowerCase() === "otty"
		|| Boolean(env.OTTY_PANE_ID);
	if (!isOtty) return false;

	return integrationExists(join(resolvePiAgentDir(env), "extensions", "otty-integration.ts"));
}
