export interface TerminalFocusTrackerOptions {
	stdin?: NodeJS.ReadStream;
	stdout?: NodeJS.WriteStream;
}

/** Tracks xterm focus reports (CSI I / CSI O) while Pi owns an interactive terminal. */
export class TerminalFocusTracker {
	private readonly stdin: NodeJS.ReadStream;
	private readonly stdout: NodeJS.WriteStream;
	private focused = false;
	private watching = false;
	private pendingInput = "";
	private readonly onData = (chunk: string | Buffer): void => {
		const value = this.pendingInput + chunk.toString();
		const lastFocused = value.lastIndexOf("\x1b[I");
		const lastBlurred = value.lastIndexOf("\x1b[O");
		if (lastFocused >= 0 || lastBlurred >= 0) this.focused = lastFocused > lastBlurred;
		this.pendingInput = value.slice(-2);
	};

	constructor(options: TerminalFocusTrackerOptions = {}) {
		this.stdin = options.stdin ?? process.stdin;
		this.stdout = options.stdout ?? process.stdout;
	}

	start(): void {
		if (this.watching || !this.stdin.isTTY || !this.stdout.isTTY) return;
		this.watching = true;
		this.focused = false;
		this.pendingInput = "";
		this.stdin.on("data", this.onData);
		this.stdout.write("\x1b[?1004h");
	}

	stop(): void {
		if (!this.watching) return;
		this.watching = false;
		this.pendingInput = "";
		this.stdin.removeListener("data", this.onData);
		this.stdout.write("\x1b[?1004l");
	}

	isFocused(): boolean {
		return this.focused;
	}
}
