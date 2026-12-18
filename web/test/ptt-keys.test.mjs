// SPDX-License-Identifier: GPL-3.0-or-later
//
// PTT from the keyboard and the operator watchdog's activity (front-end
// review 2026-12-18, W1 and D2).

import assert from "node:assert/strict";
import { test } from "node:test";

import { isOperatorActivity, PttKeys } from "../../src/remoteg90ctl/server/static/ptt-keys.js";

test("left Ctrl and left Alt together press PTT, letting go of either releases it", () => {
  for (const [first, second] of [["ControlLeft", "AltLeft"], ["AltLeft", "ControlLeft"]]) {
    const keys = new PttKeys();
    assert.equal(keys.keydown(first, false, false), null);
    assert.equal(keys.keydown(second, false, false), "press");
    assert.equal(keys.keydown(second, true, false), null); // the key repeating
    assert.equal(keys.keyup(first), "release");
  }
});

test("no PTT while the operator types in a field or an open dialog", () => {
  const keys = new PttKeys();
  assert.equal(keys.keydown("ControlLeft", false, true), null);
  assert.equal(keys.keydown("AltLeft", false, true), null); // AltGr for "ą" on Windows
  assert.equal(keys.claims("AltLeft", true), false); // the field gets its letter
  assert.equal(keys.keyup("AltLeft"), "release");
  assert.equal(keys.keyup("ControlLeft"), "release");
  // Outside the field again: PTT works.
  assert.equal(keys.keydown("ControlLeft", false, false), null);
  assert.equal(keys.keydown("AltLeft", false, false), "press");
});

test("pressed in a field, the keys do not key once the focus leaves it", () => {
  const keys = new PttKeys();
  keys.keydown("ControlLeft", false, true);
  assert.equal(keys.keydown("AltLeft", false, false), null);
});

test("another key while PTT is held ends it, and no PTT until both are let go", () => {
  const keys = new PttKeys();
  keys.keydown("ControlLeft", false, false);
  assert.equal(keys.keydown("AltLeft", false, false), "press");
  assert.equal(keys.keydown("KeyT", false, false), "release"); // a desktop shortcut
  keys.keyup("KeyT");
  assert.equal(keys.keydown("AltLeft", false, false), null);
  keys.keyup("AltLeft");
  keys.keyup("ControlLeft");
  keys.keydown("ControlLeft", false, false);
  assert.equal(keys.keydown("AltLeft", false, false), "press");
});

test("other keys alone do nothing, and the window's blur forgets the keys", () => {
  const keys = new PttKeys();
  assert.equal(keys.keydown("KeyA", false, false), null);
  keys.keydown("ControlLeft", false, false);
  keys.clear();
  assert.equal(keys.keydown("AltLeft", false, false), null);
});

test("only a real, not repeating, click or key press resets the watchdog", () => {
  assert.equal(isOperatorActivity({ isTrusted: true }), true);
  assert.equal(isOperatorActivity({ isTrusted: true, repeat: false }), true);
  assert.equal(isOperatorActivity({ isTrusted: true, repeat: true }), false);
  assert.equal(isOperatorActivity({ isTrusted: false }), false);
});
