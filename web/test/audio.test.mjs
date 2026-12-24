// SPDX-License-Identifier: GPL-3.0-or-later
//
// The server's frame numbers reach the FT8/FT4 receiver (owner's report
// 2026-11-14: decoding stopped while the audio played on). Chrome's Opus
// decoder takes only the first chunk's timestamp and counts on by 20 ms, so
// numbers from its output moved the audio against the server's clock after a
// new subscription or a lost frame. RxAudio keeps the numbers itself
// (FrameNumbers); here a decoder that numbers as Chrome does is simulated.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CwChannel } from "../../src/remoteg90ctl/server/static/cw.js";
import { FRAME_BUNDLE, FrameNumbers, overBacklog, RxAudio, silenceBad, TxAudio, unbundle } from "../../src/remoteg90ctl/server/static/audio.js";
import {
  CLOCK_BYTES,
  CycleCollector,
  FRAME_CLOCK,
  parseClock,
} from "../../src/remoteg90ctl/server/static/ft8.js";

const RATE = 48000;
const FRAME = 960;
const T0 = Date.UTC(2026, 10, 14, 12, 0, 0); // a cycle boundary

function clockFrame(seq, utcMs) {
  const buffer = new ArrayBuffer(CLOCK_BYTES);
  const view = new DataView(buffer);
  view.setUint8(0, FRAME_CLOCK);
  view.setUint8(1, 1);
  view.setUint32(4, seq, true);
  view.setFloat64(8, utcMs / 1000, true);
  return parseClock(buffer);
}

// One subscription as the server sends it: a clock frame every 50 frames,
// numbered from 0; `lost` frames never arrive. Each arriving frame goes to a
// Chrome-like decoder; the receiver gets the number `numberOf` gives.
function stream(collector, numbers, chrome, startMs, seconds, lost = new Set()) {
  for (let seq = 0; seq < seconds * 50; seq++) {
    if (seq % 50 === 0) collector.setClock(clockFrame(seq, startMs + seq * 20));
    if (lost.has(seq)) continue;
    numbers.given(seq);
    const chromeSeq = chrome.next++; // its own count, whatever came in
    const ours = numbers.decoded();
    collector.push(ours ?? chromeSeq, new Float32Array(FRAME).fill(0.1));
  }
}

function receiver() {
  const collector = new CycleCollector("FT8", RATE);
  const cycles = [];
  collector.onCycle = (cycle) => cycles.push(cycle.startMs);
  return { collector, cycles };
}

test("decoding goes on after the audio is subscribed anew", () => {
  const { collector, cycles } = receiver();
  const numbers = new FrameNumbers();
  const chrome = { next: 0 };
  stream(collector, numbers, chrome, T0, 60); // a minute of listening
  // Start FT8 while listening: a new subscription numbered from 0 again; the
  // page clears the numbers (RxAudio.newStream), Chrome's count goes on.
  numbers.clear();
  const before = cycles.length;
  stream(collector, numbers, chrome, T0 + 60_000, 45);
  assert.ok(cycles.length - before >= 2, `cycles after resubscribing: ${cycles.length - before}`);
});

test("a lost frame does not move the audio against the clock", () => {
  const { collector, cycles } = receiver();
  const numbers = new FrameNumbers();
  const lost = new Set(Array.from({ length: 120 }, (_, i) => 100 + i * 100)); // 1 in 100
  stream(collector, numbers, { next: 0 }, T0, 15 * 60, lost);
  // Every cycle of the quarter hour is cut, the last ones as on time as the first.
  assert.equal(cycles.length, 15 * 4);
  assert.equal(cycles.at(-1), T0 + (15 * 60 - 15) * 1000);
});

test("Chrome's own numbering alone loses the cycles (why the numbers are kept)", () => {
  const { collector, cycles } = receiver();
  const chrome = { next: 0 };
  const none = { given() {}, decoded: () => null, clear() {} };
  stream(collector, none, chrome, T0, 60);
  const before = cycles.length;
  stream(collector, none, chrome, T0 + 60_000, 45); // subscribed anew
  assert.equal(cycles.length - before, 0);
});

test("the numbers are kept for at most a second of frames", () => {
  const numbers = new FrameNumbers();
  for (let seq = 0; seq < 70; seq++) numbers.given(seq);
  assert.equal(numbers.decoded(), 70 - FrameNumbers.MAX_PENDING);
  numbers.clear();
  assert.equal(numbers.decoded(), null);
});

test("a broken sample becomes silence and stops nothing after it", () => {
  const samples = Float32Array.of(0.5, NaN, -1.2, Infinity, 0, -Infinity, 1e30, -0.25);
  silenceBad(samples);
  assert.deepEqual([...samples], [0.5, 0, Math.fround(-1.2), 0, 0, 0, 0, -0.25]);
  // A CW channel keeps a running sum: one NaN silenced it for good.
  const tone = () => Float32Array.from({ length: 8000 }, (_, i) => (i % 2000 < 1000 ? Math.sin((2 * Math.PI * 700 * i) / 8000) : 0));
  const keyed = (first) => {
    const channel = new CwChannel(700);
    channel.push(first);
    for (let i = 0; i < 5; i++) channel.push(tone());
    return channel.lastMarkAt > 0;
  };
  assert.equal(keyed(Float32Array.of(NaN)), false);
  const checked = Float32Array.of(NaN);
  silenceBad(checked);
  assert.equal(keyed(checked), true);
});

test("what the Opus decoder gives is checked before anything hears it", () => {
  const source = readFileSync(new URL("../src/audio.ts", import.meta.url), "utf8");
  const output = source.slice(source.indexOf("output: (data: AudioData) =>"));
  const checked = output.indexOf("silenceBad(samples)");
  assert.ok(checked > output.indexOf("data.copyTo(samples"));
  assert.ok(checked < output.indexOf("this.tap(seq, samples)"));
});

function bundle(frames, count = frames.length) {
  const size = 4 + frames.reduce((n, f) => n + 2 + f.length, 0);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, FRAME_BUNDLE);
  view.setUint8(1, count);
  let at = 4;
  for (const f of frames) {
    view.setUint16(at, f.length, true);
    bytes.set(f, at + 2);
    at += 2 + f.length;
  }
  return bytes.buffer;
}

test("a bundle of frames is taken apart in order (\"fewer packets\")", () => {
  const frames = [new Uint8Array([4, 1, 2]), new Uint8Array([2, 9]), new Uint8Array(300).fill(2)];
  const parts = unbundle(bundle(frames)).map((b) => [...new Uint8Array(b)]);
  assert.deepEqual(parts, frames.map((f) => [...f]));
});

test("a malformed bundle gives the frames before the fault, nothing more", () => {
  const whole = bundle([new Uint8Array([2, 1]), new Uint8Array([2, 2])]);
  assert.equal(unbundle(whole.slice(0, whole.byteLength - 1)).length, 1); // cut short
  assert.equal(unbundle(bundle([new Uint8Array([2, 1])], 5)).length, 1); // count too high
  assert.deepEqual(unbundle(new Uint8Array([2, 0, 0, 0]).buffer), []); // not a bundle
  assert.deepEqual(unbundle(new ArrayBuffer(2)), []);
});

test("voice waits in the browser up to the transmit buffer's most, at least 100 ms", () => {
  const frame = 60; // bytes of one 20 ms frame
  const waiting = (ms) => (ms / 20) * frame;
  assert.equal(overBacklog(waiting(100), frame, 0), false); // never under 100 ms
  assert.equal(overBacklog(waiting(100) + 512 + 1, frame, 0), true);
  assert.equal(overBacklog(waiting(380), frame, 400), false); // the buffer's most: 400 ms
  assert.equal(overBacklog(waiting(400) + 512 + 1, frame, 400), true);
  assert.equal(overBacklog(waiting(120), frame, 200), false); // the default buffer, 160-200
});

// Audio review 2026-12-23: breaking these went unnoticed by the tests.

test("while the connection holds too much voice back, new frames are skipped and counted", () => {
  const tx = new TxAudio();
  const sent = [];
  let waiting = 0;
  tx.send = (frame) => sent.push(frame);
  tx.backlog = () => waiting;
  tx.sending = true;
  tx.frame(new Uint8Array(68), 1);
  waiting = 100_000;
  tx.frame(new Uint8Array(68), 1);
  tx.frame(new Uint8Array(68), 1);
  waiting = 0;
  tx.frame(new Uint8Array(68), 1);
  assert.equal(sent.length, 2);
  assert.equal(tx.skipped, 2);
});

test("the page tells the player how much it may hold: what the link's delay leaves", () => {
  const rx = new RxAudio();
  const posted = [];
  rx.node = { port: { postMessage: (m) => posted.push(m) } };
  rx.setBuffer(100, 250);
  const limit = (ageMs) => {
    rx.lastAgeMs = ageMs;
    rx.ages = [{ at: performance.now(), ms: ageMs }];
    rx.report(120, 0, 100, []);
    return posted.filter((m) => m.type === "limit").at(-1).limit;
  };
  const near = limit(20);
  assert.ok(near > 0 && near < 48000);
  assert.ok(Math.abs(near - limit(70) - 2400) < 1); // 50 ms more on the link: 50 ms less here
  assert.equal(limit(5000), 0);
});
