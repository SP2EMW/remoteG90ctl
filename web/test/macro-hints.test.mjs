// SPDX-License-Identifier: GPL-3.0-or-later
//
// The macro that fits the received text is marked (owner's request 2027-01-01).

import assert from "node:assert/strict";
import { test } from "node:test";

import { MacroHints } from "../../src/remoteg90ctl/server/static/macro-hints.js";
import { DEFAULT_MACROS, expandMacro } from "../../src/remoteg90ctl/server/static/rtty.js";

const ME = "SP1ABC";
const YOU = "DL1XYZ";
const values = (mycall, call) => ({ MYCALL: mycall, CALL: call, MYLOC: "JO93", MYNAME: "JAN", MYQTH: "TORUN", RST: "599", TEXT: "WX COLD", NR: 1 });
const macro = (name, from = ME, to = YOU) => expandMacro(DEFAULT_MACROS.find((m) => m.name === name).text, values(from, to));

function contact(call = YOU) {
  const hints = new MacroHints();
  return {
    hints,
    hear: (text) => {
      for (const c of text) hints.received(c); // as it is decoded
      return hints.fitting(ME, call);
    },
    send: (text) => {
      for (const c of text) hints.sending(c, call);
      return hints.fitting(ME, call);
    },
  };
}
// What the other station sends with the same macros.
const theirs = (name) => macro(name, YOU, ME);

test("a whole contact, called by our CQ", () => {
  const c = contact();
  assert.deepEqual(c.send(macro("CQ")), []);
  assert.deepEqual(c.hear(theirs("answer")), ["report"]);
  assert.deepEqual(c.send(macro("report")), []); // their turn
  assert.deepEqual(c.hear(theirs("report")), ["info"]);
  c.send(macro("info"));
  assert.deepEqual(c.hear(theirs("info")), ["station"]);
  c.send(macro("station"));
  assert.deepEqual(c.hear(theirs("station")), ["73"]);
  c.send(macro("73"));
  assert.deepEqual(c.hear(theirs("73")), []);
});

test("a CQ heard: answer; not a contest's, not our own, not one long over", () => {
  assert.deepEqual(contact("").hear("xx CQ CQ CQ DE DL1XYZ DL1XYZ PSE K"), ["answer"]);
  assert.deepEqual(contact("").hear("cq cq de dl1xyz dl1xyz k"), ["answer"]);
  assert.deepEqual(contact("").hear("QRZ? DE DL1XYZ K"), ["answer"]);
  assert.deepEqual(contact("").hear("CQ TEST DE DL1XYZ DL1XYZ TEST"), []);
  assert.deepEqual(contact("").hear("CQ CQ CQ"), []);
  assert.deepEqual(contact("").hear(`CQ CQ DE DL1XYZ K ${"RYRY ".repeat(40)}`), []);
});

test("a question marks its answer, also one given before; two questions mark two", () => {
  for (const [question, answers] of [
    [theirs("RST?"), ["report"]],
    [theirs("info?"), ["info"]],
    [theirs("station?"), ["station"]],
    ["SP1ABC DE DL1XYZ UR NAME? K", ["info"]],
    ["SP1ABC DE DL1XYZ PSE RPT UR RST ES NAME K", ["report"]],
    ["SP1ABC DE DL1XYZ RST? QTH? K", ["report", "info"]],
    ["SP1ABC DE DL1XYZ HW ABT UR STN? K", ["station"]],
  ]) {
    const c = contact();
    c.send(macro("report") + macro("info") + macro("station"));
    assert.deepEqual(c.hear(question), answers, question);
  }
});

test("data is no question; an unread own callsign does not matter once the contact goes on", () => {
  const c = contact();
  c.send(macro("answer"));
  assert.deepEqual(c.hear("SP1ABC DE DL1XYZ UR RST 579 579 NAME HANS QTH BERLIN HW? K"), ["report"]);
  c.send(macro("report"));
  assert.deepEqual(c.hear("SP1#BC DE DL1XYZ R R NAME HANS K"), ["info"]);
});

test("others' contacts mark nothing; another call or frequency starts anew", () => {
  assert.deepEqual(contact("").hear("F5AAA DE DL1XYZ UR RST? K"), []);
  const c = contact();
  c.send(macro("report"));
  assert.deepEqual(c.hear(theirs("report")), ["info"]);
  assert.deepEqual(c.hints.fitting(ME, "OK1AAA"), ["report"]); // the call field changed
  const d = contact();
  d.hints.at(14_070_000);
  assert.deepEqual(d.hear(theirs("answer")), ["report"]);
  d.hints.at(14_070_060); // the AFC, a small correction
  assert.deepEqual(d.hints.fitting(ME, YOU), ["report"]);
  d.hints.at(14_070_500);
  assert.deepEqual(d.hints.fitting(ME, YOU), []);
});
