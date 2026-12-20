// SPDX-License-Identifier: GPL-3.0-or-later
//
// The points per waterfall line the page asks for (web/src/waterfall-bins.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { waterfallBins } from "../../src/remoteg90ctl/server/static/waterfall-bins.js";

const ask = (width, extra = {}) => waterfallBins({ width, zoomedOut: true, decoding: false, fftSize: 8192, ...extra });

test("the whole band in view: at most a quarter wider than the points", () => {
  assert.equal(ask(1080), 1024); // a phone upright
  assert.equal(ask(1280), 1024);
  assert.equal(ask(1281), 2048);
  assert.equal(ask(1920), 2048);
  assert.equal(ask(2400), 2048); // a phone on its side
  assert.equal(ask(2560), 2048);
  assert.equal(ask(2561), 4096);
  assert.equal(ask(5120), 4096);
  assert.equal(ask(100), 256);
});

test("zoomed in: at least as many points as pixels, up to 4096", () => {
  assert.equal(ask(1080, { zoomedOut: false }), 2048);
  assert.equal(ask(2400, { zoomedOut: false }), 4096);
  assert.equal(ask(1024, { zoomedOut: false }), 1024);
});

test("FT8/FT4 and JS8: 4096 points", () => {
  assert.equal(ask(1080, { decoding: true }), 4096);
  assert.equal(ask(1920, { decoding: true, zoomedOut: false }), 4096);
});

test("never more than the server's FFT has", () => {
  assert.equal(ask(1920, { decoding: true, fftSize: 2048 }), 2048);
  assert.equal(ask(1920, { fftSize: 512 }), 512);
  assert.equal(ask(1080, { fftSize: null }), 1024);
});
