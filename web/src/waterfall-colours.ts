// SPDX-License-Identifier: GPL-3.0-or-later
//
// The waterfall's colours (owner's requests 2026-12-06 and 2026-12-07): six
// colours, from the noise to the strongest signal, at the places the
// waterfall's palette always had them (uneven: dark where the noise lies),
// with smooth steps between them. The operator may change each; kept on the
// account as "#rrggbb,..." (six colours); anything else is the default.
// Display only: nothing here reaches the radio. Pure functions; the Waterfall
// class in app.ts wires them.

export const COLOUR_COUNT = 6;

// Where on the scale (0 weakest, 1 strongest) each colour lies.
export const COLOUR_PLACES: readonly number[] = [0.0, 0.2, 0.45, 0.65, 0.85, 1.0];

// The default palette: dark blue -> blue -> cyan -> yellow -> red -> white
// (our own colours).
export const DEFAULT_COLOURS: readonly string[] = ["#000014", "#001478", "#008cc8", "#e6dc28", "#e62814", "#ffffff"];

const HEX = /^#[0-9a-f]{6}$/;

// The operator's colours of a saved value; null for the default: nothing
// saved, or not valid (five colours of the first version among them).
export function parseColours(value: string | null): string[] | null {
  if (value === null) return null;
  const colours = value.split(",").map((c) => c.trim().toLowerCase());
  return colours.length === COLOUR_COUNT && colours.every((c) => HEX.test(c)) ? colours : null;
}

// What is saved for these colours ("" for the default).
export function coloursText(colours: readonly string[] | null): string {
  return colours === null ? "" : colours.join(",");
}

function rgb(colour: string): [number, number, number] {
  const n = parseInt(colour.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// A lookup table of 256 RGB triples, from the weakest level to the strongest:
// the six colours at their places (null: the default ones).
export function buildPalette(colours: readonly string[] | null): Uint8ClampedArray {
  const stops = (colours ?? DEFAULT_COLOURS).map(rgb);
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < stops.length - 2 && t > COLOUR_PLACES[k + 1]) k++;
    const f = (t - COLOUR_PLACES[k]) / (COLOUR_PLACES[k + 1] - COLOUR_PLACES[k]);
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = stops[k][c] + (stops[k + 1][c] - stops[k][c]) * f;
  }
  return lut;
}
