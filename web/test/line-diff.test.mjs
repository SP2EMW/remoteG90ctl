// SPDX-License-Identifier: GPL-3.0-or-later
//
// Line differences for an uploaded config.toml (web/src/line-diff.ts, D72).

import { test } from "node:test";
import assert from "node:assert/strict";
import { changesOnly, diffLines } from "../../src/remoteg90ctl/server/static/line-diff.js";

test("a changed line is one removed and one added", () => {
  const lines = diffLines("a\nb = 1\nc\n", "a\nb = 2\nc\n");
  assert.deepEqual(lines.filter((l) => l.kind !== " "), [
    { kind: "-", text: "b = 1" },
    { kind: "+", text: "b = 2" },
  ]);
});

test("the same text has no changes", () => {
  assert.ok(diffLines("x\ny", "x\r\ny").every((l) => l.kind === " "));
});

test("only the changes with their context, gaps marked", () => {
  const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
  const after = before.replace("line 3", "LINE 3").replace("line 15", "LINE 15");
  const shown = changesOnly(diffLines(before, after), 1);
  assert.deepEqual(shown.map((l) => (l === null ? "…" : `${l.kind}${l.text}`)), [
    " line 2", "-line 3", "+LINE 3", " line 4", "…", " line 14", "-line 15", "+LINE 15", " line 16",
  ]);
});
