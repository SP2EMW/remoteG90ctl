// SPDX-License-Identifier: GPL-3.0-or-later
//
// The band's mode on a band change from the page (owner's request 2026-12-05):
// however the radio is tuned there, the band's last voice mode, or the usual
// one (L-D below 10 MHz, U-D above) on a band never used.

import assert from "node:assert/strict";
import { test } from "node:test";

import { bandOf, carrierWhenKeyed, computerAudioMode, inBandOfAnyRegion, modeForRetune, stillUnkept, useRegion, voiceMode } from "../../src/remoteg90ctl/server/static/bandmode.js";

const base = {
  beforeHz: 7_100_000,
  hz: 14_200_000,
  always: false,
  ownMode: false,
  windowOpen: false,
  digital: false,
  intended: "L-D",
  kept: {},
};

test("bands and the usual mode", () => {
  assert.equal(bandOf(3_700_000), "80m");
  assert.equal(bandOf(3_850_000), undefined);
  assert.equal(voiceMode(3_700_000, {}), "L-D");
  assert.equal(voiceMode(14_200_000, {}), "U-D");
  assert.equal(voiceMode(10_120_000, {}), "U-D");
  assert.equal(voiceMode(14_200_000, { "20m": "L-D" }), "L-D");
});

test("a typed frequency on another band brings the band's mode", () => {
  assert.equal(modeForRetune({ ...base, kept: { "20m": "USB" } }), "USB");
  assert.equal(modeForRetune(base), "U-D"); // never used: the usual mode
  assert.equal(modeForRetune({ ...base, intended: "U-D" }), null); // already in it
  assert.equal(modeForRetune({ ...base, beforeHz: null }), "U-D"); // frequency not known yet
});

test("on the same band the mode stays, except from the band list", () => {
  const same = { ...base, beforeHz: 14_100_000, kept: { "20m": "U-D" } };
  assert.equal(modeForRetune(same), null);
  assert.equal(modeForRetune({ ...same, always: true }), "U-D");
});

test("no mode outside the bands", () => {
  assert.equal(modeForRetune({ ...base, hz: 3_850_000 }), null);
  assert.equal(modeForRetune({ ...base, beforeHz: 3_850_000, hz: 3_700_000, intended: "U-D" }), "L-D"); // into a band
});

test("a spot, a decoding window or FT8/FT4 sets its own mode", () => {
  assert.equal(modeForRetune({ ...base, ownMode: true }), null);
  assert.equal(modeForRetune({ ...base, windowOpen: true }), null);
  assert.equal(modeForRetune({ ...base, digital: true }), null);
  assert.equal(modeForRetune({ ...base, always: true, windowOpen: true }), null);
});

test("a digital spot's U-D is not the band's mode while the radio stays in it", () => {
  const unkept = { band: "80m", mode: "U-D" };
  assert.equal(stillUnkept(unkept, 3_592_600, "U-D"), true);
  assert.equal(stillUnkept(unkept, 3_700_000, "U-D"), true); // retuned on the same band
  assert.equal(stillUnkept(unkept, 3_592_600, "L-D"), false); // the operator chose another mode
  assert.equal(stillUnkept(unkept, 7_040_000, "U-D"), false); // another band
  assert.equal(stillUnkept(null, 3_592_600, "U-D"), false);
});

test("the bands are those of the account's ITU region", (t) => {
  t.after(() => useRegion(1));
  const names = () => [1_805_000, 3_850_000, 3_950_000, 7_250_000, 14_200_000].map((hz) => bandOf(hz));
  useRegion(null); // no locator: as Region 1, and no mode set on 7.2-7.3 MHz (rule 18)
  assert.deepEqual(names(), [undefined, undefined, undefined, undefined, "20m"]);
  useRegion(2);
  assert.deepEqual(names(), ["160m", "80m", "80m", "40m", "20m"]);
  assert.equal(modeForRetune({ ...base, beforeHz: 14_200_000, hz: 7_250_000, intended: "U-D" }), "L-D");
  useRegion(3);
  assert.deepEqual(names(), ["160m", "80m", undefined, undefined, "20m"]);
  assert.equal(inBandOfAnyRegion("40m", 7_250_000), true);
  assert.equal(inBandOfAnyRegion("40m", 7_350_000), false);
});

test("the mode for this computer's audio, offered in the modes without it", () => {
  assert.equal(computerAudioMode("USB", 7_100_000), "U-D"); // the same sideband
  assert.equal(computerAudioMode("LSB", 14_200_000), "L-D");
  for (const mode of ["CW", "CW-R", "AM", "FM"]) {
    assert.equal(computerAudioMode(mode, 7_030_000), "L-D");
    assert.equal(computerAudioMode(mode, 10_000_000), "U-D");
    assert.equal(computerAudioMode(mode, 14_030_000), "U-D");
    assert.equal(computerAudioMode(mode, null), "U-D");
    assert.equal(carrierWhenKeyed(mode), true);
  }
  for (const mode of ["U-D", "L-D"]) assert.equal(computerAudioMode(mode, 7_100_000), null);
  for (const mode of ["USB", "LSB", "U-D", "L-D"]) assert.equal(carrierWhenKeyed(mode), false);
});
