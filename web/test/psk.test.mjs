// SPDX-License-Identifier: GPL-3.0-or-later
//
// PSK31 and PSK63 reception (web/src/psk.ts): signals made here (BPSK, a
// cosine across each reversal, Varicode) are decoded back, also with noise,
// off the set tone and at a slightly different sample rate; noise alone
// prints nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PSK_BAUD,
  PskDecoder,
  VARICODE,
  carriesPsk,
  pskSendable,
  varicodeChar,
} from "../../src/remoteg90ctl/server/static/psk.js";

const RATE = 48000;

// Text to bits (a test helper, not the encoder): reversals first and last.
function bits(text, idle = 40) {
  let out = "0".repeat(idle);
  for (const c of text) out += VARICODE[c.charCodeAt(0)] + "00";
  return out + "0".repeat(idle);
}

// Audio of the bits at `hz`: a 0 reverses the phase, the amplitude following
// a cosine through zero across the symbol; a 1 keeps it.
function signal(text, { hz = 1000, speed = 31, rate = RATE, amplitude = 0.3 } = {}) {
  const b = bits(text);
  const perSymbol = rate / PSK_BAUD[speed];
  const out = new Float32Array(Math.ceil(b.length * perSymbol) + rate / 2);
  let sign = 1;
  for (let s = 0; s < b.length; s++) {
    const reverse = b[s] === "0";
    const start = Math.round(s * perSymbol);
    const end = Math.round((s + 1) * perSymbol);
    for (let i = start; i < end; i++) {
      const t = (i - start) / (end - start);
      const envelope = reverse ? sign * Math.cos(Math.PI * t) : sign;
      out[i] = amplitude * envelope * Math.cos((2 * Math.PI * hz * i) / rate);
    }
    if (reverse) sign = -sign;
  }
  return out;
}

function gaussian(random) {
  return Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random());
}

// A fixed generator, so that a test is the same every run.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// White noise of `rms` over the whole audio band.
function addNoise(samples, rms, seed = 1) {
  const random = seeded(seed);
  for (let i = 0; i < samples.length; i++) samples[i] += rms * gaussian(random);
  return samples;
}

function decode(samples, setup = () => {}) {
  const decoder = new PskDecoder(RATE);
  setup(decoder);
  let text = "";
  decoder.onText = (t) => (text += t);
  for (let i = 0; i < samples.length; i += 960) decoder.push(samples.subarray(i, i + 960));
  return { text, decoder };
}

const TEXT = "cq cq de SP2EMW SP2EMW pse k\nTEST 0123456789 ?/=+.";

test("Varicode is the 88 codes of up to 9 bits and 40 of 10, none with 00", () => {
  assert.equal(VARICODE.length, 128);
  assert.equal(new Set(VARICODE).size, 128);
  for (const code of VARICODE) assert.match(code, /^1(?:0?1)*$/);
  const short = VARICODE.filter((c) => c.length <= 9).length;
  assert.equal(short, 88);
  assert.equal(VARICODE.filter((c) => c.length === 10).length, 40);
  // The commonest characters are the shortest.
  assert.equal(VARICODE[32], "1");
  assert.equal(VARICODE["e".charCodeAt(0)], "11");
});

test("only printable characters and a new line are printed or sent", () => {
  assert.equal(varicodeChar(VARICODE[65]), "A");
  assert.equal(varicodeChar(VARICODE[10]), "\n");
  assert.equal(varicodeChar(VARICODE[13]), "");
  assert.equal(varicodeChar(VARICODE[7]), "");
  assert.equal(varicodeChar("1001"), "");
  assert.ok(carriesPsk("a") && carriesPsk("~") && carriesPsk("\n"));
  assert.ok(!carriesPsk("ą") && !carriesPsk("\t"));
  assert.equal(pskSendable("Zażółć\r\ngęślą\tjaźń ~"), "Za\nglja ~");
});

for (const speed of [31, 63]) {
  test(`PSK${speed}: a clean signal is read`, () => {
    const { text } = decode(signal(TEXT, { speed }), (d) => (d.speed = speed));
    assert.ok(text.includes(TEXT), JSON.stringify(text));
  });

  test(`PSK${speed}: read through noise`, () => {
    // 0.3 peak tone (0.21 rms) in noise of 0.35 rms over 24 kHz: about -6 dB
    // in 3 kHz (over 13 dB in the signal's own bandwidth).
    const { text } = decode(addNoise(signal(TEXT, { speed }), 0.35), (d) => (d.speed = speed));
    assert.ok(text.includes("SP2EMW SP2EMW pse k"), JSON.stringify(text));
  });

  test(`PSK${speed}: the AFC finds a station off the set tone`, () => {
    const off = speed === 31 ? 18 : 40;
    const { text, decoder } = decode(signal(TEXT, { hz: 1500 + off, speed }), (d) => {
      d.speed = speed;
      d.tone = 1500;
    });
    assert.ok(text.includes("SP2EMW SP2EMW pse k"), JSON.stringify(text));
    assert.ok(Math.abs(decoder.toneNow - (1500 + off)) < 1, String(decoder.toneNow));
  });
}

test("a sender whose sample clock differs a little is followed", () => {
  // 0.03% fast: about a third of a symbol over the text.
  const { text } = decode(signal(TEXT, { rate: RATE * 1.0003 }));
  assert.ok(text.includes("SP2EMW SP2EMW pse k"), JSON.stringify(text));
});

test("without the AFC a station off the tone is not read, on it it is", () => {
  const off = decode(signal(TEXT, { hz: 1020 }), (d) => (d.afc = false));
  assert.ok(!off.text.includes("SP2EMW"), JSON.stringify(off.text));
  assert.equal(off.decoder.toneNow, 1000);
  const on = decode(signal(TEXT), (d) => (d.afc = false));
  assert.ok(on.text.includes(TEXT), JSON.stringify(on.text));
});

test("noise alone prints nothing", () => {
  const noise = addNoise(new Float32Array(RATE * 30), 0.3, 7);
  const { text } = decode(noise);
  assert.equal(text, "");
});

test("a new tone or speed starts afresh", () => {
  const decoder = new PskDecoder(RATE);
  decoder.push(signal("abc"));
  decoder.tone = 1200;
  assert.equal(decoder.toneNow, 1200);
  assert.equal(decoder.quality, 0);
  decoder.speed = 63;
  assert.equal(decoder.speed, 63);
});
