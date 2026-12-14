// SPDX-License-Identifier: GPL-3.0-or-later AND GPL-3.0-only
//
// JS8 frames to text (web/src/js8-message.ts, decisions.md D67). The frames
// are made here with the packing of JS8Call-improved's Varicode.cpp and
// JSC.cpp (GPL-3.0, JSC.cpp or later; (C) 2018 Jordan Sherer KN4CRD and the
// JS8Call-improved developers), written again for the tests only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FLAG_DATA,
  FLAG_FIRST,
  FLAG_LAST,
  Jsc,
  messageParts,
  unpackFrame,
} from "../../src/remoteg90ctl/server/static/js8-message.js";

const WORDS = JSON.parse(readFileSync(new URL("../../src/remoteg90ctl/server/static/js8-words.json", import.meta.url), "utf8"));
const jsc = new Jsc(WORDS);

const ALPHABET72 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-+/?.";
const ALPHANUMERIC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ /@";

const bits = (value, n) => Array.from({ length: n }, (_, i) => Number((BigInt(value) >> BigInt(n - 1 - i)) & 1n));
const int = (b) => b.reduce((v, x) => (v << 1n) | BigInt(x), 0n);

// Varicode::pack72bits: 64 bits and 8 more as 12 characters.
function pack72(all) {
  assert.equal(all.length, 72);
  let value = int(all.slice(0, 64));
  const rem = Number(int(all.slice(64)));
  const out = new Array(12);
  out[11] = ALPHABET72[rem & 63];
  out[10] = ALPHABET72[Number((value & 15n) << 2n) | (rem >> 6)];
  value >>= 4n;
  for (let i = 0; i < 10; i++) {
    out[9 - i] = ALPHABET72[Number(value & 63n)];
    value >>= 6n;
  }
  return out.join("");
}

function packAlphaNumeric50(value) {
  let w = value.replace(/[^A-Z0-9 /@]/g, "");
  if (w.length > 3 && w[3] !== "/") w = `${w.slice(0, 3)} ${w.slice(3)}`;
  if (w.length > 7 && w[7] !== "/") w = `${w.slice(0, 7)} ${w.slice(7)}`;
  w = w.padEnd(11, " ");
  const ix = (i) => BigInt(ALPHANUMERIC.indexOf(w[i]));
  const slash = (i) => BigInt(w[i] === "/" ? 1 : 0);
  let p = ix(0);
  p = p * 38n + ix(1);
  p = p * 38n + ix(2);
  p = p * 2n + slash(3);
  p = p * 38n + ix(4);
  p = p * 38n + ix(5);
  p = p * 38n + ix(6);
  p = p * 2n + slash(7);
  p = p * 38n + ix(8);
  p = p * 38n + ix(9);
  p = p * 38n + ix(10);
  return p;
}

// Varicode::packCallsign for a plain call of 2-6 characters.
function packCallsign(call) {
  const options = [call, ` ${call}`.padEnd(6, " "), call.padEnd(6, " ")];
  const m = options.map((c) => /([0-9A-Z ])([0-9A-Z])([0-9])([A-Z ])([A-Z ])([A-Z ])/.exec(c)).filter((x) => x !== null).pop();
  const c = m[0];
  let p = ALPHANUMERIC.indexOf(c[0]);
  p = 36 * p + ALPHANUMERIC.indexOf(c[1]);
  p = 10 * p + ALPHANUMERIC.indexOf(c[2]);
  for (const i of [3, 4, 5]) p = 27 * p + ALPHANUMERIC.indexOf(c[i]) - 10;
  return p;
}

function packGrid(grid) {
  const g = `${grid.slice(0, 4).toUpperCase()}mm`;
  const nlong = 180 - 20 * (g.charCodeAt(0) - 65);
  const dlong = nlong - 2 * (g.charCodeAt(2) - 48) - (5 * (g.charCodeAt(4) - 97 + 0.5)) / 60;
  const nlat = -90 + 10 * (g.charCodeAt(1) - 65) + g.charCodeAt(3) - 48;
  const dlat = nlat + (2.5 * (g.charCodeAt(5) - 97 + 0.5)) / 60;
  return Math.trunc((Math.trunc(dlong) + 180) / 2) * 180 + Math.trunc(dlat + 90);
}

const compoundFrame = (call, type, num, bits3) =>
  pack72([...bits(type, 3), ...bits(packAlphaNumeric50(call), 50), ...bits((num >> 5) & 2047, 11), ...bits(((num & 31) << 3) | bits3, 8)]);

const directedFrame = (from, to, cmd, extra = 0) =>
  pack72([...bits(3, 3), ...bits(packCallsign(from), 28), ...bits(packCallsign(to), 28), ...bits(cmd % 32, 5), ...bits(extra, 8)]);

const pad = (b) => [...b, ...Array.from({ length: 72 - b.length }, (_, i) => (i === 0 ? 0 : 1))];

const HUFF = { " ": "01", E: "100", T: "1101", A: "0011", O: "11111", I: "11100", N: "10111", S: "10100", H: "00011", R: "00000", D: "111011", L: "110011", C: "110001", U: "101101", M: "101011", W: "001011", "5": "0000100", "7": "11101011", "3": "0000101", "?": "1011001" };
const huffFrame = (text) => pack72(pad([1, 0, ...[...text].flatMap((ch) => [...HUFF[ch]].map(Number))]));

// JSC::compress, choosing the longest word of the list at each place.
const FIRST = new Map();
WORDS.forEach((w, i) => {
  if (!FIRST.has(w)) FIRST.set(w, i);
});
function codeword(index, separate) {
  const out = [bits(((index % 7) << 1) + (separate ? 1 : 0), 5)];
  let x = Math.floor(index / 7);
  while (x > 0) {
    x -= 1;
    out.unshift(bits((x % 9) + 7, 4));
    x = Math.floor(x / 9);
  }
  return out.flat();
}
function compress(text) {
  const words = text.split(" ");
  const out = [];
  words.forEach((word, n) => {
    let w = word;
    while (w.length > 0) {
      let len = Math.min(w.length, 16);
      while (len > 0 && !FIRST.has(w.slice(0, len))) len--;
      assert.ok(len > 0, `no word for ${w}`);
      const piece = w.slice(0, len);
      w = w.slice(len);
      out.push(...codeword(FIRST.get(piece), w.length === 0 && n < words.length - 1));
    }
  });
  return out;
}

test("a heartbeat and a CQ, with the grid", () => {
  const hb = unpackFrame(compoundFrame("SP2EMW", 0, packGrid("JO93"), 0), FLAG_FIRST | FLAG_LAST, jsc);
  assert.deepEqual(hb, { type: "heartbeat", text: "SP2EMW: @HB HEARTBEAT JO93 ", from: "SP2EMW", to: null, grid: "JO93" });
  const cq = unpackFrame(compoundFrame("DL1ABC", 0, packGrid("JO62") | (1 << 15), 1), FLAG_FIRST | FLAG_LAST, jsc);
  assert.equal(cq.text, "DL1ABC: @ALLCALL CQ DX JO62 ");
  assert.equal(cq.grid, "JO62");
  for (const grid of ["AA00", "RR99", "FN31", "KP20", "IO91"]) {
    assert.equal(unpackFrame(compoundFrame("K1ABC", 0, packGrid(grid), 0), 3, jsc).grid, grid);
  }
});

test("a directed message: calls, the command, an SNR", () => {
  assert.deepEqual(unpackFrame(directedFrame("SP2EMW", "DL1ABC", 0), FLAG_FIRST | FLAG_LAST, jsc), {
    type: "directed",
    text: "SP2EMW: DL1ABC SNR? ",
    from: "SP2EMW",
    to: "DL1ABC",
    grid: null,
  });
  assert.equal(unpackFrame(directedFrame("DL1ABC", "SP2EMW", 25, -12 + 31), 3, jsc).text, "DL1ABC: SP2EMW SNR -12 ");
  assert.equal(unpackFrame(directedFrame("DL1ABC", "SP2EMW", 25, 7 + 31), 3, jsc).text, "DL1ABC: SP2EMW SNR +07 ");
  assert.equal(unpackFrame(directedFrame("W1AW", "K2XY", 28), 3, jsc).text, "W1AW: K2XY 73 ");
  assert.equal(unpackFrame(directedFrame("W1AW", "K2XY", 31), 1, jsc).text, "W1AW: K2XY  ");
  // A group: @ALLCALL is a call number of its own.
  const all = pack72([...bits(3, 3), ...bits(packCallsign("SP2EMW"), 28), ...bits(37 * 36 * 10 * 27 * 27 * 27 + 2, 28), ...bits(9, 5), ...bits(0, 8)]);
  assert.equal(unpackFrame(all, 1, jsc).text, "SP2EMW: @ALLCALL MSG ");
});

test("a compound call, alone or with a grid or a command", () => {
  assert.equal(unpackFrame(compoundFrame("SP2EMW/P", 1, packGrid("JO93"), 0), 1, jsc).text, "SP2EMW/P: ");
  assert.equal(unpackFrame(compoundFrame("VE3/SP2EMW", 2, packGrid("FN03"), 0), 1, jsc).text, "VE3/SP2EMW FN03 ");
  const snr = 32410 + ((1 << 7) | (-5 + 31)); // " SNR" -05
  assert.equal(unpackFrame(compoundFrame("VE3/SP2EMW", 2, snr, 0), 1, jsc).text, "VE3/SP2EMW SNR -05 ");
});

test("text: Huffman coded, compressed, and the fast submodes' data frames", () => {
  assert.deepEqual(unpackFrame(huffFrame("HELLO 73"), 0, jsc), { type: "data", text: "HELLO 73", from: null, to: null, grid: null });
  const words = "WEATHER IS SUNNY";
  const compressed = compress(words);
  assert.ok(compressed.length <= 70, `${compressed.length} bits`);
  assert.equal(unpackFrame(pack72(pad([1, 1, ...compressed])), FLAG_LAST, jsc).text, words);
  const fast = compress("GOOD DX");
  assert.equal(unpackFrame(pack72(pad(fast)), FLAG_DATA | FLAG_FIRST, jsc).text, "GOOD DX");
  // The same 12 characters as a data frame of the fast submodes do not read as a directed message.
  const directed = directedFrame("W1AW", "K2XY", 28);
  assert.notEqual(unpackFrame(directed, FLAG_DATA, jsc).type, "directed");
});

test("JSC: the word list's own entries", () => {
  assert.equal(WORDS.length, 262144);
  assert.equal(WORDS[0], "E");
  assert.equal(jsc.decompress(codeword(0, false)), "E");
  assert.equal(jsc.decompress([...codeword(0, true), ...codeword(1, false)]), "E T");
  const i = WORDS.indexOf("JS8CALL");
  assert.equal(jsc.decompress(codeword(i, false)), "JS8CALL");
  assert.equal(jsc.decompress([1, 1]), ""); // too short: nothing
});

test("anything else is shown as it came", () => {
  assert.deepEqual(unpackFrame("ABC", 0, jsc), { type: "unknown", text: "ABC", from: null, to: null, grid: null });
  assert.equal(unpackFrame("ABCDEF GHIJK", 0, jsc).type, "unknown");
  assert.equal(unpackFrame("!!!!!!!!!!!!", 0, jsc).type, "unknown");
});

test("callsigns and groups in a message: sender, addressee, groups, own call", () => {
  const kinds = (text, me = "SP2EMW") => messageParts(text, me).filter((p) => p.kind !== null).map((p) => [p.text, p.kind, p.call]);
  assert.deepEqual(kinds("DL1ABC: SP2EMW SNR? "), [["DL1ABC", "from", "DL1ABC"], ["SP2EMW", "me", "SP2EMW"]]);
  assert.deepEqual(kinds("DL1ABC: OK1XYZ HEARING? "), [["DL1ABC", "from", "DL1ABC"], ["OK1XYZ", "to", "OK1XYZ"]]);
  assert.deepEqual(kinds("DL1ABC: @HB HEARTBEAT JO62 "), [["DL1ABC", "from", "DL1ABC"], ["@HB", "group", "@HB"]]);
  assert.deepEqual(kinds("VE3/DL1ABC: @R1EMCOR QRV "), [["VE3/DL1ABC", "from", "VE3/DL1ABC"], ["@R1EMCOR", "group", "@R1EMCOR"]]);
  // Own call in the text, with "/P" and a trailing "?"; not other words.
  assert.deepEqual(kinds("DL1ABC: OK1XYZ HEARING SP2EMW/P? AND 73 "), [["DL1ABC", "from", "DL1ABC"], ["OK1XYZ", "to", "OK1XYZ"], ["SP2EMW/P", "me", "SP2EMW/P"]]);
  // Plain text (a data frame without a sender) is left alone.
  assert.deepEqual(kinds("HELLO WORLD"), []);
  // The parts give the text back whole.
  const text = "DL1ABC: SP2EMW SNR -12 ";
  assert.equal(messageParts(text, "SP2EMW").map((p) => p.text).join(""), text);
});
