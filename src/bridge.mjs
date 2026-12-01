import { unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expandUserPath, readJson, writeJson } from "./config.mjs";
import { cleanTerminalLines, escapeHtml, extractDeltaLines, hashText, splitForTelegram } from "./format.mjs";
import {
  captureHerdrShot,
  detectInstalledAgents,
  extractMachine,
  focusInHerdrApp,
  getAgentApp,
  getSessionKey,
  getStatusState,
  hcFileRead,
  hcFullLiveSnapshot,
  hcInterrupt,
  hcKeys,
  hcKill,
  hcPut,
  hcRead,
  hcSend,
  isAgentTerminal,
  listHerdrSpaces,
  spawnHcEvents,
  spawnNewConversation,
} from "./hc.mjs";
import { TgClient } from "./telegram.mjs";

const STATUS_ICON = {
  working: "🟡",
  blocked: "🔴",
  done: "✅",
  idle: "⚪",
  finished: "⏹",
};

function cleanTopicSummary(raw) {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replace(/[*`_#>\[\]]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
}

function formatTopicName(t) {
  const where = t.labels?.where || t.where || (t.cwd ? basename(t.cwd) : t.address);
  const app = getAgentApp(t);
  const summary = cleanTopicSummary(t.status?.msg);
  const base = summary ? `${where} · ${summary} [${t.address}]` : `${where} · ${app} [${t.address}]`;
  return base.slice(0, 120);
}

function terminalKeyboard(address, status = "idle") {
  const row1 = [
    { text: "📄 刷新", callback_data: `read:${address}` },
    { text: "⏎ 回车", callback_data: `key:${address}:enter` },
    { text: "⎋ Esc", callback_data: `key:${address}:esc` },
    { text: "⛔ 中断", callback_data: `interrupt:${address}` },
  ];
  if (status === "blocked") {
    return {
      inline_keyboard: [
        [
          { text: "👍 继续", callback_data: `send:${address}:继续` },
          { text: "1", callback_data: `send:${address}:1` },
          { text: "2", callback_data: `send:${address}:2` },
          { text: "y", callback_data: `send:${address}:y` },
        ],
        row1,
      ],
    };
  }
  return { inline_keyboard: [row1] };
}

export class HerdrTelegramBridge {
  constructor(config, paths) {
    this.config = config;
    this.paths = paths;
    this.tg = new TgClient(config.botToken, config.proxy);
    this.state = readJson(paths.statePath, { offset: 0, topics: {} });
    if (!this.state.topics || typeof this.state.topics !== "object") this.state.topics = {};
    this.terminals = new Map();
    this.addrToKey = new Map();
    this.pushTimers = new Map();
    this.workingSeenHash = new Map();
    this.missCounts = new Map();
    this.pendingDirChoices = new Map();
    this.running = true;
    this.setupMode = !config.chatId || !config.allowedUserId;
    this.syncInFlight = false;
    this.syncQueued = false;
    this.hcStarted = false;
    this.botInfo = null;
  }

  saveState() {
    writeJson(this.paths.statePath, this.state, 0o600);
  }

  saveConfig() {
    writeJson(this.paths.configPath, this.config, 0o600);
  }

  findTopicByThread(threadId) {
    for (const [key, info] of Object.entries(this.state.topics)) {
      if (info && info.threadId === threadId) return { key, info };
    }
    return null;
  }

  findTopicByAddress(addr) {
    const key = this.addrToKey.get(addr);
    if (key && this.state.topics[key]) return { key, info: this.state.topics[key] };
    for (const [k, info] of Object.entries(this.state.topics)) {
      if (info && info.address === addr) return { key: k, info };
    }
    return null;
  }

  async ensureTopic(t, forceCreate = false) {
    if (this.setupMode) return null;
    const key = getSessionKey(t);
    const addr = t.address;
    let info = this.state.topics[key];

    if (!info && !forceCreate && !this.config.includeShells && !isAgentTerminal(t)) {
      return null;
    }

    const desiredName = formatTopicName(t);

    if (!info) {
      try {
        const created = await this.tg.call("createForumTopic", {
          chat_id: this.config.chatId,
          name: desiredName,
        });
        info = {
          address: addr,
          threadId: created.message_thread_id,
          name: desiredName,
          lastStatus: getStatusState(t),
          lastTurn: t.turn ?? 0,
          lastHash: "",
          manual: Boolean(forceCreate),
        };
        this.state.topics[key] = info;
        this.saveState();
        const cwd = t.foreground?.cwd || t.cwd || "";
        const msg = t.status?.msg ? `\nSession: ${escapeHtml(t.status.msg)}` : "";
        await this.tg.call("sendMessage", {
          chat_id: this.config.chatId,
          message_thread_id: info.threadId,
          parse_mode: "HTML",
          disable_notification: true,
          text: `🔗 Synced Herdr session <b>${escapeHtml(addr)}</b> (${escapeHtml(getAgentApp(t))})\nCWD: <code>${escapeHtml(cwd)}</code>${msg}\nMessages sent in this topic go directly to this terminal.`,
          reply_markup: terminalKeyboard(addr),
        });
        console.log(`[herdr-tg] Created topic #${info.threadId} for ${key}: ${desiredName}`);
      } catch (err) {
        console.error(`[herdr-tg] Failed to create topic for ${key}:`, err.message);
        return null;
      }
      return info;
    }

    info.address = addr;
    return info;
  }

  async removeStaleTopic(key, info) {
    console.log(`[herdr-tg] Removing stale topic #${info.threadId} (${key})`);
    try {
      await this.tg.call("deleteForumTopic", {
        chat_id: this.config.chatId,
        message_thread_id: info.threadId,
      });
    } catch {
      try {
        await this.tg.call("sendMessage", {
          chat_id: this.config.chatId,
          message_thread_id: info.threadId,
          disable_notification: true,
          text: `⏹ Herdr session ${info.address || key} closed.`,
        });
        await this.tg.call("closeForumTopic", {
          chat_id: this.config.chatId,
          message_thread_id: info.threadId,
        });
      } catch {}
    }
    delete this.state.topics[key];
    this.saveState();
  }

  async reconcileWithHerdr(isInitial = false) {
    if (this.setupMode) return;
    if (this.syncInFlight) {
      this.syncQueued = true;
      return;
    }
    this.syncInFlight = true;
    try {
      const liveList = await hcFullLiveSnapshot();
      const liveKeys = new Set();
      const eligibleKeys = new Set();
      this.terminals.clear();
      this.addrToKey.clear();

      for (const t of liveList) {
        const key = getSessionKey(t);
        liveKeys.add(key);
        if (this.config.includeShells || isAgentTerminal(t)) {
          eligibleKeys.add(key);
        }
        this.terminals.set(key, t);
        this.addrToKey.set(t.address, key);
      }

      for (const [key, info] of Object.entries({ ...this.state.topics })) {
        const keep = liveKeys.has(key) && (eligibleKeys.has(key) || Boolean(info.manual));
        if (keep) {
          this.missCounts.delete(key);
        } else {
          const misses = (this.missCounts.get(key) || 0) + 1;
          this.missCounts.set(key, misses);
          if (misses >= 2) {
            this.missCounts.delete(key);
            this.workingSeenHash.delete(key);
            await this.removeStaleTopic(key, info);
          }
        }
      }

      for (const t of liveList) {
        const key = getSessionKey(t);
        const prevInfo = this.state.topics[key];
        const prevStatus = prevInfo?.lastStatus ?? null;
        const prevTurn = prevInfo?.lastTurn ?? -1;

        const info = await this.ensureTopic(t, false);
        if (!info) continue;

        const st = getStatusState(t);
        const turn = t.turn ?? 0;
        const becameAttention =
          !isInitial &&
          prevStatus !== null &&
          ((st === "blocked" && prevStatus !== "blocked") ||
            (st === "done" && (prevStatus !== "done" || turn > prevTurn)) ||
            (st === "idle" && (prevStatus === "working" || turn > prevTurn)));

        info.lastStatus = st;
        info.lastTurn = turn;
        if (becameAttention && info.awaitingReply) info.awaitingReply = false;
        this.saveState();

        if (becameAttention) {
          const notifyMode = this.config.notifyMode || "on";
          const shouldPush = notifyMode !== "off";
          console.log(`[herdr-tg] push ${t.address} st=${st} turn=${turn} mode=${notifyMode} push=${shouldPush}`);
          if (shouldPush) {
            const label =
              st === "blocked"
                ? `🔴 ${t.address} 等待确认`
                : `✅ ${t.address} 已完成`;
            this.scheduleScreenPush(key, label, 1500, false, st);
          }
        }
      }
    } catch (err) {
      console.error("[herdr-tg] reconcileWithHerdr error:", err.message);
    } finally {
      this.syncInFlight = false;
      if (this.syncQueued) {
        this.syncQueued = false;
        setTimeout(() => this.reconcileWithHerdr(false), 150);
      }
    }
  }

  scheduleScreenPush(key, reason, delayMs = 1500, silent = false, status = "idle") {
    if (this.pushTimers.has(key)) clearTimeout(this.pushTimers.get(key));
    const timer = setTimeout(async () => {
      this.pushTimers.delete(key);
      await this.pushScreen(key, reason, false, silent, status);
    }, delayMs);
    this.pushTimers.set(key, timer);
  }

  async pushScreen(key, reason, force = false, silent = false, status = "idle") {
    if (this.setupMode) return;
    const info = this.state.topics[key];
    if (!info) return;
    const addr = info.address;
    const liveTerm = this.terminals.get(key);
    const effectiveStatus = liveTerm ? getStatusState(liveTerm) : status;
    try {
      const readLines = Math.max(this.config.readLines || 60, 60);
      const raw = await hcRead(addr, readLines);
      const lines = cleanTerminalLines(raw);
      const nonEmptyTail = lines.filter((l) => l.trim()).slice(-8);

      let outLines = lines;
      if (!force) {
        const { delta, matched } = extractDeltaLines(lines, info.lastTail);
        outLines = matched ? delta : lines.slice(-35);
      } else {
        outLines = lines.slice(-80);
      }

      while (outLines.length > 0 && !outLines[0].trim()) outLines.shift();
      while (outLines.length > 0 && !outLines[outLines.length - 1].trim()) outLines.pop();

      const body = outLines.join("\n").trim();
      if (!body) {
        if (force) {
          await this.tg.call("sendMessage", {
            chat_id: this.config.chatId,
            message_thread_id: info.threadId,
            disable_notification: Boolean(silent),
            text: `${reason ? reason + "\n" : ""}(暂无新内容)`,
            reply_markup: terminalKeyboard(addr, effectiveStatus),
          });
        }
        return;
      }

      const h = hashText(body);
      if (!force && h === info.lastHash) return;
      info.lastHash = h;
      info.lastTail = nonEmptyTail;
      this.saveState();

      const chunks = splitForTelegram(body, 3500);
      for (let i = 0; i < chunks.length; i++) {
        const isFirst = i === 0;
        const isLast = i === chunks.length - 1;
        const prefix = isFirst && reason
          ? `<b>${escapeHtml(reason)}</b>${chunks.length > 1 ? ` (1/${chunks.length})` : ""}\n\n`
          : (chunks.length > 1 ? `<i>(${i + 1}/${chunks.length})</i>\n` : "");
        await this.tg.call("sendMessage", {
          chat_id: this.config.chatId,
          message_thread_id: info.threadId,
          parse_mode: "HTML",
          disable_notification: Boolean(silent),
          text: `${prefix}${escapeHtml(chunks[i])}`,
          ...(isLast ? { reply_markup: terminalKeyboard(addr, effectiveStatus) } : {}),
        });
      }
    } catch (err) {
      console.error(`[herdr-tg] pushScreen(${addr}) failed:`, err.message);
      if (force) {
        await this.tg.call("sendMessage", {
          chat_id: this.config.chatId,
          message_thread_id: info.threadId,
          text: `⚠️ 读取 ${addr} 失败: ${err.message}`,
        }).catch(() => {});
      }
    }
  }

  async checkWorkingProgress() {
    if (!this.running || this.setupMode) return;
    if ((this.config.notifyMode || "on") === "off") return;
    for (const [key, info] of Object.entries(this.state.topics)) {
      if (!info?.threadId || this.pushTimers.has(key)) continue;
      const liveTerm = this.terminals.get(key);
      if (!liveTerm || getStatusState(liveTerm) !== "working") {
        this.workingSeenHash.delete(key);
        continue;
      }
      try {
        const readLines = Math.max(this.config.readLines || 60, 60);
        const raw = await hcRead(info.address, readLines);
        const lines = cleanTerminalLines(raw);
        const { delta, matched } = extractDeltaLines(lines, info.lastTail);
        const outLines = (matched ? delta : lines.slice(-35)).filter((l) => l.trim());
        const body = outLines.join("\n").trim();
        if (!body) continue;
        const h = hashText(body);
        if (h === info.lastHash) {
          this.workingSeenHash.delete(key);
          continue;
        }
        if (this.workingSeenHash.get(key) === h) {
          this.workingSeenHash.delete(key);
          console.log(`[herdr-tg] progress push ${info.address} hash=${h}`);
          await this.pushScreen(key, `💬 ${info.address} 进展更新`, false, false, "working");
        } else {
          this.workingSeenHash.set(key, h);
        }
      } catch {}
    }
  }

  startHcWatchers() {
    if (this.hcStarted) return;
    this.hcStarted = true;
    this.reconcileWithHerdr(true);
    setInterval(() => {
      if (this.running && !this.setupMode) this.reconcileWithHerdr(false);
    }, 20000);
    setInterval(() => {
      this.checkWorkingProgress();
    }, 8000);
    // Show native Telegram "typing..." indicator in topics where the user is waiting on a working agent.
    setInterval(() => {
      if (!this.running || this.setupMode) return;
      for (const [key, info] of Object.entries(this.state.topics)) {
        if (info?.awaitingReply && info.lastStatus === "working" && info.threadId) {
          this.tg.call("sendChatAction", {
            chat_id: this.config.chatId,
            message_thread_id: info.threadId,
            action: "typing",
          }, 8000).catch(() => {});
        }
      }
    }, 4500);
    this.startHcEventsLoop();
  }

  async startHcEventsLoop() {
    let debounceTimer = null;
    const triggerReconcile = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        this.reconcileWithHerdr(false);
      }, 250);
    };

    while (this.running) {
      try {
        await new Promise((resolvePromise) => {
          const proc = spawnHcEvents();
          let buf = "";
          let first = true;
          proc.stdout.on("data", (chunk) => {
            buf += chunk.toString("utf8");
            let idx;
            while ((idx = buf.indexOf("\n")) !== -1) {
              const line = buf.slice(0, idx).trim();
              buf = buf.slice(idx + 1);
              if (!line) continue;
              if (first) {
                first = false;
                continue;
              }
              triggerReconcile();
            }
          });
          proc.on("error", () => resolvePromise());
          proc.on("close", () => resolvePromise());
        });
      } catch (err) {
        console.error("[herdr-tg] hc events loop error:", err.message);
      }
      if (this.running) await sleep(2000);
    }
  }

  isAuthorized(userId, chatId) {
    if (this.setupMode) return true;
    if (Number(userId) !== Number(this.config.allowedUserId)) return false;
    if (chatId !== undefined && Number(chatId) !== Number(this.config.chatId)) return false;
    return true;
  }

  async sendNewAgentPicker(chatId, threadId) {
    const installed = detectInstalledAgents();
    const agents = installed.length ? [...installed, "shell"] : ["agy", "shell"];
    const rows = [];
    for (let i = 0; i < agents.length; i += 3) {
      rows.push(agents.slice(i, i + 3).map((a) => ({ text: `🚀 ${a}`, callback_data: `new_agent:${a}` })));
    }
    await this.tg.call("sendMessage", {
      chat_id: chatId,
      ...(threadId ? { message_thread_id: threadId } : {}),
      parse_mode: "HTML",
      text: `Pick an agent (default dir: <code>${escapeHtml(homedir())}</code>)\nOr send: <code>/new agy ~/Project/foo</code>`,
      reply_markup: { inline_keyboard: rows },
    });
  }

  async sendNewDirPicker(chatId, threadId, agent) {
    const home = homedir();
    const spaces = await listHerdrSpaces();
    const seen = new Set();
    const options = [];
    const addOpt = (label, folder, spaceId = null, machine = null) => {
      const norm = machine ? `${machine}:${folder}` : expandUserPath(folder);
      if (seen.has(norm)) return;
      seen.add(norm);
      const token = Math.random().toString(36).slice(2, 10);
      this.pendingDirChoices.set(token, { agent, folder: machine ? folder : norm, spaceId, machine });
      if (this.pendingDirChoices.size > 40) {
        const firstKey = this.pendingDirChoices.keys().next().value;
        this.pendingDirChoices.delete(firstKey);
      }
      options.push([{ text: label, callback_data: `new_go:${token}` }]);
    };

    addOpt(`🏠 Home (${basename(home) || "~"})`, home, null, null);
    for (const sp of spaces) {
      if (sp.folder) {
        const prefix = sp.machine ? `🌐 [${sp.machine}] ` : "📁 ";
        addOpt(`${prefix}${sp.name || basename(sp.folder)} · ${sp.folder}`, sp.folder, sp.id, sp.machine || null);
      }
    }

    await this.tg.call("sendMessage", {
      chat_id: chatId,
      ...(threadId ? { message_thread_id: threadId } : {}),
      parse_mode: "HTML",
      disable_notification: true,
      text: `为 <b>${escapeHtml(agent)}</b> 选择目录（也支持直接发 <code>/new ${escapeHtml(agent)} ~/目录 首条任务</code>）：`,
      reply_markup: { inline_keyboard: options },
    });
  }

  async executeNewConversation(chatId, threadId, { agent, folder, spaceId, machine, task }) {
    try {
      const res = await spawnNewConversation({ agent, folder, spaceId, machine, task });
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
        parse_mode: "HTML",
        disable_notification: true,
        text: `✅ 已通过 <b>${escapeHtml(res.via)}</b> 启动 <b>${escapeHtml(agent)}</b>${machine ? ` (${escapeHtml(machine)})` : ""}\n目录: <code>${escapeHtml(res.folder)}</code>${task ? `\n首条任务: ${escapeHtml(task)}` : ""}\n正在自动同步话题…`,
      });
      setTimeout(() => this.reconcileWithHerdr(false), 1200);
    } catch (err) {
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
        text: `⚠️ 新建对话失败: ${err.message}`,
      });
    }
  }

  async sendDesktopShot(chatId, threadId, focusAddr = null) {
    const shotPath = join(tmpdir(), `herdr-shot-${Date.now()}.png`);
    try {
      if (focusAddr) await focusInHerdrApp(focusAddr).catch(() => {});
      await captureHerdrShot(shotPath);
      await this.tg.sendMultipart(
        "sendPhoto",
        {
          chat_id: chatId,
          ...(threadId ? { message_thread_id: threadId } : {}),
          disable_notification: "true",
          caption: focusAddr ? `📸 Herdr 桌面画面 (${focusAddr})` : "📸 Herdr 桌面实时画面",
        },
        "photo",
        shotPath,
        "herdr.png",
        "image/png"
      );
    } catch (err) {
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
        text: `⚠️ 截屏失败: ${err.message}`,
      }).catch(() => {});
    } finally {
      try { unlinkSync(shotPath); } catch {}
    }
  }

  async handleCallback(cb) {
    const userId = cb.from?.id;
    const chatId = cb.message?.chat?.id;
    if (!this.isAuthorized(userId, chatId)) {
      await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: "Unauthorized" }).catch(() => {});
      return;
    }
    const data = String(cb.data || "");
    try {
      if (data.startsWith("read:")) {
        const addr = data.slice(5);
        const found = this.findTopicByAddress(addr);
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `读取 ${addr}…` });
        if (found) await this.pushScreen(found.key, `📄 ${addr} 当前屏幕`, true, true);
      } else if (data.startsWith("send:")) {
        const rest = data.slice(5);
        const idx = rest.indexOf(":");
        const addr = rest.slice(0, idx);
        const payload = rest.slice(idx + 1);
        const found = this.findTopicByAddress(addr);
        if (found) {
          found.info.awaitingReply = true;
          this.saveState();
        }
        await hcSend(addr, payload);
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `已发送「${payload}」→ ${addr}` });
        if (found?.info.threadId) {
          this.tg.call("sendChatAction", {
            chat_id: this.config.chatId,
            message_thread_id: found.info.threadId,
            action: "typing",
          }, 8000).catch(() => {});
        }
      } else if (data.startsWith("interrupt:")) {
        const addr = data.slice(10);
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `正在中断 ${addr}…` });
        await hcInterrupt(addr);
        const found = this.findTopicByAddress(addr);
        if (found) this.scheduleScreenPush(found.key, `⛔ 已中断 ${addr}`, 1200, true);
      } else if (data.startsWith("focus:")) {
        const addr = data.slice(6);
        await focusInHerdrApp(addr);
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `桌面已切换到 ${addr}` });
      } else if (data.startsWith("shot:")) {
        const addr = data.slice(5) || null;
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: "截屏中…" });
        await this.sendDesktopShot(chatId, cb.message?.message_thread_id, addr);
      } else if (data.startsWith("key:")) {
        const [, addr, keyName] = data.split(":");
        await hcKeys(addr, [keyName]);
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `已发送 ${keyName} → ${addr}` });
        const found = this.findTopicByAddress(addr);
        if (found) this.scheduleScreenPush(found.key, `⌨️ 已发送 ${keyName}`, 1200, true);
      } else if (data.startsWith("notify:")) {
        const mode = data.slice(7);
        if (mode === "on" || mode === "off") {
          this.config.notifyMode = mode;
          this.saveConfig();
          const label = mode === "on" ? "开启转发" : "暂停自动转发";
          await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `已切换：${label}` });
        }
      } else if (data === "open_new") {
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: "选择 Agent" });
        await this.sendNewAgentPicker(chatId, cb.message?.message_thread_id);
      } else if (data.startsWith("bind:")) {
        const addr = data.slice(5);
        const live = await hcFullLiveSnapshot();
        const target = live.find((x) => x.address === addr);
        if (!target) {
          await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `${addr} is no longer live` });
          return;
        }
        const info = await this.ensureTopic(target, true);
        await this.tg.call("answerCallbackQuery", {
          callback_query_id: cb.id,
          text: info ? `Created topic #${info.threadId}` : "Failed to create topic",
        });
      } else if (data.startsWith("new_agent:")) {
        const agent = data.slice(10);
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `Pick dir for ${agent}` });
        await this.sendNewDirPicker(chatId, cb.message?.message_thread_id, agent);
      } else if (data.startsWith("new_go:")) {
        const token = data.slice(7);
        const choice = this.pendingDirChoices.get(token);
        if (!choice) {
          await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: "Expired, send /new again", show_alert: true });
          return;
        }
        this.pendingDirChoices.delete(token);
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `Starting ${choice.agent}…` });
        await this.executeNewConversation(chatId, cb.message?.message_thread_id, choice);
      } else if (data.startsWith("close_confirm:")) {
        const addr = data.slice(14);
        await hcKill(addr);
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: `Closed ${addr}` });
        setTimeout(() => this.reconcileWithHerdr(false), 400);
      } else if (data === "close_cancel") {
        await this.tg.call("answerCallbackQuery", { callback_query_id: cb.id, text: "Cancelled" });
      }
    } catch (err) {
      await this.tg.call("answerCallbackQuery", {
        callback_query_id: cb.id,
        text: `Error: ${err.message.slice(0, 120)}`,
        show_alert: true,
      }).catch(() => {});
    }
  }

  async handleMessage(msg) {
    const userId = msg.from?.id;
    const chatId = msg.chat?.id;
    const threadId = msg.message_thread_id;
    const text = (msg.text || "").trim();
    const hasAttachment = Boolean(msg.photo?.length || msg.document);
    if (!text && !hasAttachment) return;

    if (this.setupMode && (text === "/bind" || text.startsWith("/bind@"))) {
      try {
        const chat = await this.tg.call("getChat", { chat_id: chatId });
        const member = await this.tg.call("getChatMember", { chat_id: chatId, user_id: this.botInfo.id });
        if (!chat.is_forum) {
          await this.tg.call("sendMessage", {
            chat_id: chatId,
            text: "❌ Topics (Forum mode) is not enabled in this group. Enable Topics in Group Settings, then send /bind.",
          });
          return;
        }
        const canTopics = member.status === "creator" || Boolean(member.can_manage_topics);
        if (!canTopics) {
          await this.tg.call("sendMessage", {
            chat_id: chatId,
            text: `❌ Bot lacks Manage Topics permission (status=${member.status}, can_manage_topics=${member.can_manage_topics}). Enable "Manage Topics" for this bot in Group Administrators, then send /bind.`,
          });
          return;
        }
        this.config.chatId = chatId;
        this.config.allowedUserId = userId;
        this.saveConfig();
        this.setupMode = false;
        await this.tg.call("sendMessage", {
          chat_id: chatId,
          ...(threadId ? { message_thread_id: threadId } : {}),
          parse_mode: "HTML",
          text: `✅ Bound & locked!\n<code>chatId</code>: <code>${chatId}</code>\n<code>allowedUserId</code>: <code>${userId}</code>\nSyncing live Herdr sessions…`,
        });
        console.log(`[herdr-tg] Bound chatId=${chatId}, allowedUserId=${userId}`);
        this.startHcWatchers();
      } catch (err) {
        await this.tg.call("sendMessage", {
          chat_id: chatId,
          text: `⚠️ Bind failed: ${err.message}`,
        }).catch(() => {});
      }
      return;
    }

    if (text === "/id" || text.startsWith("/id@")) {
      if (!this.setupMode && Number(userId) !== Number(this.config.allowedUserId)) return;
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
        parse_mode: "HTML",
        text: `<b>IDs</b>\n<code>allowedUserId</code>: <code>${userId}</code>\n<code>chatId</code>: <code>${chatId}</code>\n<code>threadId</code>: <code>${threadId ?? "none"}</code>${this.setupMode ? "\n\n💡 Send <code>/bind</code> in your Forum group to auto-configure." : ""}`,
      });
      return;
    }

    if (this.setupMode) {
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
        text: "Setup mode: send /bind in your private Telegram Forum group to pair and start syncing.",
      }).catch(() => {});
      return;
    }

    if (!this.isAuthorized(userId, chatId)) return;

    if (text === "/ls" || text.startsWith("/ls@")) {
      const list = await hcFullLiveSnapshot();
      if (!list.length) {
        await this.tg.call("sendMessage", {
          chat_id: chatId,
          ...(threadId ? { message_thread_id: threadId } : {}),
          text: "No live Herdr terminals.",
        });
        return;
      }
      const lines = [];
      const buttons = [];
      for (const t of list) {
        const key = getSessionKey(t);
        const st = getStatusState(t);
        const icon = STATUS_ICON[st] || "⚪";
        const where = t.labels?.where || t.where || "";
        const bound = this.state.topics[key] ? " (synced)" : "";
        lines.push(`${icon} <b>${escapeHtml(t.address)}</b> · ${escapeHtml(getAgentApp(t))} · ${escapeHtml(where)} [${escapeHtml(st)}]${bound}`);
        if (!this.state.topics[key]) {
          buttons.push([{ text: `➕ Create topic for ${t.address}`, callback_data: `bind:${t.address}` }]);
        }
      }
      const mode = this.config.notifyMode || "on";
      buttons.push([
        { text: "➕ 新建对话", callback_data: "open_new" },
        { text: mode !== "off" ? "🔊 自动转发✓" : "🔊 自动转发", callback_data: "notify:on" },
        { text: mode === "off" ? "🔕 暂停转发✓" : "🔕 暂停转发", callback_data: "notify:off" },
      ]);
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
        parse_mode: "HTML",
        disable_notification: true,
        text: lines.join("\n"),
        reply_markup: { inline_keyboard: buttons },
      });
      return;
    }

    if (text === "/new" || text.startsWith("/new@") || text.startsWith("/new ")) {
      const argStr = text.replace(/^\/new(?:@\S+)?\s*/, "").trim();
      if (!argStr) {
        await this.sendNewAgentPicker(chatId, threadId);
        return;
      }
      const installed = detectInstalledAgents();
      const defaultAgent = installed[0] || "agy";
      const tokens = argStr.split(/\s+/);
      const first = tokens[0];
      const looksLikePath = (s) => s.startsWith("~") || s.startsWith("/") || s.startsWith(".") || /^[A-Za-z]:[\\/]/.test(s);
      let agent = defaultAgent;
      let folder = homedir();
      let task = "";
      if (looksLikePath(first)) {
        folder = first;
        if (tokens.length > 1) task = argStr.slice(first.length).trim();
      } else {
        agent = first;
        if (tokens.length > 1) {
          const second = tokens[1];
          const restAfterFirst = argStr.slice(first.length).trim();
          if (looksLikePath(second)) {
            folder = second;
            task = restAfterFirst.slice(second.length).trim();
          } else {
            task = restAfterFirst;
          }
        }
      }
      await this.executeNewConversation(chatId, threadId, { agent, folder, spaceId: null, machine: null, task });
      return;
    }

    if (text === "/shot" || text.startsWith("/shot@")) {
      const topicMatch = threadId ? this.findTopicByThread(threadId) : null;
      await this.sendDesktopShot(chatId, threadId, topicMatch?.info.address ?? null);
      return;
    }

    if (text === "/notify" || text.startsWith("/notify@") || text.startsWith("/notify ")) {
      const arg = text.replace(/^\/notify(?:@\S+)?\s*/, "").trim().toLowerCase();
      if (arg === "on" || arg === "off") {
        this.config.notifyMode = arg;
        this.saveConfig();
      }
      const mode = this.config.notifyMode || "on";
      const desc =
        mode === "off"
          ? "off (pause automatic forwarding; use /read manually)"
          : "on (forward all agent replies to Telegram; mute the group in Telegram if you want silence)";
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
        disable_notification: true,
        text: `🔔 Forward mode: ${desc}\nUsage: /notify on | /notify off`,
      });
      return;
    }

    if (text === "/sync" || text.startsWith("/sync@")) {
      await this.reconcileWithHerdr(false);
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
        text: `Synced 1:1 with Herdr (${this.terminals.size} live terminal(s)).`,
      });
      return;
    }

    const match = threadId ? this.findTopicByThread(threadId) : null;
    if (!match) {
      if (text.startsWith("/")) {
        await this.tg.call("sendMessage", {
          chat_id: chatId,
          ...(threadId ? { message_thread_id: threadId } : {}),
          text: "Commands: /new, /ls, /sync, /notify, /id. Inside a session topic: send text directly, /read, /keys, /status, /close.",
        });
      }
      return;
    }

    const { key, info } = match;
    const addr = info.address;

    if (text === "/read" || text.startsWith("/read@")) {
      await this.pushScreen(key, `📄 ${addr} screen`, true, false);
      return;
    }

    if (text.startsWith("/keys ")) {
      const keys = text.slice(6).trim().split(/\s+/).filter(Boolean);
      if (!keys.length) return;
      await hcKeys(addr, keys);
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        message_thread_id: threadId,
        text: `⌨️ Sent keys [${keys.join(" ")}] → ${addr}`,
      });
      this.scheduleScreenPush(key, `📄 ${addr} after keys`, 1200, false);
      return;
    }

    if (text === "/close" || text.startsWith("/close@")) {
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        message_thread_id: threadId,
        text: `Kill Herdr terminal ${addr} and delete this topic?`,
        reply_markup: {
          inline_keyboard: [[
            { text: "🗑 Confirm close", callback_data: `close_confirm:${addr}` },
            { text: "Cancel", callback_data: "close_cancel" },
          ]],
        },
      });
      return;
    }

    if (text === "/stop" || text.startsWith("/stop@")) {
      await hcInterrupt(addr);
      await this.tg.call("setMessageReaction", {
        chat_id: chatId,
        message_id: msg.message_id,
        reaction: [{ type: "emoji", emoji: "🛑" }],
      }, 8000).catch(() => {});
      this.scheduleScreenPush(key, `⛔ 已中断 ${addr}`, 1200, true);
      return;
    }

    if (text === "/focus" || text.startsWith("/focus@")) {
      try {
        await focusInHerdrApp(addr);
        await this.tg.call("setMessageReaction", {
          chat_id: chatId,
          message_id: msg.message_id,
          reaction: [{ type: "emoji", emoji: "👌" }],
        }, 8000).catch(() => {});
      } catch (err) {
        await this.tg.call("sendMessage", {
          chat_id: chatId,
          message_thread_id: threadId,
          text: `⚠️ 聚焦失败: ${err.message}`,
        });
      }
      return;
    }

    if (text.startsWith("/file ")) {
      const parts = text.slice(6).trim().split(/\s+/).filter(Boolean);
      const filePath = parts[0];
      const offset = parts[1] ? Number(parts[1]) : undefined;
      const limit = parts[2] ? Number(parts[2]) : undefined;
      if (!filePath) return;
      const t = this.terminals.get(key);
      const cwd = t?.foreground?.cwd || t?.cwd || undefined;
      const on = extractMachine(addr);
      try {
        const content = await hcFileRead(filePath, { cwd, on, offset, limit });
        if (content.length <= 3500) {
          await this.tg.call("sendMessage", {
            chat_id: chatId,
            message_thread_id: threadId,
            parse_mode: "HTML",
            disable_notification: true,
            text: `<b>📄 ${escapeHtml(filePath)}</b>\n<pre>${escapeHtml(content || "(empty)")}</pre>`,
          });
        } else {
          await this.tg.sendMultipart(
            "sendDocument",
            {
              chat_id: chatId,
              message_thread_id: threadId,
              disable_notification: "true",
              caption: `📄 ${filePath} (${content.length} chars)`,
            },
            "document",
            Buffer.from(content, "utf8"),
            basename(filePath) || "file.txt",
            "text/plain"
          );
        }
      } catch (err) {
        await this.tg.call("sendMessage", {
          chat_id: chatId,
          message_thread_id: threadId,
          text: `⚠️ 读取文件失败: ${err.message}`,
        });
      }
      return;
    }

    if (text === "/status" || text.startsWith("/status@")) {
      const t = this.terminals.get(key);
      const st = t ? getStatusState(t) : "unknown";
      const cwd = t?.foreground?.cwd || t?.cwd || "";
      const spaces = await listHerdrSpaces();
      let subLines = "";
      for (const sp of spaces) {
        for (const tab of sp.tabs || []) {
          for (const term of tab.terminals || []) {
            if (term.terminal === addr && Array.isArray(term.sub_agents) && term.sub_agents.length > 0) {
              subLines = "\n子代理: " + term.sub_agents.map((s) => `${s.terminal || s.id}(${s.status || "live"})`).join(", ");
            }
          }
        }
      }
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        message_thread_id: threadId,
        parse_mode: "HTML",
        disable_notification: true,
        text: `<b>${escapeHtml(addr)}</b> · ${escapeHtml(st)}\n目录: <code>${escapeHtml(cwd)}</code>${escapeHtml(subLines)}`,
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🖥 桌面聚焦", callback_data: `focus:${addr}` },
              { text: "📸 桌面截图", callback_data: `shot:${addr}` },
              { text: "📄 刷新屏幕", callback_data: `read:${addr}` },
            ],
          ],
        },
      });
      return;
    }

    try {
      let outbound = text;
      if (hasAttachment) {
        const uploadDir = join(tmpdir(), "herdr-tg-uploads");
        let fileId = null;
        let fileName = null;
        if (msg.photo?.length) {
          fileId = msg.photo[msg.photo.length - 1].file_id;
          fileName = "photo.jpg";
        } else if (msg.document) {
          fileId = msg.document.file_id;
          fileName = msg.document.file_name || "file";
        }
        const savedPath = await this.tg.downloadFile(fileId, uploadDir, fileName);
        let deliveredPath = savedPath;
        try {
          deliveredPath = await hcPut(addr, savedPath);
          try { unlinkSync(savedPath); } catch {}
        } catch {}
        const caption = (msg.caption || "").trim();
        outbound = caption ? `${caption}\n${deliveredPath}` : deliveredPath;
      }

      info.awaitingReply = true;
      this.saveState();
      await hcSend(addr, outbound);
      // React with 👀 instead of sending a noisy "Sent to t1" reply bubble.
      await this.tg.call("setMessageReaction", {
        chat_id: chatId,
        message_id: msg.message_id,
        reaction: [{ type: "emoji", emoji: "👀" }],
      }, 8000).catch(() => {});
      await this.tg.call("sendChatAction", {
        chat_id: chatId,
        message_thread_id: threadId,
        action: "typing",
      }, 8000).catch(() => {});
    } catch (err) {
      info.awaitingReply = false;
      this.saveState();
      await this.tg.call("sendMessage", {
        chat_id: chatId,
        message_thread_id: threadId,
        text: `⚠️ 发送失败 (${addr}): ${err.message}`,
      });
    }
  }

  async startPollingLoop() {
    while (this.running) {
      try {
        const updates = await this.tg.call(
          "getUpdates",
          {
            offset: this.state.offset,
            timeout: 30,
            allowed_updates: ["message", "callback_query"],
          },
          40000
        );
        for (const u of updates) {
          this.state.offset = Math.max(this.state.offset, u.update_id + 1);
          this.saveState();
          if (u.callback_query) {
            await this.handleCallback(u.callback_query);
          } else if (u.message) {
            await this.handleMessage(u.message);
          }
        }
      } catch (err) {
        if (!String(err.name).includes("Abort")) {
          console.error("[herdr-tg] poll error:", err.message);
        }
        await sleep(2500);
      }
    }
  }

  async start() {
    this.botInfo = await this.tg.call("getMe");
    console.log(`[herdr-tg] Connected as @${this.botInfo.username} (id=${this.botInfo.id})`);
    await this.tg.call("setMyCommands", {
      commands: [
        { command: "new", description: "新建对话（默认Home，支持指定目录与首条任务）" },
        { command: "ls", description: "控制台：全部终端、新建对话与通知模式" },
        { command: "notify", description: "通知模式：auto(仅手机响) / on / off" },
        { command: "shot", description: "截取当前 Herdr 桌面高清画面" },
        { command: "read", description: "话题内：刷新最新屏幕" },
        { command: "file", description: "话题内：读取文件（短文直出，长文发附件）" },
        { command: "stop", description: "话题内：智能中断当前 Agent (hc interrupt)" },
        { command: "focus", description: "话题内：在电脑 Herdr 中聚焦此对话" },
        { command: "status", description: "话题内：状态、子代理与桌面联动" },
        { command: "close", description: "话题内：结束终端并删除话题" },
        { command: "sync", description: "强制按 Herdr 1:1 同步话题" },
      ],
    }).catch(() => {});

    if (this.setupMode) {
      console.log("[herdr-tg] Setup mode: send /bind in your private Telegram Forum group to auto-bind.");
    } else {
      console.log(`[herdr-tg] Syncing Herdr -> chatId=${this.config.chatId}, allowedUserId=${this.config.allowedUserId}`);
      this.startHcWatchers();
    }
    await this.startPollingLoop();
  }
}
