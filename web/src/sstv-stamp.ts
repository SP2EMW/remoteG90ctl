// SPDX-License-Identifier: GPL-3.0-or-later
//
// The operator's callsign stamped on every SSTV picture (decisions.md D66):
// the same stamp the server puts on each picture before it is sent
// (src/remoteg90ctl/server/sstv_stamp.py), drawn here for the preview, so the
// preview is what goes out. A black box in the top right corner, the callsign
// in white, in a 5x7 pixel font (our own) at twice its size.
// tests/test_sstv_stamp.py checks that this table and the server's agree.

export const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  "0": [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
  "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  "3": ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
  "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  "6": [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
  "7": ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
  "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
  "9": [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
  C: [".###.", "#...#", "#....", "#....", "#....", "#...#", ".###."],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  G: [".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".###."],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  I: [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
  J: ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  Q: [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "#.#.#", ".#.#."],
  X: ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
  Y: ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
  "/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
};
export const SCALE = 2;
export const GAP = 1;
export const PAD = 2;
export const MARGIN = 2;

// Stamps `callsign` on RGBA pixels (`width` wide), in place.
export function stampCallsign(rgba: Uint8ClampedArray, width: number, callsign: string): void {
  const text = Array.from(callsign.toUpperCase()).filter((c) => c in GLYPHS);
  if (text.length === 0) return;
  const textW = (text.length * (5 + GAP) - GAP) * SCALE;
  const boxW = Math.min(width - MARGIN, textW + 2 * PAD);
  const boxH = 7 * SCALE + 2 * PAD;
  const left = width - MARGIN - boxW;
  const set = (x: number, y: number, v: number): void => {
    const i = (y * width + x) * 4;
    rgba[i] = v;
    rgba[i + 1] = v;
    rgba[i + 2] = v;
    rgba[i + 3] = 255;
  };
  for (let y = MARGIN; y < MARGIN + boxH; y++) for (let x = left; x < left + boxW; x++) set(x, y, 0);
  let x0 = left + PAD;
  for (const char of text) {
    GLYPHS[char].forEach((bits, row) => {
      for (let col = 0; col < 5; col++) {
        const px = x0 + col * SCALE;
        if (bits[col] !== "#" || px + SCALE > width) continue;
        const y = MARGIN + PAD + row * SCALE;
        for (let dy = 0; dy < SCALE; dy++) for (let dx = 0; dx < SCALE; dx++) set(px + dx, y + dy, 255);
      }
    });
    x0 += (5 + GAP) * SCALE;
  }
}
