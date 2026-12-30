// SPDX-License-Identifier: GPL-3.0-or-later
//
// SSTV reception (web/src/sstv.ts, decisions.md D60): pictures made here in
// the common modes are decoded back, with their VIS code, joined after it, off
// frequency and in noise; noise alone gives no picture.

import assert from "node:assert/strict";
import { test } from "node:test";

import { SstvDecoder, sstvDialForSync, sstvTuneHint, sstvTuningLines } from "../../src/remoteg90ctl/server/static/sstv.js";

const RATE = 48000;
// Four vertical bars: red, green, blue, white.
const BARS = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 255],
];
const bar = (x, width) => BARS[Math.min(3, Math.floor((4 * x) / width))];

let seed = 7;
const random = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32 - 0.5;
};

// A value 0..255 as a frequency, 1500 (black) to 2300 Hz (white).
const hz = (v) => 1500 + (800 * v) / 255;
const yuv = ([r, g, b]) => [
  16 + (65.481 * r + 128.553 * g + 24.966 * b) / 255,
  128 + (-37.797 * r - 74.203 * g + 112.0 * b) / 255,
  128 + (112.0 * r - 93.786 * g - 18.214 * b) / 255,
];

// A channel of `width` pixels over `ms`: one segment per pixel.
function channel(segments, width, ms, value) {
  for (let x = 0; x < width; x++) segments.push([hz(value(x)), ms / width]);
}

function vis(segments, code) {
  segments.push([1900, 300], [1200, 10], [1900, 300], [1200, 30]);
  let ones = 0;
  for (let i = 0; i < 7; i++) {
    const bit = (code >> i) & 1;
    ones += bit;
    segments.push([bit ? 1100 : 1300, 30]);
  }
  segments.push([ones % 2 ? 1100 : 1300, 30], [1200, 30]);
}

function martin1(segments, lines) {
  for (let y = 0; y < lines; y++) {
    segments.push([1200, 4.862], [1500, 0.572]);
    for (const c of [1, 2, 0]) {
      channel(segments, 320, 146.432, (x) => bar(x, 320)[c]);
      segments.push([1500, 0.572]);
    }
  }
}

function scottie1(segments, lines) {
  segments.push([1200, 9]);
  for (let y = 0; y < lines; y++) {
    segments.push([1500, 1.5]);
    channel(segments, 320, 138.24, (x) => bar(x, 320)[1]);
    segments.push([1500, 1.5]);
    channel(segments, 320, 138.24, (x) => bar(x, 320)[2]);
    segments.push([1200, 9], [1500, 1.5]);
    channel(segments, 320, 138.24, (x) => bar(x, 320)[0]);
  }
}

function robot36(segments, lines) {
  for (let y = 0; y < lines; y++) {
    const even = y % 2 === 0;
    segments.push([1200, 9], [1500, 3]);
    channel(segments, 320, 88, (x) => yuv(bar(x, 320))[0]);
    segments.push([even ? 1500 : 2300, 4.5], [1900, 1.5]);
    channel(segments, 320, 44, (x) => yuv(bar(x, 320))[even ? 2 : 1]);
  }
}

function pd120(segments, lines) {
  for (let y = 0; y < lines; y += 2) {
    segments.push([1200, 20], [1500, 2.08]);
    for (const c of [0, 2, 1, 0]) channel(segments, 640, 121.6, (x) => yuv(bar(x, 640))[c]);
  }
}

// FM synthesis of the segments, phase continuous; `offsetHz` moves it all.
function synth(segments, { offsetHz = 0, noise = 0, leadMs = 300 } = {}) {
  const total = leadMs + segments.reduce((a, [, ms]) => a + ms, 0) + 1500;
  const out = new Float32Array(Math.ceil((total * RATE) / 1000));
  let phase = 0;
  let index = 0;
  let segmentEnd = leadMs + segments[0][1];
  for (let i = Math.round((leadMs * RATE) / 1000); i < out.length; i++) {
    const t = (i * 1000) / RATE;
    while (index < segments.length && t >= segmentEnd) {
      index++;
      if (index < segments.length) segmentEnd += segments[index][1];
    }
    if (index >= segments.length) break;
    phase += (2 * Math.PI * (segments[index][0] + offsetHz)) / RATE;
    out[i] = 0.5 * Math.sin(phase);
  }
  if (noise > 0) for (let i = 0; i < out.length; i++) out[i] += noise * random();
  return out;
}

function decode(samples) {
  const decoder = new SstvDecoder(RATE);
  const pictures = [];
  decoder.onPicture = (p) => pictures.push({ ...p, rows: [], scrolled: [], ended: false });
  decoder.onLines = (first, rows, width, rgba) => {
    const picture = pictures[pictures.length - 1];
    for (let r = 0; r < rows; r++) picture.rows[first + r] = rgba.slice(r * width * 4, (r + 1) * width * 4);
  };
  decoder.onScroll = (rows, width, rgba) => {
    const picture = pictures[pictures.length - 1];
    assert.ok(picture.ended, "lines scroll a whole picture only");
    for (let r = 0; r < rows; r++) picture.scrolled.push(rgba.slice(r * width * 4, (r + 1) * width * 4));
  };
  decoder.onEnd = () => (pictures[pictures.length - 1].ended = true);
  for (let i = 0; i < samples.length; i += 960) decoder.push(samples.subarray(i, i + 960));
  return pictures;
}

// The bars' colours in rows [from, to): each within `tolerance` per channel.
function checkBars(picture, from, to, tolerance = 40) {
  const width = picture.width;
  for (let b = 0; b < 4; b++) {
    const x0 = Math.floor(((b + 0.25) * width) / 4);
    const x1 = Math.floor(((b + 0.75) * width) / 4);
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = from; y < to; y++) {
      const row = picture.rows[y];
      assert.ok(row !== undefined, `${picture.mode}: line ${y} missing`);
      for (let x = x0; x < x1; x++) {
        for (let c = 0; c < 3; c++) sum[c] += row[4 * x + c];
        n++;
      }
    }
    const mean = sum.map((s) => s / n);
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(mean[c] - BARS[b][c]) <= tolerance, `${picture.mode} bar ${b}: ${mean.map(Math.round)} vs ${BARS[b]}`);
    }
  }
}

test("a whole Robot 36 picture decodes from its VIS code and ends", () => {
  const segments = [];
  vis(segments, 8);
  robot36(segments, 240);
  const pictures = decode(synth(segments));
  assert.equal(pictures.length, 1);
  const [picture] = pictures;
  assert.deepEqual([picture.mode, picture.width, picture.height, picture.vis], ["Robot 36", 320, 240, true]);
  assert.ok(picture.ended);
  assert.equal(picture.rows.filter(Boolean).length, 240);
  checkBars(picture, 4, 236);
});

test("Martin 1, Scottie 1 and PD 120 decode from their VIS codes", () => {
  for (const [name, code, make, lines] of [
    ["Martin 1", 44, martin1, 30],
    ["Scottie 1", 60, scottie1, 30],
    ["PD 120", 95, pd120, 40],
  ]) {
    const segments = [];
    vis(segments, code);
    make(segments, lines);
    const pictures = decode(synth(segments));
    assert.equal(pictures.length, 1, name);
    assert.equal(pictures[0].mode, name);
    assert.ok(pictures[0].vis);
    checkBars(pictures[0], 2, lines - 2);
  }
});

test("joined after the VIS code: the sync pulses show the mode", () => {
  const segments = [];
  martin1(segments, 30); // no VIS: the picture was already under way
  const pictures = decode(synth(segments));
  assert.equal(pictures.length, 1);
  assert.equal(pictures[0].mode, "Martin 1");
  assert.equal(pictures[0].vis, false);
  checkBars(pictures[0], 2, 20);
});

test("a signal 30 Hz off and in noise still gives the picture", () => {
  seed = 11;
  const segments = [];
  vis(segments, 8);
  robot36(segments, 60);
  const pictures = decode(synth(segments, { offsetHz: 30, noise: 0.5 }));
  assert.equal(pictures.length, 1);
  assert.equal(pictures[0].mode, "Robot 36");
  checkBars(pictures[0], 4, 56, 60);
});

test("noise alone gives no picture", () => {
  seed = 5;
  const noise = new Float32Array(RATE * 20).map(() => random());
  assert.equal(decode(noise).length, 0);
});

// A VIS header off by more than robot36's 50 Hz (owner's report 2026-12-03:
// most pictures "joined late" although the signal was strong).
test("a picture 140 Hz off still starts from its VIS code, with its offset", () => {
  for (const offsetHz of [-140, -100, -60, 60, 100, 140]) {
    seed = 13;
    const segments = [];
    vis(segments, 8);
    robot36(segments, 60);
    const pictures = decode(synth(segments, { offsetHz, noise: 0.3 }));
    assert.equal(pictures.length, 1, `${offsetHz} Hz`);
    assert.equal(pictures[0].mode, "Robot 36");
    assert.ok(pictures[0].vis, `${offsetHz} Hz: not from its VIS code`);
    assert.ok(Math.abs(pictures[0].offsetHz - offsetHz) <= 10, `${offsetHz} Hz measured as ${pictures[0].offsetHz}`);
    checkBars(pictures[0], 4, 56, 60);
  }
});

// Owner's request 2026-12-06: further off, the header is found in the
// spectrum and the picture decoded without retuning.
test("a picture up to 1 kHz off starts from its VIS code, with its offset", () => {
  for (const [offsetHz, make, code, lines, name] of [
    [-1000, robot36, 8, 60, "Robot 36"],
    [-800, martin1, 44, 20, "Martin 1"],
    [-450, scottie1, 60, 20, "Scottie 1"],
    [-250, robot36, 8, 60, "Robot 36"],
    [250, robot36, 8, 60, "Robot 36"],
    [600, martin1, 44, 20, "Martin 1"],
    [1000, robot36, 8, 60, "Robot 36"],
  ]) {
    seed = 13;
    const segments = [];
    vis(segments, code);
    make(segments, lines);
    const pictures = decode(synth(segments, { offsetHz, noise: 0.3 }));
    assert.equal(pictures.length, 1, `${offsetHz} Hz: ${pictures.length} pictures`);
    assert.equal(pictures[0].mode, name);
    assert.ok(pictures[0].vis, `${offsetHz} Hz: not from its VIS code`);
    assert.ok(Math.abs(pictures[0].offsetHz - offsetHz) <= 10, `${offsetHz} Hz measured as ${pictures[0].offsetHz}`);
    checkBars(pictures[0], 4, lines - 4, 60);
  }
});

test("a picture far off, then one in place: both decode", () => {
  seed = 19;
  const first = [];
  vis(first, 8);
  robot36(first, 40);
  const second = [];
  vis(second, 8);
  robot36(second, 40);
  const a = synth(first, { offsetHz: -700, noise: 0.2 });
  const b = synth(second, { noise: 0.2 });
  const both = new Float32Array(a.length + b.length);
  both.set(a);
  both.set(b, a.length);
  const pictures = decode(both);
  assert.equal(pictures.length, 2);
  assert.ok(Math.abs(pictures[0].offsetHz + 700) <= 10, `first measured as ${pictures[0].offsetHz}`);
  assert.ok(Math.abs(pictures[1].offsetHz) <= 10, `second measured as ${pictures[1].offsetHz}`);
  checkBars(pictures[1], 4, 36, 60);
});

test("a steady carrier gives no picture and does not hide one in place", () => {
  seed = 23;
  const segments = [];
  vis(segments, 8);
  robot36(segments, 40);
  const signal = synth(segments, { noise: 0.2, leadMs: 3000 });
  for (let i = 0; i < signal.length; i++) signal[i] += 0.6 * Math.sin((2 * Math.PI * 400 * i) / RATE);
  const pictures = decode(signal);
  assert.equal(pictures.length, 1);
  assert.ok(pictures[0].vis);
  checkBars(pictures[0], 4, 36, 60);
  for (const hz of [900, 1900, 2900]) {
    const carrier = new Float32Array(RATE * 10).map((_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE) + 0.2 * random());
    assert.equal(decode(carrier).length, 0, `carrier ${hz} Hz`);
  }
});

test("a picture joined late reports its offset too", () => {
  const segments = [];
  martin1(segments, 30);
  const pictures = decode(synth(segments, { offsetHz: 30 }));
  assert.equal(pictures.length, 1);
  assert.ok(Math.abs(pictures[0].offsetHz - 30) <= 10, `measured ${pictures[0].offsetHz}`);
});

test("noise alone gives no picture, also with the wider header search", () => {
  for (const level of [0.1, 0.5, 1]) {
    seed = 17;
    const noise = new Float32Array(RATE * 60).map(() => level * random());
    assert.equal(decode(noise).length, 0, `noise ${level}`);
  }
});

test("tuning hint: from 20 Hz, sign by sideband, rounded to 5 Hz", () => {
  assert.equal(sstvTuneHint(12, false), "");
  assert.equal(sstvTuneHint(-19, true), "");
  assert.equal(sstvTuneHint(61, false), "offset +60 Hz → tune +60 Hz");
  assert.equal(sstvTuneHint(61, true), "offset +60 Hz → tune −60 Hz");
  assert.equal(sstvTuneHint(-37, false), "offset −35 Hz → tune −35 Hz");
  assert.equal(sstvTuneHint(-37, true), "offset −35 Hz → tune +35 Hz");
});

// A picture without sync pulses (owner's request 2026-12-05): a carrier with no
// pulses for `lines` Martin 1 lines, keeping the timing of the transmission.
const MARTIN1_LINE_MS = 4.862 + 0.572 + 3 * (146.432 + 0.572);
function fade(segments, lines) {
  segments.push([1700, lines * MARTIN1_LINE_MS]);
}

test("a lost picture gives way to another transmission joined without VIS", () => {
  const segments = [];
  vis(segments, 44);
  martin1(segments, 30);
  fade(segments, 12);
  robot36(segments, 40); // another station, already under way
  const pictures = decode(synth(segments));
  assert.equal(pictures.length, 2);
  assert.equal(pictures[0].mode, "Martin 1");
  assert.equal(pictures[0].ended, true);
  assert.ok(pictures[0].rows.length < 256); // ended where it got to
  assert.equal(pictures[1].mode, "Robot 36");
  assert.equal(pictures[1].vis, false);
  // As any picture joined late, it starts with the audio kept from before its
  // pulses were found (here about 36 rows of the fade); then the picture.
  checkBars(pictures[1], 40, 70);
});

test("the same transmission coming back after a fade goes on in its picture", () => {
  const segments = [];
  vis(segments, 44);
  martin1(segments, 30);
  fade(segments, 11);
  martin1(segments, 40); // same timing: lines 41 on
  const pictures = decode(synth(segments));
  assert.equal(pictures.length, 1);
  checkBars(pictures[0], 2, 28);
  checkBars(pictures[0], 46, 78);
});

test("another Martin 1 out of step after a fade starts its own picture", () => {
  const segments = [];
  vis(segments, 44);
  martin1(segments, 30);
  fade(segments, 12);
  segments.push([1700, MARTIN1_LINE_MS / 3]); // a third of a line out of step
  martin1(segments, 40);
  const pictures = decode(synth(segments));
  assert.equal(pictures.length, 2);
  assert.equal(pictures[1].mode, "Martin 1");
  assert.equal(pictures[1].vis, false);
  checkBars(pictures[1], 14, 45); // after about 11 rows of the fade kept from before
  assert.ok(pictures[0].rows.length < 256);
});

// Joined late with no picture under way (owner's request 2026-12-05): the
// timing of the last mode runs on (Robot 36 at the start), and pulses in step
// with it were taken for the old transmission, so no picture started.
test("a transmission joined late in step with the idle timing still starts", () => {
  for (const leadMs of [300, 50]) {
    const segments = [];
    robot36(segments, 40);
    const pictures = decode(synth(segments, { leadMs }));
    assert.equal(pictures.length, 1, `lead ${leadMs} ms`);
    assert.equal(pictures[0].mode, "Robot 36");
    assert.equal(pictures[0].vis, false);
  }
});

test("lines sent after a whole picture do not start another", () => {
  const segments = [];
  vis(segments, 8);
  robot36(segments, 250); // 240 lines and 10 more
  const pictures = decode(synth(segments));
  assert.equal(pictures.length, 1);
  assert.equal(pictures[0].ended, true);
});

// Owner's order 2026-12-30: a transmission that goes on after the picture is
// full moves it up, until it ends.
test("lines sent after a whole picture scroll it, the noise after them does not", () => {
  const segments = [];
  vis(segments, 8);
  robot36(segments, 270); // 240 lines and 30 more
  segments.push([1700, 100]);
  const samples = synth(segments);
  const longer = new Float32Array(samples.length + 30 * RATE);
  longer.set(samples);
  for (let i = 0; i < longer.length; i++) longer[i] += 0.1 * random();
  const pictures = decode(longer);
  assert.equal(pictures.length, 1);
  const { scrolled } = pictures[0];
  assert.ok(scrolled.length >= 26 && scrolled.length <= 32, `${scrolled.length} lines`);
  checkBars({ ...pictures[0], rows: scrolled }, 2, 26);
});

test("a whole picture alone does not scroll", () => {
  for (const [code, draw, lines] of [[8, robot36, 240], [44, martin1, 256], [60, scottie1, 256]]) {
    const segments = [];
    vis(segments, code);
    draw(segments, lines);
    const pictures = decode(synth(segments, { noise: 0.1 }));
    assert.equal(pictures.length, 1);
    assert.equal(pictures[0].scrolled.length, 0, pictures[0].mode);
  }
});

test("a picture scrolls by its own height at most", () => {
  const segments = [];
  vis(segments, 8);
  robot36(segments, 520);
  const pictures = decode(synth(segments));
  assert.equal(pictures.length, 1);
  assert.equal(pictures[0].scrolled.length, 240);
});

test("a retune ends the scrolling", () => {
  const segments = [];
  vis(segments, 8);
  robot36(segments, 300);
  const samples = synth(segments);
  const decoder = new SstvDecoder(RATE);
  let scrolled = 0;
  let after = 0;
  let retuned = false;
  decoder.onScroll = (rows) => {
    if (retuned) after += rows;
    else scrolled += rows;
  };
  for (let i = 0; i < samples.length; i += 960) {
    if (!retuned && scrolled >= 10) {
      decoder.endPicture();
      retuned = true;
    }
    decoder.push(samples.subarray(i, i + 960));
  }
  assert.ok(retuned);
  assert.equal(after, 0);
});

test("a stronger station 70 Hz off, over a weaker picture, is drawn to its end", () => {
  const weak = [];
  vis(weak, 60);
  scottie1(weak, 256);
  const strong = []; // under way without its VIS code, from about line 200
  scottie1(strong, 100);
  const under = synth(weak).map((v) => 0.35 * v);
  const over = synth(strong, { offsetHz: -70, leadMs: 0 });
  const from = Math.round(((300 + 910 + 200.4 * 428.22) * RATE) / 1000);
  const samples = new Float32Array(from + over.length + 5 * RATE);
  samples.set(under);
  for (let i = 0; i < over.length; i++) samples[from + i] += over[i];
  for (let i = 0; i < samples.length; i++) samples[i] += 0.03 * random();
  const pictures = decode(samples);
  assert.equal(pictures.length, 1);
  assert.ok(pictures[0].scrolled.length >= 40 && pictures[0].scrolled.length <= 48, `${pictures[0].scrolled.length} lines`);
  checkBars(pictures[0], 212, 254, 60);
  checkBars({ ...pictures[0], rows: pictures[0].scrolled }, 0, 40, 60);
});

test("after a retune the same transmission starts a new picture", () => {
  const segments = [];
  vis(segments, 44);
  martin1(segments, 60);
  const samples = synth(segments);
  const decoder = new SstvDecoder(RATE);
  const pictures = [];
  decoder.onPicture = (p) => pictures.push(p);
  const cut = Math.round(25 * MARTIN1_LINE_MS * RATE / 1000);
  for (let i = 0; i < samples.length; i += 960) {
    if (i <= cut && cut < i + 960) decoder.endPicture(); // the operator retuned
    decoder.push(samples.subarray(i, i + 960));
  }
  assert.equal(pictures.length, 2);
  assert.equal(pictures[0].vis, true);
  assert.equal(pictures[1].mode, "Martin 1");
  assert.equal(pictures[1].vis, false);
});

test("tuning lines: sync, black and white above the dial in U-D, below in L-D", () => {
  assert.deepEqual(sstvTuningLines(14_230_000, false), { sync: 14_231_200, black: 14_231_500, white: 14_232_300 });
  assert.deepEqual(sstvTuningLines(3_735_000, true), { sync: 3_733_800, black: 3_733_500, white: 3_732_700 });
});

test("a click puts the sync line on the clicked place, to 10 Hz", () => {
  assert.equal(sstvDialForSync(14_231_200, false), 14_230_000);
  assert.equal(sstvDialForSync(3_733_800, true), 3_735_000);
  assert.equal(sstvDialForSync(14_231_234, false), 14_230_030);
  assert.equal(sstvDialForSync(3_733_806, true), 3_735_010);
  // The sync line lands within 5 Hz of the click.
  for (const [hz, lower] of [[14_231_234, false], [7_171_017, true]]) {
    assert.ok(Math.abs(sstvTuningLines(sstvDialForSync(hz, lower), lower).sync - hz) <= 5);
  }
});

// Where the red bar turns green (x = 80 in the picture sent), on average over
// rows [from, to): the first column whose green is above its red.
function edge(picture, from, to) {
  let sum = 0;
  let n = 0;
  for (let y = from; y < to; y++) {
    const row = picture.rows[y];
    if (row === undefined) continue;
    let x = 40;
    while (x < 120 && row[4 * x + 1] <= row[4 * x]) x++;
    sum += x;
    n++;
  }
  return sum / n;
}

// Owner's choice 2026-12-06: lines whose sync pulse is lost are drawn by the
// picture's line length, not by the last four noisy lines; the picture stays
// straight (here the pulses of lines 40-99 are missing, as in a fade).
test("a Robot 36 picture with its sync pulses lost stays straight", () => {
  for (const s of [3, 5, 7, 11, 99]) {
    seed = s;
    const segments = [];
    vis(segments, 8);
    robot36(segments, 120);
    let line = -1;
    for (const segment of segments) {
      if (segment[0] === 1200 && segment[1] === 9) line++;
      if (line >= 40 && line < 100 && segment[0] === 1200 && segment[1] === 9) segment[0] = 1500;
    }
    const pictures = decode(synth(segments, { noise: 1.2 }));
    assert.ok(pictures.length >= 1, `seed ${s}: no picture`);
    const top = edge(pictures[0], 10, 30);
    const late = edge(pictures[0], 80, 100);
    assert.ok(Math.abs(late - top) <= 4, `seed ${s}: edge at ${top.toFixed(1)} and ${late.toFixed(1)}`);
  }
});

// Owner's choice 2026-12-06: a pixel is the mean over its whole width, so
// fine detail keeps its contrast (one-pixel stripes, black and white).
test("Martin 1: stripes one pixel wide keep their contrast", () => {
  const segments = [];
  vis(segments, 44);
  for (let y = 0; y < 16; y++) {
    segments.push([1200, 4.862], [1500, 0.572]);
    for (let c = 0; c < 3; c++) {
      for (let x = 0; x < 320; x++) segments.push([x % 2 ? 1500 : 2300, 146.432 / 320]);
      segments.push([1500, 0.572]);
    }
  }
  const [picture] = decode(synth(segments));
  let contrast = 0;
  let n = 0;
  for (let y = 4; y < 12; y++) {
    for (let x = 20; x < 300; x++) {
      contrast += Math.abs(picture.rows[y][4 * x + 1] - picture.rows[y][4 * x + 5]);
      n++;
    }
  }
  assert.ok(contrast / n >= 48, `contrast ${(contrast / n).toFixed(0)}`);
});
