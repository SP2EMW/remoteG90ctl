// SPDX-License-Identifier: GPL-3.0-or-later
//
// "free TX" (owner's request 2026-12-17): the quietest place for our signal.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BAND_RATE, BandHeard, bandPower, HEARD_FOR_MS, placeText, quietestTone } from "../../src/remoteg90ctl/server/static/free-tone.js";

const FT8_WIDTH = 50;

// Noise with signals [lowest Hz, width, amplitude]: a tone that hops inside its band.
function cycle(signals, { seconds = 13, seed = 1, passband = [0, 6000] } = {}) {
  let state = seed;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const out = new Float32Array(seconds * BAND_RATE);
  const gauss = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  if (passband[0] === 0) for (let i = 0; i < out.length; i++) out[i] = 0.1 * gauss();
  else {
    // Noise only inside the passband: many tones with random phases.
    for (let hz = passband[0]; hz < passband[1]; hz += 1.7) {
      const phase = 2 * Math.PI * random();
      const amplitude = 0.01 * Math.abs(gauss());
      for (let i = 0; i < out.length; i++) out[i] += amplitude * Math.sin((2 * Math.PI * hz * i) / BAND_RATE + phase);
    }
  }
  for (const [low, width, amplitude] of signals) {
    let phase = 0;
    let hz = low;
    for (let i = 0; i < out.length; i++) {
      if (i % 1920 === 0) hz = low + Math.floor(random() * 8) * (width / 8);
      phase += (2 * Math.PI * hz) / BAND_RATE;
      out[i] += amplitude * Math.sin(phase);
    }
  }
  return bandPower(out);
}

const clear = (tone, width, signals) => signals.every(([low, w]) => tone + width < low || tone > low + w);

test("the middle of the widest gap, clear of every signal", () => {
  const signals = [[300, 50, 0.1], [700, 50, 0.05], [1200, 50, 0.1], [2300, 50, 0.1], [2600, 50, 0.05]];
  const place = quietestTone([cycle(signals)], FT8_WIDTH);
  assert.equal(place.free, true);
  assert.ok(clear(place.toneHz, FT8_WIDTH, signals));
  assert.ok(Math.abs(place.toneHz - 1750) < 40, `${place.toneHz}`); // between 1250 and 2300
});

test("a signal too weak to notice by ear counts too", () => {
  // -17 dB in 2500 Hz: noise 0.1 rms up to 6 kHz, so 0.0645 rms in 2500 Hz.
  const amplitude = Math.SQRT2 * 0.0645 * 10 ** (-17 / 20);
  const weak = [[1475, 50, amplitude]];
  const place = quietestTone([cycle(weak)], FT8_WIDTH);
  assert.equal(place.free, true);
  assert.ok(clear(place.toneHz, FT8_WIDTH, weak), `${place.toneHz}`);
});

test("noise alone is free almost everywhere, whatever the seed", () => {
  for (let seed = 1; seed <= 12; seed++) {
    const place = quietestTone([cycle([], { seed }), cycle([], { seed: seed + 100 }), cycle([], { seed: seed + 200, seconds: 6 })], FT8_WIDTH);
    assert.equal(place.free, true);
  }
});

test("busy in any of the cycles is busy", () => {
  const a = [[300, 1100, 0.3]];
  const b = [[1700, 1000, 0.3]];
  const place = quietestTone([cycle(a), cycle(b, { seed: 5 })], FT8_WIDTH);
  assert.ok(place.toneHz > 1400 && place.toneHz + FT8_WIDTH < 1700, `${place.toneHz}`);
});

test("the signal stays within 200-2800 Hz for every width", () => {
  for (const width of [25, 50, 80, 83.3, 160]) {
    const low = quietestTone([cycle([[400, 2400, 1]])], width);
    assert.ok(low.toneHz >= 200);
    const high = quietestTone([cycle([[200, 2350, 1]])], width);
    assert.ok(high.toneHz + width <= 2800);
  }
});

test("a full band: the least busy place, and it says so", () => {
  const signals = []; // gaps of 40 Hz, too narrow for ours
  for (let low = 200; low < 2800; low += 90) signals.push([low, 50, low === 1460 ? 0.2 : 0.5]);
  const place = quietestTone([cycle(signals)], FT8_WIDTH);
  assert.ok(Math.abs(place.toneHz - 1460) < 45, `${place.toneHz}`); // over the weak one
  assert.equal(place.free, false);
  assert.match(placeText(place), /no free place, this is the least busy/);
});

test("a crowd without gaps is not taken for noise: the quiet place is found", () => {
  const signals = [];
  for (let low = 200; low < 2800; low += 50) if (low !== 1500 && low !== 1550) signals.push([low, 50, 0.5]);
  const place = quietestTone([cycle(signals)], FT8_WIDTH);
  assert.ok(place.toneHz >= 1500 && place.toneHz <= 1550, `${place.toneHz}`);
});

test("outside the radio's filter nothing is heard: that is not free", () => {
  const signals = [[1000, 1000, 0.3]];
  const place = quietestTone([cycle(signals, { passband: [500, 2300], seconds: 6 })], FT8_WIDTH);
  assert.ok(place.toneHz >= 490 && place.toneHz + FT8_WIDTH <= 2310, `${place.toneHz}`);
  assert.equal(quietestTone([bandPower(new Float32Array(BAND_RATE))], FT8_WIDTH), null); // silence
});

test("our own cycles count first, the others when ours were not heard; old ones and another dial never", () => {
  const heard = new BandHeard();
  const even = (ms) => (ms / 15000) % 2 === 0;
  const lower = cycle([[1300, 1500, 0.3]]);
  const upper = cycle([[200, 1500, 0.3]]);
  heard.add(0, 14_074_000, lower);
  heard.add(15_000, 14_074_000, upper);
  assert.ok(heard.place(30_000, 14_074_000, 50, even).toneHz < 1300);
  assert.ok(heard.place(30_000, 14_074_000, 50, (ms) => !even(ms)).toneHz > 1700);
  assert.ok(heard.place(HEARD_FOR_MS + 10_000, 14_074_000, 50, even).toneHz > 1700);
  assert.equal(heard.place(30_000, 7_074_000, 50), null);
  assert.equal(heard.place(HEARD_FOR_MS + 20_000, 14_074_000, 50), null);
  assert.match(placeText(null), /no whole cycle heard/);
});
