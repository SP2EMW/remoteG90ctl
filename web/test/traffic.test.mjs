// SPDX-License-Identifier: GPL-3.0-or-later
//
// The network line of the Resources window (web/src/traffic.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { trafficLines } from "../../src/remoteg90ctl/server/static/traffic.js";

const size = (bytes) => `${bytes} B`;
const raw = (waterfall, audio = 0, messages = 0, received = 0) => ({ waterfall, audio, messages, received });
const sample = (waterfall, wire) => ({ browser: raw(waterfall, 1000, 500, 250), server: raw(waterfall * 2), connected_s: 1, wire });

test("the rate is what the link carried, the parts are before compression", () => {
  const last = sample(0, { browser: { sent: 100, received: 50 }, server: { sent: 1000, received: 500 } });
  const now = sample(82_000, { browser: { sent: 40_100, received: 1050 }, server: { sent: 81_000, received: 2500 } });
  const [link, parts] = trafficLines(now, last, 2, size);
  assert.match(link, /this browser: ↓ 160 kbit\/s, ↑ 4 kbit\/s; since connecting 41150 B;/);
  assert.match(link, new RegExp(`about ${20_500 * 30 * 24 * 3600} B/month`));
  assert.match(link, /Whole server: 328 kbit\/s, total 83500 B/);
  assert.equal(parts, "before compression: waterfall 328 kbit/s, audio 0 kbit/s, other 0 kbit/s");
});

test("without the system's count the figures say they are before compression", () => {
  for (const wire of [null, undefined]) {
    const lines = trafficLines(sample(82_000, wire), sample(0, wire), 2, size);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^network before compression, this browser: 328 kbit\/s \(waterfall 328/);
  }
});
