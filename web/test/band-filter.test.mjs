// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";

import { BUTTERWORTH_Q_DB, SHARP_DELAY, SHARP_TAPS, sharpBand } from "../../src/remoteg90ctl/server/static/band-filter.js";

const RATE = 48000;

function firDb(taps, hz) {
  let re = 0;
  let im = 0;
  taps.forEach((v, i) => {
    re += v * Math.cos((2 * Math.PI * hz * i) / RATE);
    im += v * Math.sin((2 * Math.PI * hz * i) / RATE);
  });
  return 20 * Math.log10(Math.hypot(re, im));
}

test("the sharp filter: flat inside, 6 dB down at the edges, 45 dB down 100 Hz beyond", () => {
  for (const [low, high] of [[200, 2700], [300, 2400], [900, 1100]]) {
    const taps = sharpBand(low, high, RATE);
    assert.equal(taps.length, SHARP_TAPS);
    assert.ok(Math.abs(firDb(taps, (low + high) / 2)) < 0.01);
    for (const hz of [low, high]) assert.ok(Math.abs(firDb(taps, hz) + 6) < 0.5, `${hz} Hz: ${firDb(taps, hz)}`);
    for (const hz of [low - 100, high + 100, high + 500, 10000]) assert.ok(firDb(taps, hz) < -45, `${hz} Hz: ${firDb(taps, hz)}`);
    if (high - low > 1000) for (let hz = low + 100; hz <= high - 100; hz += 50) assert.ok(Math.abs(firDb(taps, hz)) < 0.1, `${hz} Hz`);
    for (let i = 0; i < SHARP_DELAY; i++) assert.ok(Math.abs(taps[i] - taps[SHARP_TAPS - 1 - i]) < 1e-9); // one delay for all
  }
});

test("without a lower edge it is a low-pass", () => {
  const taps = sharpBand(0, 2500, RATE);
  assert.ok(Math.abs(firDb(taps, 0)) < 0.01);
  assert.ok(Math.abs(firDb(taps, 1000)) < 0.1);
  assert.ok(firDb(taps, 2600) < -45);
});

// The low-pass of the Web Audio specification, where Q is in decibels.
test("the 24 dB/octave filter is 3 dB down at its edge and never up", () => {
  const db = (hz, edge) =>
    BUTTERWORTH_Q_DB.reduce((sum, q) => {
      const w0 = (2 * Math.PI * edge) / RATE;
      const alpha = Math.sin(w0) / (2 * 10 ** (q / 20));
      const c = Math.cos(w0);
      const w = (2 * Math.PI * hz) / RATE;
      const size = (x0, x1, x2) => Math.hypot(x0 + x1 * Math.cos(w) + x2 * Math.cos(2 * w), x1 * Math.sin(w) + x2 * Math.sin(2 * w));
      return sum + 20 * Math.log10(size((1 - c) / 2, 1 - c, (1 - c) / 2) / size(1 + alpha, -2 * c, 1 - alpha));
    }, 0);
  assert.ok(Math.abs(db(2700, 2700) + 3) < 0.1, `${db(2700, 2700)}`);
  assert.ok(db(5400, 2700) < -23);
  for (let hz = 100; hz <= 2700; hz += 100) assert.ok(db(hz, 2700) < 0.05, `${hz} Hz`);
});
