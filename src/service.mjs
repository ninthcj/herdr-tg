import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ensureDir } from "./config.mjs";

export function handleServiceCommand(sub, binPath) {
  if (process.platform === "linux") {
    return handleSystemd(sub, binPath);
  }
  if (process.platform === "darwin") {
    return handleLaunchd(sub, binPath);
  }
  console.error("Background service installation is supported on Linux (systemd) and macOS (launchd).");
  console.error("On Windows, run `herdr-tg run` in a background terminal or register a Task Scheduler task.");
  process.exit(1);
}

function handleSystemd(sub, binPath) {
  const unitDir = join(homedir(), ".config", "systemd", "user");
  const serviceName = "hc-tg.service";
  const unitPath = join(unitDir, serviceName);

  if (sub === "install") {
    ensureDir(unitDir);
    const unit = `[Unit]
Description=Herdr-core (hc) to Telegram Forum Topics bridge
After=network-online.target

[Service]
Type=simple
ExecStart=${process.execPath} ${binPath} run
Restart=on-failure
RestartSec=3
Environment=PATH=${homedir()}/.local/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
`;
    writeFileSync(unitPath, unit, "utf8");
    spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "inherit" });
    console.log(`Installed systemd user service: ${unitPath}`);
    console.log("Start with: herdr-tg service start");
    return;
  }

  if (["start", "stop", "restart", "enable", "disable"].includes(sub)) {
    const res = spawnSync("systemctl", ["--user", sub, serviceName], { stdio: "inherit" });
    process.exit(res.status ?? 1);
  }
  if (sub === "status") {
    const res = spawnSync("systemctl", ["--user", "status", serviceName, "--no-pager"], { stdio: "inherit" });
    process.exit(res.status ?? 1);
  }
  if (sub === "logs") {
    const res = spawnSync("journalctl", ["--user", "-u", serviceName, "-n", "50", "--no-pager"], { stdio: "inherit" });
    process.exit(res.status ?? 1);
  }
  console.error("Usage: herdr-tg service <install|start|stop|restart|enable|disable|status|logs>");
  process.exit(2);
}

function handleLaunchd(sub, binPath) {
  const agentsDir = join(homedir(), "Library", "LaunchAgents");
  const label = "dev.herdr.tg";
  const plistPath = join(agentsDir, `${label}.plist`);

  if (sub === "install") {
    ensureDir(agentsDir);
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${binPath}</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
`;
    writeFileSync(plistPath, plist, "utf8");
    console.log(`Installed launchd agent: ${plistPath}`);
    console.log("Start with: herdr-tg service start");
    return;
  }
  if (sub === "start") {
    const res = spawnSync("launchctl", ["load", "-w", plistPath], { stdio: "inherit" });
    process.exit(res.status ?? 1);
  }
  if (sub === "stop") {
    const res = spawnSync("launchctl", ["unload", plistPath], { stdio: "inherit" });
    process.exit(res.status ?? 1);
  }
  if (sub === "restart") {
    spawnSync("launchctl", ["unload", plistPath], { stdio: "inherit" });
    const res = spawnSync("launchctl", ["load", "-w", plistPath], { stdio: "inherit" });
    process.exit(res.status ?? 1);
  }
  if (sub === "status") {
    const res = spawnSync("launchctl", ["list", label], { stdio: "inherit" });
    process.exit(res.status ?? 1);
  }
  console.error("Usage: herdr-tg service <install|start|stop|restart|status>");
  process.exit(2);
}
