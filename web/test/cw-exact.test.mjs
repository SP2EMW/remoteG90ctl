// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";

import { MORSE } from "../../src/remoteg90ctl/server/static/cw.js";
import { CwListener, CwReader } from "../../src/remoteg90ctl/server/static/cw-exact.js";

const RATE = 8000;
const TONE = 900;
const NOISE = 0.05; // rms
const CODE = new Map(Object.entries(MORSE).map(([code, sign]) => [sign, code]));
const TEXT = "CQ CQ DE SP2EMW SP2EMW K OK1ABC DE SP2EMW TNX FER CALL UR RST 579 NAME DAN";

function random(seed) {
  let a = seed;
  return () => {
    a = Math.imul(a, 48271) >>> 0;
    a = a % 2147483647 || 1;
    return a / 2147483647;
  };
}

// A keyed tone in noise. `db`: the signal against the noise in 2.5 kHz; `wpm(i)`
// the speed at each character; `spaced`: the gaps between characters and words
// this much longer; `jitter`: of the lengths (a hand key); `level(t)`: fading.
function keyed(text, { db = 10, wpm = () => 20, spaced = 1, jitter = 0, dash = 3, level = () => 1, seed = 5, tone = TONE } = {}) {
  const rnd = random(seed);
  const normal = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const hand = () => Math.max(0.4, 1 + jitter * normal());
  const marks = [];
  let t = 2;
  [...text].forEach((sign, i) => {
    const dot = 1.2 / wpm(i);
    if (sign === " ") {
      t += 4 * dot * spaced;
      return;
    }
    for (const element of CODE.get(sign)) {
      const length = (element === "-" ? dash : 1) * dot * hand();
      marks.push([t, t + length]);
      t += length + dot * hand();
    }
    t += dot * (3 * spaced - 1);
  });
  const amplitude = NOISE * Math.sqrt(2 * (2500 / (RATE / 2)) * 10 ** (db / 10));
  const samples = new Float32Array(Math.ceil((t + 4) * RATE));
  let at = 0;
  let key = 0;
  for (let i = 0; i < samples.length; i++) {
    const now = i / RATE;
    while (at < marks.length && now >= marks[at][1]) at++;
    const down = at < marks.length && now >= marks[at][0] ? 1 : 0;
    key += (down - key) * 0.04;
    samples[i] = NOISE * normal() + amplitude * level(now) * key * Math.sin(2 * Math.PI * tone * now);
  }
  return samples;
}

function read(samples, tone = TONE, block = 160) {
  const reader = new CwReader(tone);
  for (let i = 0; i < samples.length; i += block) reader.push(samples.subarray(i, i + block));
  return reader;
}

// Characters wrong, missing or extra, for each character sent.
function errors(sent, got) {
  let row = Array.from({ length: got.length + 1 }, (_, i) => i);
  for (let i = 1; i <= sent.length; i++) {
    const next = [i];
    for (let j = 1; j <= got.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (sent[i - 1] === got[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[got.length] / sent.length;
}

function close(options, limit, text = TEXT) {
  const { text: got } = read(keyed(text, options));
  const share = errors(text, got.trim());
  assert.ok(share <= limit, `${(100 * share).toFixed(0)} % wrong: ${got}`);
}

test("a clean signal is read without an error", () => {
  const reader = read(keyed(TEXT));
  assert.equal(reader.text.trim(), TEXT);
  assert.ok(Math.abs(reader.wpm - 20) < 2, `${reader.wpm} WPM`);
});

test("a signal far under the noise of the passband is read", () => close({ db: -6 }, 0.05));

test("a fading signal is read", () =>
  close({ db: 8, level: (t) => 10 ** ((-15 / 20) * (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 15))) }, 0.08));

test("a hand key with long dashes is read", () => close({ db: 6, wpm: () => 15, jitter: 0.15, dash: 3.6 }, 0.08));

test("fast sending is read", () => close({ db: 8, wpm: () => 35 }, 0.05));

test("a change of speed is followed", () => close({ db: 6, wpm: (i) => (i < TEXT.length / 2 ? 16 : 25) }, 0.08));

// As in the owner's recording of 2026-12-30, with speeds further apart.
test("two stations that take turns at different speeds are both read", () => {
  const overs = ["CQ DE SP2EMW K", "SP2EMW DE OK1ABC K", "OK1ABC UR 5NN TU", "TU 5NN 73"];
  const text = overs.join(" ");
  const over = [...text].map((_, i) => overs.findIndex((_, n) => i < overs.slice(0, n + 1).join(" ").length + 1));
  close({ db: 15, wpm: (i) => (over[i] % 2 === 0 ? 14 : 30) }, 0.03, text);
});

test("characters spaced out for learners still make words", () => {
  const { text } = read(keyed(TEXT, { db: 6, wpm: () => 18, spaced: 2 }));
  // The words fall apart until the spacing is learnt.
  const late = "SP2EMW TNX FER CALL UR RST 579 NAME DAN";
  assert.ok(text.includes(late), text);
});

test("noise alone gives hardly any text", () => {
  const rnd = random(3);
  const { text } = read(new Float32Array(60 * RATE).map(() => 0.1 * (rnd() - 0.5)));
  assert.ok(text.replaceAll(" ", "").length <= 6, text);
});

test("silence gives no text", () => assert.equal(read(new Float32Array(10 * RATE)).text, ""));

test("the size of the blocks does not matter", () => {
  const samples = keyed("CQ DE SP2EMW K");
  assert.equal(read(samples, TONE, 37).text, read(samples, TONE, 4000).text);
});

test("the chosen station is read from before the choice, until it is left", () => {
  const at8 = keyed("CQ CQ DE SP2EMW SP2EMW K");
  const samples = new Float32Array(at8.length * 6);
  for (let i = 0; i < samples.length; i++) samples[i] = at8[Math.floor(i / 6)];
  const listener = new CwListener(48000);
  let told = 0;
  listener.onText = () => told++;
  const packets = (from, to) => {
    for (let i = from * 48000; i < Math.min(samples.length, to * 48000); i += 960) listener.push(samples.subarray(i, i + 960));
  };
  packets(0, 6);
  assert.equal(listener.reader, null);
  assert.equal(told, 0);
  listener.choose(TONE);
  assert.ok(listener.reader.text.startsWith("CQ C"), listener.reader.text);
  packets(6, 60);
  assert.equal(listener.reader.text.trim(), "CQ CQ DE SP2EMW SP2EMW K");
  assert.ok(told > 5);
  listener.leave(true);
  assert.equal(listener.reader, null);
  listener.choose(TONE);
  assert.equal(listener.reader.text, ""); // nothing heard before a retune comes back
});

// The owner's report 2026-12-31: when the chosen station paused, the reader took
// the leak of a stronger one 150 Hz beside for it.
test("a stronger station beside is not read in the pauses of the chosen one", () => {
  const chosen = "TEST R4RD R4RD";
  const wanted = keyed(chosen, { wpm: () => 32, db: 15 });
  for (const [offHz, db] of [[150, 40], [-150, 40], [100, 25]]) {
    const other = keyed("R2TIRA 5NN 133 154 TU TEST R2TIRA R2TIRA", { wpm: () => 28, db, seed: 9, tone: TONE + offHz });
    const samples = new Float32Array(Math.max(other.length, wanted.length));
    samples.set(wanted);
    for (let i = 0; i < other.length; i++) samples[i] += other[i];
    const text = read(samples, TONE).text.trim();
    assert.equal(text, chosen, `${offHz} Hz, ${db} dB`);
  }
});

test("the text kept does not grow without end", () => {
  const reader = new CwReader(TONE);
  reader.text = "E".repeat(5000);
  reader.push(new Float32Array(RATE));
  assert.equal(reader.text.length, 3000);
});

test("a click near a tone finds it, weak ones too", () => {
  const near = (samples, hz) => {
    const listener = new CwListener(RATE);
    listener.push(samples.subarray(0, 12 * RATE));
    return listener.toneNear(hz);
  };
  for (const db of [10, -6]) {
    const samples = keyed(TEXT, { db });
    for (const off of [-40, 0, 40]) assert.ok(Math.abs(near(samples, TONE + off) - TONE) <= 4, `${db} dB, ${off} Hz`);
    assert.equal(near(samples, TONE + 400), TONE + 400); // nothing there: the clicked place
  }
  assert.equal(near(new Float32Array(0), 700), 700);
});
