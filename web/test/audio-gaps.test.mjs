// SPDX-License-Identifier: GPL-3.0-or-later
//
// The receive audio's gaps gathered for the server's log (web/src/audio-gaps.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { GAP_REPORT_EVERY_MS, GapLog } from "../../src/remoteg90ctl/server/static/audio-gaps.js";

test("no gaps, no report", () => {
  const log = new GapLog();
  log.add([], 100, 300);
  assert.equal(log.take(0), null);
});

test("gaps are summed and sent at most every 5 s", () => {
  const log = new GapLog();
  log.add([120.4, 60.2], 120, 310.6);
  assert.deepEqual(log.take(1000), { gaps: 2, silent_ms: 181, longest_ms: 120, buffer_ms: 120, delay_ms: 311 });
  log.add([250], 140, null);
  assert.equal(log.take(1000 + GAP_REPORT_EVERY_MS - 1), null); // too soon: kept
  log.add([40], 160, 290);
  assert.deepEqual(log.take(1000 + GAP_REPORT_EVERY_MS), { gaps: 2, silent_ms: 290, longest_ms: 250, buffer_ms: 160, delay_ms: 290 });
  assert.equal(log.take(1_000_000), null);
});

test("values stay within what the server accepts", () => {
  const log = new GapLog();
  log.add([1e9, Number.NaN], 5000, 1e9);
  assert.deepEqual(log.take(0), { gaps: 1, silent_ms: 600_000, longest_ms: 600_000, buffer_ms: 2000, delay_ms: 60_000 });
});
