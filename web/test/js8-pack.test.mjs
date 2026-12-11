// SPDX-License-Identifier: GPL-3.0-or-later
//
// JS8 messages to frames (web/src/js8-pack.ts, decisions.md D68): every frame
// built here must read back as JS8Call shows it (js8-message.ts, the reader
// that reads real stations).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildFrames, checksum16, isCompound, isOwnGroup, JscEncoder, KNOWN_GROUPS, normalizeText, packCallsign } from "../../src/remoteg90ctl/server/static/js8-pack.js";
import { FLAG_DATA, FLAG_FIRST, FLAG_LAST, Jsc, unpackFrame } from "../../src/remoteg90ctl/server/static/js8-message.js";

const WORDS = JSON.parse(readFileSync(new URL("../../src/remoteg90ctl/server/static/js8-words.json", import.meta.url), "utf8"));
const jsc = new Jsc(WORDS);
const encoder = new JscEncoder(WORDS);
const me = { mycall: "SP2EMW", mygrid: "JO93", fast: false };

const read = (frames) => frames.map((f) => unpackFrame(f.frame, f.flags, jsc));
const joined = (frames) => read(frames).map((f) => f.text).join("");

test("a heartbeat and a CQ, one frame each, with the grid", () => {
  const hb = buildFrames({ ...me, to: "", text: "HB" }, encoder);
  assert.equal(hb.length, 1);
  assert.equal(hb[0].flags, FLAG_FIRST | FLAG_LAST);
  assert.equal(joined(hb), "SP2EMW: @HB HEARTBEAT JO93 ");
  assert.equal(joined(buildFrames({ ...me, to: "", text: "CQ CQ CQ" }, encoder)), "SP2EMW: @ALLCALL CQ CQ CQ JO93 ");
  assert.equal(joined(buildFrames({ ...me, to: "", text: "cq dx" }, encoder)), "SP2EMW: @ALLCALL CQ DX JO93 ");
});

test("directed: a command, an SNR, a group", () => {
  const q = buildFrames({ ...me, to: "DL1ABC", text: "SNR?" }, encoder);
  assert.equal(q.length, 1);
  assert.equal(joined(q), "SP2EMW: DL1ABC SNR? ");
  assert.equal(joined(buildFrames({ ...me, to: "DL1ABC", text: "SNR -12" }, encoder)), "SP2EMW: DL1ABC SNR -12 ");
  assert.equal(joined(buildFrames({ ...me, to: "DL1ABC", text: "73" }, encoder)), "SP2EMW: DL1ABC 73 ");
  assert.equal(joined(buildFrames({ ...me, to: "@ALLCALL", text: "HEARING?" }, encoder)), "SP2EMW: @ALLCALL HEARING? ");
  assert.equal(joined(buildFrames({ ...me, to: "W1AW/P", text: "ACK" }, encoder)), "SP2EMW: W1AW/P ACK ");
});

test("free text after the calls, in data frames, from the first to the last", () => {
  const frames = buildFrames({ ...me, to: "DL1ABC", text: "Hello from Poland, good morning" }, encoder);
  assert.ok(frames.length >= 2);
  assert.equal(frames[0].flags, FLAG_FIRST);
  assert.equal(frames[frames.length - 1].flags, FLAG_LAST);
  assert.equal(joined(frames), "SP2EMW: DL1ABC  HELLO FROM POLAND, GOOD MORNING");
  // To everyone: the text says who sends it.
  assert.equal(joined(buildFrames({ ...me, to: "", text: "QRV 20 M" }, encoder)), "SP2EMW: QRV 20 M");
});

test("the faster submodes: data frames flagged as such", () => {
  const frames = buildFrames({ ...me, fast: true, to: "DL1ABC", text: "TNX FER QSO" }, encoder);
  for (const f of frames.slice(1)) assert.equal(f.flags & FLAG_DATA, FLAG_DATA);
  assert.equal(frames[0].flags & FLAG_DATA, 0); // the directed frame has its header
  assert.equal(joined(frames), "SP2EMW: DL1ABC  TNX FER QSO");
});

test("a stored message carries JS8Call's checksum", () => {
  assert.equal(checksum16("123456789"), "54G"); // CRC-16/KERMIT 0x2189
  const frames = buildFrames({ ...me, to: "DL1ABC", text: "MSG TEST" }, encoder);
  assert.equal(joined(frames), `SP2EMW: DL1ABC MSG TEST ${checksum16("TEST")}`);
});

test("compound calls go in compound frames", () => {
  assert.ok(isCompound("VE3/SP2EMW"));
  assert.ok(!isCompound("SP2EMW/P"));
  assert.ok(!isCompound("@ALLCALL"));
  // Special event calls of up to 9 characters, as JS8Call (owner's decision 2026-12-11).
  assert.ok(isCompound("HF100PZK"));
  assert.ok(!isCompound("DR2026XMAS")); // 10: JS8 cannot carry it
  assert.ok(!isCompound("SP2EMW"));
  assert.ok(!isCompound("HELLO"));
  const toSpecial = buildFrames({ ...me, to: "HF100PZK", text: "SNR -05" }, encoder);
  assert.equal(joined(toSpecial).trim(), "SP2EMW: HF100PZK SNR -05");
  const frames = buildFrames({ ...me, mycall: "VE3/SP2EMW", to: "DL1ABC", text: "SNR?" }, encoder);
  assert.deepEqual(read(frames).map((f) => [f.type, f.text]), [
    ["compound", "VE3/SP2EMW: "],
    ["compound-directed", "DL1ABC SNR? "],
  ]);
});

test("what cannot be sent is refused", () => {
  assert.equal(packCallsign("HELLO"), null);
  assert.equal(buildFrames({ ...me, to: "HELLO", text: "73" }, encoder), null);
  assert.equal(buildFrames({ ...me, to: "", text: "" }, encoder), null);
});

test("a group of one's own goes as a compound callsign (JS8Call's isValidCompoundCallsign)", () => {
  assert.ok(isCompound("@R1EMCOR"));
  assert.ok(isOwnGroup("@R1EMCOR"));
  assert.ok(!isOwnGroup("@ALLCALL")); // built in: sent by its number
  assert.ok(!isOwnGroup("@TOOLONGNAME"));
  assert.ok(!isOwnGroup("@BAD-NAME"));
  assert.ok(KNOWN_GROUPS.includes("@HB") && KNOWN_GROUPS.includes("@POTA"));
  assert.ok(!KNOWN_GROUPS.includes("@APRSIS") && !KNOWN_GROUPS.includes("@RESERVE/0") && !KNOWN_GROUPS.includes("<....>"));
  const frames = buildFrames({ ...me, to: "@R1EMCOR", text: "SNR?" }, encoder);
  assert.deepEqual(read(frames).map((f) => [f.type, f.text]), [
    ["compound", "SP2EMW: "],
    ["compound-directed", "@R1EMCOR SNR? "],
  ]);
  const text = buildFrames({ ...me, to: "@R1EMCOR", text: "QRV" }, encoder);
  assert.match(joined(text), /^SP2EMW: @R1EMCOR\s*QRV/);
});

test("the text as JS8Call's text box keeps it: capitals, NFKD, ASCII 32-127", () => {
  assert.equal(normalizeText("zażółć gęślą jaźń"), "ZAZOC GESLA JAZN"); // Ł has no decomposition: dropped
  assert.equal(normalizeText("Łódź snr?"), "ODZ SNR?");
  assert.equal(normalizeText("73 tnx\tqso ½"), "73 TNXQSO 12"); // tab dropped; ½ decomposes to 1⁄2, ⁄ dropped
});
