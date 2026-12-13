// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { candidates, contactTime, ordered } from "../../src/remoteg90ctl/server/static/emcomm-stations.js";

const NOW = Date.parse("2026-12-13T18:30:00Z") / 1000;
const station = (call, checked_in, last_contact, checked_out = null) => ({
  call, place: "", power: "", note: "", account: "SP1ABC", checked_in, last_contact, mode: "LSB", checked_out,
});

test("the stations as they checked in, or the longest silent first; those that left are last", () => {
  const list = [station("SP1ABC", 10, 90), station("DL1ABC", 20, 50), station("OK1XYZ", 5, 5, 95), station("SP2XYZ", 30, 70)];
  assert.deepEqual(ordered(list, false).map((s) => s.call), ["SP1ABC", "DL1ABC", "SP2XYZ", "OK1XYZ"]);
  assert.deepEqual(ordered(list, true).map((s) => s.call), ["DL1ABC", "SP2XYZ", "SP1ABC", "OK1XYZ"]);
  assert.equal(list[0].call, "SP1ABC"); // the list itself stays
});

test("the last contact and how long ago it was", () => {
  assert.equal(contactTime(NOW - 12 * 60, NOW), "18:18 (12 min)");
  assert.equal(contactTime(NOW - 3 * 3600, NOW), "15:30 (3 h)");
  assert.equal(contactTime(NOW - 20 * 3600, NOW), "12-12 22:30 (20 h)");
  assert.equal(contactTime(NOW + 30, NOW), "18:30 (0 min)"); // the server's clock a little ahead
});

test("stations heard by JS8 are offered unless they are in the net", () => {
  const heard = (call, ago) => ({ call, grid: null, snr: -10, at: (NOW - ago) * 1000, ago });
  const list = [heard("SP1ABC", 10), heard("DL1ABC", 300), heard("OK1XYZ", 60), heard("SP2XYZ", 3601), heard("5MURAVO5F", 5), heard("@ALLCALL", 5)];
  const inNet = [station("SP1ABC", 1, 1), station("OK1XYZ", 1, 1, 2)]; // the second has left
  assert.deepEqual(candidates(list, inNet).map((h) => h.call), ["OK1XYZ", "DL1ABC"]);
});
