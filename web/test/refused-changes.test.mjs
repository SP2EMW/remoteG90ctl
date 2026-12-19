// SPDX-License-Identifier: GPL-3.0-or-later
//
// The page reads the radio again after a refused change, never after a failed
// read: with a silent radio that asked seven times more each time (2026-12-19).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { READ_BACK, RefusedChanges } from "../../src/remoteg90ctl/server/static/refused-changes.js";

// A radio that refuses everything: how many requests follow from the first ones.
function storm(first, limit = 1000) {
  const refused = new RefusedChanges();
  let next = 1;
  const queue = [];
  const send = (type) => {
    const id = next++;
    queue.push(id);
    refused.sent(id, type);
    return id;
  };
  for (const type of first) send(type);
  while (queue.length > 0 && next < limit) {
    if (refused.answered(queue.shift(), false)) {
      refused.reading(["get_frequency", "get_mode", "get_agc"].map(send));
    }
  }
  return next - 1;
}

test("failed reads ask for nothing more", () => {
  assert.equal(storm(["get_frequency", "get_mode", "get_s_meter", "waterfall_subscribe"]), 4);
});

test("a refused change is read back once, also when the reads fail", () => {
  assert.equal(storm(["set_frequency"]), 4);
  // A drag across the waterfall: one reading back for the refusals meanwhile.
  assert.equal(storm(Array(50).fill("set_frequency")), 53);
});

test("a change that went well, an unknown answer and a lost connection read nothing", () => {
  const refused = new RefusedChanges();
  refused.sent(1, "set_mode");
  assert.equal(refused.answered(1, true), false);
  assert.equal(refused.answered(1, false), false); // answered already
  assert.equal(refused.answered(undefined, false), false);
  refused.sent(2, "set_mode");
  refused.clear();
  assert.equal(refused.answered(2, false), false);
  refused.sent(0, "set_mode"); // not connected: never sent
  assert.equal(refused.answered(0, false), false);
});

test("every change of the radio the page can ask for is read back", () => {
  const page = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
  const changes = new Set([...page.matchAll(/"(set_[a-z_]+)"/g)].map((m) => m[1]));
  changes.delete("set_tx_output"); // the sound card's level, not the radio's
  assert.ok(changes.size >= 10);
  for (const type of changes) assert.ok(type in READ_BACK, type);
});
