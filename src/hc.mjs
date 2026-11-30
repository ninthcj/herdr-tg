import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { expandUserPath } from "./config.mjs";

export const PLAIN_SHELLS = new Set([
  "sh", "bash", "zsh", "fish", "nu", "dash", "ksh", "csh", "tcsh", "pwsh", "powershell", "cmd",
]);

export const KNOWN_AGENTS = ["agy", "omp", "pi", "claude", "codex", "gemini", "opencode", "dsh"];

const AGENT_PROCESS_NAMES = new Set([
  ...KNOWN_AGENTS,
  "antigravity",
  "claude-code",
  "codex-cli",
  "gemini-cli",
  "aider",
  "amp",
]);

export function which(cmd) {
  if (typeof globalThis.Bun?.which === "function") {
    return globalThis.Bun.which(cmd);
  }
  const pathEnv = process.env.PATH || "";
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  const exts = process.platform === "win32"
    ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
    : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = join(dir, process.platform === "win32" ? `${cmd}${ext}` : cmd);
      try {
        accessSync(full, process.platform === "win32" ? constants.F_OK : constants.X_OK);
        if (statSync(full).isFile()) return full;
      } catch {}
    }
  }
  return null;
}

export function detectInstalledAgents() {
  return KNOWN_AGENTS.filter((name) => Boolean(which(name)));
}

export function execCmd(cmd, args, { cwd, timeoutMs = 15000 } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
    }, timeoutMs);

    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectPromise(new Error(`${cmd} ${args.join(" ")} timed out`));
        return;
      }
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
  });
}

export async function hcListSummary() {
  const res = await execCmd("hc", ["ls", "--json"]);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `hc ls failed (${res.code})`);
  const data = JSON.parse(res.stdout || "{}");
  return Array.isArray(data.terminals) ? data.terminals : [];
}

export async function hcGetDetailed(address) {
  const res = await execCmd("hc", ["get", address, "--json"]);
  if (res.code !== 0) return null;
  try {
    return JSON.parse(res.stdout || "null");
  } catch {
    return null;
  }
}

export async function hcFullLiveSnapshot() {
  const list = await hcListSummary();
  const detailed = await Promise.all(
    list.map(async (item) => (await hcGetDetailed(item.address)) || item)
  );
  return detailed.filter((t) => t && t.address && (!t.state || t.state === "live"));
}

export async function hcRead(address, lines = 60) {
  const res = await execCmd("hc", ["read", address, "--lines", String(lines)]);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `hc read ${address} failed`);
  return res.stdout;
}

export async function hcSend(address, text) {
  const res = await execCmd("hc", ["send", "--force", address, text]);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `hc send ${address} failed`);
  return res.stdout;
}

export async function hcKeys(address, keys) {
  const res = await execCmd("hc", ["keys", address, ...keys]);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `hc keys ${address} failed`);
  return res.stdout;
}

export async function hcKill(address) {
  const res = await execCmd("hc", ["kill", address]);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `hc kill ${address} failed`);
  return res.stdout;
}

export async function hcInterrupt(address) {
  const res = await execCmd("hc", ["interrupt", address, "--json"], { timeoutMs: 15000 });
  if (res.code !== 0) throw new Error(res.stderr.trim() || `hc interrupt ${address} failed`);
  try {
    return JSON.parse(res.stdout || "{}");
  } catch {
    return { raw: res.stdout.trim() };
  }
}

export async function hcPut(address, localFile) {
  const res = await execCmd("hc", ["put", address, localFile, "--json"], { timeoutMs: 20000 });
  if (res.code !== 0) throw new Error(res.stderr.trim() || `hc put ${address} failed`);
  try {
    const parsed = JSON.parse(res.stdout || "{}");
    return parsed.path || parsed.dest || res.stdout.trim();
  } catch {
    return res.stdout.trim();
  }
}

export async function hcFileRead(filePath, { cwd, on, offset, limit } = {}) {
  const args = ["file", "read", filePath];
  if (cwd) args.push("--cwd", cwd);
  if (on) args.push("--on", on);
  if (offset) args.push("--offset", String(offset));
  if (limit) args.push("--limit", String(limit));
  const res = await execCmd("hc", args, { timeoutMs: 15000 });
  if (res.code !== 0) throw new Error(res.stderr.trim() || `hc file read failed`);
  return res.stdout;
}

export async function focusInHerdrApp(address) {
  const bin = which("herdr-app");
  if (!bin) throw new Error("herdr-app not found in PATH");
  const res = await execCmd(bin, ["do", "agent.focus", JSON.stringify({ terminal: address })], { timeoutMs: 8000 });
  if (res.code !== 0) throw new Error(res.stderr.trim() || "herdr-app agent.focus failed");
  return true;
}

export async function captureHerdrShot(outPath) {
  const bin = which("herdr-app");
  if (!bin) throw new Error("herdr-app not found in PATH");
  const res = await execCmd(bin, ["shot", outPath], { timeoutMs: 12000 });
  if (res.code !== 0) throw new Error(res.stderr.trim() || "herdr-app shot failed");
  return outPath;
}

export function extractMachine(address) {
  return address && address.includes("/") ? address.split("/")[0] : null;
}

export function spawnHcEvents() {
  return spawn("hc", ["events", "--json"], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

export async function listHerdrSpaces() {
  const bin = which("herdr-app");
  if (!bin) return [];
  try {
    const res = await execCmd(bin, ["ls"], { timeoutMs: 8000 });
    if (res.code !== 0) return [];
    const data = JSON.parse(res.stdout || "{}");
    return Array.isArray(data.spaces) ? data.spaces : [];
  } catch {
    return [];
  }
}

export async function spawnNewConversation({ agent, folder, spaceId, machine, task }) {
  const isRemote = Boolean(machine);
  const targetDir = isRemote ? folder : expandUserPath(folder);
  if (!isRemote && (!existsSync(targetDir) || !statSync(targetDir).isDirectory())) {
    throw new Error(`Directory does not exist: ${targetDir}`);
  }
  const tabName = basename(targetDir) || agent;
  const argv = agent === "shell" ? undefined : [agent];

  const appBin = which("herdr-app");
  if (appBin) {
    const payload = {
      name: tabName,
      folder: targetDir,
      focus: false,
      ...(spaceId ? { space: spaceId } : {}),
      ...(argv ? { argv } : {}),
      ...(task ? { task } : {}),
    };
    try {
      const appRes = await execCmd(appBin, ["do", "tab.new", JSON.stringify(payload)], { timeoutMs: 10000 });
      if (appRes.code === 0) {
        try {
          const parsed = JSON.parse(appRes.stdout || "{}");
          if (!parsed.error) return { via: "herdr-app", folder: targetDir, agent, detail: parsed };
        } catch {
          return { via: "herdr-app", folder: targetDir, agent };
        }
      }
    } catch {}
  }

  const cmd = agent === "shell"
    ? (process.env.SHELL || (process.platform === "win32" ? "pwsh" : "sh"))
    : agent;
  const hcArgs = ["run", "--bg"];
  if (isRemote) hcArgs.push("--on", machine);
  hcArgs.push(cmd);
  if (task) hcArgs.push(task);
  const res = await execCmd("hc", hcArgs, { cwd: isRemote ? undefined : targetDir, timeoutMs: 15000 });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `Failed to start ${agent}`);
  }
  return { via: "hc", folder: targetDir, agent, detail: res.stdout.trim() };
}

export function getStatusState(t) {
  if (t.state && t.state !== "live") return "finished";
  if (typeof t.status === "string") return t.status;
  if (t.status && typeof t.status === "object" && t.status.state) return t.status.state;
  return "idle";
}

export function getAgentApp(t) {
  if (t.status && typeof t.status === "object" && t.status.app) return t.status.app;
  if (t.agent && !PLAIN_SHELLS.has(t.agent)) return t.agent;
  if (t.foreground?.name) return t.foreground.name;
  if (t.agent) return t.agent;
  return "shell";
}

export function isAgentTerminal(t) {
  if (!t || (t.state && t.state !== "live")) return false;
  if (t.status && typeof t.status === "object" && t.status.app) return true;
  const fg = String(t.foreground?.name || "").toLowerCase();
  if (fg && AGENT_PROCESS_NAMES.has(fg)) return true;
  const ag = String(t.agent || "").toLowerCase();
  if (ag && AGENT_PROCESS_NAMES.has(ag)) return true;
  return false;
}

export function getSessionKey(t) {
  const instance = t.created_ms || t.labels?.["herdr.tab"] || "";
  return instance ? `${t.address}:${instance}` : t.address;
}
