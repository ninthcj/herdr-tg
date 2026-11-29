export class TgClient {
  constructor(token, proxy) {
    this.token = token;
    this.proxy = proxy || undefined;
    this.base = `https://api.telegram.org/bot${token}`;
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
}
