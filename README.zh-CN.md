# pi-agent-notify

> Forked from [MasuRii/pi-smart-voice-notify](https://github.com/MasuRii/pi-smart-voice-notify)。

> 通过终端原生通知、桌面通知或 Webhook 接收 Pi/OMP 通知。

[English](README.md) | **简体中文**

扩展会在 Pi 或 OMP 需要用户注意时通过以下方式通知：

- **桌面通知**：默认关闭；通过 `node-notifier` 支持 macOS、Windows、Linux。
- **终端通知**：核心通道，默认开启；自动支持 iTerm2（OSC 9）、Kitty（OSC 99）、Ghostty/WezTerm/Otty（OSC 777）及 tmux passthrough。
- **Webhook**：可选；支持 Discord webhook 与 generic HTTP webhook。

通知覆盖以下场景：

- 对话真正完成（Pi 使用 `agent_settled`，OMP 使用 `agent_end`）
- `ask` 工具或可识别的输入提示请求用户输入
- OMP 的 `tool_approval_requested`，以及 `pi-permission-system`、`@gotgenes/pi-permission-system` 或 `@aliou/pi-guardrails` 的权限请求等待审批，包括 `@gotgenes/pi-permission-system` 转发的子 Agent 请求
- Agent 最终以错误结束

## 安装

OMP：

```bash
omp install https://github.com/kaiwishc/pi-agent-notify
```

Pi：

```bash
pi install https://github.com/kaiwishc/pi-agent-notify
```

也可以将仓库克隆到自动发现目录，并安装运行时依赖：

```bash
git clone https://github.com/kaiwishc/pi-agent-notify \
  ~/.omp/agent/extensions/pi-agent-notify
cd ~/.omp/agent/extensions/pi-agent-notify
npm install --omit=dev
```

仅使用 Pi 时可改用 `~/.pi/agent/extensions/pi-agent-notify`。如需安装到项目中，OMP 使用 `.omp/extensions/pi-agent-notify`，Pi 使用 `.pi/extensions/pi-agent-notify`。项目配置只会在项目被信任时读取。

## 默认行为

在 Otty 中运行 Pi 或 OMP 且已安装 Otty 集成扩展时，Otty 已处理 Agent 生命周期通知；本扩展会抑制重复的 `idle`/`error` 终端和桌面通知。问题、审批及 webhook 不受影响。

终端通知仅在 TUI 模式发送。扩展只发送终端通知协议，是否播放声音完全由终端决定。Otty 是唯一例外：它接管生命周期通知但不提供声音，因此扩展会额外播放一次 macOS 系统提示音，且该补偿音效不受 terminal channel 开关影响。

## 配置

Global 配置路径：

```text
$PI_CODING_AGENT_DIR/extensions/pi-agent-notify/config.json
```

未设置 `PI_CODING_AGENT_DIR` 时：

- OMP 使用：
  ```text
  ~/.omp/agent/extensions/pi-agent-notify/config.json
  ```
- Pi 使用：
  ```text
  ~/.pi/agent/extensions/pi-agent-notify/config.json
  ```

`PI_CONFIG_DIR` 可以覆盖项目配置目录名。受信任项目可使用：

```text
<project>/.omp/extensions/pi-agent-notify/config.json  # OMP
<project>/.pi/extensions/pi-agent-notify/config.json   # Pi
```

默认配置：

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

Debug 日志默认关闭。设置 `"debug": true` 并执行 `/notify reload` 后，将以 JSON Lines 格式写入：

```text
$PI_CODING_AGENT_DIR/extensions/pi-agent-notify/debug.log
```

### Webhook 环境变量

URL 等敏感值建议使用环境变量：

| 环境变量 | 用途 |
|---|---|
| `PI_AGENT_NOTIFY_WEBHOOK_ENABLED` / `WEBHOOK_ENABLED` | 开关 webhook |
| `PI_AGENT_NOTIFY_DISCORD_WEBHOOK_URL` | Discord webhook URL |
| `PI_AGENT_NOTIFY_WEBHOOK_URL` | Generic webhook URL |
| `DISCORD_WEBHOOK_URL` | Discord URL 兼容别名 |
| `WEBHOOK_URL` | Generic URL 兼容别名 |

Webhook 默认只允许 public HTTP(S) 目标。它会阻止 localhost、私有或保留地址和 DNS rebinding，并为请求固定已校验的 DNS 地址。只有明确需要访问 LAN 目标时才应设置 `allowLanWebhook: true`。

## 命令

| 命令 | 说明 |
|---|---|
| `/notify`、`/notify status` | 显示当前状态 |
| `/notify on` | 开启总开关并保存 |
| `/notify off` | 关闭总开关并保存 |
| `/notify reload` | 重新读取配置 |
| `/notify test [idle\|permission\|question\|error]` | 测试当前启用的全部通道 |


## 开发

要求 Node.js 24 或更高版本。

```bash
npm install
npm run check
npm pack --dry-run
```

### 架构

```text
index.ts
src/
├── index.ts                          # 事件协调、去重、三通道分发、命令
├── config-store.ts                   # version 4 的 global/project/env 配置
├── terminal-notify.ts                # OSC 9/99/777 与 tmux passthrough
├── desktop-notify.ts                 # node-notifier 桌面通知
├── webhook.ts                        # Discord/generic webhook、队列与 SSRF 防护
├── permission-forwarding-watcher.ts  # 当前 session 的转发权限请求
├── gotgenes-permission-adapter.ts
├── guardrails-permission-adapter.ts
├── agent-dir.ts
└── types.ts
```

任一通知通道失败都不会阻断其他通道，也不会影响 Pi/OMP 对话。Webhook 队列会在 `session_shutdown` 时 flush。

## 故障排查

### 没有桌面通知

1. 确认 `enabled` 和 `desktop.enabled` 都是 `true`。
2. 默认配置下，确保发送通知时终端窗口不在前台；不支持 focus reporting 的终端会自动回退为继续发送通知。
3. 检查操作系统是否允许终端或 `node-notifier` 发送通知。
4. Linux 桌面环境需要可用的通知服务。

### 没有终端通知或声音

1. 终端通知只在 Pi/OMP TUI 模式发送。
2. 确认 `terminal.enabled` 为 `true`。
3. 在终端与系统设置中允许通知和声音。

### Webhook 没有发送

1. 确认 `webhook.enabled` 为 `true` 且至少配置一个有效 URL。
2. LAN URL 需要 `allowLanWebhook: true`。
3. Discord URL 必须是标准 `/api/webhooks/` 地址。

## License

MIT
