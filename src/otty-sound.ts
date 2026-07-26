import { spawn } from "node:child_process";

/** Otty owns lifecycle notifications but does not currently provide an audible alert. */
export function playOttyNotificationSound(
	onError: (error: Error) => void = () => {},
	platform: NodeJS.Platform = process.platform,
	spawnProcess: typeof spawn = spawn,
): boolean {
	if (platform !== "darwin") return false;
	try {
		const child = spawnProcess("osascript", ["-e", "beep 1"], {
			stdio: "ignore",
			detached: true,
		});
		child.on("error", onError);
		child.unref();
		return true;
	} catch (error) {
		onError(error instanceof Error ? error : new Error(String(error)));
		return false;
	}
}
