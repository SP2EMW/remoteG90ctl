// SPDX-License-Identifier: GPL-3.0-or-later
//
// The mode of each band (owner's requests 2026-11-15 and 2026-12-05): the page
// remembers the last voice mode used on every band and brings it back when the
// operator moves to the band from the page, however the radio is tuned there
// (the band list, a typed frequency, a click or a drag on the waterfall, the
// arrow keys). A band never used gets the mode usual on it: L-D below 10 MHz,
// U-D above. Pure functions; the Radio class in app.ts wires them.

// Amateur bands the G90 transmits on, IARU Region 1 edges in Hz (Poland's 60 m
// allocation). Picking a band tunes to the last frequency used there in this
// browser, or to the middle of the band (owner's request).
export const BANDS: readonly (readonly [string, number, number])[] = [
  ["160m", 1_810_000, 2_000_000],
  ["80m", 3_500_000, 3_800_000],
  ["60m", 5_351_500, 5_366_500],
  ["40m", 7_000_000, 7_200_000],
  ["30m", 10_100_000, 10_150_000],
  ["20m", 14_000_000, 14_350_000],
  ["17m", 18_068_000, 18_168_000],
  ["15m", 21_000_000, 21_450_000],
  ["12m", 24_890_000, 24_990_000],
  ["10m", 28_000_000, 29_700_000],
];

const LOWER_SIDEBAND_BELOW_HZ = 10_000_000;

export function bandOf(hz: number): string | undefined {
  return BANDS.find(([, low, high]) => hz >= low && hz <= high)?.[0];
}

// The voice mode for `hz`: the one remembered for its band, or the usual one.
export function voiceMode(hz: number, kept: Readonly<Record<string, string>>): string {
  const band = bandOf(hz);
  const mode = band === undefined ? undefined : kept[band];
  return mode ?? (hz < LOWER_SIDEBAND_BELOW_HZ ? "L-D" : "U-D");
}

export interface Retune {
  beforeHz: number | null; // the radio's frequency before, if known
  hz: number;
  always: boolean; // the band list: also on the band the radio is on
  ownMode: boolean; // the caller sets a mode itself (a spot, a window closing)
  windowOpen: boolean; // a decoding window (RTTY, CW, SSTV) sets its own mode
  digital: boolean; // FT8/FT4 reception or the band scan runs (U-D)
  intended: string | null; // the mode the radio is in, or was just told
  kept: Readonly<Record<string, string>>;
}

// The mode to send for a retune from the page, or null for none.
export function modeForRetune(r: Retune): string | null {
  if (r.ownMode || r.windowOpen || r.digital) return null;
  const band = bandOf(r.hz);
  if (band === undefined) return null;
  if (!r.always && r.beforeHz !== null && bandOf(r.beforeHz) === band) return null;
  const mode = voiceMode(r.hz, r.kept);
  return mode === r.intended ? null : mode;
}

// A mode set for something other than voice (a DX cluster spot of another
// digital mode: U-D, owner's request 2026-12-05) is not the band's mode while
// the radio stays in it on that band; another mode or another band ends that.
export interface Unkept {
  band: string | undefined;
  mode: string;
}

export function stillUnkept(unkept: Unkept | null, hz: number, mode: string): boolean {
  return unkept !== null && unkept.mode === mode && unkept.band === bandOf(hz);
}
