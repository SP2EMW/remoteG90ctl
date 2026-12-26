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
type Band = readonly [string, number, number];
const REGION_1: readonly Band[] = [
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

// Where the other regions' bands are wider (as BANDS in bandplan.py).
const WIDER: Readonly<Record<number, readonly Band[]>> = {
  2: [["160m", 1_800_000, 2_000_000], ["80m", 3_500_000, 4_000_000], ["40m", 7_000_000, 7_300_000]],
  3: [["160m", 1_800_000, 2_000_000], ["80m", 3_500_000, 3_900_000]],
};

export function bandsOf(region: number | null): readonly Band[] {
  const wider = WIDER[region ?? 1] ?? [];
  return REGION_1.map((band) => wider.find(([name]) => name === band[0]) ?? band);
}

// The bands of the account's ITU region; Region 1 until it is known. They only
// name the band and remember its frequency and mode: where the page may
// transmit the server decides (AGENTS.md rule 17).
export let BANDS = bandsOf(1);

export function useRegion(region: number | null): void {
  BANDS = bandsOf(region);
}

// A frequency remembered for a band: checked before the region is known.
export function inBandOfAnyRegion(name: string, hz: number): boolean {
  return [1, 2, 3].some((region) => bandsOf(region).some(([band, low, high]) => band === name && hz >= low && hz <= high));
}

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

// The mode in which the DE-19 carries the audio to and from the computer, for a
// radio in `mode`; null when it is in one already. CW, CW-R, AM and FM: the
// usual one for the frequency (owner's decision 2026-12-26).
export function computerAudioMode(mode: string, hz: number | null): string | null {
  if (mode === "USB") return "U-D";
  if (mode === "LSB") return "L-D";
  if (!["CW", "CW-R", "AM", "FM"].includes(mode)) return null;
  return hz !== null && hz < LOWER_SIDEBAND_BELOW_HZ ? "L-D" : "U-D";
}

// Whether a key-up of the radio without modulation is a carrier: opening the
// port (a guard start) keys it for an instant (D23), harmless only in SSB.
export function carrierWhenKeyed(mode: string): boolean {
  return ["CW", "CW-R", "AM", "FM"].includes(mode);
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
