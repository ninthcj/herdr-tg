# herdr-tg

[English](README.md)

零外部依赖、跨平台的 [`herdr-core`](https://herdr.dev)（`hc`）与 `herdr-app` **Telegram 话题群（Forum Topics）桥接工具**。

无需暴露公网端口、无需云端中继，在手机 Telegram 里以 **1 个 Herdr 终端 = 1 个独立话题** 的方式随时查看并指挥多路并行 AI Coding Agent（`agy`、`omp`、`pi`、`claude`、`codex`、`gemini` 或普通 shell）。

## 核心特性

- **公网零暴露，酒店 Wi-Fi / 严格 NAT 必通**：纯出站长轮询 Telegram Bot API，无需配路由器、SSH 端口转发或 VPN。
- **与 Herdr 1:1 严格同步，不串台、不留僵尸话题**：按 `address:created_ms` 唯一标识每个终端实例；Herdr 里关闭或替换对话后，自动清理对应 Telegram 话题。
- **只推增量正文，永不粗暴截断**：自动剥离 ANSI 转义码与底部 TUI 输入框/计时器状态栏，基于末尾锚点只推送本轮新增内容；长回复按行自动拆成多条完整发送。
- **不打扰的智能通知（`/notify auto`）**：电脑端发起的对话默认**无声静默同步**（`disable_notification: true`）；仅手机端主动发起的提问收到回复时响铃，出门时可用 `/notify on` 一键开启全量提醒。
- **手机端直接新建与关闭对话**：`/new` 直接在 `herdr-app` 中新开 Tab（默认 Home 目录，支持指定任意目录），无 GUI 窗口时自动回退 `hc run --bg`。
- **零运行期依赖**：原生支持 **Node.js ≥ 20** 与 **Bun**，兼容 Linux / macOS / Windows。

## 快速开始

### 1. 安装

```bash
git clone https://github.com/ninthcj/herdr-tg.git
cd herdr-tg
npm link   # 或直接用 `node bin/herdr-tg.mjs` / `bun bin/herdr-tg.mjs` 运行
```

前置要求：`PATH` 中有 `hc`（`herdr-core`），以及 Node.js ≥ 20 或 Bun。

### 2. 创建 Bot 与私密话题群

1. 在 Telegram 找 [@BotFather](https://t.me/BotFather) 创建 Bot 获取 `botToken`。
2. 运行 `herdr-tg init` 生成 `~/.config/herdr-tg/config.json`（`0600` 权限），填入 `botToken`。
3. 创建一个只有你和 Bot 的**私密群**，在群设置中开启 **Topics（话题）**，将 Bot 设为**管理员**并打开 **管理话题（Manage Topics）** 权限。
4. 运行 `herdr-tg`，在群里发送 `/bind` —— 自动锁定你的 `chatId` 与 `allowedUserId` 并立即开始同步当前 Herdr 对话。

### 3. 运行方式（默认不装系统自启动，按需三选一）

- **方式 A — 纯 `herdr-core`（`hc`）独立运行** *（完全不依赖 `herdr-app`，适合不用桌面壳或无头服务器）*：
  ```bash
  herdr-tg            # 前台运行
  # 或跨平台轻量后台启停（带 PID 防多开锁）：
  herdr-tg start-bg
  herdr-tg stop-bg
  ```
- **方式 B — 作为 `herdr-app` 插件随 App 自动启停** *（零 systemd / launchd，三端统一）*：
  把仓库中的 `herdr-app-mod/` 复制到 `~/.config/herdr-app/mods/herdr-tg`，并在个人 layout 状态栏挂上 `"mod": "herdr-tg"`。打开 `herdr-app` 自动上线，关闭自动退出，点击状态栏 `● TG` 可随时手动开关。
- **方式 C — 可选系统服务口子（Linux `systemd` / macOS `launchd`）**：
  ```bash
  herdr-tg check
  herdr-tg service install
  herdr-tg service start
  ```

## 常用命令

| 命令 | 作用域 | 说明 |
| :--- | :--- | :--- |
| `/bind` | 群内（首次） | 一键绑定私密话题群并锁定仅响应本人 |
| `/new` | 群内 | 按钮选择 Agent 与启动目录（默认 Home 或现有 Space） |
| `/new <agent> [目录] [首条任务]` | 群内 | 在 Home 或指定目录启动对话（支持 `~`）并可选直接发出首条任务 |
| `/ls` | 群内 | 控制台：全部终端、一键新建对话与通知模式切换 |
| `/shot` | 群内 / 话题内 | 实时截取电脑端 `herdr-app` 高清画面发到手机（`herdr-app shot`） |
| `/sync` | 群内 | 立即按 Herdr 当前状态做 1:1 同步 |
| `/notify [auto\|on\|off]` | 群内 | `auto` 仅手机发起响铃（默认）；`on` 全量响铃；`off` 全静音 |
| *（发文字 / 截图 / 文件）* | 对话话题内 | 发文字或通过 `hc put` 投递截图/文件到目标终端（支持远程 SSH 机器） |
| `/read` | 对话话题内 | 主动拉取当前最新清洗后屏幕 |
| `/file <路径> [起始行] [行数]` | 对话话题内 | 通过 `hc file read` 看代码/文件（短文直出，长文自动发文件附件） |
| `/stop` | 对话话题内 | 调用 `hc interrupt` 按该 Agent 原生停止键智能中断 |
| `/focus` | 对话话题内 | 在电脑端 `herdr-app` 中一键聚焦到此对话（`agent.focus`） |
| `/keys <按键...>` | 对话话题内 | 发送按键（如 `/keys up enter`、`esc`、`ctrl+c`） |
| `/status` | 对话话题内 | 查看终端状态、工作目录、子代理列表及桌面聚焦/截图按钮 |
| `/close` | 对话话题内 | 确认后关闭终端并同步删除话题 |

## 开源协议

[MIT](LICENSE)
