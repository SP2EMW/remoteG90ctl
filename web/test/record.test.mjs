// SPDX-License-Identifier: GPL-3.0-or-later
//
// Record in Receive audio (owner's order 2026-12-03): what is heard goes to a
// 24 kHz 16-bit mono WAV file, at most 5 minutes.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HEARD_RATE,
  HeardRecorder,
  MAX_HEARD_S,
  heardFileName,
  wavFile,
} from "../../src/remoteg90ctl/server/static/audio.js";

test("the WAV header is 16-bit mono PCM at the given rate", () => {
  const view = new DataView(wavFile(new Int16Array([1, -2, 3]), 24000));
  const text = (at, n) => String.fromCharCode(...new Uint8Array(view.buffer, at, n));
  assert.equal(text(0, 4), "RIFF");
  assert.equal(view.getUint32(4, true), 36 + 6);
  assert.equal(text(8, 4), "WAVE");
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint32(28, true), 48000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(text(36, 4), "data");
  assert.equal(view.getUint32(40, true), 6);
  assert.deepEqual([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true)], [1, -2, 3]);
});

test("48 kHz in, every pair averaged, clipped to 16 bits", () => {
  const recorder = new HeardRecorder();
  recorder.push(new Float32Array([0.5, 0.5, 1, 1]));
  recorder.push(new Float32Array([-2])); // a pair split between blocks
  recorder.push(new Float32Array([-2]));
  assert.equal(recorder.seconds, 3 / HEARD_RATE);
  const view = new DataView(recorder.wav());
  assert.equal(view.getUint32(40, true), 6);
  assert.deepEqual([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true)], [16384, 32767, -32767]);
});

test("recording stops at 5 minutes", () => {
  const recorder = new HeardRecorder();
  const second = new Float32Array(2 * HEARD_RATE).fill(0.1);
  for (let s = 0; s < MAX_HEARD_S - 1; s++) recorder.push(second);
  assert.equal(recorder.full, false);
  recorder.push(second);
  recorder.push(second);
  assert.equal(recorder.full, true);
  assert.equal(recorder.seconds, 300);
  assert.equal(new DataView(recorder.wav()).getUint32(40, true), 300 * HEARD_RATE * 2);
});

test("file name: UTC start, frequency and mode", () => {
  const at = new Date(Date.UTC(2026, 11, 3, 16, 12, 5));
  assert.equal(heardFileName(at, 14230000, "USB"), "remoteG90ctl-20261203-161205Z-14230000Hz-USB.wav");
  assert.equal(heardFileName(at, 7074000, "L-D"), "remoteG90ctl-20261203-161205Z-7074000Hz-L-D.wav");
  assert.equal(heardFileName(at, null, null), "remoteG90ctl-20261203-161205Z.wav");
});
