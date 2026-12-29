// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests of FT8/FT4 reception (stage 6, D52) on the compiled JavaScript: cycles
// cut from 20 ms audio frames by the server's clock frames, and ft8ts decoding
// what comes out.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cqTarget,
  CLOCK_BYTES,
  CYCLE_MS,
  CycleCollector,
  FRAME_CLOCK,
  MIN_COVERAGE,
  Sequencer,
  standardCall,
  txRepeats,
  cycleLabel,
  kind,
  parseClock,
  report,
  sender,
} from "../../src/remoteg90ctl/server/static/ft8.js";
import { decodeFT4, decodeFT8, encodeFT4, encodeFT8 } from "../../src/remoteg90ctl/server/static/vendor/ft8ts/ft8ts.mjs";

const RATE = 48000;

// As the server: a clock frame before every 50th audio frame (once a second).
function pushWithClock(collector, seq, utcS, samples) {
  if (seq % 50 === 0) collector.setClock(parseClock(clockFrame(seq, utcS + seq * 0.02)));
  collector.push(seq, samples);
}
const FRAME = 960;
const T0 = Date.UTC(2026, 10, 9, 12, 0, 0); // a cycle boundary for both modes

function clockFrame(seq, utcS, flags = 1) {
  const buffer = new ArrayBuffer(CLOCK_BYTES);
  const view = new DataView(buffer);
  view.setUint8(0, FRAME_CLOCK);
  view.setUint8(1, flags);
  view.setUint32(4, seq, true);
  view.setFloat64(8, utcS, true);
  return buffer;
}

// Audio of `seconds` starting at `startMs`, sent as numbered 20 ms frames with
// a clock frame every 50, through a collector; returns the cycles it gave.
function collect(mode, audio, startMs, { skip = () => false, clockErrorMs = 0 } = {}) {
  const collector = new CycleCollector(mode, RATE);
  const cycles = [];
  collector.onCycle = (cycle) => cycles.push({ ...cycle, samples: cycle.samples.slice() });
  for (let seq = 0; seq * FRAME < audio.length; seq++) {
    const utcMs = startMs + seq * 20;
    if (seq % 50 === 0) collector.setClock(parseClock(clockFrame(seq, (utcMs + clockErrorMs) / 1000)));
    if (skip(seq)) continue;
    collector.push(seq, audio.subarray(seq * FRAME, (seq + 1) * FRAME));
  }
  return cycles;
}

test("clock frames are read", () => {
  assert.deepEqual(parseClock(clockFrame(7, 1.5, 1)), { seq: 7, utcMs: 1500, synchronized: true });
  assert.equal(parseClock(clockFrame(7, 1.5, 0)).synchronized, false);
  assert.equal(parseClock(clockFrame(7, 1.5, 2)).synchronized, null);
  assert.equal(parseClock(new ArrayBuffer(8)), null);
});

test("audio is cut at the cycle boundaries of UTC", () => {
  // Starts 5 s into a cycle: that cycle is partial and not decoded.
  const audio = new Float32Array(RATE * 41).map((_, i) => i);
  const cycles = collect("FT8", audio, T0 + 5000);
  assert.deepEqual(
    cycles.map((c) => c.startMs),
    [T0 + 15000, T0 + 30000],
  );
  const first = cycles[0];
  assert.equal(first.samples.length, (CYCLE_MS.FT8 * RATE) / 1000);
  // The sample at the start of the cycle is the one 10 s after the audio began.
  assert.equal(first.samples[0], 10 * RATE);
  assert.equal(first.coverage, 1);
});

test("gaps leave silence and too little audio is not decoded", () => {
  const audio = new Float32Array(RATE * 31).fill(1);
  // Frames lost: 1 s in the first cycle, 4 s in the second.
  const skip = (seq) => (seq >= 100 && seq < 150) || (seq >= 850 && seq < 1050);
  const cycles = collect("FT8", audio, T0, { skip });
  assert.equal(cycles.length, 1);
  assert.ok(cycles[0].coverage > MIN_COVERAGE && cycles[0].coverage < 1);
  assert.equal(cycles[0].samples[2 * RATE + 10], 0);
});

test("FT4 cycles are 7.5 s", () => {
  const cycles = collect("FT4", new Float32Array(RATE * 16), T0);
  assert.deepEqual(
    cycles.map((c) => c.startMs),
    [T0, T0 + 7500],
  );
});

test("senders and how a message relates to this station", () => {
  assert.equal(sender("CQ SP1ABC JO82"), "SP1ABC");
  assert.equal(sender("CQ DX DL8YHR JO41"), "DL8YHR");
  // Any modifier cqTarget lets us send, also one letter: CQ E (Europe).
  assert.equal(sender("CQ E DL8YHR JO41"), "DL8YHR");
  assert.equal(sender("CQ 123 DL8YHR JO41"), "DL8YHR");
  assert.equal(sender("SP1ABC DL1XYZ -12"), "DL1XYZ");
  assert.equal(sender("<PJ4/K1ABC> W9XYZ RR73"), "W9XYZ");
  assert.equal(sender("TNX BOB 73 GL"), null);
  assert.equal(kind("SP1ABC DL1XYZ -12", "SP1ABC"), "mine");
  assert.equal(kind("CQ DL1XYZ JO62", "SP1ABC"), "cq");
  assert.equal(kind("F5AAA DL1XYZ R-07", "SP1ABC"), "other");
  assert.equal(cycleLabel(T0 + 15000), "120015");
});

// Gaussian noise from a small deterministic generator.
function noise(n, sigma, seed = 1) {
  const out = new Float32Array(n);
  let s = seed;
  const uniform = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return (s + 1) / 2147483649;
  };
  for (let i = 0; i < n; i++) out[i] = sigma * Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  return out;
}

// 12 kHz to 48 kHz by linear interpolation (good enough below 3 kHz).
function upsample(x) {
  const out = new Float32Array(x.length * 4);
  for (let i = 0; i < out.length; i++) {
    const k = Math.floor(i / 4);
    const f = (i % 4) / 4;
    out[i] = x[k] * (1 - f) + (x[k + 1] ?? 0) * f;
  }
  return out;
}

for (const [mode, encode, decode, tx] of [
  ["FT8", encodeFT8, decodeFT8, "CQ SP1ABC JO82"],
  ["FT4", encodeFT4, decodeFT4, "DL1XYZ SP1ABC R-07"],
]) {
  test(`${mode} sent 0.5 s into a cycle is decoded from 20 ms frames`, () => {
    const cycleS = CYCLE_MS[mode] / 1000;
    // The audio starts 1 s before the cycle at T0 and ends 1 s after it.
    const audio = noise(Math.round(RATE * (cycleS + 2)), 0.05);
    const wave = upsample(encode(tx, { baseFrequency: 1200 })); // ft8ts encodes at 12 kHz
    const at = Math.round(RATE * 1.5); // 0.5 s into the cycle, as stations send
    for (let i = 0; i < wave.length; i++) audio[at + i] += 0.1 * wave[i];
    // The server's time is 40 ms ahead: the signal looks 40 ms late.
    const cycles = collect(mode, audio, T0 - 1000, { clockErrorMs: 40 });
    assert.deepEqual(
      cycles.map((c) => c.startMs),
      [T0],
    );
    const decodes = decode(cycles[0].samples, { sampleRate: RATE, depth: 2 });
    const found = decodes.find((d) => d.msg === tx);
    assert.ok(found, JSON.stringify(decodes));
    assert.ok(Math.abs(found.freq - 1200) < 5, `freq ${found.freq}`);
    assert.ok(Math.abs(found.dt - 0.04) < 0.1, `dt ${found.dt}`);
  });
}

// ---- The QSO sequence (stage 7) ----

const EVEN = T0; // cycle index even
const ODD = T0 + 15000;

function qso() {
  const seq = new Sequencer("SP1ABC", "JO82", "FT8");
  const finished = [];
  seq.onFinished = (q) => finished.push(q);
  return { seq, finished };
}

test("reports look like WSJT-X's", () => {
  assert.equal(report(-7.4), "-07");
  assert.equal(report(3), "+03");
  assert.equal(report(-40), "-30");
});

test("answering a CQ runs to RR73 and the QSO is finished", () => {
  const { seq, finished } = qso();
  assert.ok(seq.answer({ msg: "CQ DL1XYZ JO62", snr: -12, startMs: EVEN }));
  assert.equal(seq.parity, 1); // the other cycles
  assert.equal(seq.message(), "DL1XYZ SP1ABC JO82");
  seq.transmitted(seq.message());
  seq.heard([{ msg: "SP1ABC DL1XYZ -05", snr: -11, startMs: EVEN + 30000 }]);
  assert.equal(seq.message(), "DL1XYZ SP1ABC R-12");
  seq.transmitted(seq.message());
  seq.heard([{ msg: "SP1ABC DL1XYZ RR73", snr: -10, startMs: EVEN + 60000 }]);
  assert.equal(seq.message(), "DL1XYZ SP1ABC 73");
  seq.transmitted(seq.message());
  assert.equal(seq.step, null);
  assert.deepEqual(finished, [{ call: "DL1XYZ", grid: "JO62", sent: "-12", rcvd: "-05" }]);
});

test("clicking the partner's answer keeps the QSO's reports and grid", () => {
  const { seq, finished } = qso();
  assert.ok(seq.answer({ msg: "CQ IW4DNI JN44", snr: 0, startMs: EVEN }));
  seq.transmitted(seq.message());
  seq.heard([{ msg: "SP1ABC IW4DNI -07", snr: 2, startMs: EVEN + 30000 }]);
  assert.equal(seq.message(), "IW4DNI SP1ABC R+00");
  // The operator clicks the partner's RR73 instead of waiting.
  assert.ok(seq.answer({ msg: "SP1ABC IW4DNI RR73", snr: 5, startMs: EVEN + 60000 }));
  assert.equal(seq.message(), "IW4DNI SP1ABC 73");
  seq.transmitted(seq.message());
  assert.deepEqual(finished, [{ call: "IW4DNI", grid: "JN44", sent: "+00", rcvd: "-07" }]);
  // A later QSO with the same station starts afresh.
  assert.ok(seq.answer({ msg: "SP1ABC IW4DNI RR73", snr: 5, startMs: EVEN }));
  assert.equal(seq.rcvd, "");
  assert.equal(seq.dxGrid, "");
  // After a halt the QSO goes on when clicked soon; much later it starts afresh.
  assert.ok(seq.answer({ msg: "CQ IW4DNI JN44", snr: 0, startMs: EVEN }));
  seq.heard([{ msg: "SP1ABC IW4DNI -07", snr: 2, startMs: EVEN + 30000 }]);
  seq.stop();
  assert.ok(seq.answer({ msg: "SP1ABC IW4DNI RR73", snr: -3, startMs: EVEN + 60000 }));
  assert.equal(seq.rcvd, "-07");
  assert.equal(seq.sent, "+00");
  seq.stop();
  assert.ok(seq.answer({ msg: "SP1ABC IW4DNI RR73", snr: -3, startMs: EVEN + 600000 }));
  assert.equal(seq.rcvd, "");
  assert.equal(seq.sent, "-03");
});

test("a DXpedition's double message ends our QSO or starts the next one", () => {
  const { seq, finished } = qso();
  assert.ok(seq.answer({ msg: "CQ YO2LIM KN05", snr: -3, startMs: EVEN }));
  seq.transmitted(seq.message());
  seq.heard([{ msg: "SP1ABC YO2LIM -10", snr: 4, startMs: EVEN + 30000 }]);
  assert.equal(seq.message(), "YO2LIM SP1ABC R-03");
  seq.transmitted(seq.message());
  seq.heard([{ msg: "SP1ABC RR73; F4NPE <YO2LIM> -22", snr: 3, startMs: EVEN + 60000 }]);
  assert.equal(seq.message(), "YO2LIM SP1ABC 73");
  seq.transmitted(seq.message());
  assert.deepEqual(finished, [{ call: "YO2LIM", grid: "KN05", sent: "-03", rcvd: "-10" }]);
  // The report part is for the next station: we are F4NPE here.
  const next = new Sequencer("F4NPE", "JN18", "FT8");
  assert.ok(next.answer({ msg: "CQ YO2LIM KN05", snr: -3, startMs: EVEN }));
  next.heard([{ msg: "SP1ABC RR73; F4NPE <YO2LIM> -22", snr: 3, startMs: EVEN + 30000 }]);
  assert.equal(next.message(), "YO2LIM F4NPE R-03");
  assert.equal(sender("SP1ABC RR73; F4NPE <YO2LIM> -22"), "YO2LIM");
});

test("free text addressed to us is not answered", () => {
  const { seq } = qso();
  assert.equal(seq.answer({ msg: "SP1ABC TNX 73", snr: 0, startMs: EVEN }), false);
  assert.equal(seq.answer({ msg: "SP1ABC <...> RR73", snr: 0, startMs: EVEN }), false);
});

test("standard calls go in full, the others as their hash", () => {
  for (const call of ["SP2EMW", "K1ABC", "2E0ABC", "E73M", "A71AB", "SP2EMW/P", "DL1XYZ/R"]) {
    assert.ok(standardCall(call), call);
  }
  for (const call of ["SX200H", "HF10SQ8W", "F4ELU/QRP", "PJ4/K1ABC", "9A60CBM"]) {
    assert.ok(!standardCall(call), call);
  }
});

test("a nonstandard call is answered with its hash, as WSJT-X does", () => {
  const { seq, finished } = qso();
  assert.ok(seq.answer({ msg: "CQ SX200H", snr: -9, startMs: EVEN }));
  assert.equal(seq.message(), "<SX200H> SP1ABC JO82");
  seq.transmitted(seq.message());
  seq.heard([{ msg: "SP1ABC <SX200H> -05", snr: -8, startMs: EVEN + 30000 }]);
  assert.equal(seq.message(), "<SX200H> SP1ABC R-09");
  seq.transmitted(seq.message());
  seq.heard([{ msg: "<SP1ABC> SX200H RR73", snr: -8, startMs: EVEN + 60000 }]);
  assert.equal(seq.message(), "<SX200H> SP1ABC 73");
  seq.transmitted(seq.message());
  assert.deepEqual(finished, [{ call: "SX200H", grid: "", sent: "-09", rcvd: "-05" }]);
  assert.ok(seq.answer({ msg: "CQ F4ELU/QRP", snr: -12, startMs: EVEN }));
  assert.equal(seq.message(), "<F4ELU/QRP> SP1ABC JO82");
});

test("an own nonstandard call: hashed to a standard one, CQ without the grid", () => {
  const seq = new Sequencer("SX200H", "JO93", "FT8");
  seq.callCq(0);
  assert.equal(seq.message(), "CQ SX200H");
  assert.ok(seq.answer({ msg: "CQ DL1XYZ JO62", snr: -3, startMs: EVEN }));
  assert.equal(seq.message(), "DL1XYZ <SX200H> JO93");
});

test("a directed CQ: 1-4 letters or 3 digits after CQ", () => {
  assert.equal(cqTarget(" dx "), "DX");
  assert.equal(cqTarget("POTA"), "POTA");
  assert.equal(cqTarget("123"), "123");
  assert.equal(cqTarget(""), "");
  for (const bad of ["ABCDE", "12", "1234", "D1", "J/A"]) assert.equal(cqTarget(bad), null, bad);
  const seq = new Sequencer("SP1ABC", "JO82", "FT8");
  seq.callCq(0, "DX");
  assert.equal(seq.message(), "CQ DX SP1ABC JO82");
  seq.callCq(0);
  assert.equal(seq.message(), "CQ SP1ABC JO82");
});

test("calling CQ: the answering station gets a report, then RR73", () => {
  const { seq, finished } = qso();
  seq.callCq(0);
  assert.equal(seq.message(), "CQ SP1ABC JO82");
  seq.heard([
    { msg: "CQ F5AAA JN18", snr: 0, startMs: ODD },
    { msg: "SP1ABC DL1XYZ JO62", snr: -15, startMs: ODD },
  ]);
  assert.equal(seq.message(), "DL1XYZ SP1ABC -15");
  seq.transmitted(seq.message());
  seq.heard([{ msg: "SP1ABC F5AAA R-01", snr: 1, startMs: ODD + 30000 }]); // not our partner
  assert.equal(seq.message(), "DL1XYZ SP1ABC -15");
  seq.heard([{ msg: "SP1ABC DL1XYZ R-09", snr: -14, startMs: ODD + 30000 }]);
  assert.equal(seq.message(), "DL1XYZ SP1ABC RR73");
  seq.transmitted(seq.message());
  assert.deepEqual(finished, [{ call: "DL1XYZ", grid: "JO62", sent: "-15", rcvd: "-09" }]);
});

// Owner's report 2026-11-11: the log dialog opened twice. The partner's R-09
// was decoded only after our next message (the report) had gone out; that
// transmission's end then finished the QSO, before RR73 was sent at all.
test("only a sent RR73 or 73 finishes the QSO, once", () => {
  const { seq, finished } = qso();
  seq.callCq(0);
  seq.heard([{ msg: "SP1ABC DL1XYZ JO62", snr: -15, startMs: ODD }]);
  const report = seq.message();
  assert.equal(report, "DL1XYZ SP1ABC -15");
  seq.transmitted(report);
  // The report goes out again; R-09 is decoded while it is on the air.
  seq.heard([{ msg: "SP1ABC DL1XYZ R-09", snr: -14, startMs: ODD + 30000 }]);
  seq.transmitted(report);
  assert.deepEqual(finished, []); // RR73 not sent yet
  assert.equal(seq.message(), "DL1XYZ SP1ABC RR73");
  seq.transmitted(seq.message());
  assert.deepEqual(finished, [{ call: "DL1XYZ", grid: "JO62", sent: "-15", rcvd: "-09" }]);
  assert.equal(seq.step, null);
});

test("no answer: the same message again; RR73 is not a grid", () => {
  const { seq } = qso();
  seq.answer({ msg: "CQ DL1XYZ JO62", snr: -3, startMs: ODD });
  assert.equal(seq.parity, 0);
  seq.transmitted(seq.message());
  seq.heard([]);
  assert.equal(seq.message(), "DL1XYZ SP1ABC JO82");
  assert.equal(seq.answer({ msg: "CQ SP1ABC JO82", snr: 0, startMs: ODD }), false); // ourselves
  seq.answer({ msg: "SP1ABC DL1XYZ RR73", snr: -3, startMs: ODD });
  assert.equal(seq.message(), "DL1XYZ SP1ABC 73");
});

test("a cycle goes to the decoder before it ends", () => {
  const collector = new CycleCollector("FT8", RATE);
  const at = [];
  let seq = 0;
  collector.onCycle = () => at.push(seq * 20);
  for (; seq < 15 * 50; seq++) pushWithClock(collector, seq, T0 / 1000, new Float32Array(FRAME));
  assert.deepEqual(at, [13600 - 20]); // the frame that completes 13.6 s
});

// The page hands each cycle to the decoder worker by transfer, which empties the
// array (owner's report 2026-11-10: the listening went silent about 15 s after Start).
test("a cycle handed over by transfer does not break the collector", () => {
  const collector = new CycleCollector("FT8", RATE);
  const cycles = [];
  collector.onCycle = (cycle) => {
    cycles.push({ ...cycle, samples: structuredClone(cycle.samples, { transfer: [cycle.samples.buffer] }) });
    assert.equal(cycle.samples.length, 0); // detached, as after postMessage(..., [buffer])
  };
  for (let seq = 0; seq < 3 * 15 * 50; seq++) {
    pushWithClock(collector, seq, T0 / 1000, new Float32Array(FRAME).fill(1)); // must never throw
  }
  assert.deepEqual(
    cycles.map((c) => c.startMs),
    [T0, T0 + 15000, T0 + 30000],
  );
  assert.ok(cycles.every((c) => c.samples.length === (CYCLE_MS.FT8 * RATE) / 1000));
  assert.ok(cycles.every((c) => c.coverage === 1));
});

// The safeguard MAX_FROM_CLOCK_MS: audio far from the clock is dropped, not
// taken as a cycle minutes away. (The cause of decoding stopping after a new
// subscription, 11.11 and 14.11, was the frame numbering: test/audio.test.mjs.)
test("late frames of an earlier audio stream do not stop the decoding", () => {
  const collector = new CycleCollector("FT8", RATE);
  const cycles = [];
  collector.onCycle = (cycle) => cycles.push(cycle.startMs);
  // The old stream had run for ten minutes.
  collector.setClock(parseClock(clockFrame(30000, T0 / 1000 - 600)));
  collector.push(30000, new Float32Array(FRAME));
  // Subscribed anew: its first clock frame, then stale frames of the old one.
  collector.setClock(parseClock(clockFrame(0, T0 / 1000)));
  for (let seq = 30001; seq < 30005; seq++) collector.push(seq, new Float32Array(FRAME));
  for (let seq = 0; seq < 2 * 15 * 50; seq++) pushWithClock(collector, seq, T0 / 1000, new Float32Array(FRAME).fill(1));
  assert.deepEqual(cycles, [T0, T0 + 15000]);
});

// Owner's choice 2026-11-11: depth 3 (about 1.8 s) made every answer a cycle
// late; the cycle right before ours is decoded at depth 2.
import { cycleDepth } from "../../src/remoteg90ctl/server/static/ft8.js";

test("the cycle before our transmission is decoded at depth 2", () => {
  // EVEN is an even FT8 cycle: the next one is odd.
  assert.equal(cycleDepth(3, EVEN, "FT8", 1), 2); // we transmit next
  assert.equal(cycleDepth(3, EVEN, "FT8", 0), 3); // we transmitted in it ourselves
  assert.equal(cycleDepth(3, EVEN, "FT8", null), 3); // not transmitting
  assert.equal(cycleDepth(1, EVEN, "FT8", 1), 1); // never deeper than chosen
  assert.equal(cycleDepth(3, ODD, "FT8", 0), 2);
});

// ---- The waterfall's view for a mode (owner's request 2026-11-10) ----

import { fitRange, viewRange } from "../../src/remoteg90ctl/server/static/ft8.js";

test("the view of a mode starts at the dial and covers the audio band of the signals", () => {
  for (const mode of ["FT8", "FT4"]) {
    const [low, high] = viewRange(mode, 14_074_000);
    assert.equal(low, 14_074_000);
    assert.ok(high - low >= 3000 && high - low <= 3500, `${mode} width ${high - low}`);
  }
});

test("a range is fitted by zoom and pan, within the limits", () => {
  // Span 96 kHz centred on the dial + 1.6 kHz (the radio's centre follows the VFO).
  const span = 96_000;
  const view = fitRange(span, 14_075_600, 14_074_000, 14_077_200, 32, 1);
  assert.ok(Math.abs(view.zoom - span / 3200) < 1e-9); // 30x
  assert.ok(Math.abs(view.pan) < 1e-9); // the range is the middle of the span
  // A range left of the centre pans left; zoom never goes beyond the limits.
  assert.ok(fitRange(span, 14_080_000, 14_074_000, 14_077_200, 32, 1).pan < 0);
  assert.equal(fitRange(span, 14_075_600, 14_074_000, 14_074_100, 32, 1).zoom, 32); // too narrow: max zoom
  assert.equal(fitRange(span, 14_075_600, 13_000_000, 15_000_000, 32, 1.2).zoom, 1.2); // too wide: min zoom
  // Never panned out of the band.
  const edge = fitRange(span, 14_000_000, 14_074_000, 14_077_200, 32, 1);
  assert.ok(Math.abs(edge.pan) <= 0.5 - 0.5 / edge.zoom + 1e-12);
});

import { atDial } from "../../src/remoteg90ctl/server/static/ft8.js";

test("the zoom waits for the radio on the dial, not near it", () => {
  // The waterfall's centre is the VFO plus a small offset of the mode (tens of Hz).
  assert.ok(atDial(14_074_000, 14_074_000));
  assert.ok(atDial(14_073_978, 14_074_000));
  // Still on the old frequency 2 kHz away: the view would end up 2 kHz off.
  assert.ok(!atDial(14_072_000, 14_074_000));
  assert.ok(!atDial(14_076_000, 14_074_000));
});

// ---- The cycle's number (owner's request 2026-11-10) ----

import { cycleNumber } from "../../src/remoteg90ctl/server/static/ft8.js";

test("the cycle number is 1st or 2nd, as in the TX choice, from UTC", () => {
  // FT8: 00 and 30 s of a minute are the 1st cycles, 15 and 45 s the 2nd.
  assert.deepEqual(cycleNumber(T0, "FT8"), { slot: "1st", position: 1, perMinute: 4 });
  assert.equal(cycleNumber(T0 + 15_000, "FT8").slot, "2nd");
  assert.equal(cycleNumber(T0 + 30_000, "FT8").slot, "1st");
  assert.deepEqual(cycleNumber(T0 + 45_000, "FT8"), { slot: "2nd", position: 4, perMinute: 4 });
  // Any time inside a cycle gives that cycle's number.
  assert.equal(cycleNumber(T0 + 16_999, "FT8").slot, "2nd");
  // FT4: eight cycles a minute, alternating.
  assert.deepEqual(cycleNumber(T0 + 7_500, "FT4"), { slot: "2nd", position: 2, perMinute: 8 });
  assert.deepEqual(cycleNumber(T0 + 52_500, "FT4"), { slot: "2nd", position: 8, perMinute: 8 });
  assert.equal(cycleNumber(T0 + 60_000, "FT4").position, 1); // the next minute starts again
});


// Owner's report 2026-11-14: the log lacked the grid of a station that answered
// with a report straight away. The page keeps the grids heard in any message.
import { gridOf } from "../../src/remoteg90ctl/server/static/ft8.js";

test("the sender's grid is read from CQs and from replies", () => {
  assert.deepEqual(gridOf("CQ EA7AAF IM76"), ["EA7AAF", "IM76"]);
  assert.deepEqual(gridOf("CQ DX OK1UOZ JO70"), ["OK1UOZ", "JO70"]);
  assert.deepEqual(gridOf("SP2EMW DO8JB JO32"), ["DO8JB", "JO32"]);
  assert.equal(gridOf("SP2EMW EA7AAF -03"), null); // a report, no grid
  assert.equal(gridOf("SP2EMW EA7AAF RR73"), null); // looks like a grid, is not
  assert.equal(gridOf("SP2EMW EA7AAF 73"), null);
});

import { txLevel, txTone } from "../../src/remoteg90ctl/server/static/ft8.js";

test("the TX tone and level are kept within their limits, also from a file", () => {
  assert.equal(txTone(3000, 1500), 2716);
  assert.equal(txTone("100", 1500), 200);
  assert.equal(txTone("abc", 1500), 1500);
  assert.equal(txTone(undefined, 1234), 1234);
  assert.equal(txLevel(5, -10), 0);
  assert.equal(txLevel(-99, -10), -40);
  assert.equal(txLevel(null, -10), 0); // Number(null) is 0, a valid level
});

test("the server's clock set back: the cycles begin anew at once", () => {
  const collector = new CycleCollector("FT8", RATE);
  const cycles = [];
  collector.onCycle = (cycle) => cycles.push(cycle.startMs);
  const frame = new Float32Array(FRAME).fill(1);
  const half = 2 * 15 * 50;
  for (let seq = 0; seq < half; seq++) pushWithClock(collector, seq, T0 / 1000, frame);
  for (let seq = half; seq < 2 * half; seq++) pushWithClock(collector, seq, T0 / 1000 - 600, frame);
  assert.deepEqual(cycles, [T0, T0 + 15000, T0 + 30000 - 600_000, T0 + 45000 - 600_000]);
  // A correction of a second or two still skips only what was heard already.
  cycles.length = 0;
  for (let seq = 2 * half; seq < 3 * half; seq++) pushWithClock(collector, seq, T0 / 1000 - 602, frame);
  assert.deepEqual(cycles, [T0 + 60_000 - 600_000]);
});

test("noise above what the radio passes does not fold onto the signals", async () => {
  // ft8ts interpolates from 48 kHz without a filter (interface review 2026-12-19, D8).
  const answers = [];
  const before = globalThis.self;
  globalThis.self = { postMessage: (m) => answers.push(m) };
  await import("../../src/remoteg90ctl/server/static/ft8-worker.js");
  const worker = globalThis.self;
  globalThis.self = before;
  let seed = 5;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const gauss = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  for (const [mode, encode, snr, seconds] of [["FT8", encodeFT8, -17, 15], ["FT4", encodeFT4, -11, 7.5]]) {
    const sigma = 0.05;
    const level = Math.sqrt(2 * 10 ** (snr / 10) * ((sigma * sigma) / 24000) * 2500);
    const samples = new Float32Array(seconds * RATE).map(() => sigma * gauss());
    const wanted = ["CQ SP1ABC JO82", "CQ DL1XYZ JO62", "CQ OK1AA JN79"];
    wanted.forEach((msg, i) => upsample(encode(msg, { baseFrequency: 600 + 800 * i })).forEach((v, k) => (samples[k + RATE / 2] += level * v)));
    worker.onmessage({ data: { mode, startMs: T0, samples, sampleRate: RATE, depth: 3 } });
    const answer = answers.pop();
    assert.equal(answer.error, undefined);
    assert.deepEqual(answer.decodes.map((d) => d.msg).sort(), [...wanted].sort(), mode);
  }
});

test("CQ cycles changed while calling: the next CQ goes there, after a cycle of listening", () => {
  for (const mode of ["FT8", "FT4"]) {
    const cycle = CYCLE_MS[mode];
    const seq = new Sequencer("SP1ABC", "JO90", mode);
    seq.callCq(0);
    assert.equal(seq.nextStart(T0 + 500, 1000), T0);
    seq.cqSent(T0);
    assert.equal(seq.nextStart(T0 + cycle - 500, 1000), T0 + 2 * cycle, "unchanged");
    seq.changeCqCycles(1);
    // Not the cycle right after our CQ: the answers to it come there.
    assert.equal(seq.nextStart(T0 + cycle - 500, 1000), T0 + 3 * cycle);
    assert.equal(seq.nextStart(T0 + cycle + 500, 1000), T0 + 3 * cycle);
    assert.equal(seq.nextStart(T0 + 2 * cycle + 500, 1000), T0 + 3 * cycle);
    seq.cqSent(T0 + 3 * cycle);
    assert.equal(seq.nextStart(T0 + 4 * cycle - 500, 1000), T0 + 5 * cycle);
    // Pressing CQ again does not drop the listening; a halt does.
    seq.callCq(0);
    assert.equal(seq.nextStart(T0 + 4 * cycle - 500, 1000), T0 + 6 * cycle);
    seq.stop();
    seq.callCq(0);
    assert.equal(seq.nextStart(T0 + 4 * cycle - 500, 1000), T0 + 4 * cycle);
  }
});

test("an answer to the last CQ in the old cycles; a QSO ignores the CQ cycles", () => {
  const seq = new Sequencer("SP1ABC", "JO90", "FT8");
  seq.callCq(0);
  seq.cqSent(T0);
  seq.changeCqCycles(1);
  seq.heard([{ msg: "SP1ABC DL1XYZ JO62", snr: -5, startMs: T0 + 15000 }]);
  assert.equal(seq.message(), "DL1XYZ SP1ABC -05");
  assert.equal(seq.nextStart(T0 + 29000, 1000), T0 + 30000);
  seq.changeCqCycles(1);
  assert.equal(seq.parity, 0);
});

test("a collector of 2-minute WSPR slots hands a slot over 114 s in, and one retuned to in the gap keeps the next", () => {
  const RATE12 = 12000;
  const collector = () => new CycleCollector("FT8", RATE12, { cycleMs: 120_000, decodeAtMs: 114_000 });
  const frame = new Float32Array(RATE12 / 50).fill(0.1);
  const slots = [];
  let now = 0;
  let current = null;
  const listen = () => {
    current = collector();
    current.onCycle = (cycle) => {
      slots.push([cycle.startMs, now, cycle.coverage]);
      listen(); // the next band
    };
  };
  listen();
  for (let seq = 0; seq < 50 * 360; seq++) {
    now = seq * 20;
    if (seq % 50 === 0) current.setClock({ seq, utcMs: now, synchronized: true });
    current.push(seq, frame);
  }
  assert.deepEqual(slots.map(([start]) => start), [0, 120_000, 240_000]);
  for (const [start, at, coverage] of slots) {
    assert.equal(at - start, 113_980);
    assert.ok(coverage > 0.99);
  }
});

// ---- "max repeats" ----

const CALLING = "DL1XYZ SP1ABC JO82";

// Calls DL1XYZ `times` times, from the cycle after its CQ on; the start of the last one.
function calling(times) {
  const { seq } = qso();
  assert.ok(seq.answer({ msg: "CQ DL1XYZ JO62", snr: -12, startMs: EVEN }));
  for (let i = 0; i < times; i++) seq.transmitted(CALLING, ODD + i * 30000);
  return { seq, last: ODD + (times - 1) * 30000 };
}

test("max repeats: stops only after the last call's answer could have come", () => {
  const before = calling(2);
  assert.equal(before.seq.repeats(3, before.last + 15000, before.last + 29000, 1000), "send");
  const { seq, last } = calling(3);
  assert.equal(seq.repeats(3, last - 15000, last + 13000, 1000), "wait");
  assert.equal(seq.repeats(3, last - 15000, last + 30900, 1000), "wait");
  assert.equal(seq.repeats(3, last + 15000, last + 29000, 1000), "stop"); // decoded: no answer
  assert.equal(seq.repeats(3, last - 15000, last + 31000, 1000), "stop"); // never decoded
  assert.equal(seq.repeats(3, null, last + 31000, 1000), "stop");
  assert.equal(seq.repeats(4, last + 15000, last + 29000, 1000), "send"); // raised meanwhile
});

test("max repeats: an answer, also the same one again, starts the count afresh", () => {
  const { seq, last } = calling(3);
  seq.heard([{ msg: "SP1ABC DL1XYZ -05", snr: -11, startMs: last + 15000 }]);
  assert.equal(seq.repeats(3, last + 15000, last + 29000, 1000), "send");
  const answer = seq.message();
  assert.equal(answer, "DL1XYZ SP1ABC R-12");
  for (let i = 1; i <= 5; i++) {
    seq.transmitted(answer, last + i * 30000);
    seq.heard([{ msg: "SP1ABC DL1XYZ -05", snr: -11, startMs: last + i * 30000 + 15000 }]);
    assert.equal(seq.repeats(1, last + i * 30000 + 15000, last + i * 30000 + 29000, 1000), "send");
  }
  // The partner calling somebody else is no answer to us.
  seq.transmitted(answer, last + 180000);
  seq.heard([{ msg: "F4NPE DL1XYZ -05", snr: -11, startMs: last + 195000 }]);
  assert.equal(seq.repeats(1, last + 195000, last + 209000, 1000), "stop");
});

test("max repeats: an answer read during the last call goes on", () => {
  const { seq, last } = calling(2);
  seq.heard([{ msg: "SP1ABC DL1XYZ -05", snr: -11, startMs: last - 15000 }]);
  seq.transmitted(CALLING, last + 30000);
  assert.equal(seq.repeats(1, last + 45000, last + 59000, 1000), "send"); // R-12 not sent yet
});

test("max repeats: a click or a halt starts the count afresh", () => {
  const { seq, last } = calling(3);
  seq.stop();
  assert.ok(seq.answer({ msg: "CQ DL1XYZ JO62", snr: -12, startMs: last + 15000 }));
  assert.equal(seq.message(), CALLING);
  assert.equal(seq.repeats(3, last + 15000, last + 29000, 1000), "send");
});

test("max repeats does not count a CQ", () => {
  const { seq } = qso();
  seq.callCq(0);
  for (let i = 0; i < 9; i++) seq.transmitted(seq.message(), EVEN + i * 30000);
  assert.equal(seq.repeats(1, EVEN + 300000, EVEN + 300000, 1000), "send");
});

test("max repeats is 1-20 whatever is typed or stored", () => {
  assert.equal(txRepeats("7", 6), 7);
  assert.equal(txRepeats("0", 6), 1);
  assert.equal(txRepeats("99", 6), 20);
  for (const bad of ["", "abc", null, undefined, NaN]) assert.equal(txRepeats(bad, 6), 6);
});
