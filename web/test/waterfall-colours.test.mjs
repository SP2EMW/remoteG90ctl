// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPalette,
  COLOUR_COUNT,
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
  // Nothing saved, or the "default" of the first version: the default.
  assert.deepEqual(Array.from(buildPalette(parseColours(null))), Array.from(lut));
  assert.equal(parseColours("#000014,#0064b4,#e6dc28,#e62814,#ffffff"), null);
});

test("the fields show the default palette at 0, 25, 50, 75 and 100%", () => {
  const lut = paletteBefore();
  assert.equal(DEFAULT_COLOURS.length, COLOUR_COUNT);
  DEFAULT_COLOURS.forEach((colour, n) => {
    const at = rgbAt(lut, Math.round((n * 255) / 4));
    const shown = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(at[c] - shown[c]) <= 3, `${colour} ${at}`);
  });
});

test("the operator's palette runs through the five colours, evenly, with smooth steps", () => {
  const lut = buildPalette(["#000000", "#ff0000", "#00ff00", "#0000ff", "#ffffff"]);
  assert.equal(lut.length, 256 * 3);
  assert.deepEqual(rgbAt(lut, 0), [0, 0, 0]);
  assert.deepEqual(rgbAt(lut, 255), [255, 255, 255]);
  // 255 / 4 = 63.75 levels between colours: the second colour near 64.
  assert.deepEqual(rgbAt(lut, 64), [254, 1, 0]);
  const [r, g] = rgbAt(lut, 32); // halfway black to red
  assert.ok(r > 120 && r < 135 && g === 0, `${r} ${g}`);
  for (let i = 1; i < 256; i++) {
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(lut[i * 3 + c] - lut[(i - 1) * 3 + c]) <= 5);
  }
});

test("a saved value gives its colours back; anything else the default", () => {
  const mine = ["#112233", "#445566", "#778899", "#aabbcc", "#ddeeff"];
  assert.deepEqual(parseColours(coloursText(mine)), mine);
  assert.deepEqual(parseColours("#AABBCC, #000000,#111111,#222222,#333333"), [
    "#aabbcc",
    "#000000",
    "#111111",
    "#222222",
    "#333333",
  ]);
  for (const bad of [null, "", "#000000", "red,green,blue,black,white", "#12345,#000000,#000000,#000000,#000000", `${coloursText(mine)},#000000`]) {
    assert.equal(parseColours(bad), null);
  }
  assert.equal(coloursText(null), "");
  // The colours the fields show for the default, saved as one's own, stay one's own.
  assert.deepEqual(parseColours(coloursText(DEFAULT_COLOURS)), [...DEFAULT_COLOURS]);
});
