// SPDX-License-Identifier: GPL-3.0-or-later
//
// DX cluster spots on the page (decisions.md D63): which band and mode a spot
// is in, and where the radio goes when it is clicked. Pure functions; app.ts
// wires them to the window and the waterfall. A spot has no mode of its own:
// it is taken from a word in its comment (as web clusters do), else from the
// FT8/FT4 calling frequencies, else from the IARU band plan segment it is in.
// A word in another spot of the same station close by counts as one in its
// own comment; in an all-mode segment without any of these the mode is not
// known ("?", owner's decision 2026-11-28); in a narrow (digital) segment it
// is CW unless a word says otherwise (2026-11-29).

import type { PskSpeed } from "./psk.js";

export interface Spot {
  spotter: string;
  dx: string;
  freq_khz: number;
  comment: string;
  utc: string; // "HHMM"
  locator: string | null;
  received_ms: number;
}

export const SPOT_MODES = ["CW", "SSB", "FT8", "FT4", "FT2", "RTTY", "PSK", "SSTV", "WSPR", "DIGI"] as const;
export type SpotMode = (typeof SPOT_MODES)[number];

// The modes ticked in the filter, as stored, with those the program has learnt
// since (`known`: the ones it had then). A new mode is shown; WSPR, PSK
// and FT2, which were part of DIGI, only where DIGI was (owner's decisions
// 2026-12-20, 2026-12-25 and 2027-01-01).
const ONCE_DIGI: readonly SpotMode[] = ["WSPR", "PSK", "FT2"];
export function filterModes(ticked: readonly unknown[], known: readonly unknown[]): string[] {
  const kept = ticked.filter((m): m is string => typeof m === "string");
  const added = SPOT_MODES.filter((m) => !known.includes(m) && (!ONCE_DIGI.includes(m) || kept.includes("DIGI")));
  return [...kept, ...added];
}

// A spot's mode, or "?" when nothing tells CW from SSB (an all-mode segment).
export type SpotModeGuess = SpotMode | "?";

// The bands a spot may be in (the G90's, as wide as any ITU region has them), kHz.
export const SPOT_BANDS: readonly (readonly [string, number, number])[] = [
  ["160m", 1800, 2000],
  ["80m", 3500, 4000],
  ["60m", 5250, 5450],
  ["40m", 7000, 7300],
  ["30m", 10100, 10150],
  ["20m", 14000, 14350],
  ["17m", 18068, 18168],
  ["15m", 21000, 21450],
  ["12m", 24890, 24990],
  ["10m", 28000, 29700],
];

export function spotBand(khz: number): string | null {
  return SPOT_BANDS.find(([, low, high]) => khz >= low && khz <= high)?.[0] ?? null;
}

// Words in a comment and the mode they name, first match wins.
const MODE_WORDS: readonly (readonly [RegExp, SpotMode])[] = [
  [/\bFT8\b/, "FT8"],
  [/\bFT4\b/, "FT4"],
  [/\bFT2\b/, "FT2"], // no window reads it
  [/\bRTTY\b/, "RTTY"],
  [/\bSSTV\b/, "SSTV"],
  [/\bWSPR\b/, "WSPR"],
  // What the PSK window reads (D75): PSK31 and PSK63, or PSK without a speed.
  // The faster ones and QPSK are DIGI.
  [/\bB?PSK(31|63)?\b(?![ -]?(125|250|500|1000)\b)/, "PSK"],
  [/\b([BQ]?PSK\d*|JT65|JT9|JS8|OLIVIA|MFSK\d*|Q65|MSK144|VARA|PACKET|DIGI)\b/, "DIGI"],
  [/\b(CW|WPM)\b/, "CW"],
  [/\b(SSB|USB|LSB|PHONE)\b/, "SSB"],
];

// FT8/FT4 signals lie this far above their calling frequency (the audio passband).
const DIAL_SPAN_KHZ = 3;

export interface Segment {
  low: number; // Hz
  high: number;
  kind: string; // cw, narrow, all, beacon, ...
}

export interface Dials {
  FT8: readonly number[]; // Hz
  FT4: readonly number[];
}

// The calling frequency a spot's FT8/FT4 signal belongs to, or null.
function dialOf(khz: number, dials: readonly number[]): number | null {
  const hz = khz * 1000;
  return dials.find((dial) => hz >= dial && hz < dial + DIAL_SPAN_KHZ * 1000) ?? null;
}

function wordMode(comment: string): SpotMode | null {
  const upper = comment.toUpperCase();
  for (const [word, mode] of MODE_WORDS) if (word.test(upper)) return mode;
  return null;
}

// The PSK speed a comment names, or null.
export function spotPskSpeed(comment: string): PskSpeed | null {
  const speed = /\bB?PSK[ -]?(31|63)\b/i.exec(comment)?.[1];
  return speed === undefined ? null : speed === "63" ? 63 : 31;
}

// Another spot of the same station this close (kHz) lends its mode word.
const HINT_SPAN_KHZ = 1;

// The modes named in comments, by station: built once for a list of spots.
export type ModeHints = ReadonlyMap<string, readonly { khz: number; mode: SpotMode }[]>;

export function modeHints(spots: readonly Spot[]): ModeHints {
  const hints = new Map<string, { khz: number; mode: SpotMode }[]>();
  for (let i = spots.length - 1; i >= 0; i--) {
    const mode = wordMode(spots[i].comment);
    if (mode === null) continue;
    const list = hints.get(spots[i].dx) ?? [];
    list.push({ khz: spots[i].freq_khz, mode }); // newest first
    hints.set(spots[i].dx, list);
  }
  return hints;
}

export function spotMode(
  spot: Spot,
  segments: readonly Segment[] | null,
  dials: Dials,
  hints: ModeHints = new Map(),
): SpotModeGuess {
  const named = wordMode(spot.comment);
  if (named !== null) return named;
  const hint = hints.get(spot.dx)?.find((h) => Math.abs(h.khz - spot.freq_khz) <= HINT_SPAN_KHZ);
  if (hint !== undefined) return hint.mode;
  if (dialOf(spot.freq_khz, dials.FT8) !== null) return "FT8";
  if (dialOf(spot.freq_khz, dials.FT4) !== null) return "FT4";
  const hz = spot.freq_khz * 1000;
  const segment = segments?.find((s) => s.low <= hz && hz < s.high);
  // The narrow segments too: without a word for a digital mode it is CW, as
  // web clusters take it (owner's decision 2026-11-29; in CW contests they are
  // full of CW).
  if (segment?.kind === "cw" || segment?.kind === "beacon" || segment?.kind === "narrow") return "CW";
  return "?";
}

// Where the radio goes for a spot (owner's decisions 2026-11-26). The DE-19
// carries the radio's audio only in U-D and L-D, so every spot tunes one of
// them: CW and SSB in L-D below 10 MHz and U-D above, CW with its tone at
// CW_TONE_HZ; FT8/FT4 on their calling frequency in U-D; RTTY in L-D with the
// mark tone on the spot; PSK in U-D with the tone set in its window on the
// spot (2026-12-25); SSTV on the spot in its window's mode; WSPR, FT2 and other
// digital modes in U-D with the signal at 1.5 kHz.
export const DIGI_AUDIO_HZ = 1500;
export const CW_TONE_HZ = 700;
const DATA_LSB_BELOW_HZ = 10_000_000;

// The mode a decoding window sets on the radio, the one usual on the band
// (owner's request 2026-11-27): RTTY in L-D on every band; CW and SSTV in L-D
// below 10 MHz and U-D above. While the window is open the mode is fixed and
// not remembered for the band.
export function windowModeFor(window: "RTTY" | "CW" | "SSTV" | "PSK" | "OLIVIA", hz: number): string {
  if (window === "RTTY") return "L-D";
  if (window === "PSK" || window === "OLIVIA") return "U-D"; // on every band (D75, D78)
  return hz < DATA_LSB_BELOW_HZ ? "L-D" : "U-D";
}

export function tuneFor(
  spot: Pick<Spot, "freq_khz">,
  mode: SpotModeGuess,
  dials: Dials,
  rttyMarkHz: number,
  pskToneHz: number = DIGI_AUDIO_HZ,
): { hz: number; mode: string } {
  const hz = Math.round(spot.freq_khz * 1000);
  const lower = hz < DATA_LSB_BELOW_HZ;
  switch (mode) {
    case "CW":
      // In L-D the tone is the dial minus the signal; in U-D the other way.
      return lower ? { hz: hz + CW_TONE_HZ, mode: "L-D" } : { hz: hz - CW_TONE_HZ, mode: "U-D" };
    case "SSB":
    case "?": // as SSB: the same sideband, the signal on the dial
      return { hz, mode: lower ? "L-D" : "U-D" };
    case "FT8":
    case "FT4": {
      // The band's calling frequency, wherever in the band the spot is
      // (owner's request 2026-11-26); the spot itself only without one.
      const band = spotBand(spot.freq_khz);
      const dial = dialOf(spot.freq_khz, dials[mode]) ?? dials[mode].find((d) => spotBand(d / 1000) === band);
      return { hz: dial ?? hz, mode: "U-D" };
    }
    case "RTTY":
      return { hz: hz + rttyMarkHz, mode: "L-D" };
    case "PSK":
      return { hz: hz - pskToneHz, mode: windowModeFor("PSK", hz) };
    case "SSTV":
      // Spotted on its dial frequency, as voice: 1.5 kHz away would put its
      // tones (1.2-2.3 kHz) out of the passband.
      return { hz, mode: windowModeFor("SSTV", hz) };
    case "WSPR":
    case "FT2":
    case "DIGI":
      return { hz: hz - DIGI_AUDIO_HZ, mode: "U-D" };
  }
}

export const SPOTS_KEPT = 2000; // as the server keeps them

// Runs `draw` at most once in `everyMs`, the last call never lost: a burst of
// spots is drawn once, not once a spot.
export function atMostEvery(
  everyMs: number,
  draw: () => void,
  now: () => number = () => performance.now(),
  later: (run: () => void, ms: number) => unknown = (run, ms) => window.setTimeout(run, ms),
): () => void {
  let last = -Infinity;
  let waiting = false;
  return () => {
    if (waiting) return;
    waiting = true;
    later(() => {
      waiting = false;
      last = now();
      draw();
    }, Math.max(0, last + everyMs - now()));
  };
}

// The spots for the waterfall: those of the last `ageMs`, newest first, one
// per station and band.
export function recentSpots(spots: readonly Spot[], nowMs: number, ageMs: number): Spot[] {
  const seen = new Set<string>();
  const out: Spot[] = [];
  for (let i = spots.length - 1; i >= 0; i--) {
    const spot = spots[i];
    if (nowMs - spot.received_ms > ageMs) break;
    const key = `${spot.dx} ${spotBand(spot.freq_khz)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(spot);
  }
  return out;
}
