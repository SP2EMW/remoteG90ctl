// SPDX-License-Identifier: GPL-3.0-or-later AND GPL-3.0-only
//
// JS8 transmission (decisions.md D68): the operator's message as JS8 frames,
// packed as JS8Call packs them, so that its users read us: a heartbeat or a
// CQ with the grid; a directed message (to a call or a group, with a
// command and a number); the text after it in data frames (Huffman coded or
// compressed with JSC's word list in Normal, compressed in the other
// submodes); compound calls (VE3/SP2EMW) in compound frames. Each frame is
// 12 characters and 3 flag bits; the server encodes and sends one a period
// (js8_tx.py), within the page's lease.
//
// Based on JS8Call-improved (https://github.com/JS8Call-improved/JS8Call-improved,
// JS8_Main/Varicode.cpp, GPL-3.0, and JS8_JSC/JSC.cpp, GPL-3.0-or-later; commit
// a455f08; (C) 2018 Jordan Sherer KN4CRD and the JS8Call-improved developers):
// the tables of the protocol, and pack72, packAlphaNumeric50, packCallsign and
// JscEncoder, which follow the original closely. The rest is our own code,
// written to the same format (js8-message.ts reads it back). An exception to
// AGENTS.md section 6, decided by the maintainer (decisions.md D68). Pure
// functions.

import { FLAG_DATA, FLAG_FIRST, FLAG_LAST } from "./js8-message.js";

const ALPHABET41 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ+-./?";
const ALPHABET72 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-+/?.";
const ALPHANUMERIC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ /@";
const NBASECALL = 37 * 36 * 10 * 27 * 27 * 27;
const NBASEGRID = 180 * 180;
const NUSERGRID = NBASEGRID + 10;
const NMAXGRID = (1 << 15) - 1;

const GROUPS = [
  "<....>", "@ALLCALL", "@JS8NET", "@DX/NA", "@DX/SA", "@DX/EU", "@DX/AS", "@DX/AF", "@DX/OC", "@DX/AN",
  "@REGION/1", "@REGION/2", "@REGION/3", "@GROUP/0", "@GROUP/1", "@GROUP/2", "@GROUP/3", "@GROUP/4",
  "@GROUP/5", "@GROUP/6", "@GROUP/7", "@GROUP/8", "@GROUP/9", "@COMMAND", "@CONTROL", "@NET", "@NTS",
  "@RESERVE/0", "@RESERVE/1", "@RESERVE/2", "@RESERVE/3", "@RESERVE/4", "@APRSIS", "@RAGCHEW", "@JS8",
  "@EMCOMM", "@ARES", "@MARS", "@AMRRON", "@RACES", "@RAYNET", "@RADAR", "@SKYWARN", "@CQ", "@HB",
  "@QSO", "@QSOPARTY", "@CONTEST", "@FIELDDAY", "@SOTA", "@IOTA", "@POTA", "@QRP", "@QRO",
];
const GROUP_NUMBER: ReadonlyMap<string, number> = new Map(GROUPS.map((g, i) => [g, NBASECALL + 1 + i]));

const CQS = ["CQ CQ CQ", "CQ DX", "CQ QRP", "CQ CONTEST", "CQ FIELD", "CQ FD", "CQ CQ", "CQ"];

// The directed commands, longest first so that " QUERY MSGS" wins over " QUERY".
export const COMMANDS: readonly (readonly [string, number])[] = (
  [
    [" HEARTBEAT SNR", 29], [" QUERY MSGS?", 12], [" QUERY MSGS", 12], [" QUERY CALL", 13], [" HEARING?", 3],
    [" STATUS?", 6], [" HW CPY?", 19], [" MSG TO:", 10], [" DIT DIT", 1], [" HEARING", 8], [" STATUS", 7],
    [" QUERY", 11], [" GRID?", 4], [" INFO?", 16], [" SNR?", 0], [" QSL?", 22], [" AGN?", 30], [" GRID", 15],
    [" INFO", 17], [" NACK", 2], [" MSG", 9], [" ACK", 14], [" QSL", 23], [" CMD", 24], [" SNR", 25],
    [" YES", 27], [" FB", 18], [" SK", 20], [" RR", 21], [" NO", 26], [" 73", 28], ["?", 0], [">", 5], [" ", 31],
  ] as const
).slice();

const SNR_COMMANDS = new Set([25, 29]);
// Commands whose text is followed by a 16-bit checksum (JS8Call's checksum_cmds).
const CHECKSUMMED = new Set([5, 9, 10, 11, 12, 13, 24]);
// Commands that take the rest of the line as their text (buffered_cmds).
const BUFFERED = new Set([5, 9, 10, 11, 12, 13, 15, 24]);

const HUFF: Readonly<Record<string, string>> = {
  " ": "01", E: "100", T: "1101", A: "0011", O: "11111", I: "11100", N: "10111", S: "10100", H: "00011",
  R: "00000", D: "111011", L: "110011", C: "110001", U: "101101", M: "101011", W: "001011", F: "001001",
  G: "000101", Y: "000011", P: "1111011", B: "1111001", ".": "1110100", V: "1100101", K: "1100100",
  "-": "1100001", "+": "1100000", "?": "1011001", "!": "1011000", '"': "1010101", X: "1010100", "0": "0010101",
  J: "0010100", "1": "0010001", Q: "0010000", "2": "0001001", Z: "0001000", "3": "0000101", "5": "0000100",
  "4": "11110101", "9": "11110100", "8": "11110001", "6": "11110000", "7": "11101011", "/": "11101010",
};

export type Bits = number[];

function bitsOf(value: bigint | number, count: number): Bits {
  const v = BigInt(value);
  return Array.from({ length: count }, (_, i) => Number((v >> BigInt(count - 1 - i)) & 1n));
}

// 72 bits as 12 characters (64 in the first ten and a half, 8 in the rest).
export function pack72(bits: Bits): string {
  let value = 0n;
  for (let i = 0; i < 64; i++) value = (value << 1n) | BigInt(bits[i]);
  let rem = 0;
  for (let i = 64; i < 72; i++) rem = (rem << 1) | bits[i];
  const out = new Array<string>(12);
  out[11] = ALPHABET72[rem & 63];
  out[10] = ALPHABET72[(Number(value & 15n) << 2) | (rem >> 6)];
  value >>= 4n;
  for (let i = 0; i < 10; i++) {
    out[9 - i] = ALPHABET72[Number(value & 63n)];
    value >>= 6n;
  }
  return out.join("");
}

// The 72 bits of a data frame: what fits strictly under 72, then 0 and 1s.
function padFrame(bits: Bits): Bits {
  const out = bits.slice(0, 71);
  const pad = 72 - out.length;
  for (let i = 0; i < pad; i++) out.push(i === 0 ? 0 : 1);
  return out;
}

export function packGrid(grid: string): number {
  const g = grid.trim().toUpperCase();
  if (!/^[A-R]{2}\d{2}/.test(g)) return NMAXGRID;
  // As JS8Call (from the middle of the square's "mm" subsquare), in whole degrees.
  const nlong = 180 - 20 * (g.charCodeAt(0) - 65);
  const dlong = nlong - 2 * (g.charCodeAt(2) - 48) - (5 * 12.5) / 60;
  const nlat = -90 + 10 * (g.charCodeAt(1) - 65) + (g.charCodeAt(3) - 48);
  const dlat = nlat + (2.5 * 12.5) / 60;
  return Math.trunc((Math.trunc(dlong) + 180) / 2) * 180 + Math.trunc(dlat + 90);
}

function packAlphaNumeric50(value: string): bigint {
  let w = value.replace(/[^A-Z0-9 /@]/g, "");
  if (w.length > 3 && w[3] !== "/") w = `${w.slice(0, 3)} ${w.slice(3)}`;
  if (w.length > 7 && w[7] !== "/") w = `${w.slice(0, 7)} ${w.slice(7)}`;
  w = w.padEnd(11, " ");
  const ix = (i: number): bigint => BigInt(Math.max(0, ALPHANUMERIC.indexOf(w[i])));
  const slash = (i: number): bigint => (w[i] === "/" ? 1n : 0n);
  let p = ix(0);
  for (const [i, base] of [[1, 38n], [2, 38n], [3, 2n], [4, 38n], [5, 38n], [6, 38n], [7, 2n], [8, 38n], [9, 38n], [10, 38n]] as const) {
    p = p * base + (base === 2n ? slash(i) : ix(i));
  }
  return p;
}

// A plain callsign (up to 6 characters, a digit in the 2nd or 3rd place) or a
// group as its 28-bit number, with the portable flag of "/P"; null when it
// is neither.
export function packCallsign(value: string): { packed: number; portable: boolean } | null {
  let call = value.toUpperCase().trim();
  const group = GROUP_NUMBER.get(call);
  if (group !== undefined) return { packed: group, portable: false };
  let portable = false;
  if (call.endsWith("/P")) {
    call = call.slice(0, -2);
    portable = true;
  }
  if (call.startsWith("3DA0")) call = `3D0${call.slice(4)}`;
  if (/^3X[A-Z]/.test(call)) call = `Q${call.slice(2)}`;
  if (call.length < 2 || call.length > 6) return null;
  const shapes = [call, ` ${call}`.padEnd(6, " "), call.padEnd(6, " ")];
  let matched: string | null = null;
  for (const shape of shapes) {
    const m = /([0-9A-Z ])([0-9A-Z])([0-9])([A-Z ])([A-Z ])([A-Z ])/.exec(shape);
    if (m !== null) matched = m[0];
  }
  if (matched === null) return null;
  let p = ALPHANUMERIC.indexOf(matched[0]);
  p = 36 * p + ALPHANUMERIC.indexOf(matched[1]);
  p = 10 * p + ALPHANUMERIC.indexOf(matched[2]);
  for (const i of [3, 4, 5]) p = 27 * p + ALPHANUMERIC.indexOf(matched[i]) - 10;
  return { packed: p, portable };
}

// A callsign that does not fit the 28 bits of a standard one: with a prefix
// or a suffix other than /P (VE3/SP2EMW, SP2EMW/MM), or longer, as special
// event calls (HF100PZK): sent in compound frames. As JS8Call-improved's
// compound_callsign_pattern and isValidCompoundCallsign: up to 9 characters
// without the "/", a digit next to a letter (owner's decision 2026-12-11).
export function isCompound(call: string): boolean {
  const c = call.toUpperCase();
  // A group of one's own (not one of GROUPS): sent as a compound callsign, as
  // JS8Call's isValidCompoundCallsign allows any "@" name of up to 9 characters.
  if (c.startsWith("@")) return isOwnGroup(c);
  return (
    packCallsign(c) === null &&
    /^[A-Z0-9/][A-Z0-9/]{0,2}\/?[A-Z0-9/]{0,3}\/?[A-Z0-9/]{0,3}$/.test(c) &&
    c.length > 2 &&
    /[0-9][A-Z]|[A-Z][0-9]/.test(c) &&
    c.replace(/\//g, "").length <= 9
  );
}

// JS8Call's compound_callsign_pattern for a group: "@" and up to 8 of A-Z, 0-9
// and "/"; not a built-in group, and not @APRSIS or @JS8NET (isGroupAllowed).
export function isOwnGroup(group: string): boolean {
  const g = group.toUpperCase();
  return /^@[A-Z0-9/][A-Z0-9/]{0,2}\/?[A-Z0-9/]{0,3}\/?[A-Z0-9/]{0,3}$/.test(g) && g.replace(/\//g, "").length <= 9 && !GROUP_NUMBER.has(g);
}

// The groups JS8Call knows by number, for a list to choose from; the reserved
// ones and those it refuses to join left out.
export const KNOWN_GROUPS: readonly string[] = GROUPS.filter((g) => g.startsWith("@") && !/^@(RESERVE|GROUP)\/|^@(APRSIS|JS8NET)$/.test(g));

function compoundFrame(call: string, type: number, num: number, bits3: number): string {
  return pack72([...bitsOf(type, 3), ...bitsOf(packAlphaNumeric50(call), 50), ...bitsOf((num >> 5) & 2047, 11), ...bitsOf(((num & 31) << 3) | bits3, 8)]);
}

function packNum(num: string): number {
  const n = Number(num);
  return num === "" || !Number.isFinite(n) ? 0 : Math.max(-30, Math.min(31, Math.trunc(n))) + 31;
}

function packCmd(cmd: number, num: number): number {
  return SNR_COMMANDS.has(cmd) ? (((1 << 1) | (cmd === 29 ? 1 : 0)) << 6) + (num & 63) : cmd & 127;
}

// The CRC-16/KERMIT of the text's characters (Latin-1), as 3 characters of
// the 41-character alphabet: the checksum JS8Call adds after a stored message.
export function checksum16(text: string): string {
  let crc = 0;
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i) & 0xff;
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  const a = Math.floor(crc / (41 * 41));
  const b = Math.floor((crc - a * 41 * 41) / 41);
  return `${ALPHABET41[a]}${ALPHABET41[b]}${ALPHABET41[crc % 41]}`;
}

// ---- Text: Huffman or JSC

// The Huffman code of `text` from its start, as long as every character has
// one; how many characters went in.
function huffman(text: string, room: number): { bits: Bits; used: number } {
  const bits: Bits = [];
  let used = 0;
  for (const ch of text) {
    const code = HUFF[ch];
    if (code === undefined) return { bits: [], used: 0 }; // not all of it can be sent this way
    if (bits.length + code.length >= room) break;
    for (const c of code) bits.push(c === "1" ? 1 : 0);
    used++;
  }
  return { bits, used };
}

// JSC: each word as indexes into the word list (the longest entry that starts
// it, again for what is left), a flag after a word's last piece when a space
// follows.
export class JscEncoder {
  private readonly index = new Map<string, number>();
  private readonly longest: number;

  constructor(words: readonly string[]) {
    let longest = 1;
    words.forEach((w, i) => {
      if (w !== "" && !this.index.has(w)) this.index.set(w, i);
      longest = Math.max(longest, w.length);
    });
    this.longest = Math.min(longest, 24);
  }

  private codeword(index: number, separate: boolean): Bits {
    const out: Bits[] = [bitsOf(((index % 7) << 1) + (separate ? 1 : 0), 5)];
    let x = Math.floor(index / 7);
    while (x > 0) {
      x -= 1;
      out.unshift(bitsOf((x % 9) + 7, 4));
      x = Math.floor(x / 9);
    }
    return out.flat();
  }

  // Codewords for `text` while they fit under `room` bits; how many characters went in.
  encode(text: string, room: number): { bits: Bits; used: number } {
    const bits: Bits = [];
    let used = 0;
    const words = text.split(" ");
    for (let n = 0; n < words.length; n++) {
      const isLast = n === words.length - 1;
      let word = words[n];
      let isSpace = false;
      if (word === "" && !isLast) {
        word = " ";
        isSpace = true;
      }
      while (word.length > 0) {
        let len = Math.min(word.length, this.longest);
        while (len > 0 && !this.index.has(word.slice(0, len))) len--;
        if (len === 0) return { bits, used }; // no word for it: stop here
        const piece = word.slice(0, len);
        word = word.slice(len);
        const space = word.length === 0 && !isSpace && !isLast;
        const code = this.codeword(this.index.get(piece) as number, space);
        if (bits.length + code.length >= room) return { bits, used };
        bits.push(...code);
        used += len + (space ? 1 : 0);
      }
    }
    return { bits, used };
  }
}

// One data frame from the start of `text`: Normal takes Huffman or JSC,
// whichever carries more (with their 2-bit header), the faster submodes JSC
// without a header (their frames carry FLAG_DATA instead).
function dataFrame(text: string, fast: boolean, jsc: JscEncoder): { frame: string; used: number } | null {
  if (fast) {
    const c = jsc.encode(text, 72);
    return c.used === 0 ? null : { frame: pack72(padFrame(c.bits)), used: c.used };
  }
  const h = huffman(text, 70);
  const c = jsc.encode(text, 70);
  if (h.used === 0 && c.used === 0) return null;
  return h.used > c.used ? { frame: pack72(padFrame([1, 0, ...h.bits])), used: h.used } : { frame: pack72(padFrame([1, 1, ...c.bits])), used: c.used };
}

// ---- A message

export interface Js8Out {
  frame: string;
  flags: number;
}

export interface Js8Message {
  mycall: string;
  mygrid: string; // 4 characters, or ""
  to: string; // a call or a group, or "" for a message to all
  text: string; // what follows; a command (SNR?, ACK, 73, MSG …) may start it
  fast: boolean; // a submode other than Normal
}

const HEARTBEAT = /^(?:@(?:ALLCALL|HB)\s+)?(CQ CQ CQ|CQ DX|CQ QRP|CQ CONTEST|CQ FIELD|CQ FD|CQ CQ|CQ|HB|HEARTBEAT)(?:\s+([A-R]{2}\d{2}))?\s*$/;

// The frames of one message, the first with FLAG_FIRST and the last with
// FLAG_LAST; null when it cannot be sent (a call that is not one, text with
// characters nothing can carry).
export function buildFrames(message: Js8Message, jsc: JscEncoder): Js8Out[] | null {
  const mycall = message.mycall.toUpperCase().trim();
  const to = message.to.toUpperCase().trim();
  let text = message.text.toUpperCase().replace(/\s+/g, " ").trim();
  if (to === "" && text === "") return null; // nothing to send
  const out: Js8Out[] = [];
  const mine = packCallsign(mycall);
  const compoundMe = mine === null;
  if (compoundMe && !isCompound(mycall)) return null;
  if (to === "") {
    // A heartbeat or a CQ, as one frame.
    const hb = HEARTBEAT.exec(text);
    if (hb !== null) {
      const cq = hb[1].startsWith("CQ");
      const grid = hb[2] ?? (message.mygrid.length >= 4 ? message.mygrid.slice(0, 4) : "");
      const num = (grid === "" ? NMAXGRID : packGrid(grid)) | (cq ? 1 << 15 : 0);
      out.push({ frame: compoundFrame(mycall, 0, num, cq ? CQS.indexOf(hb[1]) : 0), flags: 0 });
      text = "";
    } else {
      // Text to everyone: it says who sends it.
      text = `${mycall}: ${text}`;
    }
  } else {
    const dest = packCallsign(to);
    const compoundTo = dest === null;
    if (compoundTo && !isCompound(to)) return null;
    // The command the text starts with (a whole word, or ending in ? or :);
    // none: free text after the calls.
    const t = ` ${text}`;
    const command =
      COMMANDS.find(([c]) => c.length > 1 && t.startsWith(c) && (t.length === c.length || t[c.length] === " " || /[?:]$/.test(c))) ??
      (text.startsWith(">") ? ([">", 5] as const) : ([" ", 31] as const));
    const [cmd, number] = command;
    let rest = (cmd === ">" ? text.slice(1) : t.slice(cmd.length)).trim();
    let num = "";
    if (SNR_COMMANDS.has(number)) {
      const m = /^([-+]?\d{1,2})\b\s*/.exec(rest);
      if (m !== null) {
        num = m[1];
        rest = rest.slice(m[0].length);
      }
    }
    if (compoundMe || compoundTo) {
      const grid = message.mygrid.length >= 4 ? packGrid(message.mygrid) : NMAXGRID;
      out.push({ frame: compoundFrame(mycall, 1, grid, 0), flags: 0 });
      out.push({ frame: compoundFrame(to, 2, NUSERGRID + packCmd(number, packNum(num)), 0), flags: 0 });
    } else if (mine !== null && dest !== null) {
      const extra = ((mine.portable ? 1 : 0) << 7) + ((dest.portable ? 1 : 0) << 6) + packNum(num);
      out.push({ frame: pack72([...bitsOf(3, 3), ...bitsOf(mine.packed, 28), ...bitsOf(dest.packed, 28), ...bitsOf(number % 32, 5), ...bitsOf(extra, 8)]), flags: 0 });
    }
    if (BUFFERED.has(number) && rest !== "" && CHECKSUMMED.has(number) && to !== "@APRSIS") rest = `${rest} ${checksum16(rest)}`;
    text = rest;
  }
  while (text.length > 0) {
    const data = dataFrame(text, message.fast, jsc);
    if (data === null) return null;
    out.push({ frame: data.frame, flags: message.fast ? FLAG_DATA : 0 });
    text = text.slice(data.used);
  }
  if (out.length === 0) return null;
  out[0].flags |= FLAG_FIRST;
  out[out.length - 1].flags |= FLAG_LAST;
  return out;
}

// The text as JS8Call-improved's outgoing text box keeps it
// (TransmitTextEdit.cpp, normalizeText(text.toUpper())): capitals, compatibility
// decomposition (NFKD), then only ASCII 32-127, so Ą becomes A and Ł, which
// does not decompose, is dropped.
export function normalizeText(text: string): string {
  return Array.from(text.toUpperCase().normalize("NFKD"))
    .filter((c) => {
      const code = c.charCodeAt(0);
      return code >= 32 && code <= 127;
    })
    .join("");
}
