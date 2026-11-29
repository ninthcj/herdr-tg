import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ensureDir } from "./config.mjs";

export class TgClient {
  constructor(token, proxy) {
    this.token = token;
    this.proxy = proxy || undefined;
    this.base = `https://api.telegram.org/bot${token}`;
    this.fileBase = `https://api.telegram.org/file/bot${token}`;
  }

  async call(method, body = {}, timeoutMs = 45000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const opts = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      };
      if (this.proxy && typeof globalThis.Bun !== "undefined") {
        opts.proxy = this.proxy;
      }
      const resp = await fetch(`${this.base}/${method}`, opts);
      const data = await resp.json();
      if (!data.ok) {
        const err = new Error(`TG ${method} failed (${data.error_code}): ${data.description}`);
        err.code = data.error_code;
        err.description = data.description;
        throw err;
      }
      return data.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async downloadFile(fileId, destDir, preferredName) {
    const fileInfo = await this.call("getFile", { file_id: fileId }, 15000);
    if (!fileInfo?.file_path) throw new Error("Telegram getFile returned no file_path");
    const url = `${this.fileBase}/${fileInfo.file_path}`;
    const opts = {};
    if (this.proxy && typeof globalThis.Bun !== "undefined") {
      opts.proxy = this.proxy;
    }
    const resp = await fetch(url, opts);
    if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
    const buf = Buffer.from(await resp.arrayBuffer());
    ensureDir(destDir);
    const rawName = preferredName || basename(fileInfo.file_path) || `file-${Date.now()}`;
    const safeName = `${Date.now()}-${rawName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const outPath = join(destDir, safeName);
    writeFileSync(outPath, buf);
    return outPath;
  }

  async sendMultipart(method, fields, fileField, filePathOrBuf, filename, mimeType = "application/octet-stream") {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) {
      if (v !== undefined && v !== null) form.append(k, String(v));
    }
    const buf = Buffer.isBuffer(filePathOrBuf) ? filePathOrBuf : readFileSync(filePathOrBuf);
    form.append(fileField, new Blob([buf], { type: mimeType }), filename);
    const opts = { method: "POST", body: form };
    if (this.proxy && typeof globalThis.Bun !== "undefined") {
      opts.proxy = this.proxy;
    }
    const resp = await fetch(`${this.base}/${method}`, opts);
    const data = await resp.json();
    if (!data.ok) {
      throw new Error(`TG ${method} failed (${data.error_code}): ${data.description}`);
    }
    return data.result;
  }
}
