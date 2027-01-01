// SPDX-License-Identifier: GPL-3.0-or-later
//
// Olivia 8/250 reception (web/src/olivia.ts): signals made here from the
// description of the mode are decoded back, also with noise, off the set tone,
// with the sideband turned over and at a slightly different sample rate; noise
// alone prints nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { OliviaDecoder, oliviaSeconds, oliviaSendable } from "../../src/remoteg90ctl/server/static/olivia.js";

const RATE = 8000; // the decoder takes any multiple; 48000 is tried once
const KEY = 0xe257e6d0291574ecn;

// A test helper, not the encoder: 3 characters to 64 tones. The Walsh function
// of a 7-bit code: the parity of the place and the low 6 bits, a constant one
// turned over for the seventh bit (as the mode's transform gives them).
function blockTones(codes) {
  const symbols = new Array(64).fill(0);
  const ones = (n) => n.toString(2).replaceAll("0", "").length;
  codes.forEach((code, c) => {
    const low = code & 63;
    for (let i = 0; i < 64; i++) {
      let negative = (ones(low & i) + ones(low) + (code >> 6)) % 2 === 1;
      if ((KEY >> BigInt((c * 13 + i) % 64)) & 1n) negative = !negative;
      if (negative) symbols[i] |= 1 << ((c + i) % 3);
    }
  });
  return symbols.map((s) => s ^ (s >> 1));
}

function random(seed) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 0.5) / 2 ** 32;
  };
}

function noise(length, sigma, seed = 1) {
  const r = random(seed);
  return Float32Array.from({ length }, () => sigma * Math.sqrt(-2 * Math.log(r())) * Math.cos(2 * Math.PI * r()));
}

// Each tone in a raised cosine over two symbols, `hz` in the middle.
function signal(text, { hz = 1500, rate = RATE, speed = 1, reversed = false, before = 0.7 } = {}) {
  const codes = [...text].map((c) => c.charCodeAt(0));
  while (codes.length % 3 !== 0) codes.push(0);
  const tones = [];
  for (let i = 0; i < codes.length; i += 3) tones.push(...blockTones(codes.slice(i, i + 3)));
  const symbol = (rate * 0.032) / speed;
  const out = new Float32Array(Math.ceil((tones.length + 1) * symbol + (before + 1) * rate));
  tones.forEach((tone, n) => {
    const f = hz + ((reversed ? 7 - tone : tone) - 3.5) * 31.25 * speed;
    const from = Math.round(before * rate + n * symbol);
    for (let i = 0; i < 2 * symbol; i++) {
      const w = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / symbol);
      out[from + i] += 0.1 * w * Math.cos((2 * Math.PI * f * i) / rate + n * 1.7);
    }
  });
  return out;
}

// The signal's power is 0.1 ** 2 / 2 * 0.75 (two overlapping windows), the noise's over half the rate.
function withNoise(samples, snr2500, seed = 1) {
  const power = ((0.1 ** 2 / 2) * 0.75) / 10 ** (snr2500 / 10);
  const n = noise(samples.length, Math.sqrt((power * RATE) / 2 / 2500), seed);
  return samples.map((x, i) => x + n[i]);
}

function decode(samples, { tone = 1500, rate = RATE, reversed = false } = {}) {
  const decoder = new OliviaDecoder(rate);
  decoder.tone = tone;
  decoder.reversed = reversed;
  let text = "";
  decoder.onText = (t) => (text += t);
  for (let i = 0; i < samples.length; i += 960) decoder.push(samples.slice(i, i + 960));
  return { text, decoder };
}

const TEXT = "cq de SP0TEST SP0TEST pse k\n";

test("a clean signal reads in full, with nothing before its first block", () => {
  const { text, decoder } = decode(signal(TEXT));
  assert.equal(text, TEXT);
  assert.ok(decoder.quality > 0.9, String(decoder.quality));
});

test("every character the mode carries", () => {
  let all = "";
  for (let code = 32; code < 127; code++) all += String.fromCharCode(code);
  assert.equal(decode(signal(all)).text, all);
});

test("a new line comes as CR, LF or both", () => {
  assert.equal(decode(signal("A\rB\nC\r\nDE\r\nF")).text, "A\nB\nC\nDE\nF");
});

test("audio at 48 kHz, as the page gives it", () => {
  assert.equal(decode(signal("TEST 48", { rate: 48000 }), { rate: 48000 }).text, "TEST 48");
});

test("a station beside the set tone is found, and the tone says where", () => {
  for (const off of [-30, -13, 22, 30]) {
    const { text, decoder } = decode(signal(TEXT, { hz: 1500 + off }));
    assert.equal(text, TEXT, `${off} Hz`);
    assert.ok(Math.abs(decoder.toneNow - 1500 - off) < 3, `${off} Hz: ${decoder.toneNow}`);
  }
});

test("a station too far off prints no rubbish", () => {
  for (const off of [-47, 44]) assert.equal(decode(signal(TEXT, { hz: 1500 + off })).text, "", `${off} Hz`);
});

test("weak signals: 8 dB under the noise of 2.5 kHz", () => {
  for (const seed of [1, 2, 3]) assert.equal(decode(withNoise(signal(TEXT), -8, seed)).text, TEXT, `seed ${seed}`);
});

test("AFC off: only the set tone; turned off on a station, the tone stays on it", () => {
  const decoder = new OliviaDecoder(RATE);
  let text = "";
  decoder.onText = (t) => (text += t);
  decoder.afc = false;
  decoder.push(signal(TEXT, { hz: 1522 }));
  assert.equal(text, "");
  assert.equal(decoder.toneNow, 1500);
  decoder.push(signal(TEXT, { hz: 1505 }));
  assert.equal(text, TEXT);

  const samples = signal(TEXT, { hz: 1522 });
  const half = Math.floor(samples.length / 2);
  text = "";
  decoder.afc = true;
  decoder.push(samples.slice(0, half));
  decoder.afc = false;
  assert.ok(Math.abs(decoder.tone - 1522) < 3, String(decoder.tone));
  decoder.push(samples.slice(half));
  assert.equal(text, TEXT); // nothing lost on the way
});

test("AFC off: a click looks once for the station, and the tone stays on it", () => {
  const decoder = new OliviaDecoder(RATE);
  const found = [];
  let text = "";
  decoder.onText = (t) => (text += t);
  decoder.onFound = (hz) => found.push(hz);
  decoder.afc = false;
  decoder.seek();
  decoder.push(signal(TEXT, { hz: 1478 }));
  assert.equal(text, TEXT);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0] - 1478) < 3 && decoder.tone === found[0], String(found));
  text = "";
  decoder.push(signal(TEXT, { hz: 1500 })); // another station: not followed
  assert.equal(text, "");
  // Nothing there: after the time to look, only the set tone again.
  decoder.seek();
  decoder.push(new Float32Array(16 * RATE));
  decoder.push(signal(TEXT, { hz: 1500 }));
  assert.equal(text, "");
  assert.equal(found.length, 1);
});

test("what can be sent, and how long it takes", () => {
  assert.equal(oliviaSendable("zażółć\tA~\r\nb"), "zaA~\nb");
  assert.equal(oliviaSeconds("abc"), 2.048 + 0.032);
  assert.equal(oliviaSeconds("ab\n"), 2 * 2.048 + 0.032); // a new line is CR LF
});

test("the sideband turned over", () => {
  const samples = signal(TEXT, { reversed: true });
  assert.equal(decode(samples, { reversed: true }).text, TEXT);
  assert.notEqual(decode(samples).text, TEXT);
});

test("a sound card 300 ppm off", () => {
  for (const speed of [1.0003, 0.9997]) assert.equal(decode(signal(TEXT.repeat(2), { speed })).text, TEXT.repeat(2));
});

test("noise alone, a carrier and silence print nothing", () => {
  assert.equal(decode(noise(60 * RATE, 0.1, 5)).text, "");
  assert.equal(decode(noise(20 * RATE, 0.001, 6).map((x, i) => x + 0.1 * Math.cos((2 * Math.PI * 1480 * i) / RATE))).text, "");
  assert.equal(decode(new Float32Array(10 * RATE)).text, "");
});

test("the next station in turn, at its own time and place, and the end of a signal", () => {
  const one = signal("SP0AA K", { hz: 1490 });
  const two = signal("SP0BB SK", { hz: 1512, before: 0.31 });
  const samples = new Float32Array(one.length + two.length + 4 * RATE);
  samples.set(one);
  samples.set(two, one.length);
  const { text, decoder } = decode(withNoise(samples, 3));
  assert.equal(text, "SP0AA KSP0BB SK");
  assert.equal(decoder.locked, false);
});
