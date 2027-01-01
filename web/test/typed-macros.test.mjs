// SPDX-License-Identifier: GPL-3.0-or-later
//
// One list of macros for RTTY, PSK and Olivia (owner's request 2027-01-01):
// what becomes of the three lists saved before.

import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_MACROS, MACRO_SET } from "../../src/remoteg90ctl/server/static/rtty.js";
import { defaultMacros, TYPED_MACROS_KEY, typedMacros, written } from "../../src/remoteg90ctl/server/static/typed-macros.js";

const from = (settings) => typedMacros((key) => (key in settings ? JSON.stringify(settings[key]) : null));
const old = (change = () => {}, more = {}) => {
  const macros = defaultMacros();
  change(macros);
  return { name: "", qth: "", nr: 1, macros, macroSet: MACRO_SET, ...more };
};

test("nothing saved: the standard macros, and nothing is written", () => {
  for (const settings of [{}, { rtty: { mark: 2125 } }]) {
    const { shared, changes } = from(settings);
    assert.deepEqual(shared, { name: "", qth: "", nr: 1, macros: DEFAULT_MACROS.map((m) => ({ ...m })) });
    assert.deepEqual(changes, {});
  }
});

test("lists never changed give one standard list; the windows keep the rest of their settings", () => {
  const { shared, changes } = from({
    rtty: old(undefined, { mark: 2125, nr: 4 }),
    psk: old(undefined, { tone: 1000, name: "DAN", nr: 17 }),
    olivia: old(undefined, { tone: 1500, name: "Daniel", qth: "TORUN" }),
  });
  assert.deepEqual(shared, { name: "DAN", qth: "TORUN", nr: 17, macros: defaultMacros() });
  assert.deepEqual(JSON.parse(changes.rtty), { mark: 2125 });
  assert.deepEqual(JSON.parse(changes.psk), { tone: 1000 });
  assert.deepEqual(JSON.parse(changes.olivia), { tone: 1500 });
  // Read back: the same, and nothing more to write.
  assert.deepEqual(typedMacros((key) => changes[key] ?? null), { shared, changes: {} });
});

test("RTTY's list first, then what was changed in the other windows", () => {
  const { shared } = from({
    rtty: old((m) => (m[2].text = "MY RTTY QSO")),
    psk: old((m) => {
      m[2].text = "my PSK QSO";
      m[5] = { name: "antenna", text: "ANT DELTA LOOP" };
      m[0].name = "CQ long"; // the name only
    }),
    olivia: old((m) => {
      m[2].text = "my Olivia QSO";
      m[3].text = "my PSK QSO"; // the same text as PSK's: once
      m[6].text = " "; // emptied
    }),
  });
  const expected = defaultMacros();
  expected[0].name = "CQ long";
  expected[2].text = "MY RTTY QSO";
  expected.push({ name: "QSO (PSK)", text: "my PSK QSO" }, { name: "antenna", text: "ANT DELTA LOOP" }, { name: "QSO (Olivia)", text: "my Olivia QSO" });
  assert.deepEqual(shared.macros, expected);
});

test("a window never used has no say; lists of an older program get what came since", () => {
  const { shared, changes } = from({ psk: { tone: 1000, macros: [{ name: "a", text: "MINE" }], macroSet: 2 } });
  assert.equal(shared.macros[0].text, "MINE");
  assert.equal(shared.macros.at(-1).name, DEFAULT_MACROS.at(-1).name);
  assert.deepEqual(Object.keys(changes).sort(), ["psk", TYPED_MACROS_KEY]);
});

test("all three lists rewritten: nothing is lost, now or when read again", () => {
  const mine = (mode) => old((m) => m.forEach((macro, i) => (macro.text = `${mode} ${i}`)));
  const { shared, changes } = from({ rtty: mine("R"), psk: mine("P"), olivia: mine("O") });
  assert.equal(shared.macros.length, 3 * DEFAULT_MACROS.length);
  assert.equal(new Set(shared.macros.map((m) => m.name)).size, shared.macros.length);
  assert.deepEqual(typedMacros((key) => changes[key] ?? null).shared, shared);
});

test("what does not fit in a setting stays in the window's own", () => {
  const long = (mode) => old((m) => m.forEach((macro, i) => (macro.text = `${mode} ${i} ${"X".repeat(220)}`)));
  const { shared, changes } = from({ rtty: long("R"), psk: long("P") });
  assert.ok(written(shared).length <= 8192);
  assert.deepEqual(Object.keys(changes).sort(), ["rtty", TYPED_MACROS_KEY]);
});

test("broken settings give the standard macros", () => {
  assert.deepEqual(typedMacros((key) => (key === TYPED_MACROS_KEY ? "{" : null)).shared.macros, defaultMacros());
  assert.deepEqual(from({ [TYPED_MACROS_KEY]: { nr: "x", name: 5, macros: [1] } }).shared, { name: "", qth: "", nr: 1, macros: defaultMacros() });
});
