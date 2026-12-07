// SPDX-License-Identifier: GPL-3.0-or-later
//
// The frequency field's unit (owner's request 2026-12-07): the frequency is
// typed and shown in MHz, kHz or Hz, as chosen in the list beside the field.
// Pure functions; the Radio class in app.ts wires them.

export const FREQ_UNITS = ["MHz", "kHz", "Hz"] as const;
export type FreqUnit = (typeof FREQ_UNITS)[number];

const HZ_PER: Record<FreqUnit, number> = { MHz: 1e6, kHz: 1e3, Hz: 1 };
const DECIMALS: Record<FreqUnit, number> = { MHz: 6, kHz: 3, Hz: 0 };

// A saved unit, or MHz.
export function freqUnit(value: string | null): FreqUnit {
  return FREQ_UNITS.find((unit) => unit === value) ?? "MHz";
}

// The frequency as the field shows it: down to 1 Hz in every unit.
export function formatFrequency(hz: number, unit: FreqUnit): string {
  return (hz / HZ_PER[unit]).toFixed(DECIMALS[unit]);
}

// The frequency typed in `unit`, in Hz; null when it is not a positive number.
// A comma is taken as the decimal point.
export function parseFrequency(text: string, unit: FreqUnit): number | null {
  const typed = text.trim().replace(",", ".");
  if (typed === "" || !/^\d*\.?\d*$/.test(typed)) return null;
  const value = Number(typed);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * HZ_PER[unit]);
}

// An example for the error message: "21.074", "21074", "21074000".
export function frequencyExample(unit: FreqUnit): string {
  const text = formatFrequency(21_074_000, unit);
  return unit === "Hz" ? text : text.replace(/0+$/, "").replace(/\.$/, "");
}
