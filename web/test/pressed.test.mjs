// SPDX-License-Identifier: GPL-3.0-or-later
//
// A list is not drawn anew under a pressed button (web/src/pressed.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { drawUnlessPressed } from "../../src/remoteg90ctl/server/static/pressed.js";

const list = (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const at = { time: 0, drawn: 0, rows: new EventTarget(), page: new EventTarget() };
  at.draw = drawUnlessPressed(at.rows, at.page, () => at.drawn++, () => at.time);
  return at;
};

test("a list is drawn at once, but not between a press and its click", (t) => {
  const at = list(t);
  at.draw();
  assert.equal(at.drawn, 1);
  at.rows.dispatchEvent(new Event("pointerdown"));
  at.draw();
  at.draw();
  at.page.dispatchEvent(new Event("pointerup"));
  at.draw();
  assert.equal(at.drawn, 1); // the click is still to come
  t.mock.timers.tick(50);
  assert.equal(at.drawn, 2); // once for all that waited
  at.draw();
  assert.equal(at.drawn, 3);
});

test("scrolling with a finger, or a release never told, does not stop the list", (t) => {
  const at = list(t);
  at.rows.dispatchEvent(new Event("pointerdown"));
  at.page.dispatchEvent(new Event("pointercancel"));
  t.mock.timers.tick(50);
  at.draw();
  assert.equal(at.drawn, 1);
  at.rows.dispatchEvent(new Event("pointerdown"));
  at.time = 3000;
  at.draw();
  assert.equal(at.drawn, 2);
});
