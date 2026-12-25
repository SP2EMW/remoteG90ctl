// SPDX-License-Identifier: GPL-3.0-or-later
//
// The sound for a new DX cluster spot (web/src/spot-alert.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { ALERT_EVERY_MS, ALERT_RATE, alertSamples, newOnList, SpotAlert } from "../../src/remoteg90ctl/server/static/spot-alert.js";

const spot = (dx, freq_khz, comment = "CW") => ({ spotter: "SP7ABC", dx, freq_khz, comment, utc: "1200", locator: null, received_ms: 0 });
const modeOf = (s) => s.comment;

test("a station is new once per band and mode", () => {
  const first = spot("DL1XYZ", 14020);
  assert.equal(newOnList(first, [first], modeOf), true); // itself does not count
  const kept = [first, spot("OK1ABC", 7010)];
  assert.equal(newOnList(spot("DL1XYZ", 14025), kept, modeOf), false); // spotted again
  assert.equal(newOnList(spot("DL1XYZ", 7020), kept, modeOf), true); // another band
  assert.equal(newOnList(spot("DL1XYZ", 14200, "SSB"), kept, modeOf), true); // another mode
  assert.equal(newOnList(spot("DL1XYZ/P", 14020), kept, modeOf), true); // another call
});

test("a burst rings once, a transmission never", () => {
  let time = 0;
  let silent = false;
  let rung = 0;
  const alert = new SpotAlert(() => rung++, () => silent, () => time);
  for (let i = 0; i < 20; i++) alert.ring();
  assert.equal(rung, 1); // the first at once
  time = ALERT_EVERY_MS - 1;
  alert.ring();
  assert.equal(rung, 1);
  time = ALERT_EVERY_MS;
  alert.ring();
  assert.equal(rung, 2);
  time = 10 * ALERT_EVERY_MS;
  silent = true;
  alert.ring();
  silent = false;
  assert.equal(rung, 2); // not made up for afterwards
  alert.ring();
  assert.equal(rung, 3); // and the silent one does not count as a sound
});

test("the sound is short, well below full scale, and starts and ends at zero", () => {
  const samples = alertSamples();
  assert.equal(samples.length, 0.475 * ALERT_RATE);
  const peak = Math.max(...samples.map(Math.abs));
  assert.ok(peak > 11000 && peak < 14000, String(peak));
  assert.equal(Math.abs(samples[0]), 0);
  assert.equal(Math.abs(samples.at(-1)), 0);
});
