# pi-agent-notify

> 通过桌面通知、终端 BEL 或 Webhook 接收 Pi 通知。

[English](README.md) | **简体中文**

扩展会在 Pi 需要用户注意时通过以下方式通知：

- **桌面通知**：核心通道，默认开启；通过 `node-notifier` 支持 macOS、Windows、Linux。
- **终端 BEL**：默认关闭；开启后向 TUI 输出标准 `\x07`，由终端决定是否播放 audible bell。
- **Webhook**：可选；支持 Discord webhook 与 generic HTTP webhook。

通知覆盖以下场景：

- 对话真正完成（`agent_settled`）
- 问题工具或可识别的输入提示请求用户输入
- `pi-permission-system`、`@gotgenes/pi-permission-system` 或 `@aliou/pi-guardrails` 有权限请求等待审批，包括 `@gotgenes/pi-permission-system` 转发的子 Agent 请求
- Agent 最终以错误结束

## 安装

```bash
pi install https://github.com/kaiwishc/pi-agent-notify
```

也可以将仓库克隆到 Pi 自动发现目录，并安装运行时依赖：

```bash
git clone https://github.com/kaiwishc/pi-agent-notify \
  ~/.pi/agent/extensions/pi-agent-notify
cd ~/.pi/agent/extensions/pi-agent-notify
npm install --omit=dev
```

如需安装到项目中，请改用 `.pi/extensions/pi-agent-notify`。项目配置只会在项目被信任时读取。

## 默认行为

桌面通知默认开启。终端 BEL 和 Webhook 默认关闭，需要显式开启后才发送。

BEL 仅在 `ctx.mode === "tui"` 时输出，避免污染 RPC、JSON 和 print 输出；这些模式仍可发送桌面通知和 webhook。终端未响铃时，请检查终端自身的 audible bell 设置。

## 配置

Global 配置路径：

```text
$PI_CODING_AGENT_DIR/extensions/pi-agent-notify/config.json
```

未设置 `PI_CODING_AGENT_DIR` 时默认为：

```text
~/.pi/agent/extensions/pi-agent-notify/config.json
```

受信任项目可使用只读覆盖配置：

```text
<project>/.pi/extensions/pi-agent-notify/config.json
```

默认配置：

```json
{
  "version": 2,
  "enabled": true,
  "debug": false,
  "desktop": {
    "enabled": true,
    "sound": true
  },
  "bell": {
    "enabled": false
  },
  "webhook": {
    "enabled": false,
    "discordUrl": "",
    "genericUrl": "",
    "mentionOnPermission": false,
    "username": "PI",
    "allowLanWebhook": false
  }
}
```

Debug 日志默认关闭。设置 `"debug": true` 并执行 `/notify reload` 后，将以 JSON Lines 格式写入：

```text
~/.pi/agent/extensions/pi-agent-notify/debug.log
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
├── config-store.ts                   # version 2 的 global/project/env 配置
├── desktop-notify.ts                 # node-notifier 桌面通知
├── webhook.ts                        # Discord/generic webhook、队列与 SSRF 防护
├── permission-forwarding-watcher.ts  # 当前 session 的转发权限请求
├── gotgenes-permission-adapter.ts
├── guardrails-permission-adapter.ts
├── agent-dir.ts
└── types.ts
```

任一通知通道失败都不会阻断其他通道，也不会影响 Pi 对话。Webhook 队列会在 `session_shutdown` 时 flush。

## 故障排查

### 没有桌面通知

1. 确认 `enabled` 和 `desktop.enabled` 都是 `true`。
2. 检查操作系统是否允许终端或 `node-notifier` 发送通知。
3. Linux 桌面环境需要可用的通知服务。

### 没有 BEL 声音

1. BEL 只在 Pi TUI 模式输出。
2. 确认 `bell.enabled` 为 `true`。
3. 在终端设置中开启 audible bell；部分终端会把 BEL 显示为视觉提示。

### Webhook 没有发送

1. 确认 `webhook.enabled` 为 `true` 且至少配置一个有效 URL。
2. LAN URL 需要 `allowLanWebhook: true`。
3. Discord URL 必须是标准 `/api/webhooks/` 地址。

## License

MIT
