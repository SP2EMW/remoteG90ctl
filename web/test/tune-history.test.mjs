// SPDX-License-Identifier: GPL-3.0-or-later
//
// Ctrl + Z, the previous frequency (owner's request 2027-01-01): what counts as
// a place the radio stood on, and what comes back.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PLACES_KEPT, STAND_MS, TuneHistory } from "../../src/remoteg90ctl/server/static/tune-history.js";

const LONG = STAND_MS + 1000;
const A = 14_074_000;
const B = 14_200_000;
const C = 7_100_000;

// A history with a clock: `go` tunes after a stay, `quick` right after.
function radio(hz = A, mode = "U-D") {
  const history = new TuneHistory();
  const r = {
    t: 0,
    history,
    at: { hz, mode },
    go(to, m = r.at.mode, tuner = null, wait = LONG) {
      r.t += wait;
      r.at = { hz: to, mode: m };
      history.note(to, m, r.t, tuner);
    },
    quick: (to, m, tuner) => r.go(to, m, tuner, 100),
    // As the page: the radio is tuned there, then the mode follows.
    back(wait = LONG) {
      r.t += wait;
      const place = history.back(r.t);
      if (place !== null) {
        history.note(place.hz, r.at.mode, r.t);
        r.quick(place.hz, place.mode);
      }
      return place;
    },
  };
  history.note(hz, null, 0); // the first reading
  history.note(hz, mode, 10);
  return r;
}

test("each press goes one further back, with the mode used there", () => {
  const r = radio(A, "U-D");
  r.go(B, "U-D");
  r.quick(B, "CW"); // a spot: the frequency, then its mode
  r.go(C, "L-D");
  assert.deepEqual(r.back(), { hz: B, mode: "CW" });
  assert.deepEqual(r.back(0), { hz: A, mode: "U-D" });
  assert.equal(r.back(), null);
});

test("turning the knob is one change: back to where the radio stood", () => {
  const r = radio();
  r.go(A + 100);
  for (let i = 2; i < 60; i++) r.quick(A + i * 100);
  assert.equal(r.back().hz, A);
  assert.equal(r.back(), null);
});

test("a place tuned after going back is remembered from there", () => {
  const r = radio();
  r.go(B);
  r.back();
  r.go(C);
  assert.equal(r.back().hz, A);
});

test("a late reading of the old frequency adds nothing", () => {
  const r = radio();
  r.go(B);
  r.quick(A);
  r.quick(B);
  assert.equal(r.back(100).hz, A);
  r.quick(B);
  r.quick(A);
  assert.equal(r.back(), null);
});

test("a change of the mode alone is no other frequency", () => {
  const r = radio(A, "U-D");
  r.go(A, "CW");
  assert.equal(r.back(), null);
  r.go(B, "CW");
  assert.deepEqual(r.back(), { hz: A, mode: "CW" });
});

test("the frequencies of FT8 and of the scans do not count, the one before does", () => {
  const r = radio(A, "L-D");
  r.go(B, "L-D");
  r.quick(B, "U-D", "digital"); // right after tuning; the mode comes first
  for (const hz of [7_074_000, 10_136_000, 14_074_500]) r.go(hz, "U-D", "digital");
  r.go(C, "U-D"); // after its end, elsewhere
  assert.deepEqual(r.back(), { hz: B, mode: "L-D" });
  assert.equal(r.back().hz, A);
});

test("a scan that put the radio back leaves the history as it was", () => {
  for (const tuner of ["digital", null]) {
    const r = radio(A, "L-D");
    r.go(B, "L-D");
    for (const hz of [7_074_000, 10_136_000]) r.go(hz, "U-D", "digital");
    r.go(B, "U-D", tuner);
    r.quick(B, "L-D", tuner);
    r.go(C, "L-D", "digital"); // another scan, at once
    r.go(B, "L-D", tuner);
    r.go(B, "U-D", "digital"); // and FT8, its mode first
    r.quick(C, "U-D", "digital");
    r.go(A + 500, "U-D");
    assert.deepEqual(r.back(), { hz: B, mode: "L-D" });
    assert.equal(r.back().hz, A);
  }
});

test("Seek: its stops on the way do not count, the station found does", () => {
  const r = radio();
  const one = {};
  r.go(A + 40_000, "U-D", one);
  r.go(A + 80_000, "U-D", one);
  r.go(A + 83_000, "U-D", one);
  r.go(A + 90_000, "U-D", {}); // the next run
  assert.equal(r.back().hz, A + 83_000);
  assert.equal(r.back().hz, A);
});

test("each VFO has its own places, whichever of its readings comes first", () => {
  for (const letterFirst of [false, true]) {
    const r = radio();
    r.history.select("A", r.t);
    r.go(B);
    const change = (vfo, hz) => {
      r.t += LONG;
      if (letterFirst) r.history.select(vfo, r.t);
      r.quick(hz);
      if (!letterFirst) r.history.select(vfo, r.t);
    };
    change("B", C);
    assert.equal(r.back(), null);
    r.go(C + 5000);
    change("A", B);
    assert.equal(r.back().hz, A);
    assert.equal(r.back(), null);
    change("B", C + 5000);
    assert.equal(r.back().hz, C);
  }
});

test(`the last ${PLACES_KEPT} are kept`, () => {
  const r = radio();
  for (let i = 1; i <= PLACES_KEPT + 5; i++) r.go(A + i * 1000);
  let count = 0;
  while (r.back() !== null) count++;
  assert.equal(count, PLACES_KEPT);
});
