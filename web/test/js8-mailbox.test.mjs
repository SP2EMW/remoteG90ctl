// SPDX-License-Identifier: GPL-3.0-or-later
//
// The JS8 mailbox (web/src/js8-mailbox.ts, decisions.md D68): MSG, MSG TO:,
// QUERY MSGS and QUERY MSG n for this station, and JS8Call's answers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { baseCall, deliveryText, messageIds, parseMail, waitingFor, withoutChecksum } from "../../src/remoteg90ctl/server/static/js8-mailbox.js";
import { buildFrames, checksum16, JscEncoder } from "../../src/remoteg90ctl/server/static/js8-pack.js";
import { Jsc, unpackFrame } from "../../src/remoteg90ctl/server/static/js8-message.js";

const WORDS = JSON.parse(readFileSync(new URL("../../src/remoteg90ctl/server/static/js8-words.json", import.meta.url), "utf8"));
const encoder = new JscEncoder(WORDS);
const reader = new Jsc(WORDS);

// What our decoder shows for a message DL1ABC sends.
function heard(to, text, from = "DL1ABC") {
  const frames = buildFrames({ mycall: from, mygrid: "JO62", to, text, fast: false }, encoder);
  return frames.map((f) => unpackFrame(f.frame, f.flags, reader).text).join("");
}

test("a MSG to this station, checksum checked and dropped", () => {
  assert.deepEqual(parseMail(heard("SP2EMW", "MSG HELLO WORLD"), "SP2EMW"), { kind: "msg", from: "DL1ABC", to: "SP2EMW", text: "HELLO WORLD" });
  assert.deepEqual(parseMail(heard("SP2EMW", "MSG HELLO"), "SP2EMW/P"), { kind: "msg", from: "DL1ABC", to: "SP2EMW", text: "HELLO" });
  // A wrong checksum (a frame decoded wrongly): not kept.
  assert.equal(parseMail("DL1ABC: SP2EMW MSG HELLO WORLD XXX", "SP2EMW"), null);
  assert.equal(parseMail("DL1ABC: SP2EMW MSG HELLO WORLD", "SP2EMW"), null);
  // Not to this station, to a group, or from this station: nothing.
  assert.equal(parseMail(heard("SP9ZZZ", "MSG HELLO"), "SP2EMW"), null);
  assert.equal(parseMail(heard("@R1EMCOR", "MSG HELLO"), "SP2EMW"), null);
  assert.equal(parseMail(heard("@ALLCALL", "MSG HELLO"), "SP2EMW"), null);
  assert.equal(parseMail(heard("DL1ABC", "MSG HELLO", "SP2EMW"), "SP2EMW"), null);
});

test("a MSG TO: to keep for another station, never for a group", () => {
  assert.deepEqual(parseMail(heard("SP2EMW", "MSG TO:SP9ZZZ HELLO THERE"), "SP2EMW"), { kind: "msg_to", from: "DL1ABC", target: "SP9ZZZ", text: "HELLO THERE" });
  assert.equal(parseMail(heard("SP2EMW", "MSG TO:@R1EMCOR HELLO"), "SP2EMW"), null);
  assert.equal(parseMail(heard("SP2EMW", "MSG TO:SP9ZZZ"), "SP2EMW"), null); // no text
});

test("QUERY MSGS and QUERY MSG n", () => {
  assert.deepEqual(parseMail(heard("SP2EMW", "QUERY MSGS"), "SP2EMW"), { kind: "query_msgs", from: "DL1ABC" });
  assert.deepEqual(parseMail(heard("SP2EMW", "QUERY MSGS?"), "SP2EMW"), { kind: "query_msgs", from: "DL1ABC" });
  assert.deepEqual(parseMail(heard("SP2EMW", "QUERY MSG 12"), "SP2EMW"), { kind: "query_msg", from: "DL1ABC", id: 12 });
  assert.equal(parseMail(heard("SP2EMW", "QUERY CALL SP9ZZZ"), "SP2EMW"), null); // a js8-reply query
  assert.equal(parseMail(heard("SP2EMW", "QUERY MSG X"), "SP2EMW"), null);
});

test("the checksum is JS8Call's over the text before it", () => {
  assert.equal(withoutChecksum(`HELLO ${checksum16("HELLO")}`), "HELLO");
  assert.equal(withoutChecksum("HELLO"), null);
  assert.equal(baseCall("DL/SP2EMW/P"), "SP2EMW");
});

const stored = (id, to, delivered = null) => ({ id, kind: "store", from_call: "DL1ABC", to_call: to, text: `TEXT ${id}`, received: 0, read: null, delivered });

test("the messages waiting for a station, as JS8Call announces them", () => {
  const box = [stored(7, "SP9ZZZ"), stored(3, "SP9ZZZ/P"), stored(4, "SP9ZZZ", 100), stored(5, "SP1ABC"), { ...stored(6, "SP9ZZZ"), kind: "inbox" }];
  const waiting = waitingFor(box, "SP9ZZZ");
  assert.deepEqual(waiting.map((m) => m.id), [3, 7]);
  assert.equal(messageIds(waiting), "MSG ID 3 +1");
  assert.equal(messageIds(waiting.slice(1)), "MSG ID 7");
  assert.equal(messageIds([]), "");
  assert.equal(deliveryText(waiting[0]), "MSG TEXT 3 FROM DL1ABC");
});
