// SPDX-License-Identifier: GPL-3.0-or-later
//
// The windows open again with the page (owner's request 2026-12-31).

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadKept, parseOpen, saveKept, withWindow } from "../../src/remoteg90ctl/server/static/open-windows.js";

const memory = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
};
const blocked = () => {
  throw new Error("SecurityError");
};

test("a tab keeps its own value, a new tab takes the browser's last one", () => {
  const browser = memory();
  const [first, second] = [memory(), memory()].map((tab) => [() => tab, () => browser]);
  saveKept("k", "a", first);
  assert.equal(loadKept("k", second), "a");
  saveKept("k", "b", second);
  assert.equal(loadKept("k", first), "a");
  assert.equal(loadKept("k", [() => memory(), () => browser]), "b");
});

test("blocked storage: nothing kept and no error", () => {
  saveKept("k", "a", [blocked, blocked]);
  assert.equal(loadKept("k", [blocked, blocked]), null);
});

test("a kept list: only windows the page has, each once; damaged: none", () => {
  const known = ["ft8", "cw", "logbook"];
  assert.deepEqual(parseOpen('["cw","gone","logbook","cw",3]', known), ["cw", "logbook"]);
  for (const bad of [null, "", "{", "3", "null", '{"a":1}']) assert.deepEqual(parseOpen(bad, known), []);
});

test("an opened window goes last, a closed one leaves the list", () => {
  assert.deepEqual(withWindow(["cw", "logbook"], "cw", true), ["logbook", "cw"]);
  assert.deepEqual(withWindow(["cw", "logbook"], "cw", false), ["logbook"]);
});
