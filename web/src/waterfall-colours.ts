// SPDX-License-Identifier: GPL-3.0-or-later
//
// The waterfall's colours (owner's requests 2026-12-06 and 2026-12-07). By
// default the palette the waterfall always had: six colours at uneven places,
// dark where the noise lies. The operator's own: five colours, from the
// weakest signal to the strongest, spread evenly with smooth steps between
// them, kept on the account as "#rrggbb,..." (five colours); anything else is
// the default. Display only: nothing here reaches the radio. Pure functions;
// the Waterfall class in app.ts wires them.

export const COLOUR_COUNT = 5;

// The default palette: dark blue -> blue -> cyan -> yellow -> red -> white
// (our own stops): [place 0..1, red, green, blue].
const DEFAULT_STOPS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0.0, 0, 0, 20],
  [0.2, 0, 20, 120],
  [0.45, 0, 140, 200],
  [0.65, 230, 220, 40],
  [0.85, 230, 40, 20],
  [1.0, 255, 255, 255],
];

// What the colour fields show for the default: the default palette at 0, 25,
// 50, 75 and 100%. Not the default itself: five even colours cannot make it
// (the first try, in #117, was 1.5-3 times too light where the noise lies).
export const DEFAULT_COLOURS: readonly string[] = ["#000014", "#002c88", "#39a0a0", "#e6821e", "#ffffff"];

// What "default" saved between #117 and this correction: taken as the default.
const FIRST_DEFAULT = "#000014,#0064b4,#e6dc28,#e62814,#ffffff";

const HEX = /^#[0-9a-f]{6}$/;

// The operator's colours of a saved value; null for the default (nothing
// saved, or not valid).
export function parseColours(value: string | null): string[] | null {
  if (value === null) return null;
  const colours = value.split(",").map((c) => c.trim().toLowerCase());
  if (colours.length !== COLOUR_COUNT || !colours.every((c) => HEX.test(c))) return null;
  return colours.join(",") === FIRST_DEFAULT ? null : colours;
}

// What is saved for these colours ("" for the default).
export function coloursText(colours: readonly string[] | null): string {
  return colours === null ? "" : colours.join(",");
}

function rgb(colour: string): [number, number, number] {
  const n = parseInt(colour.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function defaultPalette(): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < DEFAULT_STOPS.length - 2 && t > DEFAULT_STOPS[k + 1][0]) k++;
    const [t0, r0, g0, b0] = DEFAULT_STOPS[k];
    const [t1, r1, g1, b1] = DEFAULT_STOPS[k + 1];
    const f = (t - t0) / (t1 - t0);
    lut[i * 3] = r0 + (r1 - r0) * f;
    lut[i * 3 + 1] = g0 + (g1 - g0) * f;
    lut[i * 3 + 2] = b0 + (b1 - b0) * f;
  }
  return lut;
}

// A lookup table of 256 RGB triples, from the weakest level to the strongest:
// the operator's colours spread evenly, or the default palette (null).
export function buildPalette(colours: readonly string[] | null): Uint8ClampedArray {
  if (colours === null) return defaultPalette();
  const stops = colours.map(rgb);
  const lut = new Uint8ClampedArray(256 * 3);
  const last = stops.length - 1;
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * last;
    const k = Math.min(last - 1, Math.floor(t));
    const f = t - k;
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = stops[k][c] + (stops[k + 1][c] - stops[k][c]) * f;
  }
  return lut;
}
