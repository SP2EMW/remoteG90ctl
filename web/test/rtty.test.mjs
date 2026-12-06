// SPDX-License-Identifier: GPL-3.0-or-later
//
// RTTY reception (web/src/rtty.ts): signals made here (45.45 baud, 170 Hz,
// 1.5 stop bits, continuous phase) are decoded back, also with noise, off the
// default tones, reversed, with figures and after a fade of one tone.

import assert from "node:assert/strict";
import { test } from "node:test";

import { RttyDecoder, RTTY_MARK_HZ, baudotChar } from "../../src/remoteg90ctl/server/static/rtty.js";

const RATE = 48000;
const BAUD = 45.45;

// Text to Baudot codes with the shifts it needs (a test helper, not the encoder).
function codes(text) {
  const table = new Map();
  for (let code = 0; code < 32; code++) {
    for (const figures of [false, true]) {
      const c = baudotChar(code, figures);
      if (c !== "" && !table.has(`${c}`)) table.set(c, { code, figures });
      if (c === " " || c === "\n") table.set(c, { code, figures: null });
    }
  }
  const out = [0x1f, 0x1f]; // LTRS to start
  let figures = false;
  for (const c of text) {
    const t = table.get(c);
    assert.ok(t !== undefined, `no Baudot code for ${JSON.stringify(c)}`);
    if (t.figures !== null && t.figures !== figures) {
      out.push(t.figures ? 0x1b : 0x1f);
      figures = t.figures;
    }
    out.push(t.code);
    if (c === " ") figures = false; // the receiver unshifts on space
  }
  return out;
}

// Audio of the codes: mark idle before and after, continuous phase.
function signal(text, { markHz = RTTY_MARK_HZ, reverse = false, noise = 0, spaceGain = 1, shift = 170 } = {}) {
  const bits = [];
  const idle = Math.round(BAUD / 2);
  for (let i = 0; i < idle; i++) bits.push(1);
  for (const code of codes(text)) {
    bits.push(0);
    for (let b = 0; b < 5; b++) bits.push((code >> b) & 1);
    bits.push(1, 1.5); // 1.5 stop bits: 1.5 marks a half bit
  }
  for (let i = 0; i < idle; i++) bits.push(1);
  const samples = [];
  let phase = 0;
  let t = 0;
  let seed = 1;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1;
  for (const bit of bits) {
    const length = bit === 1.5 ? 0.5 : 1;
    const isMark = bit !== 0;
    const tone = isMark !== reverse ? markHz : markHz + shift;
    const gain = isMark ? 1 : spaceGain;
    const end = t + (length * RATE) / BAUD;
    for (; t < end; t++) {
      phase += (2 * Math.PI * tone) / RATE;
      samples.push(0.3 * gain * Math.sin(phase) + noise * random());
    }
  }
  return Float32Array.from(samples);
}

function decode(audio, setup = (d) => d) {
  const decoder = setup(new RttyDecoder(RATE));
  let text = "";
  decoder.onText = (t) => (text += t);
  for (let i = 0; i < audio.length; i += 960) decoder.push(audio.subarray(i, i + 960)); // 20 ms frames
  return text;
}

test("a clean signal decodes back", () => {
  const text = "CQ CQ DE SP2EMW SP2EMW K";
  assert.equal(decode(signal(text)), text);
});

test("figures and letters switch, and unshift on space", () => {
  const text = "UR RST 599 599 NR 012 QTH JO82";
  assert.equal(decode(signal(text)), text);
});

test("noise about as strong as the signal still decodes", () => {
  const text = "RYRYRYRY THE QUICK BROWN FOX 73";
  const got = decode(signal(text, { noise: 0.3 }));
  assert.equal(got, text);
});

test("tones elsewhere than 2125 Hz decode when set", () => {
  const text = "TEST 1500 HZ";
  const got = decode(signal(text, { markHz: 1500 }), (d) => (d.setTones(1500, false), d));
  assert.equal(got, text);
});

test("a reversed signal decodes with REV and not without", () => {
  const text = "REVERSED SHIFT";
  const audio = signal(text, { reverse: true });
  assert.equal(decode(audio, (d) => (d.setTones(RTTY_MARK_HZ, true), d)), text);
  assert.notEqual(decode(audio), text);
});

test("a weak space tone (selective fading) still decodes", () => {
  const text = "FADING ON ONE TONE";
  assert.equal(decode(signal(text, { spaceGain: 0.25 })), text);
});

test("AFC: a station 50 Hz off the set tones, or with a 200 Hz shift, decodes", () => {
  const text = "RYRYRY CQ CQ DE SV4OZF SV4OZF PSE K RYRYRY CQ CQ DE SV4OZF SV4OZF PSE K";
  const off = signal(text, { markHz: RTTY_MARK_HZ + 50, noise: 0.1 });
  assert.ok(decode(off).endsWith("CQ CQ DE SV4OZF SV4OZF PSE K"), "50 Hz off");
  assert.ok(!decode(off, (d) => ((d.afc = false), d)).includes("SV4OZF"), "without AFC");
  const wide = signal(text, { shift: 200, noise: 0.1 });
  assert.ok(decode(wide).endsWith("CQ CQ DE SV4OZF SV4OZF PSE K"), "200 Hz shift");
});

test("AFC does not wander in noise", () => {
  let x = 7;
  const audio = new Float32Array(RATE * 30).map(() => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return 0.3 * ((x >>> 0) / 2 ** 31 - 1);
  });
  const decoder = new RttyDecoder(RATE);
  for (let i = 0; i < audio.length; i += 960) decoder.push(audio.subarray(i, i + 960));
  assert.deepEqual(decoder.tones, { mark: RTTY_MARK_HZ, space: RTTY_MARK_HZ + 170 });
});

// White noise through a band-pass of `lo`..`hi` Hz (two 2-pole high-passes and
// two low-passes), as the radio's filter shapes it.
function filteredNoise(lo, hi, seconds, seed) {
  let x = seed;
  const biquad = (hz, high) => {
    const w = (2 * Math.PI * hz) / RATE;
    const a = Math.sin(w) / (2 * Math.SQRT1_2);
    const c = Math.cos(w);
    const b = high ? [(1 + c) / 2, -(1 + c), (1 + c) / 2] : [(1 - c) / 2, 1 - c, (1 - c) / 2];
    const a0 = 1 + a;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return (v) => {
      const y = (b[0] * v + b[1] * x1 + b[2] * x2 + 2 * c * y1 - (1 - a) * y2) / a0;
      [x2, x1, y2, y1] = [x1, v, y1, y];
      return y;
    };
  };
  const filters = [biquad(lo, true), biquad(lo, true), biquad(hi, false), biquad(hi, false)];
  return new Float32Array(RATE * seconds).map(() => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return 0.5 * filters.reduce((v, f) => f(v), (x >>> 0) / 2 ** 32 - 0.5);
  });
}

test("AFC does not wander in noise shaped by the radio's filter", () => {
  // The floor was taken over 200-2900 Hz: with a narrower filter the noise
  // inside it stood above that floor and pulled the tones 50-100 Hz away.
  for (const [lo, hi, seed] of [[1900, 2500, 7], [1500, 2900, 7], [2000, 2400, 99], [500, 2000, 99]]) {
    const audio = filteredNoise(lo, hi, 30, seed);
    const decoder = new RttyDecoder(RATE);
    for (let i = 0; i < audio.length; i += 960) decoder.push(audio.subarray(i, i + 960));
    assert.deepEqual(decoder.tones, { mark: RTTY_MARK_HZ, space: RTTY_MARK_HZ + 170 }, `${lo}-${hi} Hz`);
  }
});

test("noise alone prints nothing (squelch)", () => {
  // xorshift32: the floating-point generator above repeats after a while,
  // and its pattern makes clear tones that the squelch rightly lets through.
  const audio = new Float32Array(RATE * 30);
  let x = 7;
  for (let i = 0; i < audio.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    audio[i] = 0.3 * ((x >>> 0) / 2 ** 31 - 1);
  }
  assert.equal(decode(audio).trim(), "");
});

test("only Baudot characters can be sent; lower case goes in capitals", async () => {
  const { sendable } = await import("../../src/remoteg90ctl/server/static/rtty.js");
  assert.equal(sendable("cq de sp2emw?"), "CQ DE SP2EMW?");
  assert.equal(sendable("zażółć @*%\r\nok"), "ZA \nOK");
});

test("macros fill in their values and refuse a missing call", async () => {
  const { expandMacro, DEFAULT_MACROS } = await import("../../src/remoteg90ctl/server/static/rtty.js");
  const values = { MYCALL: "sp2emw", MYLOC: "JO82", MYNAME: "Dan", MYQTH: "", CALL: "dl1xyz", NR: 7 };
  assert.equal(expandMacro("{CALL} 599 {NR} {NR}", values), "DL1XYZ 599 007 007");
  assert.equal(expandMacro("{CALL} DE {MYCALL}", { ...values, CALL: " " }), null);
  assert.equal(expandMacro("QTH {MYQTH}", values), null);
  assert.equal(expandMacro("{UNKNOWN} K", values), "UNKNOWN K"); // braces cannot be sent
  for (const macro of DEFAULT_MACROS) {
    const text = expandMacro(macro.text, { ...values, MYQTH: "TORUN" });
    assert.ok(text !== null && text.length > 0, macro.name);
  }
});
