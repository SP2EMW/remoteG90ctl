// SPDX-License-Identifier: GPL-3.0-or-later
//
// The signal to noise ratio in the RTTY, PSK and Olivia windows (owner's
// request 2027-01-01): signals of a known ratio in 2500 Hz, made here.

import assert from "node:assert/strict";
import { test } from "node:test";

import { oliviaSnrBands } from "../../src/remoteg90ctl/server/static/olivia.js";
import { pskSnrBands } from "../../src/remoteg90ctl/server/static/psk.js";
import { rttySnrBands } from "../../src/remoteg90ctl/server/static/rtty.js";
import { SnrMeter, snrText } from "../../src/remoteg90ctl/server/static/snr.js";

const RATE = 8000;
const SECONDS = 8;

function random(seed) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 0.5) / 2 ** 32;
  };
}

// Tones at random out of `hz`, one a symbol, without a jump of the phase.
function tones(hz, baud, seed = 3) {
  const r = random(seed);
  let phase = 0;
  let f = hz[0];
  let left = 0;
  return Float64Array.from({ length: SECONDS * RATE }, () => {
    if (left-- <= 0) {
      f = hz[Math.floor(r() * hz.length)];
      left = Math.round(RATE / baud) - 1;
    }
    phase += (2 * Math.PI * f) / RATE;
    return Math.cos(phase);
  });
}

// BPSK with the amplitude of a cosine across a reversal.
function psk(hz, baud, seed = 4) {
  const r = random(seed);
  const symbols = Array.from({ length: SECONDS * baud + 2 }, () => (r() < 0.5 ? 1 : -1));
  return Float64Array.from({ length: SECONDS * RATE }, (_, i) => {
    const t = (i * baud) / RATE;
    const w = 0.5 - 0.5 * Math.cos(Math.PI * (t % 1));
    return (symbols[Math.floor(t)] * (1 - w) + symbols[Math.floor(t) + 1] * w) * Math.cos((2 * Math.PI * hz * i) / RATE);
  });
}

const power = (x) => x.reduce((sum, v) => sum + v * v, 0) / x.length;

// White noise, or only what a filter of 300-2700 Hz lets through.
function noise(filtered, seed = 9) {
  const r = random(seed);
  const white = Float64Array.from({ length: SECONDS * RATE }, () => Math.sqrt(-2 * Math.log(r())) * Math.cos(2 * Math.PI * r()));
  if (!filtered) return white;
  const taps = Array.from({ length: 201 }, (_, i) => {
    const t = i - 100;
    const pass = (f) => (t === 0 ? (2 * f) / RATE : Math.sin((2 * Math.PI * f * t) / RATE) / (Math.PI * t));
    return (pass(2700) - pass(300)) * (0.5 + 0.5 * Math.cos((Math.PI * t) / 101));
  });
  return white.map((_, i) => taps.reduce((sum, tap, k) => sum + tap * (white[i - k] ?? 0), 0));
}

function measure(signal, db, bands, { filtered = false, beside = null } = {}) {
  const gain = Math.sqrt((10 ** (db / 10) * (2500 / (RATE / 2))) / power(signal)); // the noise's power is 1 over 4 kHz
  const n = noise(filtered);
  const meter = new SnrMeter(RATE);
  meter.push(Float32Array.from(signal, (v, i) => 0.01 * (gain * v + n[i] + (beside === null ? 0 : beside[i]))));
  return meter.snr(bands);
}

const olivia = (hz) => Array.from({ length: 8 }, (_, i) => hz + (i - 3.5) * 31.25);
const around = (hz, half) => [[hz - half, hz + half]];
const KINDS = [
  ["RTTY", tones([2125, 2295], 45.45), rttySnrBands({ mark: 2125, space: 2295 }), -8],
  ["RTTY in U-D", tones([2125, 2295], 45.45), rttySnrBands({ mark: 2295, space: 2125 }), -8],
  ["PSK31", psk(1000, 31.25), pskSnrBands(1000, 31), -12],
  ["PSK63", psk(1000, 62.5), pskSnrBands(1000, 63), -10],
  ["Olivia", tones(olivia(1500), 31.25), oliviaSnrBands(1500), -12],
  ["Olivia low in the audio", tones(olivia(450), 31.25), oliviaSnrBands(450), -10],
];

for (const [name, signal, bands, weakest] of KINDS) {
  test(`${name}: the ratio as made, from weak to strong`, () => {
    for (const db of [weakest, 0, 15, 25]) {
      const found = measure(signal, db, bands);
      // The keying of a strong RTTY signal reaches where the noise is taken.
      const tolerance = db < -5 || (db > 20 && name.startsWith("RTTY")) ? 2 : 1.2;
      assert.ok(found !== null && Math.abs(found - db) < tolerance, `${db} dB: ${found}`);
    }
    const found = measure(signal, 5, bands, { filtered: true });
    assert.ok(Math.abs(found - 5) < 1.2, `in the radio's filter: ${found}`);
  });
}

test("a strong station beside is not the noise", () => {
  const beside = psk(1180, 31.25, 8).map((v) => 10 * v);
  const found = measure(psk(1000, 31.25), 3, pskSnrBands(1000, 31), { beside });
  assert.ok(Math.abs(found - 3) < 1.5, String(found));
});

test("noise alone is next to nothing; silence and a short while give no number", () => {
  const found = measure(new Float64Array(SECONDS * RATE).fill(1e-9), -100, around(1500, 140));
  assert.ok(found === null || found < -14, String(found));
  const meter = new SnrMeter(48000);
  assert.equal(meter.snr(around(1000, 45)), null);
  meter.push(new Float32Array(5 * 48000));
  assert.equal(meter.snr(around(1000, 45)), null);
  meter.reset();
  meter.push(Float32Array.from({ length: 4800 }, () => Math.random()));
  assert.equal(meter.snr(around(1000, 45)), null);
});

test("shown in whole dB with the sign, as in the FT8 list", () => {
  assert.deepEqual([-7.6, -0.4, 0, 12.4, null].map(snrText), ["SNR -8 dB", "SNR +0 dB", "SNR +0 dB", "SNR +12 dB", ""]);
});
