export type NotificationType = "idle" | "permission" | "question" | "error";
export type NotifyLevel = "info" | "warning" | "error";

export interface ChannelConfig {
	enabled: boolean;
}

export interface DesktopSettingsConfig extends ChannelConfig {
	sound: boolean;
}

export interface WebhookSettingsConfig {
	enabled: boolean;
	discordUrl: string;
	genericUrl: string;
	mentionOnPermission: boolean;
	username: string;
	allowLanWebhook: boolean;
}

export interface NotifyConfig {
	version: 4;
	enabled: boolean;
	debug: boolean;
	onlyWhenTerminalUnfocused: boolean;
	terminal: ChannelConfig;
	desktop: DesktopSettingsConfig;
	webhook: WebhookSettingsConfig;
}
