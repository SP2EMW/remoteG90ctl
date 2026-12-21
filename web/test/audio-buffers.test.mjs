// SPDX-License-Identifier: GPL-3.0-or-later
//
// The audio buffers the operator sets (web/src/audio-buffers.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  formatBuffer,
  orderBuffer,
  parseBuffer,
  RX_BUFFER,
  TX_BUFFER,
} from "../../src/remoteg90ctl/server/static/audio-buffers.js";

test("no saved buffer, or a broken one: the defaults", () => {
  assert.deepEqual(parseBuffer(RX_BUFFER, null), { startMs: 100, maxMs: 250 });
  assert.deepEqual(parseBuffer(TX_BUFFER, "abc"), { startMs: 160, maxMs: 200 });
  assert.deepEqual(parseBuffer(RX_BUFFER, formatBuffer({ startMs: 120, maxMs: 400 })), { startMs: 120, maxMs: 400 });
});

test("the field just changed wins, the other follows it", () => {
  assert.deepEqual(orderBuffer(RX_BUFFER, { startMs: 240, maxMs: 200 }, "start"), { startMs: 240, maxMs: 240 });
  assert.deepEqual(orderBuffer(RX_BUFFER, { startMs: 240, maxMs: 200 }, "max"), { startMs: 200, maxMs: 200 });
});

test("values stay within their ranges", () => {
  assert.deepEqual(orderBuffer(RX_BUFFER, { startMs: 10, maxMs: 900 }, "start"), { startMs: 60, maxMs: 500 });
  assert.deepEqual(orderBuffer(RX_BUFFER, { startMs: 300, maxMs: 300 }, "start"), { startMs: 250, maxMs: 300 });
  assert.deepEqual(orderBuffer(TX_BUFFER, { startMs: 0, maxMs: 0 }, "max"), { startMs: 0, maxMs: 0 });
  assert.deepEqual(parseBuffer(TX_BUFFER, "600-700"), { startMs: 500, maxMs: 500 });
});
