// SPDX-License-Identifier: GPL-3.0-or-later AND GPL-3.0-only
//
// The JS8 decoder (web/src/js8.ts, decisions.md D67). Signals are made here
// with the encoding of JS8Call-improved's JS8.cpp (JS8::encode: the CRC, the
// LDPC generator, the tone order; GPL-3.0; (C) 2025 Allan Bazinet W6BAZ and the
// JS8Call-improved developers), written again for the tests only.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bpDecode,
  crc12,
  decodePeriod,
  fftAny,
  frameOf,
  RATE,
  SUBMODES,
  addFrame,
  closeStale,
  JS8_DIAL_HZ,
  to12k,
  tonesOf,
  dropOldest,
} from "../../src/remoteg90ctl/server/static/js8.js";

// The generator's 87 rows (JS8.cpp "parity"), 87 columns each.
const PARITY = [
  "23bba830e23b6b6f50982e",
  "1f8e55da218c5df3309052",
  "ca7b3217cd92bd59a5ae20",
  "56f78313537d0f4382964e",
  "6be396b5e2e819e373340c",
  "293548a138858328af4210",
  "cb6c6afcdc28bb3f7c6e86",
  "3f2a86f5c5bd225c961150",
  "849dd2d63673481860f62c",
  "56cdaec6e7ae14b43feeee",
  "04ef5cfa3766ba778f45a4",
  "c525ae4bd4f627320a3974",
  "41fd9520b2e4abeb2f989c",
  "7fb36c24085a34d8c1dbc4",
  "40fc3e44bb7d2bb2756e44",
  "d38ab0a1d2e52a8ec3bc76",
  "3d0f929ef3949bd84d4734",
  "45d3814f504064f80549ae",
  "f14dbf263825d0bd04b05e",
  "db714f8f64e8ac7af1a76e",
  "8d0274de71e7c1a8055eb0",
  "51f81573dd4049b082de14",
  "d8f937f31822e57c562370",
  "b6537f417e61d1a7085336",
  "ecbd7c73b9cd34c3720c8a",
  "3d188ea477f6fa41317a4e",
  "1ac4672b549cd6dba79bcc",
  "a377253773ea678367c3f6",
  "0dbd816fba1543f721dc72",
  "ca4186dd44c3121565cf5c",
  "29c29dba9c545e267762fe",
  "1616d78018d0b4745ca0f2",
  "fe37802941d66dde02b99c",
  "a9fa8e50bcb032c85e3304",
  "83f640f1a48a8ebc0443ea",
  "3776af54ccfbae916afde6",
  "a8fc906976c35669e79ce0",
  "f08a91fb2e1f78290619a8",
  "cc9da55fe046d0cb3a770c",
  "d36d662a69ae24b74dcbd8",
  "40907b01280f03c0323946",
  "d037db825175d851f3af00",
  "1bf1490607c54032660ede",
  "0af7723161ec223080be86",
  "eca9afa0f6b01d92305edc",
  "7a8dec79a51e8ac5388022",
  "9059dfa2bb20ef7ef73ad4",
  "6abb212d9739dfc02580f2",
  "f6ad4824b87c80ebfce466",
  "d747bfc5fd65ef70fbd9bc",
  "612f63acc025b6ab476f7c",
  "05209a0abb530b9e7e34b0",
  "45b7ab6242b77474d9f11a",
  "6c280d2a0523d9c4bc5946",
  "f1627701a2d692fd9449e6",
  "8d9071b7e7a6a2eed6965e",
  "bf4f56e073271f6ab4bf80",
  "c0fc3ec4fb7d2bb2756644",
  "57da6d13cb96a7689b2790",
  "a9fa2eefa6f8796a355772",
  "164cc861bdd803c547f2ac",
  "cc6de59755420925f90ed2",
  "a0c0033a52ab6299802fd2",
  "b274db8abd3c6f396ea356",
  "97d4169cb33e7435718d90",
  "81cfc6f18c35b1e1f17114",
  "481a2a0df8a23583f82d6c",
  "081c29a10d468ccdbcecb6",
  "2c4142bf42b01e71076acc",
  "a6573f3dc8b16c9d19f746",
  "c87af9a5d5206abca532a8",
  "012dee2198eba82b19a1da",
  "b1ca4ea2e3d173bad4379c",
  "b33ec97be83ce413f9acc8",
  "5b0f7742bca86b8012609a",
  "37d8e0af9258b9e8c5f9b2",
  "35ad3fb0faeb5f1b0c30dc",
  "6114e08483043fd3f38a8a",
  "cd921fdf59e882683763f6",
  "95e45ecd0135aca9d6e6ae",
  "2e547dd7a05f6597aac516",
  "14cd0f642fc0c5fe3a65ca",
  "3a0a1dfd7eee29c2e827e0",
  "c8b5dffc335095dcdcaf2a",
  "3dd01a59d86310743ec752",
  "8abdb889efbe39a510a118",
  "3f231f212055371cf3e2a2",
];

const TEXT_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-+";

// JS8::encode: the 174-bit codeword, parity first, then the 87 message bits
// (text, flags, CRC).
export function encode(frame, flags) {
  const bytes = new Uint8Array(11);
  const bits = [];
  for (const ch of frame) {
    const v = TEXT_ALPHABET.indexOf(ch);
    for (let b = 5; b >= 0; b--) bits.push((v >> b) & 1);
  }
  for (let b = 2; b >= 0; b--) bits.push((flags >> b) & 1);
  bits.forEach((bit, i) => {
    if (bit) bytes[i >> 3] |= 1 << (7 - (i & 7));
  });
  const crc = crc12(bytes);
  for (let b = 11; b >= 0; b--) bits.push((crc >> b) & 1);
  const parity = PARITY.map((row) => {
    let sum = 0;
    for (let j = 0; j < 87; j++) {
      const nibble = parseInt(row[j >> 2], 16);
      if ((nibble >> (3 - (j & 3))) & 1) sum ^= bits[j];
    }
    return sum;
  });
  return [...parity, ...bits];
}

let seed = 3;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1;
// Gaussian noise of standard deviation 1 (Box-Muller from the generator above).
function gauss() {
  const u = (random() + 1) / 2 + 1e-12;
  const v = (random() + 1) / 2;
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// One period with signals [{frame, flags, freq, snr (dB in 2500 Hz), dt}], 12 kHz.
function period(mode, signals, noise = 1, rate = RATE) {
  const x = new Float32Array(mode.seconds * rate);
  for (let i = 0; i < x.length; i++) x[i] = noise * gauss();
  for (const s of signals) {
    const tones = tonesOf(encode(s.frame, s.flags), mode);
    // Noise in 2500 Hz of white noise sampled at 12 kHz: noise^2 * 2500 / 6000.
    const amplitude = Math.sqrt(2 * noise * noise * (2500 / (rate / 2)) * 10 ** (s.snr / 10));
    let phase = 0;
    const start = Math.round((mode.startDelayMs / 1000 + (s.dt ?? 0)) * rate);
    const nsps = (mode.nsps * rate) / RATE;
    const baud = RATE / mode.nsps;
    for (let k = 0; k < 79; k++) {
      const f = s.freq + tones[k] * baud;
      for (let n = 0; n < nsps; n++) {
        const i = start + k * nsps + n;
        phase += (2 * Math.PI * f) / rate;
        if (i >= 0 && i < x.length) x[i] += amplitude * Math.sin(phase);
      }
    }
  }
  return x;
}

test("the FFT of any length agrees with a plain DFT", () => {
  for (const n of [8, 12, 15, 30, 64, 100]) {
    const re = new Float64Array(n).map((_, i) => Math.sin(i * 1.3) + 0.1 * i);
    const im = new Float64Array(n).map((_, i) => Math.cos(i * 0.7));
    const [r0, i0] = [Float64Array.from(re), Float64Array.from(im)];
    fftAny(re, im);
    for (let k = 0; k < n; k++) {
      let sr = 0;
      let si = 0;
      for (let t = 0; t < n; t++) {
        const a = (-2 * Math.PI * k * t) / n;
        sr += r0[t] * Math.cos(a) - i0[t] * Math.sin(a);
        si += r0[t] * Math.sin(a) + i0[t] * Math.cos(a);
      }
      assert.ok(Math.abs(sr - re[k]) < 1e-9 && Math.abs(si - im[k]) < 1e-9, `n ${n} k ${k}`);
    }
    fftAny(re, im, true);
    for (let t = 0; t < n; t++) assert.ok(Math.abs(re[t] / n - r0[t]) < 1e-9);
  }
});

test("the LDPC code: a codeword decodes, with errors too", () => {
  const cw = encode("HELLOWORLD12", 3);
  const llr = new Float64Array(cw.map((b) => (b ? 4 : -4)));
  assert.deepEqual(Array.from(bpDecode(llr).cw), cw);
  for (let i = 0; i < 174; i += 17) llr[i] = -llr[i] / 4; // 11 bits wrong, but unsure
  const fixed = bpDecode(llr);
  assert.ok(fixed !== null);
  assert.deepEqual(Array.from(fixed.cw), cw);
  assert.deepEqual(frameOf(cw.slice(87)), { frame: "HELLOWORLD12", flags: 3 });
});

test("a Normal signal in noise decodes: the frame, its flags, the tone and the time", () => {
  const mode = SUBMODES.find((m) => m.name === "Normal");
  const x = period(mode, [
    { frame: "abcDEF012-+x", flags: 1, freq: 1200, snr: -10, dt: 0.3 },
    { frame: "SP2EMWJO93ab", flags: 2, freq: 1800, snr: -16 },
  ]);
  const found = decodePeriod(x, mode);
  const a = found.find((d) => d.frame === "abcDEF012-+x");
  const b = found.find((d) => d.frame === "SP2EMWJO93ab");
  assert.ok(a !== undefined && b !== undefined, JSON.stringify(found));
  assert.equal(a.flags, 1);
  assert.ok(Math.abs(a.freq - 1200) <= 2 && Math.abs(a.dt - 0.3) <= 0.1, JSON.stringify(a));
  assert.ok(Math.abs(a.snr + 10) <= 3, `snr ${a.snr}`);
  assert.ok(Math.abs(b.snr + 16) <= 3, `snr ${b.snr}`);
});

test("each submode decodes its own signal", () => {
  for (const mode of SUBMODES) {
    const x = period(mode, [{ frame: "TESTFRAME123", flags: 0, freq: 1500, snr: -8 }]);
    const found = decodePeriod(x, mode);
    assert.equal(found.length, 1, `${mode.name}: ${JSON.stringify(found)}`);
    assert.equal(found[0].frame, "TESTFRAME123");
    assert.equal(found[0].submode, mode.name);
  }
});

test("noise alone gives nothing", () => {
  const mode = SUBMODES[0];
  assert.deepEqual(decodePeriod(period(mode, []), mode), []);
});

test("receive audio at 48 kHz is brought to 12 kHz and decodes", () => {
  // A tone keeps its level; one above 6 kHz is gone.
  const tone = (hz) => new Float32Array(48000).map((_, i) => Math.sin((2 * Math.PI * hz * i) / 48000));
  const rms = (x) => Math.sqrt(x.slice(200, -200).reduce((a, v) => a + v * v, 0) / (x.length - 400));
  assert.equal(to12k(tone(1000), 48000).length, 12000);
  assert.ok(Math.abs(rms(to12k(tone(1000), 48000)) - Math.SQRT1_2) < 0.02);
  assert.ok(rms(to12k(tone(8000), 48000)) < 0.01);
  const mode = SUBMODES.find((m) => m.name === "Turbo");
  const x = period(mode, [{ frame: "FROM48KHZok+", flags: 3, freq: 900, snr: -8 }], 1, 48000);
  const found = decodePeriod(to12k(x, 48000), mode);
  assert.deepEqual(found.map((d) => d.frame), ["FROM48KHZok+"]);
});

test("frames join into messages by submode and tone, from the first to the last", () => {
  const lines = [];
  const f = (text, flags, freq = 1000, submode = "Normal") => ({ submode, freq, snr: -10, text, flags });
  const view = () => lines.map((l) => [l.text, l.open, l.fragment, l.incomplete]);
  addFrame(lines, f("SP2EMW: DL1ABC ", 1), 0);
  addFrame(lines, f("HELLO", 1, 1500), 0); // another station at the same time
  addFrame(lines, f("GOOD MORNING ", 0, 1003), 15000);
  addFrame(lines, f("73", 2, 998), 30000);
  addFrame(lines, f("W1AW: @HB HEARTBEAT FN31 ", 3, 1000), 45000);
  assert.deepEqual(view(), [
    ["SP2EMW: DL1ABC GOOD MORNING 73", false, false, false],
    ["HELLO", false, false, true], // no next frame for two periods: incomplete
    ["W1AW: @HB HEARTBEAT FN31 ", false, false, false],
  ]);
  // Another submode on the same tone is another message.
  addFrame(lines, f("X", 0, 1500, "Fast"), 60000);
  assert.equal(lines.length, 4);
  assert.deepEqual(view()[3], ["… X", true, true, false]); // its first frame was not decoded
});

test("a message keeps the SNR of its first frame, the one with the command (JS8Call's SNR? answer)", () => {
  const lines = [];
  addFrame(lines, { submode: "Normal", freq: 1000, snr: -15, text: "DL1ABC: SP2EMW ", flags: 1 }, 0);
  const line = addFrame(lines, { submode: "Normal", freq: 1000, snr: -3, text: "SNR? ", flags: 2 }, 15000);
  assert.equal(line.firstSnr, -15);
  assert.equal(line.snr, -3);
});

test("a message whose last frame is lost: cut off by a new one, or closed when stale", () => {
  const lines = [];
  const f = (text, flags) => ({ submode: "Turbo", freq: 700, snr: -5, text, flags });
  addFrame(lines, f("KB1ESM: ", 1), 0);
  addFrame(lines, f("KB1ESM: ", 1), 6000); // a new first frame on the same tone
  assert.deepEqual(lines.map((l) => [l.open, l.incomplete]), [[false, true], [true, false]]);
  closeStale(lines, 18000); // Turbo: 6 s periods, two of them passed
  assert.deepEqual(lines.map((l) => [l.open, l.incomplete]), [[false, true], [true, false]]);
  closeStale(lines, 18001);
  assert.deepEqual(lines.map((l) => [l.open, l.incomplete]), [[false, true], [false, true]]);
  assert.equal(JS8_DIAL_HZ["20m"], 14_078_000);
  assert.equal(JS8_DIAL_HZ["160m"], 1_843_500);
});

test("the same frame decoded on another tone too is shown once, the strongest", () => {
  const mode = SUBMODES.find((m) => m.name === "Normal");
  const x = period(mode, [
    { frame: "DH1MGJN49abc", flags: 3, freq: 682, snr: -9 },
    { frame: "DH1MGJN49abc", flags: 3, freq: 1782, snr: -15 },
  ]);
  const found = decodePeriod(x, mode);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.ok(Math.abs(found[0].freq - 682) <= 2);
});

test("a heartbeat's tone: a free place in 500-1000 Hz, as JS8Call-improved", async () => {
  const { findFreeTone } = await import("../../src/remoteg90ctl/server/static/js8.js");
  let seed = 5;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const now = 1_000_000;
  // Nothing heard: a slot of 50 Hz in 500-950.
  const f = findFreeTone(new Map(), now, random);
  assert.ok(f >= 500 && f < 1000 && f % 50 === 0, `${f}`);
  // All slots but 800 busy in the last 30 s: 800; busy long ago counts as free.
  const busy = new Map();
  for (let t = 500; t < 1000; t += 50) if (t !== 800) busy.set(t, now - 5000);
  busy.set(800, now - 60_000);
  // The slots are tried at random, as in JS8Call: 750 (busy) first, then 800 (free).
  const sequence = [0.5, 0.6];
  assert.equal(findFreeTone(busy, now, () => sequence.shift() ?? 0), 800);
  // Everything busy: 500.
  const full = new Map();
  for (let t = 490; t <= 1010; t += 20) full.set(t, now - 1000);
  assert.equal(findFreeTone(full, now, random), 500);
});

test("a long list lets the stations heard longest ago go", () => {
  const heard = new Map([["A", 5], ["B", 1], ["C", 9], ["D", 2]]);
  dropOldest(heard, 2, (at) => at);
  assert.deepEqual([...heard.keys()], ["A", "C"]);
  dropOldest(heard, 2, (at) => at);
  assert.equal(heard.size, 2);
});
