// SPDX-License-Identifier: GPL-3.0-or-later
//
// WSPR reception (web/src/wspr.ts, fano.ts; decisions.md D77).

import assert from "node:assert/strict";
import { test } from "node:test";

import { convolve, fanoDecode } from "../../src/remoteg90ctl/server/static/fano.js";
import { callHash, decodeSlot, hashLittle, readMessage, SYNC, tonesOf } from "../../src/remoteg90ctl/server/static/wspr.js";
import { bitsOf, random, slot } from "./wspr-signal.mjs";

const read = (message, hashes = new Map()) => readMessage(bitsOf(message), hashes);

test("the callsign hash is lookup3: its author's own test values", () => {
  assert.equal(hashLittle("Four score and seven years ago", 0), 0x17770551);
  assert.equal(hashLittle("Four score and seven years ago", 1), 0xcd628161);
  assert.equal(hashLittle("", 0), 0xdeadbeef);
});

test("every symbol carries the sync bit in its low bit", () => {
  assert.equal(SYNC.length, 162);
  const tones = tonesOf(bitsOf("K1ABC FN42 37"));
  assert.ok(tones.every((t, i) => t < 4 && (t & 1) === SYNC[i]));
});

test("messages: a callsign with its locator, compound callsigns, a hash", () => {
  assert.deepEqual(read("K1ABC FN42 37"), { call: "K1ABC", grid: "FN42", dbm: 37 });
  assert.deepEqual(read("SP2EMW JO93 0"), { call: "SP2EMW", grid: "JO93", dbm: 0 });
  assert.deepEqual(read("VK7ABC QE37 60"), { call: "VK7ABC", grid: "QE37", dbm: 60 });
  assert.deepEqual(read("PJ4/K1ABC 37"), { call: "PJ4/K1ABC", grid: null, dbm: 37 });
  assert.deepEqual(read("F/SP2EMW 23"), { call: "F/SP2EMW", grid: null, dbm: 23 });
  assert.deepEqual(read("SP2EMW/P 30"), { call: "SP2EMW/P", grid: null, dbm: 30 });
  assert.deepEqual(read("K1ABC/12 20"), { call: "K1ABC/12", grid: null, dbm: 20 });
  // A hash alone is no callsign until it was heard in full.
  const hashes = new Map();
  assert.deepEqual(read("<PJ4/K1ABC> FK52UD 37", hashes), { call: "<...>", grid: "FK52UD", dbm: 37 });
  read("PJ4/K1ABC 37", hashes);
  assert.equal(hashes.get(callHash("PJ4/K1ABC")), "PJ4/K1ABC");
  assert.deepEqual(read("<PJ4/K1ABC> FK52UD 37", hashes), { call: "PJ4/K1ABC", grid: "FK52UD", dbm: 37 });
});

test("bits that no station sends are dropped", () => {
  assert.equal(readMessage(new Uint8Array(81).fill(1, 0, 50), new Map()), null);
  assert.equal(read("K1ABC FN42 63"), null); // a power above 60 dBm
  const next = random(5);
  for (let i = 0; i < 20_000; i++) {
    const m = readMessage(Array.from({ length: 81 }, (_, k) => (k < 50 && next() < 0.5 ? 1 : 0)), new Map());
    if (m === null) continue;
    assert.match(m.call, /^(<\.\.\.>|[A-Z0-9/]{3,10})$/);
    assert.ok(m.grid === null || /^[A-R]{2}[0-9]{2}([A-X]{2})?$/.test(m.grid));
    assert.ok(m.dbm >= 0 && m.dbm <= 60 && [0, 3, 7].includes(m.dbm % 10));
  }
});

test("the Fano decoder corrects errors, and gives up on noise", () => {
  const metric = [Int32Array.from({ length: 256 }, (_, v) => (v < 128 ? 5 : -40)), Int32Array.from({ length: 256 }, (_, v) => (v < 128 ? -40 : 5))];
  const bits = bitsOf("K1ABC FN42 37");
  const soft = Array.from(convolve(bits), (b) => 255 * b);
  assert.deepEqual([...fanoDecode(soft, metric, 60, 1000)], bits);
  for (const i of [3, 20, 41, 60, 77, 100, 118, 140]) soft[i] = 255 - soft[i];
  assert.deepEqual([...fanoDecode(soft, metric, 60, 10_000)], bits);
  const next = random(9);
  assert.equal(fanoDecode(soft.map(() => (next() < 0.5 ? 0 : 255)), metric, 60, 100), null);
});

test("stations of different strength, time and drift, read from one slot", () => {
  const heard = decodeSlot(
    slot(
      [
        { message: "K1ABC FN42 37", snr: -5, freq: 1500 },
        { message: "SP1AAA JO93 23", snr: -20, freq: 1450, dt: 1.2, drift: 2 },
        { message: "PJ4/K1ABC 37", snr: -24, freq: 1580, dt: -0.5 },
        // Under the strong one, 4 Hz off: read once that is taken out.
        { message: "DL1XYZ JO62 30", snr: -17, freq: 1504, dt: 0.3 },
      ],
      1,
    ),
    new Map(),
  );
  assert.deepEqual(heard.map((d) => d.call), ["SP1AAA", "K1ABC", "DL1XYZ", "PJ4/K1ABC"]);
  const [sp, k1, , pj] = heard;
  for (const [d, snr, freq, dt] of [[sp, -20, 1450, 1.2], [k1, -5, 1500, 0], [pj, -24, 1580, -0.5]]) {
    assert.ok(Math.abs(d.snr - snr) <= 2, `${d.call} snr ${d.snr}`);
    assert.ok(Math.abs(d.freq - freq) < 0.3, `${d.call} freq ${d.freq}`);
    assert.ok(Math.abs(d.dt - dt) < 0.1, `${d.call} dt ${d.dt}`);
  }
  assert.ok(Math.abs(sp.drift - 2) <= 0.5, `drift ${sp.drift}`);
});

test("weak stations are read: -28 dB in 2500 Hz", () => {
  const calls = ["SP1ABC", "DL2DEF", "G3GHJ", "OH4KLM", "EA5NPQ", "LA6RST"];
  const signals = calls.map((call, i) => ({ message: `${call} JO93 23`, snr: -28, freq: 1410 + 34 * i, dt: 0.2 * i }));
  const heard = decodeSlot(slot(signals, 3), new Map()).map((d) => d.call);
  assert.ok(heard.length >= 5 && heard.every((c) => calls.includes(c)), heard.join(" "));
});

test("noise, silence and too little audio give no stations", () => {
  for (const seed of [11, 12, 13]) assert.deepEqual(decodeSlot(slot([], seed), new Map()), []);
  assert.deepEqual(decodeSlot(new Float32Array(114 * 12000), new Map()), []);
  assert.deepEqual(decodeSlot(new Float32Array(1000).fill(0.1), new Map()), []);
  assert.deepEqual(decodeSlot(new Float32Array(0), new Map()), []);
});

test("past its time limit the decoder keeps what the first passes found", () => {
  const signals = Array.from({ length: 6 }, (_, i) => ({ message: `SP${i}ABC JO93 23`, snr: i === 0 ? -15 : -30, freq: 1410 + 34 * i }));
  const audio = slot(signals, 4);
  const quick = decodeSlot(audio, new Map(), 0).map((d) => d.call);
  const all = decodeSlot(audio, new Map()).map((d) => d.call);
  assert.ok(quick.includes("SP0ABC"));
  assert.ok(quick.every((c) => all.includes(c)) && all.length > quick.length, `${quick} / ${all}`);
});
