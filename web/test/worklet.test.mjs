// SPDX-License-Identifier: GPL-3.0-or-later
//
// The receive player in the AudioWorklet (web/src/audio-worklet.ts), run in
// node with the worklet's globals stubbed: after a stall and a burst of audio
// the buffer goes back to its target at once (note #189, 2026-11-18).

import assert from "node:assert/strict";
import { test } from "node:test";

const processors = new Map();
globalThis.sampleRate = 48000;
globalThis.AudioWorkletProcessor = class {
  constructor() {
    this.port = { onmessage: null, postMessage() {} };
  }
};
globalThis.registerProcessor = (name, ctor) => processors.set(name, ctor);
const { nextTarget } = await import("../../src/remoteg90ctl/server/static/audio-worklet.js");

const QUANTUM = 128;

function player() {
  const p = new (processors.get("rx-player"))();
  const push = (samples) => p.port.onmessage({ data: { type: "push", samples } });
  const play = () => {
    const out = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
    p.process([], [out]);
    return out[0];
  };
  return { p, push, play };
}

test("a burst after a stall is taken back to the target at once, without a jump", () => {
  const { p, push, play } = player();
  push(new Float32Array(4800).fill(0.5)); // 100 ms, the first target: playback starts
  play();
  play(); // faded in by now
  push(new Float32Array(48000).fill(0.5)); // a 1 s burst after a stall
  const out = play();
  assert.ok(p.buffered <= 4800, `buffered ${p.buffered}`);
  // A constant signal stays constant across the jump: no click.
  for (const v of out) assert.ok(Math.abs(v - 0.5) < 1e-6);
});

test("the page's limit sets where a burst is cut, never closer than 40 ms above the target", () => {
  const { p, push, play } = player();
  p.port.onmessage({ data: { type: "limit", limit: 0 } });
  push(new Float32Array(4800 + 1920 + 1000).fill(0.2)); // just over target + 40 ms
  play();
  assert.ok(p.buffered <= 4800);
  const second = player();
  second.push(new Float32Array(9000).fill(0.2)); // 188 ms: under the default 200 ms
  second.play();
  assert.ok(second.p.buffered > 9000 - 3 * QUANTUM);
});

test("audio left over the target leaves the buffer in seconds, down to 20 ms above it", () => {
  const { p, push, play } = player();
  p.port.onmessage({ data: { type: "limit", limit: 48000 } }); // no cut: the slow way is looked at
  push(new Float32Array(4800 + 4800).fill(0.3)); // 100 ms over the 100 ms target
  // Audio comes in as fast as it is played: 15 s of quanta.
  let quanta = 0;
  let at5 = 0;
  for (; quanta < (15 * 48000) / QUANTUM; quanta++) {
    push(new Float32Array(QUANTUM).fill(0.3));
    const out = play();
    if (quanta < 2) continue; // fades in
    for (const v of out) assert.ok(Math.abs(v - 0.3) < 1e-6);
    if (quanta === Math.round((5 * 48000) / QUANTUM)) at5 = p.buffered;
  }
  // One sample a quantum: 1875 samples (39 ms) gone after 5 s.
  assert.ok(Math.abs(at5 - (9600 - 1875)) < 2 * QUANTUM, `after 5 s ${at5}`);
  // At 20 ms above the target it stays: no more is skipped.
  assert.ok(p.buffered >= 4800 + 960 - QUANTUM && p.buffered <= 4800 + 960 + QUANTUM, `buffered ${p.buffered}`);
  assert.equal(p.underruns, 0);
});

test("the target grows after an underrun and starts small", () => {
  const { p, push, play } = player();
  assert.equal(p.target, 4800);
  push(new Float32Array(4800).fill(0.1));
  for (let i = 0; i < 40; i++) play(); // plays it all, then runs dry
  assert.equal(p.underruns, 1);
  assert.equal(p.target, 4800 + 960);
});

test("after an underrun the target grows by 20 ms up to 200 ms, then by 5 ms up to 250 ms", () => {
  const ms = (samples) => (samples / 48000) * 1000;
  let target = 4800; // 100 ms
  const steps = [];
  while (true) {
    const next = nextTarget(target);
    if (next === target) break;
    steps.push([ms(target), ms(next)]);
    target = next;
  }
  assert.deepEqual(steps.slice(0, 5).map(([a, b]) => b - a), [20, 20, 20, 20, 20]);
  assert.equal(ms(target), 250);
  assert.ok(steps.filter(([a]) => a >= 200).every(([a, b]) => b - a === 5));
  assert.equal(nextTarget(9600), 9840); // 200 ms -> 205 ms
});

test("each gap's length goes to the page once, a retune is no gap", () => {
  const { p, push, play } = player();
  const sent = [];
  p.port.postMessage = (m) => sent.push(m);
  push(new Float32Array(4800).fill(0.1)); // the first target: playback starts
  for (let i = 0; i < 4800 / QUANTUM + 1; i++) play(); // runs out
  for (let i = 0; i < 10; i++) play(); // silence
  push(new Float32Array(9600).fill(0.1)); // back, above the grown target
  for (let i = 0; i < 64; i++) play();
  const gaps = sent.flatMap((m) => m.gaps);
  assert.equal(gaps.length, 1);
  assert.ok(gaps[0] > 10 * QUANTUM / 48 && gaps[0] < 12 * QUANTUM / 48, `gap ${gaps[0]} ms`);
  p.port.onmessage({ data: { type: "flush" } });
  push(new Float32Array(9600).fill(0.1));
  for (let i = 0; i < 128; i++) play();
  assert.equal(sent.flatMap((m) => m.gaps).length, 1);
});

test("the page's buffer sets the start and the most of the target", () => {
  assert.equal(nextTarget(9600, 9700), 9700); // stops at the most
  assert.equal(nextTarget(4800, 24000), 5760);
  const { p, push, play } = player();
  p.port.onmessage({ data: { type: "buffer", min: 9600, max: 9600 } }); // 200-200 ms
  push(new Float32Array(9000).fill(0.1)); // 188 ms: not yet
  play();
  assert.equal(p.playing, false);
  push(new Float32Array(1000).fill(0.1));
  play();
  assert.equal(p.playing, true);
  for (let i = 0; i < 100; i++) play(); // runs out: the target cannot grow
  assert.equal(p.target, 9600);
});

// Audio review 2026-12-23: breaking these went unnoticed by the tests.

test("the target goes back to its start after calm minutes", () => {
  const { p, push, play } = player();
  p.target = 5760; // grown by 20 ms
  push(new Float32Array(12000).fill(0.1));
  let quanta = 0;
  while (p.target > 4800 && quanta < (20 * 60 * 48000) / QUANTUM) {
    push(new Float32Array(QUANTUM).fill(0.1));
    play();
    quanta++;
  }
  assert.equal(p.target, 4800);
  assert.equal(p.underruns, 0);
});

test("after a calm minute the target shrinks by 10 ms every 5 s; a gap starts the minute anew", () => {
  const { p, push, play } = player();
  p.target = 12000; // 250 ms, the most
  push(new Float32Array(14400).fill(0.1));
  const run = (seconds) => {
    for (let i = 0; i < Math.round((seconds * 48000) / QUANTUM); i++) {
      push(new Float32Array(QUANTUM).fill(0.1));
      play();
    }
  };
  run(59);
  assert.equal(p.target, 12000);
  run(2);
  assert.equal(p.target, 12000 - 480);
  run(10);
  assert.equal(p.target, 12000 - 3 * 480);
  while (p.underruns === 0) play(); // a gap
  const grown = p.target;
  assert.ok(grown > 12000 - 3 * 480);
  push(new Float32Array(14400).fill(0.1));
  run(59);
  assert.equal(p.target, grown);
  run(75 + 5); // from 250 to 100 ms takes 75 s after the minute
  assert.equal(p.target, 4800);
});

test("below half the target a sample is repeated, so the buffer lasts longer", () => {
  const { p, push, play } = player();
  push(new Float32Array(4800).fill(0.1));
  while (p.buffered >= 2400) play();
  const before = p.buffered;
  for (let i = 0; i < 10; i++) play();
  assert.equal(before - p.buffered, 10 * (QUANTUM - 1));
});

test("more than the ring holds: the newest 2 s stay, in order", () => {
  const { p, push } = player();
  push(Float32Array.from({ length: 96000 + 500 }, (_, i) => i));
  assert.equal(p.buffered, 96000);
  assert.equal(p.ring[p.read], 500);
  assert.equal(p.ring[(p.read + 95999) % 96000], 96499);
});

test("the audio fades out before a gap and in after it, a retune starts anew", () => {
  const { p, push, play } = player();
  const heard = [];
  const listen = (quanta) => {
    for (let i = 0; i < quanta; i++) heard.push(...play());
  };
  push(new Float32Array(4800).fill(0.5));
  listen(50); // plays it all, then silence
  push(new Float32Array(9600).fill(0.5));
  listen(50);
  p.port.onmessage({ data: { type: "flush" } });
  listen(1);
  push(new Float32Array(9600).fill(0.5));
  listen(10);
  assert.equal(p.underruns, 1);
  assert.ok(Math.max(...heard) > 0.499); // full level in between
  // The steepest step up is the 5 ms fade; a retune may cut at once.
  let up = 0;
  let down = 0;
  const retune = 100 * QUANTUM;
  for (let i = 1; i < heard.length; i++) {
    up = Math.max(up, heard[i] - heard[i - 1]);
    if (i !== retune) down = Math.max(down, heard[i - 1] - heard[i]);
  }
  assert.ok(heard[0] < 0.01 && up <= 0.5 / 240 + 1e-6, `up ${up}`);
  assert.ok(down <= 0.5 / 720 + 1e-6, `down ${down}`);
});
