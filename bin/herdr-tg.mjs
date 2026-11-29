#!/usr/bin/env node
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HerdrTelegramBridge } from "../src/bridge.mjs";
import { defaultConfig, getPaths, readJson, writeJson } from "../src/config.mjs";
import { hcFullLiveSnapshot } from "../src/hc.mjs";
import { handleServiceCommand } from "../src/service.mjs";
import { TgClient } from "../src/telegram.mjs";

const BIN_FILE = fileURLToPath(import.meta.url);
const paths = getPaths();

function cmdInit() {
  if (existsSync(paths.configPath)) {
    console.log(`Config already exists: ${paths.configPath}`);
    return;
  }
  writeJson(paths.configPath, defaultConfig(), 0o600);
  console.log(`Created config template: ${paths.configPath}`);
  console.log("1. Create a bot via @BotFather and put botToken in config.json.");
  console.log("2. Create a private Telegram group, enable Topics, add the bot as Admin with Manage Topics.");
  console.log("3. Run `herdr-tg` and send `/bind` in that group.");
}

async function cmdCheck() {
  let ok = true;
  try {
    const list = await hcFullLiveSnapshot();
    console.log(`✓ hc reachable (${list.length} live terminal(s))`);
  } catch (err) {
    console.error(`✗ hc failed: ${err.message}`);
    ok = false;
  }

  if (!existsSync(paths.configPath)) {
    console.error(`✗ config missing: ${paths.configPath} (run \`herdr-tg init\`)`);
    process.exit(1);
  }
  const cfg = readJson(paths.configPath, null);
  if (!cfg?.botToken) {
    console.error(`✗ botToken is empty in ${paths.configPath}`);
    process.exit(1);
  }
  const tg = new TgClient(cfg.botToken, cfg.proxy);
  try {
    const me = await tg.call("getMe", {}, 10000);
    console.log(`✓ Telegram bot: @${me.username} (id=${me.id})`);
    if (cfg.chatId) {
      const chat = await tg.call("getChat", { chat_id: cfg.chatId }, 10000);
      const isForum = Boolean(chat.is_forum);
      console.log(`${isForum ? "✓" : "✗"} Target group: ${chat.title || cfg.chatId} (is_forum=${isForum})`);
      if (!isForum) ok = false;
      const member = await tg.call("getChatMember", { chat_id: cfg.chatId, user_id: me.id }, 10000);
      const canTopics = member.status === "creator" || Boolean(member.can_manage_topics);
      console.log(`${canTopics ? "✓" : "✗"} Bot permission can_manage_topics=${canTopics} (status=${member.status})`);
      if (!canTopics) ok = false;
    } else {
      console.log("! chatId not set yet — run `herdr-tg` and send `/bind` in your Forum group.");
    }
    if (!cfg.allowedUserId) {
      console.log("! allowedUserId not set yet — run `herdr-tg` and send `/bind` in your Forum group.");
    } else {
      console.log(`✓ allowedUserId: ${cfg.allowedUserId}`);
    }
  } catch (err) {
    console.error(`✗ Telegram API error: ${err.message}`);
    ok = false;
  }
  process.exit(ok ? 0 : 1);
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "-h" || cmd === "--help") {
    console.log(`herdr-tg — Zero-dependency Telegram Forum Topics bridge for herdr-core (hc) & herdr-app

Usage:
  herdr-tg init                 Create config.json template (${paths.configPath})
  herdr-tg check                Verify hc, Telegram Bot token, and Forum Topics permissions
  herdr-tg [run]                Start bridge in foreground
  herdr-tg service <action>     Manage background service (install|start|stop|restart|enable|disable|status|logs)`);
    return;
  }
  if (cmd === "init") return cmdInit();
  if (cmd === "check") return await cmdCheck();
  if (cmd === "service") return handleServiceCommand(arg, BIN_FILE);
  if (!cmd || cmd === "run") {
    if (!existsSync(paths.configPath)) {
      console.error(`Config not found: ${paths.configPath}\nRun \`herdr-tg init\` first.`);
      process.exit(1);
    }
    const cfg = readJson(paths.configPath, null);
    if (!cfg?.botToken) {
      console.error(`Please set botToken in ${paths.configPath} first.`);
      process.exit(1);
    }
    const bridge = new HerdrTelegramBridge(cfg, paths);
    process.on("SIGINT", () => { bridge.running = false; process.exit(0); });
    process.on("SIGTERM", () => { bridge.running = false; process.exit(0); });
    await bridge.start();
    return;
  }
  console.error(`Unknown command: ${cmd}. Try \`herdr-tg --help\`.`);
  process.exit(2);
}

main().catch((err) => {
  console.error("[herdr-tg] Fatal:", err);
  process.exit(1);
});
