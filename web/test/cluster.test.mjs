// SPDX-License-Identifier: GPL-3.0-or-later
//
// DX cluster spots on the page (web/src/cluster.ts, decisions.md D63): the
// band and mode of a spot, and where the radio goes when it is clicked.

import assert from "node:assert/strict";
import { test } from "node:test";

import { atMostEvery, filterModes, modeHints, recentSpots, spotBand, spotMode, spotPskSpeed, tuneFor, windowModeFor } from "../../src/remoteg90ctl/server/static/cluster.js";

const DIALS = { FT8: [7_074_000, 14_074_000], FT4: [7_047_500, 14_080_000] };
// A piece of the IARU Region 1 plan (as the server sends it).
const PLAN = [
  { low: 14_000_000, high: 14_070_000, kind: "cw" },
  { low: 14_070_000, high: 14_099_000, kind: "narrow" },
  { low: 14_099_000, high: 14_101_000, kind: "beacon" },
  { low: 14_101_000, high: 14_350_000, kind: "all" },
];
const spot = (freq_khz, comment = "", extra = {}) => ({
  spotter: "SP7ABC",
  dx: "DL1XYZ",
  freq_khz,
  comment,
  utc: "1234",
  locator: null,
  received_ms: 0,
  ...extra,
});

test("the band of a spot", () => {
  assert.equal(spotBand(14074), "20m");
  assert.equal(spotBand(1836), "160m");
  assert.equal(spotBand(7250), "40m"); // Region 2's 40 m
  assert.equal(spotBand(50313), null); // not a G90 band
});

test("the mode from a word in the comment first", () => {
  assert.equal(spotMode(spot(14025, "CW 12 dB 25 WPM CQ"), PLAN, DIALS), "CW");
  assert.equal(spotMode(spot(14080.5, "rtty cq contest"), PLAN, DIALS), "RTTY");
  assert.equal(spotMode(spot(14200, "FT8 -12 dB"), PLAN, DIALS), "FT8"); // the word wins over the segment
  assert.equal(spotMode(spot(14230, "CQ SSTV NA"), PLAN, DIALS), "SSTV"); // its own filter (owner's request 2026-11-26)
  assert.equal(spotMode(spot(14070.15, "PSK31"), PLAN, DIALS), "PSK");
  assert.equal(spotMode(spot(14070.15, "OLIVIA 8/250"), PLAN, DIALS), "DIGI");
  assert.equal(spotMode(spot(14025, "usb"), PLAN, DIALS), "SSB");
  assert.equal(spotMode(spot(14200, "CWOPS member"), PLAN, DIALS), "?"); // a word, not a part of one
});

test("WSPR is a mode of its own, tuned as the other digital modes", () => {
  const named = spot(14097.1, "WSPR -21 dB");
  assert.equal(spotMode(named, PLAN, DIALS), "WSPR");
  assert.equal(spotMode(spot(14097.1, "wsprnet"), PLAN, DIALS), "CW"); // a word, not a part of one
  assert.equal(spotMode(spot(14097.5), PLAN, DIALS, modeHints([named])), "WSPR"); // the same station close by
  assert.deepEqual(tuneFor(named, "WSPR", DIALS, 458), { hz: 14_095_600, mode: "U-D" });
});

test("FT2 is a mode of its own, tuned as the other digital modes", () => {
  const named = spot(14084.5, "ft2 -10 dB");
  assert.equal(spotMode(named, PLAN, DIALS), "FT2");
  assert.equal(spotMode(spot(14074.5, "FT2"), PLAN, DIALS), "FT2"); // the word wins over FT8's frequency
  assert.equal(spotMode(spot(14200, "FT2000 rig"), PLAN, DIALS), "?"); // a word, not a part of one
  assert.equal(spotMode(spot(14084.9), PLAN, DIALS, modeHints([named])), "FT2"); // the same station close by
  assert.deepEqual(tuneFor(named, "FT2", DIALS, 458), { hz: 14_083_000, mode: "U-D" });
});

test("PSK is a mode of its own: what the PSK window reads", () => {
  for (const comment of ["PSK", "psk31 cq", "PSK63", "BPSK31", "BPSK63", "PSK-31", "PSK 63", "PSK 599"]) {
    assert.equal(spotMode(spot(14070.15, comment), PLAN, DIALS), "PSK", comment);
  }
  for (const comment of ["PSK125", "PSK 125", "BPSK-250", "QPSK31"]) {
    assert.equal(spotMode(spot(14070.15, comment), PLAN, DIALS), "DIGI", comment);
  }
  assert.equal(spotMode(spot(14070.15, "PSKREPORTER"), PLAN, DIALS), "CW"); // a word, not a part of one
  assert.equal(spotPskSpeed("cq bpsk63"), 63);
  assert.equal(spotPskSpeed("PSK-31 599"), 31);
  for (const comment of ["PSK", "PSK125", "QPSK31", "63 dB", ""]) assert.equal(spotPskSpeed(comment), null, comment);
  // The tone set in the PSK window lands on the spot, in U-D on every band.
  assert.deepEqual(tuneFor(spot(14070.9), "PSK", DIALS, 458, 1000), { hz: 14_069_900, mode: "U-D" });
  assert.deepEqual(tuneFor(spot(3581.2), "PSK", DIALS, 458, 1200), { hz: 3_580_000, mode: "U-D" });
});

test("the stored filter: a mode new to it is shown, WSPR, PSK and FT2 only where DIGI was", () => {
  const before = ["CW", "SSB", "FT8", "FT4", "RTTY", "SSTV", "DIGI"]; // known before WSPR
  assert.deepEqual(filterModes(["CW", "DIGI"], before), ["CW", "DIGI", "FT2", "PSK", "WSPR"]);
  assert.deepEqual(filterModes(["CW", "SSB"], before), ["CW", "SSB"]);
  // Once known, the operator's own choice stays.
  assert.deepEqual(filterModes(["CW", "DIGI"], [...before, "WSPR"]), ["CW", "DIGI", "FT2", "PSK"]);
  assert.deepEqual(filterModes(["WSPR"], [...before, "WSPR"]), ["WSPR"]);
  assert.deepEqual(filterModes(["CW", "DIGI"], [...before, "WSPR", "PSK"]), ["CW", "DIGI", "FT2"]);
  assert.deepEqual(filterModes(["CW", "DIGI"], [...before, "WSPR", "PSK", "FT2"]), ["CW", "DIGI"]);
  // Stored before SSTV had its filter; a value that is no text is dropped.
  assert.deepEqual(filterModes(["CW", 5], ["CW", "SSB", "FT8", "FT4", "RTTY", "DIGI"]), ["CW", "SSTV"]);
});

test("then the FT8/FT4 calling frequencies, then the band plan", () => {
  assert.equal(spotMode(spot(14075.6), PLAN, DIALS), "FT8");
  assert.equal(spotMode(spot(14081.2), PLAN, DIALS), "FT4");
  assert.equal(spotMode(spot(14023), PLAN, DIALS), "CW");
  assert.equal(spotMode(spot(14100), PLAN, DIALS), "CW"); // beacons
  assert.equal(spotMode(spot(14090), PLAN, DIALS), "CW"); // narrow, no word: CW (owner, 2026-11-29)
  // An all-mode segment tells CW from SSB no more (owner's decision 2026-11-28).
  assert.equal(spotMode(spot(14205), PLAN, DIALS), "?");
  assert.equal(spotMode(spot(14023), null, DIALS), "?"); // no plan (no region)
});

test("a mode word in another spot of the same station close by counts", () => {
  const spots = [
    spot(14205.3, "CW 22 dB 28 WPM", { dx: "YU1Q" }),
    spot(14150, "SSB", { dx: "YU1Q" }),
    spot(14210, "RTTY", { dx: "EF6T" }),
  ];
  const hints = modeHints(spots);
  assert.equal(spotMode(spot(14205.8, "", { dx: "YU1Q" }), PLAN, DIALS, hints), "CW");
  assert.equal(spotMode(spot(14150.5, "", { dx: "YU1Q" }), PLAN, DIALS, hints), "SSB");
  assert.equal(spotMode(spot(14207, "", { dx: "YU1Q" }), PLAN, DIALS, hints), "?"); // too far
  assert.equal(spotMode(spot(14205.5, "", { dx: "EF6T" }), PLAN, DIALS, hints), "?"); // another station
  assert.equal(spotMode(spot(14205.5, "usb", { dx: "YU1Q" }), PLAN, DIALS, hints), "SSB"); // its own word first
  // The newest word wins.
  const later = modeHints([...spots, spot(14205.4, "SSB", { dx: "YU1Q" })]);
  assert.equal(spotMode(spot(14205.8, "", { dx: "YU1Q" }), PLAN, DIALS, later), "SSB");
});

test("where the radio goes for each mode", () => {
  // Only U-D and L-D: the DE-19 carries audio in them alone (owner, 2026-11-26).
  // CW with its tone at 700 Hz.
  assert.deepEqual(tuneFor(spot(14023.5), "CW", DIALS, 458), { hz: 14_022_800, mode: "U-D" });
  assert.deepEqual(tuneFor(spot(7023.5), "CW", DIALS, 458), { hz: 7_024_200, mode: "L-D" });
  assert.deepEqual(tuneFor(spot(7150), "SSB", DIALS, 458), { hz: 7_150_000, mode: "L-D" });
  assert.deepEqual(tuneFor(spot(14205), "SSB", DIALS, 458), { hz: 14_205_000, mode: "U-D" });
  assert.deepEqual(tuneFor(spot(7055), "?", DIALS, 458), { hz: 7_055_000, mode: "L-D" }); // as SSB
  assert.deepEqual(tuneFor(spot(14075.6), "FT8", DIALS, 458), { hz: 14_074_000, mode: "U-D" });
  assert.deepEqual(tuneFor(spot(7049.1), "FT4", DIALS, 458), { hz: 7_047_500, mode: "U-D" });
  // An FT8 spot elsewhere in the band: still the band's calling frequency.
  assert.deepEqual(tuneFor(spot(14090, "FT8"), "FT8", DIALS, 458), { hz: 14_074_000, mode: "U-D" });
  // RTTY in L-D: the mark tone of the RTTY window lands on the spot.
  assert.deepEqual(tuneFor(spot(14085), "RTTY", DIALS, 458), { hz: 14_085_458, mode: "L-D" });
  assert.deepEqual(tuneFor(spot(14070.15), "DIGI", DIALS, 458), { hz: 14_068_650, mode: "U-D" });
  // SSTV is spotted on its dial frequency, in the band's usual sideband.
  assert.deepEqual(tuneFor(spot(14230, "CQ SSTV"), "SSTV", DIALS, 458), { hz: 14_230_000, mode: "U-D" });
  assert.deepEqual(tuneFor(spot(7165, "CQ SSTV"), "SSTV", DIALS, 458), { hz: 7_165_000, mode: "L-D" });
});

test("a decoding window sets the band's usual mode", () => {
  assert.equal(windowModeFor("RTTY", 3_580_000), "L-D");
  assert.equal(windowModeFor("RTTY", 14_085_000), "L-D"); // RTTY: L-D on every band
  assert.equal(windowModeFor("CW", 7_025_000), "L-D");
  assert.equal(windowModeFor("CW", 14_025_000), "U-D");
  assert.equal(windowModeFor("SSTV", 3_735_000), "L-D");
  assert.equal(windowModeFor("SSTV", 28_680_000), "U-D");
  assert.equal(windowModeFor("OLIVIA", 3_583_000), "U-D"); // as PSK: U-D on every band
  assert.equal(windowModeFor("OLIVIA", 14_072_000), "U-D");
});

test("the waterfall gets the newest spot of each station and band, of the last minutes", () => {
  const spots = [
    spot(14074, "", { dx: "A1A", received_ms: 1_000 }),
    spot(14075, "", { dx: "A1A", received_ms: 500_000 }),
    spot(7074, "", { dx: "A1A", received_ms: 600_000 }),
    spot(14200, "", { dx: "B2B", received_ms: 700_000 }),
  ];
  const now = 1_000_000;
  const recent = recentSpots(spots, now, 15 * 60 * 1000);
  assert.deepEqual(
    recent.map((s) => [s.dx, s.freq_khz]),
    [
      ["B2B", 14200],
      ["A1A", 7074],
      ["A1A", 14075],
    ],
  );
  assert.equal(recentSpots(spots, now, 450_000).length, 2); // the 20 m A1A spot at 500 s is too old
});

test("a burst of spots is drawn once, and the last one is never lost", () => {
  let time = 0;
  let drawn = 0;
  const timers = [];
  const draw = atMostEvery(1000, () => drawn++, () => time, (run, ms) => timers.push({ run, at: time + ms }));
  for (let i = 0; i < 50; i++) draw();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].at, 0); // the first at once
  timers.shift().run();
  assert.equal(drawn, 1);
  time = 300;
  draw();
  draw();
  assert.deepEqual(timers.map((t) => t.at), [1000]);
  time = 1000;
  timers.shift().run();
  assert.equal(drawn, 2);
  time = 5000;
  draw();
  assert.deepEqual(timers.map((t) => t.at), [5000]);
});
