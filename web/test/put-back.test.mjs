// SPDX-License-Identifier: GPL-3.0-or-later
//
// The radio put back after a band scan, also when the connection broke during it
// (D64): on the compiled JavaScript.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PutBack, SETTINGS_WAIT_MS } from "../../src/remoteg90ctl/server/static/put-back.js";

const BEFORE = { hz: 7_100_000, mode: "L-D", frontEnd: "pre", rfGain: 80 };
const DIAL = 1_840_000;
const settle = () => new Promise((resolve) => setImmediate(resolve));

// A radio behind a connection that may be down (`link`), as the page has it.
const page = () => {
  const p = { link: true, hz: DIAL, sets: 0, said: [] };
  p.back = new PutBack(
    async () => (p.link ? p.hz : null),
    (before) => {
      p.back.changed("set_frequency"); // its own requests pass the same way as the operator's
      if (!p.link) return;
      p.sets++;
      p.hz = before.hz;
    },
    (text) => p.said.push(text),
  );
  p.end = () => p.back.put(BEFORE, [DIAL, null], "FT8 band scan");
  return p;
};

test("with the connection up it is put back at once, and only once", async () => {
  const p = page();
  p.end();
  assert.deepEqual([p.sets, p.hz], [1, BEFORE.hz]);
  await settle();
  p.hz = DIAL; // the operator goes there later
  p.back.connected();
  p.back.settingsRestored();
  await settle();
  assert.deepEqual([p.sets, p.said], [1, []]);
});

test("a connection broken at the end: put back after the server's own settings", async () => {
  const p = page();
  p.link = false;
  p.end();
  await settle();
  p.link = true;
  p.back.connected();
  await settle();
  assert.equal(p.sets, 0); // the server is still setting the radio
  p.back.settingsRestored();
  await settle();
  assert.deepEqual([p.sets, p.hz, p.said.length], [1, BEFORE.hz, 1]);
  p.back.settingsRestored();
  await settle();
  assert.equal(p.sets, 1);
});

test("the server says nothing of its settings: after a while", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = page();
  p.link = false;
  p.end();
  await settle();
  p.back.connected();
  p.back.disconnected(); // once more
  t.mock.timers.tick(2 * SETTINGS_WAIT_MS);
  await settle();
  p.link = true;
  p.back.connected();
  t.mock.timers.tick(SETTINGS_WAIT_MS - 1);
  await settle();
  assert.equal(p.sets, 0);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(p.sets, 1);
});

test("a radio changed meanwhile is left alone", async () => {
  const elsewhere = page();
  elsewhere.link = false;
  elsewhere.end();
  await settle();
  elsewhere.link = true;
  elsewhere.hz = 14_200_000;
  elsewhere.back.settingsRestored();
  await settle();
  elsewhere.hz = DIAL;
  elsewhere.back.settingsRestored();
  await settle();
  assert.deepEqual([elsewhere.sets, elsewhere.said], [0, []]);
  // The operator set something on the page first.
  const byHand = page();
  byHand.link = false;
  byHand.end();
  await settle();
  byHand.link = true;
  byHand.back.changed("get_frequency"); // only a reading
  byHand.back.changed("set_mode");
  byHand.back.settingsRestored();
  await settle();
  assert.equal(byHand.sets, 0);
});

test("a scan started before that brings back what the last one had to", async () => {
  const p = page();
  assert.equal(p.back.take(), null);
  p.link = false;
  p.end();
  await settle();
  assert.deepEqual(p.back.take(), BEFORE);
  p.link = true;
  p.back.settingsRestored();
  await settle();
  assert.equal(p.sets, 0);
});
