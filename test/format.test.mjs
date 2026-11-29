import test from "node:test";
import assert from "node:assert/strict";
import { cleanTerminalLines, extractDeltaLines, splitForTelegram } from "../src/format.mjs";

test("cleanTerminalLines strips ANSI sequences and trailing TUI input/status chrome", () => {
  const sample = [
    "\x1b[32mBuild passed!\x1b[0m",
    "Ready for review.",
    "────────────────────────────────────",
    "> ",
    "────────────────────────────────────",
    "  ● Agent running · 5m46s",
    "? for shortcuts      accept-edits",
  ].join("\n");

  assert.deepEqual(cleanTerminalLines(sample), ["Build passed!", "Ready for review."]);
});

test("extractDeltaLines returns only newly appended lines after anchor", () => {
  const prev = ["line 1", "line 2", "line 3"];
  const cur = ["line 1", "line 2", "line 3", "new line 4", "new line 5"];
  const { delta, matched } = extractDeltaLines(cur, prev);
  assert.equal(matched, true);
  assert.deepEqual(delta, ["new line 4", "new line 5"]);
});

test("extractDeltaLines returns empty delta when screen body is unchanged", () => {
  const prev = ["line 1", "line 2"];
  const { delta, matched } = extractDeltaLines(["line 1", "line 2"], prev);
  assert.equal(matched, true);
  assert.deepEqual(delta, []);
});

test("splitForTelegram splits long output on line boundaries without truncation", () => {
  const lines = Array.from({ length: 120 }, (_, i) => `row-${i}: ${"x".repeat(40)}`);
  const full = lines.join("\n");
  const chunks = splitForTelegram(full, 1000);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.length <= 1000);
  assert.equal(chunks.join("\n"), full);
});
