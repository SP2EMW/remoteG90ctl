// SPDX-License-Identifier: GPL-3.0-or-later
//
// WSPR signals for the tests: messages to bits and tones to audio. Not in the
// page: the program does not transmit WSPR (decisions.md D77).

import { callHash, tonesOf } from "../../src/remoteg90ctl/server/static/wspr.js";

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ ";
const at = (c) => CHARS.indexOf(c);

function callNumber(call) {
  const text = (/^.[0-9]/.test(call) && !/^..[0-9]/.test(call) ? ` ${call}` : call).padEnd(6);
  return six(text);
}
function six(t) {
  let n = at(t[0]) * 36 + at(t[1]);
  n = n * 10 + at(t[2]);
  for (const c of t.slice(3)) n = n * 27 + at(c) - 10;
  return n;
}

// "K1ABC FN42 37", "PJ4/K1ABC 37" or "<PJ4/K1ABC> FK52UD 37" to 81 bits.
export function bitsOf(message) {
  const words = message.split(" ");
  const dbm = Number(words.at(-1));
  let n1;
  let n2;
  if (words[0].startsWith("<")) {
    const grid = words[1].padEnd(6);
    n1 = six(grid.slice(1) + grid[0]);
    n2 = 128 * callHash(words[0].slice(1, -1)) - (dbm + 1) + 64;
  } else if (words.length === 3) {
    const [a, b, c, d] = words[1];
    const letter = (x) => x.charCodeAt(0) - 65;
    n1 = callNumber(words[0]);
    n2 = 128 * ((179 - 10 * letter(a) - Number(c)) * 180 + 10 * letter(b) + Number(d)) + dbm + 64;
  } else {
    const [left, right] = words[0].split("/");
    let number;
    if (right.length === 1) [n1, number] = [callNumber(left), 60000 + at(right)];
    else if (right.length === 2) [n1, number] = [callNumber(left), 60026 + Number(right)];
    else [n1, number] = [callNumber(right), [...left.padStart(3)].reduce((n, c) => 37 * n + at(c), 0)];
    const add = number >= 32768 ? 2 : 1;
    n2 = 128 * (number - 32768 * (add - 1)) + dbm + add + 64;
  }
  const bits = [];
  for (let i = 27; i >= 0; i--) bits.push(Math.floor(n1 / 2 ** i) % 2);
  for (let i = 21; i >= 0; i--) bits.push((n2 >> i) & 1);
  return [...bits, ...new Array(31).fill(0)];
}

// The same numbers in every run.
export function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RATE = 12000;

// A slot of 114 s: the signals { message, snr (dB in 2500 Hz), freq, dt, drift }
// in white noise.
export function slot(signals, seed, noise = 0.05) {
  const next = random(seed);
  const audio = new Float32Array(114 * RATE);
  // White noise of this level up to 6 kHz: 2500/6000 of its power counts.
  for (let i = 0; i < audio.length; i++) {
    audio[i] = noise * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  }
  for (const { message, snr, freq = 1500, dt = 0, drift = 0 } of signals) {
    const tones = tonesOf(bitsOf(message));
    const level = noise * Math.sqrt((2 * 10 ** (snr / 10) * 2500) / 6000);
    const start = Math.round((1 + dt) * RATE);
    let phase = 6.28 * next();
    for (let i = 0; i < 162 * 8192; i++) {
      const s = i >> 13;
      phase += (2 * Math.PI * (freq + ((drift / 2) * (s - 81)) / 81 + ((tones[s] - 1.5) * RATE) / 8192)) / RATE;
      const k = start + i;
      if (k >= 0 && k < audio.length) audio[k] += level * Math.sin(phase);
    }
  }
  return audio;
}
