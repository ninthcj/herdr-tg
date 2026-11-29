// Optional herdr-app status-bar mod: starts herdr-tg alongside herdr-app and stops it on quit.
import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, exec, theme, notify } from "herdr";

export default class HerdrTgMod extends View {
  init(_props, cx) {
    this.running = false;
    this.busy = false;
    this.ownedByMod = false;
    if (checking()) return;

    this.ensureStarted(cx);
    cx.timer.every(10000, (cx) => this.pollStatus(cx));
  }

  ensureStarted(cx) {
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const res = await exec("herdr-tg", ["start-bg"], { timeout: 8000 });
        if (res.code === 0) {
          const data = JSON.parse(res.stdout || "{}");
          this.running = Boolean(data.running);
          if (data.started) this.ownedByMod = true;
        }
      } catch {
        this.running = false;
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  pollStatus(cx) {
    if (this.busy) return;
    cx.spawn(async (cx) => {
      try {
        const res = await exec("herdr-tg", ["status-bg"], { timeout: 5000 });
        if (res.code === 0) {
          const data = JSON.parse(res.stdout || "{}");
          const next = Boolean(data.running);
          if (next !== this.running) {
            this.running = next;
            cx.notify();
          }
        }
      } catch {}
    });
  }

  toggle(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();
    const action = this.running ? "stop-bg" : "start-bg";
    cx.spawn(async (cx) => {
      try {
        const res = await exec("herdr-tg", [action], { timeout: 8000 });
        if (res.code === 0) {
          const data = JSON.parse(res.stdout || "{}");
          this.running = Boolean(data.running);
          if (action === "start-bg" && data.started) this.ownedByMod = true;
          if (action === "stop-bg") this.ownedByMod = false;
        } else {
          notify({ title: "herdr-tg", body: res.stderr || "Toggle failed", level: "error", timeout: 3000 });
        }
      } catch (e) {
        notify({ title: "herdr-tg", body: String(e), level: "error", timeout: 3000 });
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  async close() {
    if (checking() || !this.ownedByMod) return;
    try {
      await exec("herdr-tg", ["stop-bg"], { timeout: 200 });
    } catch {}
  }

  render() {
    const t = theme();
    const dotColor = this.running ? t.ansi2 : t.dim;
    const textColor = this.running ? t.foreground : t.dim;
    return h_flex()
      .id("herdr-tg-status")
      .size_full()
      .px(8)
      .gap(5)
      .items_center()
      .justify_center()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.toggle(cx))
      .child(div().w(6).h(6).rounded_full().bg(dotColor))
      .child(div().text_size(11).text_color(textColor).child("TG"));
  }
}
