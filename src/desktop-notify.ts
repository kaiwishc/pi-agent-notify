import type { NotificationType } from "./types.ts";

export interface DesktopNotificationRequest {
	type: NotificationType;
	message: string;
	sound?: boolean;
}

export interface DesktopNotificationResult {
	success: boolean;
	platform: NodeJS.Platform;
	unsupported?: boolean;
	error?: string;
}

export interface NotifierLike {
	notify(
		options: Record<string, unknown>,
		callback?: (error: Error | null, response?: unknown, metadata?: unknown) => void,
	): void;
}

const APP_NAME = "Pi";

const LINUX_URGENCY: Record<NotificationType, "normal" | "critical"> = {
	idle: "normal",
	permission: "critical",
	question: "normal",
	error: "critical",
};

let notifierPromise: Promise<NotifierLike | null> | null = null;

export function checkDesktopNotificationSupport(platform = process.platform): boolean {
	return platform === "win32" || platform === "darwin" || platform === "linux";
}

export function buildNotifierOptions(
	request: DesktopNotificationRequest,
	platform: NodeJS.Platform = process.platform,
): Record<string, unknown> {
	const options: Record<string, unknown> = {
		title: APP_NAME,
		message: request.message,
		sound: request.sound ?? true,
		wait: false,
		timeout: platform === "linux" ? 0 : false,
	};
	if (platform === "linux") {
		options.urgency = LINUX_URGENCY[request.type];
		options["app-name"] = APP_NAME;
	}
	if (platform === "win32") options.appID = APP_NAME;
	return options;
}

async function loadNotifier(): Promise<NotifierLike | null> {
	if (!notifierPromise) {
		notifierPromise = import("node-notifier")
			.then((module): NotifierLike | null => {
				const candidate = (module.default ?? module) as { notify?: NotifierLike["notify"] };
				return typeof candidate.notify === "function" ? { notify: candidate.notify.bind(candidate) } : null;
			})
			.catch(() => null);
	}
	return notifierPromise;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export async function sendDesktopNotification(
	request: DesktopNotificationRequest,
	notifierOverride?: NotifierLike,
	platform: NodeJS.Platform = process.platform,
): Promise<DesktopNotificationResult> {
	if (!checkDesktopNotificationSupport(platform)) {
		return { success: false, platform, unsupported: true };
	}
	const notifier = notifierOverride ?? await loadNotifier();
	if (!notifier) return { success: false, platform, error: "node-notifier is unavailable." };

	return new Promise((resolve) => {
		let settled = false;
		const finish = (result: DesktopNotificationResult): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			resolve(result);
		};
		const timeout = setTimeout(() => finish({ success: true, platform }), 1_200);
		try {
			notifier.notify(buildNotifierOptions(request, platform), (error) => {
				finish(error
					? { success: false, platform, error: errorMessage(error) }
					: { success: true, platform });
			});
		} catch (error) {
			finish({ success: false, platform, error: errorMessage(error) });
		}
	});
}
