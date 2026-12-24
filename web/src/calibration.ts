// SPDX-License-Identifier: GPL-3.0-or-later
//
// What the page says about a measurement of the waterfall's frequency scale
// (decisions.md D76); the server measures (server/calibration.py).

export interface CalibrationResult {
  text: string;
  correctionHz: number | null; // to offer; null: nothing to apply
}

// Closer than this it fits: within the measurement's own error.
const FITS_HZ = 1.5;

export function calibrationResult(answer: Record<string, unknown>): CalibrationResult {
  const correction = answer.correction_hz;
  if (answer.ok !== true || typeof correction !== "number") {
    return { text: `Not measured: ${String(answer.message ?? answer.error)}.`, correctionHz: null };
  }
  const inUse = typeof answer.in_use_hz === "number" ? answer.in_use_hz : 0;
  const change = correction - inUse;
  const tone = typeof answer.tone_hz === "number" ? ` Measured on the carrier heard at ${Math.round(answer.tone_hz)} Hz.` : "";
  if (Math.abs(change) < FITS_HZ) {
    return { text: `The waterfall fits the audio (${Math.abs(change).toFixed(1)} Hz apart).${tone}`, correctionHz: null };
  }
  return {
    text: `The waterfall shows signals ${Math.abs(change).toFixed(1)} Hz too ${change > 0 ? "low" : "high"}.${tone}`,
    correctionHz: correction,
  };
}

export function correctionInUse(hz: unknown): string {
  return typeof hz === "number" ? `Correction in use: ${hz > 0 ? "+" : ""}${hz.toFixed(1)} Hz.` : "No correction in use.";
}
