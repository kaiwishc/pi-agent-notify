export interface TerminalNotificationRequest {
	title: string;
	message: string;
}

interface TerminalEnvironment {
	[name: string]: string | undefined;
}

export function wrapForTmux(sequence: string, env: TerminalEnvironment = process.env): string {
	if (!env.TMUX) return sequence;
	return `\x1bPtmux;${sequence.replace(/\x1b/g, "\x1b\x1b")}\x1b\\`;
}

export function createTerminalNotificationSequence(
	request: TerminalNotificationRequest,
	env: TerminalEnvironment = process.env,
): string {
	const title = request.title.replace(/[;\x07\x1b]/g, "");
	const message = request.message.replace(/[;\x07\x1b]/g, "");
	let sequence: string;

	if (env.KITTY_WINDOW_ID) {
		sequence = `\x1b]99;i=pi:d=0;${title}\x1b\\\x1b]99;i=pi:p=body;${message}\x1b\\`;
	} else if (env.TERM_PROGRAM === "iTerm.app" || env.ITERM_SESSION_ID) {
		sequence = `\x1b]9;${message}\x1b\\`;
	} else {
		sequence = `\x1b]777;notify;${title};${message}\x1b\\`;
	}

	return wrapForTmux(sequence, env);
}

export function sendTerminalNotification(
	request: TerminalNotificationRequest,
	write: (value: string) => unknown = (value) => process.stderr.write(value),
	env: TerminalEnvironment = process.env,
): void {
	write(createTerminalNotificationSequence(request, env));
}
