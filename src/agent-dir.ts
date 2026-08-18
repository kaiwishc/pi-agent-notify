import { homedir } from "node:os";
import { basename, join } from "node:path";

const PI_AGENT_DIR_ENV_VAR = "PI_CODING_AGENT_DIR";
const PI_CONFIG_DIR_ENV_VAR = "PI_CONFIG_DIR";
const DEFAULT_CONFIG_DIR = ".pi";
const OMP_CONFIG_DIR = ".omp";

export interface AgentDirEnvironment {
	[name: string]: string | undefined;
}

export function resolveConfigDirName(
	env: AgentDirEnvironment = process.env,
	argv: readonly string[] = process.argv,
): string {
	const configuredDir = env[PI_CONFIG_DIR_ENV_VAR]?.trim();
	if (configuredDir) return configuredDir;
	return argv.some((value) => value.includes("@oh-my-pi/pi-coding-agent") || basename(value) === "omp")
		? OMP_CONFIG_DIR
		: DEFAULT_CONFIG_DIR;
}

function expandHomeDirectory(configuredDir: string, homeDirectory: string): string {
	if (configuredDir === "~") {
		return homeDirectory;
	}

	if (configuredDir.startsWith("~/") || configuredDir.startsWith("~\\")) {
		return join(homeDirectory, configuredDir.slice(2));
	}

	return configuredDir;
}

export function resolvePiAgentDir(
	env: AgentDirEnvironment = process.env,
	homeDirectory = homedir(),
	argv: readonly string[] = process.argv,
): string {
	const configuredDir = env[PI_AGENT_DIR_ENV_VAR];
	if (!configuredDir) {
		return join(homeDirectory, resolveConfigDirName(env, argv), "agent");
	}

	return expandHomeDirectory(configuredDir, homeDirectory);
}
