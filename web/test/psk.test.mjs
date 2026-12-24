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
function signal(text, { hz = 1000, speed = 31, rate = RATE, amplitude = 0.3, drift = 0 } = {}) {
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
      out[i] = amplitude * envelope * Math.cos((2 * Math.PI * (hz + (drift * i) / rate / 2) * i) / rate);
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

// The whole range, each from two moments of the search (review 2026-12-23, Z2:
// from 5 to 11 Hz off the start of the text was lost in every second try).
for (const [speed, offsets] of [
  [31, [-29, -15.625, -8, 3, 5, 7, 9, 11, 13, 15.625, 17, 22, 29]],
  [63, [-58, -31.25, -14, 6, 10, 14, 20, 26, 31.25, 35, 45, 58]],
]) {
  test(`PSK${speed}: read from the first word anywhere within the AFC's range`, () => {
    for (const off of offsets) {
      for (const pause of [0.5, 0.68]) {
        const s = signal("cq de SP2EMW SP2EMW k", { hz: 1000 + off, speed });
        const samples = new Float32Array(s.length + pause * RATE);
        samples.set(s, pause * RATE);
        const { text } = decode(addNoise(samples, 0.2, 3), (d) => (d.speed = speed));
        assert.ok(text.includes("cq de SP2EMW SP2EMW k"), `${off} Hz, ${pause} s: ${JSON.stringify(text)}`);
      }
    }
  });
}

test("the AFC goes no farther than its range from the set tone", () => {
  for (const [speed, range] of [[31, 30], [63, 60]]) {
    const { text, decoder } = decode(signal(TEXT, { hz: 1000 + range + 12, speed }), (d) => (d.speed = speed));
    assert.ok(Math.abs(decoder.toneNow - 1000) <= range, String(decoder.toneNow));
    assert.ok(!text.includes("SP2EMW"), JSON.stringify(text));
  }
});

test("a sender that drifts out of the range is not followed out of it", () => {
  const { decoder } = decode(signal(`${TEXT} ${TEXT}`, { drift: 1.2 }));
  assert.ok(decoder.toneNow > 1025 && decoder.toneNow <= 1030, String(decoder.toneNow));
});

test("a station half the speed off, right after another, is not taken for a carrier", () => {
  // There its reversals look like a clean signal without any reversal.
  for (const speed of [31, 63]) {
    for (const off of [-PSK_BAUD[speed] / 2, PSK_BAUD[speed] / 2]) {
      const [one, two] = [1000, 1000 + off].map((hz) => signal(TEXT, { hz, speed }).subarray(0, -RATE / 2));
      const samples = new Float32Array(one.length + two.length + RATE);
      samples.set(one);
      samples.set(two, one.length);
      const { text } = decode(samples, (d) => (d.speed = speed));
      assert.equal(text.split("cq de SP2EMW SP2EMW pse k").length - 1, 2, `PSK${speed} ${off}: ${JSON.stringify(text)}`);
    }
  }
});

test("a drifting sender is followed", () => {
  const long = signal(TEXT, { drift: 0.8 });
  const { text, decoder } = decode(long);
  assert.ok(text.includes(TEXT), JSON.stringify(text));
  assert.ok(decoder.toneNow > 1010, String(decoder.toneNow));
});

test("a stronger station farther off does not take the AFC away", () => {
  for (const [speed, away] of [[31, 62.5], [63, 125]]) {
    for (const pause of [0.1, 0.21, 0.3]) {
      const samples = signal(TEXT, { speed, amplitude: 0.1 });
      const other = signal(`vvv ${TEXT}`, { speed, hz: 1000 + away, amplitude: 0.3 });
      const from = Math.round(pause * RATE);
      for (let i = from; i < samples.length; i++) samples[i] += other[i - from];
      const { text } = decode(addNoise(samples, 0.03), (d) => (d.speed = speed));
      assert.ok(text.includes("SP2EMW SP2EMW pse k"), `PSK${speed}, ${pause} s: ${JSON.stringify(text)}`);
    }
  }
});

test("a sender's clock far off is followed through a long text", () => {
  // 0.2 %: over 3 symbols by the end.
  const long = `${TEXT} ${TEXT} `.repeat(2);
  const { text } = decode(signal(long, { rate: RATE * 1.002 }));
  assert.ok(text.endsWith(long) || text.includes(long.trimEnd()), JSON.stringify(text));
});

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

test("the AFC turned off on a station stays on it", () => {
  const audio = signal(`${TEXT} ${TEXT}`, { hz: 1017 });
  const decoder = new PskDecoder(RATE);
  let text = "";
  decoder.onText = (t) => (text += t);
  decoder.push(audio.subarray(0, RATE * 5));
  text = "";
  decoder.afc = false;
  assert.equal(decoder.tone, 1017);
  assert.equal(decoder.toneNow, 1017);
  decoder.push(audio.subarray(RATE * 5));
  assert.ok(text.includes(TEXT), JSON.stringify(text));
});

test("the AFC turned off with no signal goes back to the set tone", () => {
  const decoder = new PskDecoder(RATE);
  decoder.push(signal("abc", { hz: 1017 }));
  decoder.push(addNoise(new Float32Array(RATE * 5), 0.3, 5));
  decoder.afc = false;
  assert.equal(decoder.toneNow, 1000);
});

test("a click without the AFC finds the station once and stays there", () => {
  for (const speed of [31, 63]) {
    for (const hz of [985, 1012, 1000 + PSK_BAUD[speed] / 2]) {
      const decoder = new PskDecoder(RATE);
      decoder.speed = speed;
      decoder.afc = false;
      decoder.seek();
      const found = [];
      let text = "";
      decoder.onFound = (f) => found.push(f);
      decoder.onText = (t) => (text += t);
      decoder.push(signal(`${TEXT} ${TEXT}`, { hz, speed }));
      assert.equal(found.length, 1, `${speed} ${hz}`);
      assert.ok(Math.abs(found[0] - hz) <= 1, `${found} for ${hz}`);
      assert.ok(text.endsWith(TEXT), JSON.stringify(text));
      // Found: another station near is not followed.
      decoder.push(signal(TEXT, { hz: hz + 12, speed }));
      assert.equal(decoder.toneNow, found[0]);
    }
  }
});

test("a click where there is no station leaves the tone, also for one that comes later", () => {
  const decoder = new PskDecoder(RATE);
  decoder.afc = false;
  decoder.seek();
  decoder.onFound = () => assert.fail("found");
  decoder.push(addNoise(new Float32Array(RATE * 11), 0.3, 9));
  decoder.push(signal(TEXT, { hz: 1015 }));
  assert.equal(decoder.toneNow, 1000);
});

test("typing a tone ends the search", () => {
  const decoder = new PskDecoder(RATE);
  decoder.afc = false;
  decoder.seek();
  decoder.stopSeeking();
  decoder.onFound = () => assert.fail("found");
  decoder.push(signal(TEXT, { hz: 1015 }));
  assert.equal(decoder.toneNow, 1000);
});

// The signal with a fade: from `from` s, `length` s long, down to `depth`.
function faded(audio, from, length, depth) {
  return audio.map((x, i) => {
    const t = (i / RATE - from) / length;
    return t > 0 && t < 1 ? x * depth : x;
  });
}

test("a station that fades is not left for the noise", () => {
  const long = `${TEXT} `.repeat(3);
  for (let seed = 1; seed <= 6; seed++) {
    const decoder = new PskDecoder(RATE);
    const audio = addNoise(faded(signal(long, { hz: 1005 }), 5, 7, 0), 0.3, seed);
    let farthest = 0;
    for (let i = 0; i < audio.length; i += 4800) {
      decoder.push(audio.subarray(i, i + 4800));
      if (i > RATE * 4) farthest = Math.max(farthest, Math.abs(decoder.toneNow - 1005));
    }
    assert.ok(farthest < 3, `seed ${seed}: ${farthest} Hz away`);
  }
});

test("another station 20 Hz off is still taken soon after the first ends", () => {
  const decoder = new PskDecoder(RATE);
  decoder.push(signal(TEXT, { hz: 990 }));
  let text = "";
  decoder.onText = (t) => (text += t);
  decoder.push(signal(`${TEXT} ${TEXT}`, { hz: 1010 }));
  assert.ok(Math.abs(decoder.toneNow - 1010) < 1, String(decoder.toneNow));
  assert.ok(text.includes(TEXT), JSON.stringify(text));
});

test("a clear signal that jumps is followed at once", () => {
  // As when the sender retunes: 9 Hz, in the middle of the text.
  const decoder = new PskDecoder(RATE);
  decoder.push(signal(TEXT, { hz: 1000 }));
  decoder.push(signal(TEXT, { hz: 1009 }).subarray(0, RATE * 0.9));
  assert.ok(Math.abs(decoder.toneNow - 1009) < 1, String(decoder.toneNow));
});

test("the first characters after a fade are shown", () => {
  // The quality falls in the noise and is still low at the first good ones:
  // short letters straight after it, most of them within its 16 symbols.
  let shown = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const decoder = new PskDecoder(RATE);
    decoder.afc = false;
    let text = "";
    decoder.onText = (t) => (text += t);
    decoder.push(signal("abc"));
    decoder.push(addNoise(new Float32Array(RATE * 3), 0.3, seed));
    text = "";
    decoder.push(signal("eeeeee SP2EMW").subarray(Math.round((RATE / 31.25) * 36)));
    assert.ok(text.endsWith(" SP2EMW"), JSON.stringify(text));
    shown += text.split("e").length - 1;
  }
  assert.ok(shown >= 32, `${shown} of 36`);
});

test("a bare carrier is told from PSK", () => {
  const carrier = (s) => new Float32Array(RATE * s).map((_, i) => 0.3 * Math.cos((2 * Math.PI * 1005 * i) / RATE));
  for (const speed of [31, 63]) {
    const decoder = new PskDecoder(RATE);
    decoder.speed = speed;
    decoder.push(addNoise(carrier(4), 0.1));
    assert.ok(decoder.locked && decoder.carrier, `${speed}: a carrier`);
    // PSK never: idle, and text with the longest codes and the shortest.
    const audio = addNoise(signal(`          ${"\u007f~}|".repeat(6)}${TEXT}eeeeeeee`, { speed }), 0.1);
    const psk = new PskDecoder(RATE);
    psk.speed = speed;
    for (let i = 0; i < audio.length - RATE / 2; i += 2400) {
      psk.push(audio.subarray(i, i + 2400));
      assert.ok(!psk.carrier, `${speed}: at ${i / RATE} s`);
    }
    decoder.push(audio.subarray(0, RATE * 3));
    assert.ok(!decoder.carrier, `${speed}: PSK after a carrier`);
  }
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
