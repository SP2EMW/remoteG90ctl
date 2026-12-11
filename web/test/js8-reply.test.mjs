// SPDX-License-Identifier: GPL-3.0-or-later
//
// JS8 automatic replies (web/src/js8-reply.ts, decisions.md D68): which
// messages are queries to this station, and the answers JS8Call-improved gives.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatJs8Snr, parseQuery, replyText, since } from "../../src/remoteg90ctl/server/static/js8-reply.js";
import { buildFrames, JscEncoder } from "../../src/remoteg90ctl/server/static/js8-pack.js";
import { Jsc, unpackFrame } from "../../src/remoteg90ctl/server/static/js8-message.js";

const WORDS = JSON.parse(readFileSync(new URL("../../src/remoteg90ctl/server/static/js8-words.json", import.meta.url), "utf8"));
const jsc = new Jsc(WORDS);
const encoder = new JscEncoder(WORDS);
const GROUPS = ["@R1EMCOR", "@MYNET"];
const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const context = {
  snr: -7.4,
  grid: "jo93ab",
  info: "",
  status: "",
  heard: [
    { call: "F4NMM", at: NOW - 40_000, lastSnr: -12 },
    { call: "DL1ABC", at: NOW - 5_000, lastSnr: 3 },
    { call: "OK1XYZ", at: NOW - 2 * 3600_000, lastSnr: -20 },
    { call: "G4AAA", at: NOW - 120_000, lastSnr: -1 },
    { call: "EA1BB", at: NOW - 600_000, lastSnr: -3 },
  ],
  now: NOW,
};

test("only queries to this station or its groups, never to @ALLCALL or from itself", () => {
  assert.deepEqual(parseQuery("DL1ABC: SP2EMW SNR? ", "SP2EMW", GROUPS), { from: "DL1ABC", kind: "SNR?", call: null });
  assert.deepEqual(parseQuery("DL1ABC: SP2EMW GRID?", "SP2EMW/P", GROUPS), { from: "DL1ABC", kind: "GRID?", call: null });
  assert.deepEqual(parseQuery("DL1ABC: @R1EMCOR INFO? ", "SP2EMW", GROUPS), { from: "DL1ABC", kind: "INFO?", call: null });
  assert.deepEqual(parseQuery("DL1ABC: @MYNET STATUS? ", "SP2EMW", GROUPS), { from: "DL1ABC", kind: "STATUS?", call: null });
  assert.deepEqual(parseQuery("DL1ABC: SP2EMW QUERY CALL F4NMM K3Q ", "SP2EMW", GROUPS), { from: "DL1ABC", kind: "QUERY CALL", call: "F4NMM" });
  assert.equal(parseQuery("DL1ABC: @ALLCALL SNR? ", "SP2EMW", GROUPS), null);
  assert.equal(parseQuery("DL1ABC: @OTHER SNR? ", "SP2EMW", GROUPS), null);
  assert.equal(parseQuery("DL1ABC: OK1XYZ SNR? ", "SP2EMW", GROUPS), null);
  assert.equal(parseQuery("SP2EMW: SP2EMW SNR? ", "SP2EMW", GROUPS), null);
  assert.equal(parseQuery("DL1ABC: SP2EMW SNR -05 ", "SP2EMW", GROUPS), null);
  assert.equal(parseQuery("DL1ABC: SP2EMW HOW IS MY SNR? ", "SP2EMW", GROUPS), null);
  assert.equal(parseQuery("DL1ABC: SP2EMW QUERY CALL ", "SP2EMW", GROUPS), null);
  // AGN? only to this station, not to a group (as JS8Call-improved).
  assert.deepEqual(parseQuery("DL1ABC: SP2EMW AGN? ", "SP2EMW", GROUPS), { from: "DL1ABC", kind: "AGN?", call: null });
  assert.equal(parseQuery("DL1ABC: @R1EMCOR AGN? ", "SP2EMW", GROUPS), null);
});

test("the answers JS8Call gives", () => {
  const q = (kind, call = null) => ({ from: "DL1ABC", kind, call });
  assert.equal(replyText(q("SNR?"), context), "SNR -07");
  assert.equal(replyText(q("GRID?"), context), "GRID JO93AB");
  assert.equal(replyText(q("GRID?"), { ...context, grid: "" }), null);
  assert.equal(replyText(q("INFO?"), context), null);
  assert.equal(replyText(q("INFO?"), { ...context, info: "G90 20W DIPOLE" }), "INFO G90 20W DIPOLE");
  assert.equal(replyText(q("STATUS?"), context), null);
  assert.equal(replyText(q("STATUS?"), { ...context, status: "QRV" }), "STATUS QRV");
  // The four heard most recently, not the asker.
  assert.equal(replyText(q("HEARING?"), context), "HEARING F4NMM G4AAA EA1BB OK1XYZ");
  assert.equal(replyText(q("QUERY CALL", "F4NMM"), context), "YES -12 (30s)");
  assert.equal(replyText(q("QUERY CALL", "SP9ZZZ"), context), null);
  assert.equal(replyText(q("AGN?"), context), null); // the window repeats its last message
});

test("since and the SNR as JS8Call writes them", () => {
  assert.equal(since(NOW - 3_000, NOW), "now");
  assert.equal(since(NOW - 44_000, NOW), "30s");
  assert.equal(since(NOW - 61_000, NOW), "1m");
  assert.equal(since(NOW - 3 * 3600_000, NOW), "3h");
  assert.equal(since(NOW - 50 * 3600_000, NOW), "2d");
  assert.equal(formatJs8Snr(5), "+05");
  assert.equal(formatJs8Snr(-12.6), "-13");
});

test("every answer can be sent", () => {
  const me = { mycall: "SP2EMW", mygrid: "JO93", fast: false };
  for (const text of ["SNR -07", "GRID JO93AB", "INFO G90 20W DIPOLE", "STATUS QRV", "HEARING F4NMM G4AAA EA1BB OK1XYZ", "YES -12 (30S)", "YES +03 (NOW)"]) {
    const frames = buildFrames({ ...me, to: "DL1ABC", text }, encoder);
    assert.notEqual(frames, null, text);
    assert.equal(frames.map((f) => unpackFrame(f.frame, f.flags, jsc).text).join("").trim(), `SP2EMW: DL1ABC ${text}`);
  }
});
