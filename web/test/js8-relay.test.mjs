// SPDX-License-Identifier: GPL-3.0-or-later
//
// JS8 relay (web/src/js8-relay.ts, decisions.md D68): requests to pass a
// message on, and messages that came here through others, as JS8Call-improved.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { alongPath, forwardText, parseRelay } from "../../src/remoteg90ctl/server/static/js8-relay.js";
import { relayedMail } from "../../src/remoteg90ctl/server/static/js8-mailbox.js";
import { buildFrames, JscEncoder } from "../../src/remoteg90ctl/server/static/js8-pack.js";
import { Jsc, unpackFrame } from "../../src/remoteg90ctl/server/static/js8-message.js";

const WORDS = JSON.parse(readFileSync(new URL("../../src/remoteg90ctl/server/static/js8-words.json", import.meta.url), "utf8"));
const encoder = new JscEncoder(WORDS);
const reader = new Jsc(WORDS);

function heard(from, to, text) {
  const frames = buildFrames({ mycall: from, mygrid: "JO62", to, text, fast: false }, encoder);
  return frames.map((f) => unpackFrame(f.frame, f.flags, reader).text).join("");
}

test("a request to pass a message on", () => {
  const relay = parseRelay(heard("DL1ABC", "SP2EMW", ">SP9ZZZ HELLO"), "SP2EMW");
  assert.deepEqual(relay, { kind: "forward", from: "DL1ABC", next: "SP9ZZZ", text: "HELLO" });
  assert.equal(forwardText(relay), ">HELLO *DE* DL1ABC");
  // What SP9ZZZ then reads.
  assert.equal(heard("SP2EMW", "SP9ZZZ", forwardText(relay)).replace(/ \S+$/, ""), "SP2EMW: SP9ZZZ> HELLO *DE* DL1ABC");
  // Further hops stay in the text.
  assert.deepEqual(parseRelay(heard("DL1ABC", "SP2EMW", ">SP9ZZZ>SP1ABC HELLO"), "SP2EMW"), { kind: "forward", from: "DL1ABC", next: "SP9ZZZ", text: "SP1ABC HELLO" });
  // Not to this station, a group, a wrong checksum: nothing.
  assert.equal(parseRelay(heard("DL1ABC", "SP1ABC", ">SP9ZZZ HELLO"), "SP2EMW"), null);
  assert.equal(parseRelay(heard("DL1ABC", "@R1EMCOR", ">SP9ZZZ HELLO"), "SP2EMW"), null);
  assert.equal(parseRelay("DL1ABC: SP2EMW> SP9ZZZ HELLO XXX", "SP2EMW"), null);
});

test("a message that came here through others", () => {
  const relay = parseRelay(heard("SP9ZZZ", "SP2EMW", ">HELLO *DE* DL1ABC"), "SP2EMW");
  assert.deepEqual(relay, { kind: "arrived", from: "SP9ZZZ", path: ["SP9ZZZ", "DL1ABC"], text: "HELLO" });
  // Two relays: back through the nearest first.
  const two = parseRelay(heard("SP9ZZZ", "SP2EMW", ">HELLO *DE* DL1ABC *DE* SP1ABC"), "SP2EMW");
  assert.deepEqual(two.path, ["SP9ZZZ", "SP1ABC", "DL1ABC"]);
  // The answer goes back along the path, as JS8Call's "SP9ZZZ>DL1ABC ACK".
  assert.deepEqual(alongPath(relay.path, "ACK"), { to: "SP9ZZZ", text: ">DL1ABC ACK" });
  assert.deepEqual(alongPath(["SP9ZZZ"], "ACK"), { to: "SP9ZZZ", text: "ACK" });
  // An acknowledgement coming back: nothing to do.
  assert.equal(parseRelay(heard("SP9ZZZ", "SP2EMW", ">ACK *DE* DL1ABC"), "SP2EMW"), null);
});

test("mailbox commands in a relayed message", () => {
  assert.deepEqual(relayedMail("DL1ABC", "SP2EMW/P", "MSG HELLO"), { kind: "msg", from: "DL1ABC", to: "SP2EMW", text: "HELLO" });
  assert.deepEqual(relayedMail("DL1ABC", "SP2EMW", "QUERY MSGS"), { kind: "query_msgs", from: "DL1ABC", to: "SP2EMW" });
  assert.deepEqual(relayedMail("DL1ABC", "SP2EMW", "QUERY MSG 4"), { kind: "query_msg", from: "DL1ABC", to: "SP2EMW", id: 4 });
  assert.equal(relayedMail("DL1ABC", "SP2EMW", "HELLO"), null);
});
