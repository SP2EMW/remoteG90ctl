// SPDX-License-Identifier: GPL-3.0-or-later
//
// One test of what a callsign looks like (web/src/callsign.ts; owner's
// decision 2026-12-11).

import { test } from "node:test";
import assert from "node:assert/strict";
import { findCallsigns, isCallsign } from "../../src/remoteg90ctl/server/static/callsign.js";

test("ordinary, special event and portable calls are callsigns", () => {
  for (const call of [
    "SP2EMW", "K1ABC", "4U1UN", "8J1RL", "3DA0XYZ", "2E0ABC", "E73ABC", "KH6ABC", "7K1ABC",
    "HF100PZK", "DR2026XMAS", "DM4RLENE", "SN0WFF", "3Z0SOS", "TM50ABC", "SO25PZK", "HF0POL",
    "SP2EMW/P", "DL/SP2EMW", "W1ABC/4", "VK9/SP2EMW", "OK1ABC/QRP", "sp2emw",
    "SP2EMW/MM", "3D2ABC", "Z61AB", "S01WS", "CG3ABC",
  ]) {
    assert.ok(isCallsign(call), call);
  }
});

test("decoding errors and words are not", () => {
  for (const word of ["5MURAVO5F", "JO93", "RR73", "599", "HEARTBEAT", "SNR", "CQ", "OP4ABCDEFGH", "Q0QQQ", "SP2EMW/PORTABLE", "@HB", "", "DE1ABC", "2B0ABC"]) {
    assert.ok(!isCallsign(word), word);
  }
});

test("callsigns in text", () => {
  const text = "CQ DE HF100PZK/P 5MURAVO5F UR 599 DL/SP2EMW K";
  assert.deepEqual(findCallsigns(text), [
    { call: "HF100PZK/P", index: 6 },
    { call: "DL/SP2EMW", index: 34 },
  ]);
});
