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
  const values = { MYCALL: "sp2emw", MYLOC: "JO82", MYNAME: "Dan", MYQTH: "", CALL: "dl1xyz", RST: "579", TEXT: "wx cold ", NR: 7 };
  assert.equal(expandMacro("{CALL} 599 {NR} {NR}", values), "DL1XYZ 599 007 007");
  assert.equal(expandMacro("{CALL} DE {MYCALL}", { ...values, CALL: " " }), null);
  assert.equal(expandMacro("QTH {MYQTH}", values), null);
  assert.equal(expandMacro("UR RST {RST} {RST}", values), "UR RST 579 579");
  assert.equal(expandMacro("UR RST {RST}", { ...values, RST: "" }), null);
  assert.equal(expandMacro("{UNKNOWN} K", values), "UNKNOWN K"); // braces cannot be sent
  for (const macro of DEFAULT_MACROS) {
    const text = expandMacro(macro.text, { ...values, MYQTH: "TORUN" });
    assert.ok(text !== null && text.length > 0, macro.name);
  }
});

test("the default macros stand in rows; one answers or asks, never both", async () => {
  const { DEFAULT_MACROS, MACRO_ROWS } = await import("../../src/remoteg90ctl/server/static/rtty.js");
  const rows = DEFAULT_MACROS.map((m) => MACRO_ROWS.indexOf(m.row));
  assert.deepEqual(rows, [...rows].sort((a, b) => a - b));
  assert.equal(new Set(DEFAULT_MACROS.map((m) => m.name)).size, DEFAULT_MACROS.length);
  for (const { row, name, text } of DEFAULT_MACROS) {
    assert.ok(row !== "own" && text.startsWith("\n") && text.endsWith("\n"), name);
    assert.equal(text.includes("?"), row === "questions" || name === "QRL?", name);
  }
});

test("a macro list saved before becomes the default one, once; the operator's own stay", async () => {
  const { savedMacros, DEFAULT_MACROS, MACRO_SET, MAX_MACROS } = await import("../../src/remoteg90ctl/server/static/rtty.js");
  const defaults = () => DEFAULT_MACROS.map((m) => ({ ...m }));
  const qso = "\n{CALL} DE {MYCALL} TNX FER CALL. UR RST 599 599. NAME {MYNAME} {MYNAME}. QTH {MYQTH}. LOC {MYLOC}. HW? {CALL} DE {MYCALL} K\n";
  const old = [
    { name: "CQ", text: "\nCQ CQ CQ DE {MYCALL} {MYCALL} {MYCALL} PSE K\n" },
    { name: "QSO", text: qso },
    { name: "QSO", text: qso.replace("599 599", "{RST} {RST}") },
    { name: "73", text: "\n{CALL} TNX FER QSO 73 GL. {CALL} DE {MYCALL} SK\n" },
    { name: "info", text: "\nRIG XIEGU G90. PWR 10 W. ANT DIPOLE.\n" },
    { name: "empty", text: " " },
  ];
  for (const set of [undefined, 1, 2, 3]) assert.deepEqual(savedMacros(old, set), defaults());
  // Changed: in its place where the macro says the same, else in "own".
  const mine = [
    { name: "CQ long", text: old[0].text }, // only the name
    { name: "station", text: "MY RIG" },
    { name: "station", text: "MY SECOND RIG" },
    { name: "info", text: "ANT LOOP" },
    { name: "QSO", text: "MY QSO" },
  ];
  const expected = defaults();
  expected.find((m) => m.name === "CQ").name = "CQ long";
  expected.find((m) => m.name === "station").text = "MY RIG";
  expected.push(
    { row: "own", name: "station (own)", text: "MY SECOND RIG" },
    { row: "own", name: "info (own)", text: "ANT LOOP" },
    { row: "own", name: "QSO", text: "MY QSO" },
  );
  assert.deepEqual(savedMacros(mine, 3), expected);
  // Saved since: nothing comes back, nothing changes.
  const since = [{ row: "end", name: "QSO", text: qso }];
  assert.deepEqual(savedMacros(since, MACRO_SET), since);
  assert.equal(savedMacros([{ row: "x", name: "a", text: "b" }], MACRO_SET)[0].row, "own");
  const many = Array.from({ length: MAX_MACROS + 10 }, (_, i) => ({ name: `M${i}`, text: `T${i}` }));
  for (const set of [3, MACRO_SET]) assert.equal(savedMacros(many, set).length, MAX_MACROS);
  for (const wrong of [undefined, "x", [{ name: 1, text: "a" }], [null]]) assert.equal(savedMacros(wrong, undefined), null);
});

test("{TEXT} is what is typed, and a macro with it needs it", async () => {
  const { expandMacro, usesText, DEFAULT_MACROS } = await import("../../src/remoteg90ctl/server/static/rtty.js");
  const { pskSendable } = await import("../../src/remoteg90ctl/server/static/psk.js");
  const values = { MYCALL: "SP1ABC", MYLOC: "", MYNAME: "", MYQTH: "", CALL: "dl1xyz", RST: "599", TEXT: " wx {CALL}\ncold ", NR: 1 };
  assert.equal(expandMacro("{CALL} {TEXT} K", values), "DL1XYZ WX CALL\nCOLD K"); // not filled in again
  assert.equal(expandMacro("{CALL} {TEXT} K", values, pskSendable), "DL1XYZ wx {CALL}\ncold K");
  assert.equal(expandMacro("{TEXT} K", { ...values, TEXT: " \n" }), null);
  assert.equal(expandMacro("{TEXT} K", { ...values, TEXT: "\u0142" }), null); // nothing RTTY can send
  assert.deepEqual(DEFAULT_MACROS.filter(usesText).map((m) => m.name), ["reply"]);
});

test("Shift and a click: the macro after what is typed, or around it", async () => {
  const { composeMacro } = await import("../../src/remoteg90ctl/server/static/rtty.js");
  const values = { MYCALL: "SP1ABC", MYLOC: "", MYNAME: "", MYQTH: "", CALL: "DL1XYZ", RST: "599", TEXT: "", NR: 1 };
  assert.equal(composeMacro("\nANT DIPOLE.\n", values), "ANT DIPOLE.");
  assert.equal(composeMacro("\nANT DIPOLE.\n", { ...values, TEXT: "hi " }), "hi ANT DIPOLE.");
  assert.equal(composeMacro("\nANT DIPOLE.\n", { ...values, TEXT: "hi\n" }), "hi\nANT DIPOLE.");
  assert.equal(composeMacro("\n{CALL} {TEXT} BTU\n", { ...values, TEXT: "hi" }), "DL1XYZ HI BTU");
  assert.equal(composeMacro("\n{CALL} {TEXT} BTU\n", values), "DL1XYZ BTU");
  assert.equal(composeMacro("{CALL} K", { ...values, CALL: "" }), null);
});

test("a new line in a macro's field may be written \\n or \\N", async () => {
  const { macroFromField } = await import("../../src/remoteg90ctl/server/static/rtty.js");
  assert.equal(macroFromField("\\nCQ NOW\\N"), "\nCQ NOW\n");
});
