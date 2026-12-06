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

test("the palette runs through the five colours, evenly, with smooth steps", () => {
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
    assert.deepEqual(parseColours(bad), [...DEFAULT_COLOURS]);
  }
  assert.equal(DEFAULT_COLOURS.length, COLOUR_COUNT);
});
