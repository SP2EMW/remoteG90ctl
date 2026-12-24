// SPDX-License-Identifier: GPL-3.0-or-later
//
// What the page says about a measurement of the waterfall's scale (D76).

import assert from "node:assert/strict";
import { test } from "node:test";

import { calibrationResult, correctionInUse } from "../../src/remoteg90ctl/server/static/calibration.js";

test("a waterfall that is off is offered a correction, in words the right way round", () => {
  // The centre must go up: signals are drawn too low.
  const low = calibrationResult({ ok: true, correction_hz: 21.5, in_use_hz: null, tone_hz: 1003.2 });
  assert.equal(low.text, "The waterfall shows signals 21.5 Hz too low. Measured on the carrier heard at 1003 Hz.");
  assert.equal(low.correctionHz, 21.5);
  const high = calibrationResult({ ok: true, correction_hz: 5, in_use_hz: 21.5, tone_hz: 1003 });
  assert.match(high.text, /16\.5 Hz too high/);
  assert.equal(high.correctionHz, 5); // the whole one, not the change
});

test("one that fits, or was not measured, is offered none", () => {
  const fits = calibrationResult({ ok: true, correction_hz: 21.0, in_use_hz: 21.5, tone_hz: 1003 });
  assert.match(fits.text, /fits the audio \(0\.5 Hz apart\)/);
  assert.equal(fits.correctionHz, null);
  const failed = calibrationResult({ ok: false, error: "calibration_failed", message: "the radio transmits" });
  assert.deepEqual(failed, { text: "Not measured: the radio transmits.", correctionHz: null });
});

test("the correction in use", () => {
  assert.equal(correctionInUse(21.5), "Correction in use: +21.5 Hz.");
  assert.equal(correctionInUse(-3), "Correction in use: -3.0 Hz.");
  assert.equal(correctionInUse(null), "No correction in use.");
});
