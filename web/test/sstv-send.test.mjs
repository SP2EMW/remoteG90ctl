// SPDX-License-Identifier: GPL-3.0-or-later
//
// Sending an SSTV picture (decisions.md D66): the power limits, the pause,
// the texts and the fit of a picture of other proportions (owner's decisions
// 2026-12-05 and 2026-12-06).

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  coverCrop,
  fitFont,
  pictureTexts,
  powerState,
  powerText,
  replyCall,
  rgbOf,
  SEND_MODES,
  waitText,
} from "../../src/remoteg90ctl/server/static/sstv-send.js";

test("the modes and their sizes, as the server takes them", () => {
  assert.deepEqual(
    SEND_MODES.map((m) => `${m.name} ${m.width}x${m.height}`),
    ["Martin 1 320x256", "Martin 2 320x256", "Scottie 1 320x256", "Scottie 2 320x256", "Robot 36 320x240"],
  );
});

test("power: a warning from 10 W, no sending above the installation's limit", () => {
  assert.equal(powerState(5, 15), "ok");
  assert.equal(powerState(9, 15), "ok");
  assert.equal(powerState(10, 15), "warn");
  assert.equal(powerState(15, 15), "warn");
  assert.equal(powerState(16, 15), "refuse");
  assert.equal(powerState(20, null), "warn"); // no limit set: the G90's full 20 W
  assert.equal(powerState(5, 4), "refuse");
  assert.equal(powerState(null, 15), "unknown");
  assert.equal(powerText(9, 15), "");
  assert.match(powerText(10, 15), /10 W recommended.*heats the G90/);
  assert.match(powerText(16, 15), /at most 15 W, the limit of this installation.*heats the G90/);
});

test("a picture of other proportions is cut to fill the frame", () => {
  // 640x240 (wide) into 320x256: the height decides, the sides go.
  const [x, y, w, h] = coverCrop(640, 240, 320, 256);
  assert.equal(y, 0);
  assert.equal(h, 240);
  assert.equal(w, 300);
  assert.equal(x, 170);
  // Tall into wide: the width decides, top and bottom go.
  const [x2, y2, w2, h2] = coverCrop(320, 640, 320, 256);
  assert.deepEqual([x2, w2, h2], [0, 320, 256]);
  assert.equal(y2, 192);
});

test("texts: CQ or the reply at the top, de and the callsign at the bottom", () => {
  assert.deepEqual(pictureTexts("cq", " cq sstv ", "SP2EMW"), { top: "CQ SSTV", bottom: "de SP2EMW" });
  assert.deepEqual(pictureTexts("reply", "sp1abc 595", "SP2EMW"), { top: "SP1ABC 595", bottom: "de SP2EMW 73" });
  assert.deepEqual(pictureTexts("cq", "", "SP2EMW"), { top: "", bottom: "de SP2EMW" });
});

test("a text shrinks until it fits", () => {
  const measure = (size) => size * 10; // ten characters wide
  assert.equal(fitFont(measure, 308, 36), 30);
  assert.equal(fitFont(measure, 400, 36), 36);
  assert.equal(fitFont(measure, 50, 36), 12); // never below the minimum
});

test("the pause shown as m:ss, and RGB without alpha", () => {
  assert.equal(waitText(234), "3:54");
  assert.equal(waitText(0.2), "0:01");
  assert.equal(waitText(-5), "0:00");
  assert.deepEqual(Array.from(rgbOf(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 0]))), [1, 2, 3, 4, 5, 6]);
});

test("the call for the log from the reply", () => {
  assert.equal(replyCall("sp1abc 595"), "SP1ABC");
  assert.equal(replyCall("  DL/SP1ABC/P 59"), "DL/SP1ABC/P");
  assert.equal(replyCall("595"), "");
  assert.equal(replyCall("THANKS"), "");
  assert.equal(replyCall(""), "");
});
