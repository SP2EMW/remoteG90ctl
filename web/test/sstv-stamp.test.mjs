// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from "node:test";
import assert from "node:assert/strict";
import { GLYPHS, stampCallsign } from "../../src/remoteg90ctl/server/static/sstv-stamp.js";

const W = 320;
const H = 256;

function grey(value) {
  return new Uint8ClampedArray(W * H * 4).fill(value);
}

test("the callsign is stamped white on black in the top right corner", () => {
  const rgba = grey(128);
  stampCallsign(rgba, W, "sp2emw");
  const at = (x, y) => rgba[(y * W + x) * 4];
  assert.equal(at(W - 3, 2), 0); // inside the box, right edge
  assert.equal(at(W - 1, 0), 128); // the margin stays
  assert.equal(at(0, 0), 128); // the rest of the picture stays
  let lit = 0;
  for (let y = 0; y < 30; y++) for (let x = W - 100; x < W; x++) if (at(x, y) === 255) lit++;
  assert.ok(lit > 50, `lit pixels: ${lit}`);
});

test("stamping twice gives the same picture", () => {
  const once = grey(77);
  stampCallsign(once, W, "SP2EMW/P");
  const twice = once.slice();
  stampCallsign(twice, W, "SP2EMW/P");
  assert.deepEqual(twice, once);
});

test("every glyph is 7 rows of 5", () => {
  for (const [char, rows] of Object.entries(GLYPHS)) {
    assert.equal(rows.length, 7, char);
    for (const row of rows) assert.match(row, /^[.#]{5}$/, char);
  }
});
