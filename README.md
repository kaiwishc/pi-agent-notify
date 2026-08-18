# pi-agent-notify

> Forked from [MasuRii/pi-smart-voice-notify](https://github.com/MasuRii/pi-smart-voice-notify).

> Receive Pi and OMP notifications through terminal-native notifications, the desktop, or webhooks.

**English** | [简体中文](README.zh-CN.md)

The extension notifies you when Pi or OMP needs your attention through:

- **Desktop notifications**: disabled by default; supports macOS, Windows, and Linux through `node-notifier`.
- **Terminal notifications**: the primary channel, enabled by default; supports iTerm2 (OSC 9), Kitty (OSC 99), Ghostty/WezTerm/Otty (OSC 777), and tmux passthrough.
- **Webhooks**: optional Discord and generic HTTP webhook delivery.

Notifications cover these events:

- The conversation fully settles (`agent_settled` on Pi, `agent_end` on OMP)
- The `ask` tool or another recognized input prompt requests user input
- A permission request from OMP (`tool_approval_requested`), `pi-permission-system`, `@gotgenes/pi-permission-system`, or `@aliou/pi-guardrails` is waiting for approval, including subagent requests forwarded by `@gotgenes/pi-permission-system`
- The agent finishes with an error

## Installation

For OMP:

```bash
omp install https://github.com/kaiwishc/pi-agent-notify
```

For Pi:

```bash
pi install https://github.com/kaiwishc/pi-agent-notify
```

You can also clone the repository into an auto-discovery directory and install its runtime dependencies:

```bash
git clone https://github.com/kaiwishc/pi-agent-notify \
  ~/.omp/agent/extensions/pi-agent-notify
cd ~/.omp/agent/extensions/pi-agent-notify
npm install --omit=dev
```

Use `~/.pi/agent/extensions/pi-agent-notify` for a Pi-only clone. For a project installation, use `.omp/extensions/pi-agent-notify` with OMP or `.pi/extensions/pi-agent-notify` with Pi. Project-level configuration is read only when the project is trusted.

## Default behavior

When Pi or OMP runs in Otty with the Otty integration extension installed, Otty owns agent lifecycle notifications. This extension suppresses duplicate `idle`/`error` terminal and desktop notifications there; questions, permissions, and webhooks remain enabled.

Terminal notifications are sent only in TUI mode. The extension sends only the terminal notification protocol and leaves sound behavior to the terminal. Otty is the exception: because it owns lifecycle notifications but does not provide an audible alert, the extension plays one macOS system alert sound independently of the terminal channel setting.

## Configuration

Global configuration path:

```text
$PI_CODING_AGENT_DIR/extensions/pi-agent-notify/config.json
```

When `PI_CODING_AGENT_DIR` is not set:

- OMP uses:
  ```text
  ~/.omp/agent/extensions/pi-agent-notify/config.json
  ```
- Pi uses:
  ```text
  ~/.pi/agent/extensions/pi-agent-notify/config.json
  ```

`PI_CONFIG_DIR` can override the project configuration directory name. A trusted project can provide:

```text
<project>/.omp/extensions/pi-agent-notify/config.json  # OMP
<project>/.pi/extensions/pi-agent-notify/config.json   # Pi
```

Default configuration:

```json
{
  "version": 4,
  "enabled": true,
  "debug": false,
  "onlyWhenTerminalUnfocused": false,
  "terminal": {
    "enabled": true
  },
  "desktop": {
    "enabled": false,
    "sound": true
  },
  "webhook": {
    "enabled": false,
    "discordUrl": "",
    "genericUrl": "",
    "mentionOnPermission": false,
    "username": "Pi",
    "allowLanWebhook": false
  }
}
```

Debug logging is disabled by default. Set `"debug": true` and run `/notify reload` to write JSON Lines logs to:

```text
$PI_CODING_AGENT_DIR/extensions/pi-agent-notify/debug.log
```

### Webhook environment variables

Secrets such as webhook URLs should be supplied through environment variables:

| Environment variable | Purpose |
|---|---|
| `PI_AGENT_NOTIFY_WEBHOOK_ENABLED` / `WEBHOOK_ENABLED` | Enable or disable webhooks |
| `PI_AGENT_NOTIFY_DISCORD_WEBHOOK_URL` | Discord webhook URL |
| `PI_AGENT_NOTIFY_WEBHOOK_URL` | Generic webhook URL |
| `DISCORD_WEBHOOK_URL` | Compatible Discord URL alias |
| `WEBHOOK_URL` | Compatible generic URL alias |

By default, webhooks accept public HTTP(S) destinations only. The extension blocks localhost, private or reserved addresses, and DNS rebinding, then pins validated DNS addresses for outbound requests. Set `allowLanWebhook: true` only when LAN destinations are explicitly required.

## Commands

| Command | Description |
|---|---|
| `/notify`, `/notify status` | Show the current status |
| `/notify on` | Enable the master switch and save it |
| `/notify off` | Disable the master switch and save it |
| `/notify reload` | Reload configuration from disk |
| `/notify test [idle\|permission\|question\|error]` | Test all currently enabled channels |


## Development

Node.js 24 or newer is required.

```bash
npm install
npm run check
npm pack --dry-run
```

### Architecture

```text
index.ts
src/
├── index.ts                          # Event coordination, deduplication, channels, commands
├── config-store.ts                   # Version 4 global/project/env configuration
├── terminal-notify.ts                # OSC 9/99/777 and tmux passthrough
├── desktop-notify.ts                 # node-notifier desktop delivery
├── webhook.ts                        # Discord/generic webhooks, queue, SSRF protection
├── permission-forwarding-watcher.ts  # Current-session forwarded permissions
├── gotgenes-permission-adapter.ts
├── guardrails-permission-adapter.ts
├── agent-dir.ts
└── types.ts
```

A failure in one notification channel does not block another channel or interrupt the Pi/OMP conversation. The webhook queue is flushed during `session_shutdown`.

## Troubleshooting

### Desktop notifications do not appear

1. Confirm that both `enabled` and `desktop.enabled` are `true`.
2. With the default configuration, ensure the terminal window is unfocused when the event occurs. Terminals that do not report focus automatically fall back to sending notifications.
3. Check whether the operating system permits notifications from the terminal or `node-notifier`.
4. Linux desktop environments require an available notification service.

### Terminal notification or sound is missing

1. Terminal notifications are sent only in Pi/OMP TUI mode.
2. Confirm that `terminal.enabled` is `true`.
3. Allow notifications and sounds in the terminal and operating-system settings.

### Webhooks are not delivered

1. Confirm that `webhook.enabled` is `true` and at least one valid URL is configured.
2. LAN URLs require `allowLanWebhook: true`.
3. Discord URLs must use the standard `/api/webhooks/` endpoint format.

## License

MIT
