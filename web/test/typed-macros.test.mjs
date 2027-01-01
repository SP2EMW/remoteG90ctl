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
    assert.deepEqual(shared, { name: "", qth: "", nr: 1, macros: defaultMacros(), hints: false });
    assert.deepEqual(changes, {});
  }
});

test("lists never changed give one standard list; the windows keep the rest of their settings", () => {
  const { shared, changes } = from({
    rtty: old(undefined, { mark: 2125, nr: 4 }),
    psk: old(undefined, { tone: 1000, name: "DAN", nr: 17 }),
    olivia: old(undefined, { tone: 1500, name: "Daniel", qth: "TORUN" }),
  });
  assert.deepEqual(shared, { name: "DAN", qth: "TORUN", nr: 17, macros: defaultMacros(), hints: false });
  assert.deepEqual(JSON.parse(changes.rtty), { mark: 2125 });
  assert.deepEqual(JSON.parse(changes.psk), { tone: 1000 });
  assert.deepEqual(JSON.parse(changes.olivia), { tone: 1500 });
  // Read back: the same, and nothing more to write.
  assert.deepEqual(typedMacros((key) => changes[key] ?? null), { shared, changes: {} });
});

test("RTTY's list first, then what was changed in the other windows", () => {
  const named = (m, name) => m.find((macro) => macro.name === name);
  const { shared } = from({
    rtty: old((m) => (named(m, "report").text = "MY RTTY REPORT")),
    psk: old((m) => {
      named(m, "report").text = "my PSK report";
      Object.assign(named(m, "TU"), { name: "antenna", text: "ANT DELTA LOOP" });
      named(m, "CQ").name = "CQ long"; // the name only
    }),
    olivia: old((m) => {
      named(m, "report").text = "my Olivia report";
      named(m, "info").text = "my PSK report"; // the same text as PSK's: once
      named(m, "AGN?").text = " "; // emptied
    }),
  });
  const expected = defaultMacros();
  named(expected, "CQ").name = "CQ long";
  named(expected, "report").text = "MY RTTY REPORT";
  expected.push(
    { row: "own", name: "report (PSK)", text: "my PSK report" },
    { row: "own", name: "antenna", text: "ANT DELTA LOOP" },
    { row: "own", name: "report (Olivia)", text: "my Olivia report" },
  );
  assert.deepEqual(shared.macros, expected);
});

test("a window never used has no say; lists of an older program become the new one", () => {
  const { shared, changes } = from({ psk: { tone: 1000, macros: [{ name: "a", text: "MINE" }], macroSet: 2 } });
  assert.deepEqual(shared.macros, [...defaultMacros(), { row: "own", name: "a", text: "MINE" }]);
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
  assert.deepEqual(from({ [TYPED_MACROS_KEY]: { nr: "x", name: 5, macros: [1] } }).shared, { name: "", qth: "", nr: 1, macros: defaultMacros(), hints: false });
});
