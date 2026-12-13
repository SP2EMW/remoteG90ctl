// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { Journal } from "../../src/remoteg90ctl/server/static/emcomm-journal.js";

// One browser: the storage and the locks all its tabs share.
function browser() {
  const items = new Map();
  const storage = {
    get length() { return items.size; },
    key: (i) => [...items.keys()][i] ?? null,
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => void items.set(k, v),
    removeItem: (k) => void items.delete(k),
  };
  let queue = Promise.resolve();
  const locks = { request: (_name, work) => (queue = queue.then(work)) };
  return { items, storage, locks };
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const P = "unwritten.SP1ABC.";
const entry = (id) => ({ id, state: "interrupted", content: { text: "A" }, began: id, event: { station: "DL1ABC" } });

test("an entry left by a page that is gone is found by the next one", async () => {
  const b = browser();
  new Journal(P, b.storage, undefined).keep(entry(1)); // no lock: as after the tab has gone
  b.items.set(`${P}broken`, "{");
  b.items.set(`${P}other`, JSON.stringify({ id: "1" }));
  b.items.set("unwritten.SP2XYZ.1", JSON.stringify(entry(9))); // another account's
  const found = [];
  const journal = new Journal(P, b.storage, b.locks);
  journal.recover((left) => found.push(...left));
  await settle();
  assert.deepEqual(found.map((e) => [e.id, e.event.station]), [[1, "DL1ABC"]]);
  journal.drop(found[0]);
  assert.ok(![...b.items.values()].some((v) => v.includes("DL1ABC") && JSON.parse(v).id === 1));
});

test("another tab's entry is left alone while that tab is at work", async () => {
  const b = browser();
  const sending = new Journal(P, b.storage, b.locks);
  const kept = sending.keep(entry(1));
  const found = [];
  new Journal(P, b.storage, b.locks).recover((left) => found.push(...left));
  await settle();
  assert.equal(found.length, 0);
  // Its end replaces it, and once it is in the log nothing is left to find.
  const done = sending.keep({ ...entry(1), state: "sent" }, kept.key);
  assert.equal(b.items.size, 1);
  sending.drop(done);
  sending.release();
  await settle();
  assert.equal(found.length, 0);
});

test("a tab never takes its own entry for an abandoned one", async () => {
  const b = browser();
  const other = new Journal(P, b.storage, b.locks);
  const busy = other.keep(entry(1));
  await settle();
  const journal = new Journal(P, b.storage, b.locks);
  const found = [];
  journal.recover((left) => found.push(...left)); // waits for the other tab
  journal.keep(entry(2)); // and this one begins to send
  other.drop(busy);
  other.release();
  await settle();
  assert.equal(found.length, 0);
});

test("a storage that cannot be written does not stop a transmission", () => {
  const full = { length: 0, key: () => null, getItem: () => null, setItem() { throw new Error("full"); }, removeItem() { throw new Error("full"); } };
  const journal = new Journal(P, full, undefined);
  const kept = journal.keep(entry(1));
  assert.equal(kept.id, 1);
  journal.drop(kept);
});
