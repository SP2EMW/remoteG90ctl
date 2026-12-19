// SPDX-License-Identifier: GPL-3.0-or-later
//
// The NCDXF beacon scan (decisions.md D64 point 10): the schedule, the audio
// of a slot, the dashes found in it, and the callsign read by the CW skimmer.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bandSummary,
  BEACON_BANDS,
  beaconGrade,
  BEACONS,
  BEACONS_KEPT_MS,
  beaconAt,
  callHeard,
  dashLevels,
  keptBeacons,
  measureSlot,
  SlotCollector,
  weakestWatts,
} from "../../src/remoteg90ctl/server/static/beacons.js";
import { locatorCentre } from "../../src/remoteg90ctl/server/static/propagation.js";

const RATE = 48000;
// prettier-ignore
const CODES = {
  A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---",
  K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-",
  U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..", 0: "-----", 1: ".----", 2: "..---",
  3: "...--", 4: "....-", 5: ".....", 6: "-....", 7: "--...", 8: "---..", 9: "----.",
};

let seed = 1;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1;

// One 10-second slot as a beacon sends it: the callsign at 22 WPM, then four
// dashes of one second, each 10 dB weaker; `level` is the first dash's
// amplitude, `noise` the amplitude of white noise.
function slot(call, { level = 0.3, noise = 0, hz = 1000, dashes = 4 } = {}) {
  const out = new Float32Array(RATE * 10);
  const dot = 1200 / 22;
  let t = 0.4 * RATE;
  const key = (ms, amplitude) => {
    const end = t + Math.round((ms * RATE) / 1000);
    for (let i = Math.round(t); i < end; i++) {
      const edge = Math.min(1, (i - t) / (0.004 * RATE), (end - i) / (0.004 * RATE));
      out[i] += amplitude * edge * Math.sin((2 * Math.PI * hz * i) / RATE);
    }
    t = end;
  };
  const pause = (ms) => (t += (ms * RATE) / 1000);
  for (const c of call) {
    for (const e of CODES[c]) {
      key(e === "." ? dot : 3 * dot, level);
      pause(dot);
    }
    pause(2 * dot);
  }
  pause(400);
  for (let d = 0; d < dashes; d++) {
    key(1000, level * 10 ** (-d / 2));
    pause(250);
  }
  if (noise > 0) for (let i = 0; i < out.length; i++) out[i] += noise * random();
  return out;
}

test("the schedule: 4U1UN on 20 m at the full 3 minutes, one band higher 10 s later", () => {
  const t0 = Date.UTC(2026, 11, 7, 12, 0, 0);
  assert.equal(BEACONS.length, 18);
  assert.equal(BEACONS[beaconAt("20m", t0)].call, "4U1UN");
  assert.equal(BEACONS[beaconAt("17m", t0)].call, "YV5B");
  assert.equal(BEACONS[beaconAt("15m", t0)].call, "OA4B");
  assert.equal(BEACONS[beaconAt("12m", t0)].call, "LU4AA");
  assert.equal(BEACONS[beaconAt("10m", t0)].call, "CS3B");
  assert.equal(BEACONS[beaconAt("17m", t0 + 10_000)].call, "4U1UN");
  assert.equal(BEACONS[beaconAt("20m", t0 + 19_999)].call, "VE8AT");
  assert.equal(BEACONS[beaconAt("10m", t0 + 40_000)].call, "4U1UN");
  assert.equal(BEACONS[beaconAt("20m", t0 + 180_000)].call, "4U1UN");
  // Every beacon once on a band in 3 minutes.
  for (const { band } of BEACON_BANDS) {
    const seen = new Set(Array.from({ length: 18 }, (_, s) => beaconAt(band, t0 + s * 10_000)));
    assert.equal(seen.size, 18, band);
  }
  for (const beacon of BEACONS) assert.ok(locatorCentre(beacon.grid) !== null, beacon.call);
});

test("the dashes found say how little power still gets through", () => {
  // Noise 0.05 over 24 kHz: about -27 dB of it in the tone's 47 Hz.
  // The first dash 41, 31, 21 and 11 dB above the noise there; 6 dB is the limit.
  for (const [level, expected] of [
    [0.2, 4],
    [0.064, 3],
    [0.02, 2],
    [0.0064, 1],
  ]) {
    const result = measureSlot(slot("OH2B", { level, noise: 0.05 }), RATE);
    assert.equal(result.dashes, expected, `level ${level}`);
    assert.ok(result.snrDb !== null && result.snrDb > 5, `snr ${result.snrDb}`);
    assert.ok(Math.abs(result.toneHz - 1000) < 20, `tone ${result.toneHz}`);
  }
  // Each dash's own level, 10 dB apart.
  const all = measureSlot(slot("OH2B", { level: 0.2, noise: 0.05 }), RATE);
  assert.equal(all.dashDb.length, 4);
  assert.equal(all.dashDb[0], all.snrDb);
  for (let i = 1; i < 4; i++) {
    const step = all.dashDb[i - 1] - all.dashDb[i];
    assert.ok(step >= 8 && step <= 12, `step ${i}: ${all.dashDb}`);
  }
  assert.equal(dashLevels([21, 11, 2]), "100 W +21 dB, 10 W +11 dB, 1 W +2 dB");
  assert.equal(dashLevels([7, -1]), "100 W +7 dB, 10 W -1 dB");
  assert.equal(dashLevels(undefined), "");
  assert.equal(measureSlot(new Float32Array(RATE * 10), RATE).dashDb.length, 0);
  assert.equal(weakestWatts(4), "0.1 W");
  assert.equal(weakestWatts(1), "100 W");
  assert.equal(weakestWatts(0), "");
});

test("a stronger beacon reads a higher SNR; the radio 80 Hz off still finds the tone", () => {
  const weak = measureSlot(slot("CS3B", { level: 0.02, noise: 0.05 }), RATE);
  const strong = measureSlot(slot("CS3B", { level: 0.2, noise: 0.05 }), RATE);
  assert.ok(strong.snrDb - weak.snrDb >= 17 && strong.snrDb - weak.snrDb <= 23, `${weak.snrDb} ${strong.snrDb}`);
  const off = measureSlot(slot("CS3B", { level: 0.064, noise: 0.05, hz: 1080 }), RATE);
  assert.equal(off.dashes, 3);
  assert.ok(Math.abs(off.toneHz - 1080) < 20, `tone ${off.toneHz}`);
});

test("noise, a carrier or CW without dashes is no beacon", () => {
  for (let i = 0; i < 20; i++) {
    const noise = new Float32Array(RATE * 10).map(() => 0.05 * random());
    assert.equal(measureSlot(noise, RATE).dashes, 0, `noise ${i}`);
  }
  const carrier = new Float32Array(RATE * 10).map((_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / RATE) + 0.05 * random());
  assert.deepEqual(measureSlot(carrier, RATE).dashes, 0);
  assert.equal(measureSlot(slot("CQ TEST DE SP2EMW".replace(/ /g, ""), { level: 0.1, noise: 0.05, dashes: 0 }), RATE).dashes, 0);
  assert.equal(measureSlot(new Float32Array(RATE * 10), RATE).dashes, 0);
});

test("the callsign before the dashes is read, and only the beacon's own counts", () => {
  for (const { call } of BEACONS) {
    for (const level of [0.2, 0.064, 0.02]) {
      const audio = slot(call, { level, noise: 0.05 });
      const result = measureSlot(audio, RATE);
      assert.ok(callHeard(audio, RATE, result, call), `${call} at ${level}`);
      assert.ok(!callHeard(audio, RATE, result, call === "OH2B" ? "CS3B" : "OH2B"), `another call for ${call}`);
    }
  }
  // Dashes with no callsign before them, or noise: not confirmed.
  const bare = slot("", { level: 0.2, noise: 0.05 });
  assert.ok(!callHeard(bare, RATE, measureSlot(bare, RATE), "OH2B"));
  const noise = new Float32Array(RATE * 10).map(() => 0.05 * random());
  assert.ok(!callHeard(noise, RATE, measureSlot(noise, RATE), "OH2B"));
});

test("the audio is cut into the 10-second slots by the clock", () => {
  const collector = new SlotCollector(RATE);
  const slots = [];
  collector.onSlot = (s) => slots.push(s);
  const t0 = Date.UTC(2026, 11, 7, 12, 0, 3); // 3 s into a slot
  const frame = new Float32Array(960).fill(0.5);
  for (let seq = 100; seq < 100 + 50 * 30; seq++) {
    // A clock frame every second, as the server sends them.
    if (seq % 50 === 0) collector.setClock({ seq, utcMs: t0 + (seq - 100) * 20, synchronized: true });
    collector.push(seq, frame); // 30 s in all
  }
  assert.equal(slots.length, 3); // the fourth is still being filled
  assert.equal(slots[0].startMs, t0 - 3000);
  assert.ok(Math.abs(slots[0].coverage - 0.7) < 0.01, `${slots[0].coverage}`);
  assert.equal(slots[1].startMs, t0 + 7000);
  assert.equal(slots[1].coverage, 1);
  assert.equal(slots[1].samples.length, RATE * 10);
  assert.equal(slots[1].samples[RATE * 10 - 1], 0.5);
});

test("after a retuning the slot being filled starts again silent", () => {
  // Code review 2026-12-11, E1: no audio from before the retuning.
  const collector = new SlotCollector(RATE);
  const slots = [];
  collector.onSlot = (s) => slots.push(s);
  const t0 = Date.UTC(2026, 11, 7, 12, 0, 0); // a slot's start
  const clock = (seq) => {
    if (seq % 50 === 0) collector.setClock({ seq, utcMs: t0 + seq * 20, synchronized: true });
  };
  const loud = new Float32Array(960).fill(0.5);
  const quiet = new Float32Array(960).fill(0.1);
  for (let seq = 0; seq < 100; seq++) {
    clock(seq);
    collector.push(seq, loud);
  } // 2 s before the retuning
  collector.reset();
  for (let seq = 100; seq < 550; seq++) {
    clock(seq);
    collector.push(seq, quiet);
  } // the rest of the slot and into the next
  assert.equal(slots.length, 1);
  assert.equal(slots[0].startMs, t0);
  assert.equal(slots[0].samples[0], 0); // not 0.5
  assert.equal(slots[0].samples[RATE * 2 + 10], Math.fround(0.1));
  assert.ok(Math.abs(slots[0].coverage - 0.8) < 0.01, `${slots[0].coverage}`);
});

test("results are kept for three hours", () => {
  const now = Date.UTC(2026, 11, 7, 12, 0, 0);
  const heard = [
    { band: "20m", beacon: 13, dashes: 3, snrDb: 24, dashDb: [24, 14, 5], confirmed: true, at: now - 1000 },
    { band: "20m", beacon: 2, dashes: 1, snrDb: 9, confirmed: false, at: now - 2000 }, // saved before the levels were
  ];
  const text = JSON.stringify({ at: now, bands: ["20m"], heard });
  assert.deepEqual(keptBeacons(text, now + 1000), { at: now, bands: ["20m"], heard });
  assert.equal(keptBeacons(text, now + BEACONS_KEPT_MS + 1), null);
  assert.equal(keptBeacons(null, now), null);
  assert.equal(keptBeacons("{", now), null);
  const bad = JSON.stringify({ at: now, bands: ["20m", "80m"], heard: [...heard, { band: "80m", beacon: 1 }, { band: "20m", beacon: 99, dashes: 1, snrDb: 1, confirmed: false, at: 1 }, { band: "20m", beacon: 3, dashes: 1, snrDb: 1, dashDb: "x", confirmed: false, at: 1 }] });
  assert.deepEqual(keptBeacons(bad, now), { at: now, bands: ["20m"], heard });
});

test("a band in short: beacons heard, the weakest power, the strongest beacon", () => {
  const heard = [
    { band: "20m", beacon: 13, dashes: 3, snrDb: 24, confirmed: true, at: 1 },
    { band: "20m", beacon: 14, dashes: 1, snrDb: 9, confirmed: false, at: 2 },
    { band: "20m", beacon: 0, dashes: 0, snrDb: null, confirmed: false, at: 3 },
    { band: "15m", beacon: 13, dashes: 4, snrDb: 40, confirmed: true, at: 4 },
  ];
  const sum = bandSummary(heard, "20m");
  assert.deepEqual({ ...sum, best: sum.best.beacon }, { measured: 3, heard: 2, confirmed: 1, dashes: 3, best: 13 });
  assert.deepEqual(bandSummary(heard, "10m"), { measured: 0, heard: 0, confirmed: 0, dashes: 0, best: null });
  assert.deepEqual([0, 1, 2, 4, 5, 18].map(beaconGrade), ["poor", "poor", "fair", "fair", "good", "good"]);
});

test("the server's clock set back: the slots begin anew, without the old audio", () => {
  const collector = new SlotCollector(RATE);
  const slots = [];
  collector.onSlot = (s) => slots.push(s);
  const t0 = Date.UTC(2026, 11, 7, 12, 0, 0);
  for (let seq = 0; seq < 1600; seq++) {
    const back = seq < 750 ? 0 : 600_000; // in the middle of a slot
    if (seq % 50 === 0) collector.setClock({ seq, utcMs: t0 + seq * 20 - back, synchronized: true });
    collector.push(seq, new Float32Array(960).fill(back === 0 ? 0.5 : 0.1));
  }
  assert.deepEqual(slots.map((s) => s.startMs), [t0, t0 + 10_000 - 600_000, t0 + 20_000 - 600_000]);
  assert.equal(slots[1].samples[0], 0);
  assert.ok(Math.abs(slots[1].coverage - 0.5) < 0.01);
});
