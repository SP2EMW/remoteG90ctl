// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPalette,
  COLOUR_COUNT,
  COLOUR_PLACES,
  coloursText,
  DEFAULT_COLOURS,
  parseColours,
} from "../../src/remoteg90ctl/server/static/waterfall-colours.js";

const rgbAt = (lut, i) => Array.from(lut.slice(i * 3, i * 3 + 3));

// The palette as app.ts built it before the operator's own colours (#117).
function paletteBefore() {
  const STOPS = [
    [0.0, 0, 0, 20],
    [0.2, 0, 20, 120],
    [0.45, 0, 140, 200],
    [0.65, 230, 220, 40],
    [0.85, 230, 40, 20],
    [1.0, 255, 255, 255],
  ];
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < STOPS.length - 2 && t > STOPS[k + 1][0]) k++;
    const [t0, r0, g0, b0] = STOPS[k];
    const [t1, r1, g1, b1] = STOPS[k + 1];
    const f = (t - t0) / (t1 - t0);
    lut[i * 3] = r0 + (r1 - r0) * f;
    lut[i * 3 + 1] = g0 + (g1 - g0) * f;
    lut[i * 3 + 2] = b0 + (b1 - b0) * f;
  }
  return lut;
}

test("the default palette is the one the waterfall had before", () => {
  const lut = buildPalette(null);
  assert.deepEqual(Array.from(lut), Array.from(paletteBefore()));
  assert.deepEqual(rgbAt(lut, 51), [0, 20, 120]); // 20%: dark blue, where the noise lies
  // The fields show the default itself: six colours at the palette's places.
  assert.equal(DEFAULT_COLOURS.length, COLOUR_COUNT);
  assert.deepEqual(COLOUR_PLACES, [0, 0.2, 0.45, 0.65, 0.85, 1]);
  assert.deepEqual(Array.from(buildPalette(DEFAULT_COLOURS)), Array.from(lut));
  assert.deepEqual(Array.from(buildPalette(parseColours(null))), Array.from(lut));
});

test("the operator's six colours lie at the palette's places, with smooth steps", () => {
  const mine = ["#000000", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ffffff"];
  const lut = buildPalette(mine);
  assert.equal(lut.length, 256 * 3);
  // Each colour at its place: 0, 20, 45, 65, 85 and 100% of 255.
  [0, 51, 115, 166, 217, 255].forEach((i, n) => {
    const want = [1, 3, 5].map((c) => parseInt(mine[n].slice(c, c + 2), 16));
    const got = rgbAt(lut, i);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(got[c] - want[c]) <= 4, `${mine[n]} at ${i}: ${got}`);
  });
  const [r, g] = rgbAt(lut, 26); // halfway black to red
  assert.ok(r > 120 && r < 135 && g === 0, `${r} ${g}`);
  for (let i = 1; i < 256; i++) {
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(lut[i * 3 + c] - lut[(i - 1) * 3 + c]) <= 7);
  }
  // One colour changed moves only its part of the scale.
  const changed = buildPalette(DEFAULT_COLOURS.map((c, n) => (n === 5 ? "#00ff00" : c)));
  const before = buildPalette(null);
  assert.deepEqual(Array.from(changed.slice(0, 217 * 3)), Array.from(before.slice(0, 217 * 3)));
  assert.deepEqual(rgbAt(changed, 255), [0, 255, 0]);
});

test("a saved value gives its colours back; anything else the default", () => {
  const mine = ["#112233", "#445566", "#778899", "#aabbcc", "#ddeeff", "#010203"];
  assert.deepEqual(parseColours(coloursText(mine)), mine);
  assert.deepEqual(parseColours("#AABBCC, #000000,#111111,#222222,#333333,#444444"), [
    "#aabbcc",
    "#000000",
    "#111111",
    "#222222",
    "#333333",
    "#444444",
  ]);
  // Five colours, as the first version saved them: the default.
  const five = "#112233,#445566,#778899,#aabbcc,#ddeeff";
  for (const bad of [null, "", "#000000", five, "#000014,#0064b4,#e6dc28,#e62814,#ffffff", "red,green,blue,black,white,grey", `${coloursText(mine)},#000000`]) {
    assert.equal(parseColours(bad), null);
  }
  assert.equal(coloursText(null), "");
});
