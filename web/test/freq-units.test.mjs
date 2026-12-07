// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FREQ_UNITS,
  formatFrequency,
  frequencyExample,
  freqUnit,
  parseFrequency,
} from "../../src/remoteg90ctl/server/static/freq-units.js";

test("the frequency is shown in MHz, kHz or Hz, down to 1 Hz", () => {
  assert.deepEqual([...FREQ_UNITS], ["MHz", "kHz", "Hz"]);
  assert.equal(formatFrequency(14_074_000, "MHz"), "14.074000");
  assert.equal(formatFrequency(14_074_000, "kHz"), "14074.000");
  assert.equal(formatFrequency(14_074_000, "Hz"), "14074000");
  assert.equal(formatFrequency(3_573_123, "MHz"), "3.573123");
  assert.equal(formatFrequency(3_573_123, "kHz"), "3573.123");
});

test("the frequency typed in the unit comes out in Hz", () => {
  assert.equal(parseFrequency("14.074", "MHz"), 14_074_000);
  assert.equal(parseFrequency(" 14,074 ", "MHz"), 14_074_000);
  assert.equal(parseFrequency("14074", "kHz"), 14_074_000);
  assert.equal(parseFrequency("14074.5", "kHz"), 14_074_500);
  assert.equal(parseFrequency("14074000", "Hz"), 14_074_000);
  assert.equal(parseFrequency("7.1", "MHz"), 7_100_000); // no rounding error
  for (const unit of FREQ_UNITS) {
    // What is shown reads back as the same frequency.
    for (const hz of [1_810_000, 3_573_123, 28_074_990]) assert.equal(parseFrequency(formatFrequency(hz, unit), unit), hz);
    for (const bad of ["", "abc", "-7", "0", "1e3", "7.1.2", "14 074"]) assert.equal(parseFrequency(bad, unit), null, `${bad} ${unit}`);
  }
});

test("a saved unit, or MHz; an example for each", () => {
  assert.equal(freqUnit("kHz"), "kHz");
  assert.equal(freqUnit("Hz"), "Hz");
  assert.equal(freqUnit(null), "MHz");
  assert.equal(freqUnit("GHz"), "MHz");
  assert.equal(frequencyExample("MHz"), "21.074");
  assert.equal(frequencyExample("kHz"), "21074");
  assert.equal(frequencyExample("Hz"), "21074000");
});
