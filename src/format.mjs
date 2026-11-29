export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function hashText(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Strip ANSI escape sequences and trailing TUI input/status chrome so phone messages
 * stay readable and timer ticks do not trigger false updates.
 */
export function cleanTerminalLines(raw) {
  if (!raw) return [];
  const stripped = raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .replace(/\r/g, "");

  let lines = stripped.split("\n").map((line) => line.replace(/[ \t]+$/g, ""));

  const isRule = (l) => /^[─━═\-=_]{12,}$/.test(l.trim());
  let cut = lines.length;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 18); i--) {
    if (isRule(lines[i])) {
      const next = (lines[i + 1] || "").trim();
      const prev = (lines[i - 1] || "").trim();
      if (next.startsWith(">") || next.startsWith("❯") || prev.startsWith(">") || prev.startsWith("❯")) {
        cut = i;
      }
    }
  }
  if (cut < lines.length) {
    lines = lines.slice(0, cut);
  }

  const compact = [];
  let blanks = 0;
  for (const rawLine of lines) {
    const line = rawLine.replace(/([─━═\-=_])\1{18,}/g, "$1".repeat(18));
    if (!line.trim()) {
      blanks += 1;
      if (blanks <= 1 && compact.length > 0) compact.push("");
    } else {
      blanks = 0;
      compact.push(line);
    }
  }
  while (compact.length > 0 && !compact[compact.length - 1].trim()) compact.pop();
  return compact;
}

/**
 * Extract only the lines newly added after `prevTail` (anchored on the last few non-empty lines).
 */
export function extractDeltaLines(lines, prevTail) {
  if (!Array.isArray(prevTail) || prevTail.length === 0) {
    return { delta: lines, matched: false };
  }
  const anchor = prevTail.filter((l) => l.trim()).slice(-6);
  if (!anchor.length) return { delta: lines, matched: false };

  for (let len = anchor.length; len >= Math.min(2, anchor.length); len--) {
    const sub = anchor.slice(anchor.length - len);
    for (let i = lines.length - len; i >= 0; i--) {
      let ok = true;
      for (let j = 0; j < len; j++) {
        if (lines[i + j].trim() !== sub[j].trim()) {
          ok = false;
          break;
        }
      }
      if (ok) {
        return { delta: lines.slice(i + len), matched: true };
      }
    }
  }
  return { delta: lines, matched: false };
}

/**
 * Split long output cleanly on line boundaries for Telegram's 4096-character limit.
 */
export function splitForTelegram(text, maxChars = 3500) {
  if (!text || text.length <= maxChars) return [text || "(empty)"];
  const chunks = [];
  const lines = text.split("\n");
  let cur = "";
  for (const line of lines) {
    if (line.length > maxChars) {
      if (cur) {
        chunks.push(cur);
        cur = "";
      }
      for (let i = 0; i < line.length; i += maxChars) {
        chunks.push(line.slice(i, i + maxChars));
      }
      continue;
    }
    const candidate = cur ? `${cur}\n${line}` : line;
    if (candidate.length > maxChars) {
      chunks.push(cur);
      cur = line;
    } else {
      cur = candidate;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}
