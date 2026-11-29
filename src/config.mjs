import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function resolveConfigDir() {
  if (process.env.HERDR_TG_HOME) return resolve(process.env.HERDR_TG_HOME);
  const home = homedir();
  const base = process.platform === "win32"
    ? (process.env.APPDATA || join(home, ".config"))
    : (process.env.XDG_CONFIG_HOME || join(home, ".config"));
  const primary = join(base, "herdr-tg");
  const legacy = join(home, ".config", "hc-tg");
  if (!existsSync(join(primary, "config.json")) && existsSync(join(legacy, "config.json"))) {
    return legacy;
  }
  return primary;
}

export function getPaths() {
  const configDir = resolveConfigDir();
  return {
    configDir,
    configPath: join(configDir, "config.json"),
    statePath: join(configDir, "state.json"),
    pidPath: join(configDir, "herdr-tg.pid"),
    logPath: join(configDir, "herdr-tg.log"),
  };
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

export function readJson(filePath, fallback) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJson(filePath, data, mode) {
  ensureDir(resolve(filePath, ".."));
  writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
  if (mode && process.platform !== "win32") {
    try { chmodSync(filePath, mode); } catch {}
  }
}

export function expandUserPath(rawPath) {
  const home = homedir();
  if (!rawPath || rawPath === "~") return home;
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return resolve(home, rawPath.slice(2));
  }
  return resolve(home, rawPath);
}

export function defaultConfig() {
  return {
    botToken: "",
    chatId: null,
    allowedUserId: null,
    notifyMode: "auto", // "auto" | "on" | "off"
    includeShells: false,
    readLines: 60,
    proxy: "",
  };
}
