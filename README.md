# herdr-tg

[简体中文](README.zh-CN.md)

A zero-dependency, cross-platform **Telegram Forum Topics** bridge for [`herdr-core`](https://herdr.dev) (`hc`) and `herdr-app`.

Drive and monitor multiple parallel AI coding agents (`agy`, `omp`, `pi`, `claude`, `codex`, `gemini`, or plain shells) from your phone with **zero open ports**, **zero cloud relays**, and **1 live Herdr terminal = 1 Telegram topic**.

## Why herdr-tg?

- **Zero public ports / works behind hotel Wi-Fi & strict NAT**: Outbound long-polling to Telegram Bot API only.
- **1:1 strict mirror of Herdr**: Identifies sessions by `address:created_ms` (immune to address reuse). Closed or replaced Herdr terminals automatically have their Telegram topics deleted so your group never goes stale.
- **Clean delta updates, never truncated**: Strips ANSI codes and trailing TUI input/status chrome, pushes only newly added lines, and splits long replies cleanly across multiple messages.
- **Smart notification discipline (`/notify auto`)**: Desktop-initiated turns sync **silently** (`disable_notification: true`); your phone only rings for prompts you sent from Telegram (or switch to `/notify on` when stepping away).
- **Start & close sessions from Telegram**: `/new` launches new tabs directly inside `herdr-app` (defaulting to your Home directory, with optional custom directory path) and falls back to `hc run --bg` in headless environments.
- **Zero runtime dependencies**: Runs on **Node.js ≥ 20** or **Bun** across Linux, macOS, and Windows.

## Quick Start

### 1. Install

```bash
git clone https://github.com/ninthcj/herdr-tg.git
cd herdr-tg
npm link   # or run directly via `node bin/herdr-tg.mjs` / `bun bin/herdr-tg.mjs`
```

Requires `hc` (`herdr-core`) in `PATH` and Node.js ≥ 20 (or Bun).

### 2. Create Bot & Forum Group

1. Create a Telegram bot via [@BotFather](https://t.me/BotFather) and copy the token.
2. Run `herdr-tg init` to create `~/.config/herdr-tg/config.json` (`0600`) and paste your `botToken`.
3. Create a **private Telegram group**, enable **Topics** in Group Settings, and promote your bot to **Administrator** with **Manage Topics** enabled.
4. Start the bridge (`herdr-tg`) and send `/bind` in your group — it locks `chatId` and `allowedUserId` automatically and starts syncing live Herdr sessions immediately.

### 3. Choose How to Run It (No Forced Auto-Start)

`herdr-tg` does **not** install any OS auto-start by default. Pick whichever fits your workflow:

- **Option A — Run standalone with `herdr-core` (`hc`) only** *(works without `herdr-app`)*:
  ```bash
  herdr-tg            # foreground
  # or lightweight cross-platform background control:
  herdr-tg start-bg   # start in background (single-instance PID lock)
  herdr-tg stop-bg    # stop
  ```
- **Option B — Lifecycle-coupled `herdr-app` Mod** *(auto-starts with `herdr-app`, stops when `herdr-app` quits, zero OS service needed)*:
  Copy `herdr-app-mod/` to `~/.config/herdr-app/mods/herdr-tg` and place `"mod": "herdr-tg"` in your personal layout's status bar. Click the `● TG` indicator anytime to toggle on/off.
- **Option C — Optional OS Service (Linux `systemd` / macOS `launchd`)**:
  ```bash
  herdr-tg check
  herdr-tg service install
  herdr-tg service start
  ```

## Telegram Commands

| Command | Scope | Description |
| :--- | :--- | :--- |
| `/bind` | Group (setup) | Auto-bind private Forum group & lock to your Telegram User ID |
| `/new` | Group | Interactive picker to start an agent (default Home dir or any Space) |
| `/new <agent> [dir] [task]` | Group | Start `<agent>` in Home or `[dir]` (supports `~`) with optional first `task` |
| `/ls` | Group | Control panel: live terminals, one-tap `/new`, and notify mode switcher |
| `/shot` | Group / Topic | Capture & send a live screenshot of the `herdr-app` window (`herdr-app shot`) |
| `/sync` | Group | Force an immediate 1:1 reconciliation with Herdr |
| `/notify [auto\|on\|off]` | Group | `auto`: ring only for phone-initiated prompts; `on`: ring for all; `off`: silent |
| *(plain text / photo / file)* | Session topic | Send text or deliver photo/file via `hc put` (works on remote SSH machines too) |
| `/read` | Session topic | Pull latest cleaned screen output |
| `/file <path> [offset] [limit]` | Session topic | Read a file via `hc file read` (inline for short files, document attachment for long ones) |
| `/stop` | Session topic | Agent-aware interrupt via `hc interrupt` |
| `/focus` | Session topic | Focus this terminal inside desktop `herdr-app` (`agent.focus`) |
| `/keys <k...>` | Session topic | Send named keys (`enter`, `esc`, `up`, `ctrl+c`, …) |
| `/status` | Session topic | Show status, cwd, sub-agents, and desktop focus/screenshot buttons |
| `/close` | Session topic | Kill the Herdr terminal and delete its topic (with confirmation) |

## Configuration

Stored at `~/.config/herdr-tg/config.json` (or `$HERDR_TG_HOME/config.json`; legacy `~/.config/hc-tg` is also auto-detected):

```json
{
  "botToken": "",
  "chatId": null,
  "allowedUserId": null,
  "notifyMode": "auto",
  "includeShells": false,
  "readLines": 60,
  "proxy": ""
}
```

## License

[MIT](LICENSE)
