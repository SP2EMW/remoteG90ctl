// SPDX-License-Identifier: GPL-3.0-or-later
//
// The waterfall's colours (owner's request 2026-12-06): five colours chosen by
// the operator, from the weakest signal to the strongest, spread evenly with
// smooth steps between them. Kept on the account as "#rrggbb,..." (five
// colours); anything else gives the default. Display only: nothing here
// reaches the radio. Pure functions; the Waterfall class in app.ts wires them.

export const COLOUR_COUNT = 5;

// The palette the waterfall had before, in five colours: dark blue, blue,
// yellow, red, white.
export const DEFAULT_COLOURS: readonly string[] = ["#000014", "#0064b4", "#e6dc28", "#e62814", "#ffffff"];

const HEX = /^#[0-9a-f]{6}$/;

// The colours of a saved value; the default when it is missing or not valid.
export function parseColours(value: string | null): string[] {
  if (value === null) return [...DEFAULT_COLOURS];
  const colours = value.split(",").map((c) => c.trim().toLowerCase());
  return colours.length === COLOUR_COUNT && colours.every((c) => HEX.test(c)) ? colours : [...DEFAULT_COLOURS];
}

// What is saved for these colours.
export function coloursText(colours: readonly string[]): string {
  return colours.join(",");
}

function rgb(colour: string): [number, number, number] {
  const n = parseInt(colour.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// A lookup table of 256 RGB triples, from the weakest level to the strongest.
export function buildPalette(colours: readonly string[]): Uint8ClampedArray {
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
