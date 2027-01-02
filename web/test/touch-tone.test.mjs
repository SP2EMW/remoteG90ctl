// SPDX-License-Identifier: GPL-3.0-or-later
//
// A tap on the waterfall chooses a signal (owner's decision 2027-01-01).

import assert from "node:assert/strict";
import { test } from "node:test";

import { inPassband, pullToSignal } from "../../src/remoteg90ctl/server/static/touch-tone.js";

const DIAL = 14_070_000;
const SPAN = 48_000;
const BINS = 4096; // 11.7 Hz
let seed = 1;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// Lines with noise and signals [lowHz, highHz, dB over the noise] from the dial.
function lines(signals, { count = 60, bins = BINS, centerHz = DIAL } = {}) {
  return Array.from({ length: count }, () => ({
    centerHz, spanHz: SPAN, minDb: -140, maxDb: -20,
    bins: Uint8Array.from({ length: bins }, (_, i) => {
      const hz = ((i + 0.5) / bins - 0.5) * SPAN;
      let power = -Math.log(random()); // one look at noise
      for (const [low, high, db] of signals) if (hz >= low && hz <= high) power += 10 ** (db / 10) * -Math.log(random());
      return Math.round(Math.min(255, Math.max(0, ((10 * Math.log10(power) - 120 + 140) / 120) * 255)));
    }),
  }));
}
const pulled = (signals, tap, width, perPx = 25, options) => pullToSignal(lines(signals, options), DIAL + tap, width, perPx) - DIAL;
const near = (got, want, by) => assert.ok(Math.abs(got - want) <= by, `${got} instead of ${want}`);

test("the place goes to the middle of the signal beside it", () => {
  near(pulled([[985, 1015, 15]], 1100, 60), 1000, 12); // PSK31
  near(pulled([[1375, 1625, 6]], 1400, 250), 1500, 20); // Olivia
  near(pulled([[1375, 1625, 6]], 1600, 250), 1500, 20);
});

test("RTTY: the middle between the two tones, also when one is stronger", () => {
  for (const [mark, space] of [[15, 15], [18, 13]]) near(pulled([[2105, 2145, mark], [2275, 2315, space]], 2120, 250), 2210, 25);
});

test("LSB: below the dial it is the same", () => near(pulled([[-1015, -985, 15]], -1080, 60), -1000, 12));

test("of two signals the stronger within a finger; one further away does not draw", () => {
  near(pulled([[985, 1015, 12], [1085, 1115, 20]], 1040, 60), 1100, 12);
  near(pulled([[985, 1015, 10], [1235, 1265, 35]], 1020, 60), 1000, 15);
  near(pulled([[985, 1015, 12], [1085, 1115, 20]], 1005, 60, 1), 1000, 12); // zoomed in: a finger is 20 Hz
});

test("noise alone, or too coarse a picture: the place tapped", () => {
  for (let i = 0; i < 20; i++) for (const width of [60, 250]) assert.equal(pulled([], 1000 + 37 * i, width), 1000 + 37 * i);
  assert.equal(pulled([[985, 1015, 20]], 1100, 60, 25, { bins: 512 }), 1100);
  assert.equal(pullToSignal([], DIAL + 1000, 60, 25), DIAL + 1000);
});

test("lines from before a retune are not used", () => {
  const mixed = [...lines([], { count: 20 }), ...lines([[985, 1015, 30]], { centerHz: DIAL + 500 })];
  assert.equal(pullToSignal(mixed, DIAL + 1020, 60, 25), DIAL + 1020);
});

test("only tones heard through the radio, on the side it hears", () => {
  const upper = { dialHz: DIAL, sideband: 1, widthHz: 60 };
  const lower = { ...upper, sideband: -1 };
  for (const [tone, offset, heard] of [[upper, 200, true], [upper, 2800, true], [upper, 199, false], [upper, 2801, false], [upper, -1000, false], [lower, -1000, true], [lower, 1000, false]]) {
    assert.equal(inPassband(tone, DIAL + offset), heard, String(offset));
  }
});
