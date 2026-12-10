// SPDX-License-Identifier: GPL-3.0-or-later
//
// JS8 reception (decisions.md D67): from a decoded frame to its text. A JS8
// frame carries 12 characters of a 64-character alphabet (72 bits) and 3 bits
// of transmission flags (first, last, data). Its 72 bits are a heartbeat or
// CQ, a compound callsign, a directed message between two calls, or text
// (Huffman coded, or compressed with JSC's word list). Pure functions; the
// decoder (js8.ts, to come) gives the frames, the JS8 window joins them.
//
// Our own TypeScript port of the unpacking in JS8Call-improved
// (https://github.com/JS8Call-improved/JS8Call-improved, files
// JS8_Main/Varicode.cpp, JS8_JSC/JSC.cpp and JS8_Mode/DecodedText.cpp;
// GPL-3.0-or-later; (C) 2018 Jordan Sherer KN4CRD and the JS8Call-improved
// developers). Reception only: none of the packing for transmission is here.

// ---- The flags and frame types

export const FLAG_FIRST = 1; // the first frame of a message
export const FLAG_LAST = 2; // the last frame of a message
export const FLAG_DATA = 4; // a frame of text without a type header (the faster submodes)

export type FrameType = "heartbeat" | "compound" | "compound-directed" | "directed" | "data" | "unknown";

const FRAME_HEARTBEAT = 0;
const FRAME_COMPOUND = 1;
const FRAME_COMPOUND_DIRECTED = 2;
const FRAME_DIRECTED = 3;
const FRAME_DATA = 4;

// ---- Alphabets and numbers

const ALPHABET72 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-+/?.";
const ALPHANUMERIC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ /@";

const NBASECALL = 37 * 36 * 10 * 27 * 27 * 27;
const NBASEGRID = 180 * 180;
const NUSERGRID = NBASEGRID + 10;
const NMAXGRID = (1 << 15) - 1;

const BASECALLS: Readonly<Record<string, number>> = Object.fromEntries(
  [
    "<....>", "@ALLCALL", "@JS8NET", "@DX/NA", "@DX/SA", "@DX/EU", "@DX/AS", "@DX/AF", "@DX/OC", "@DX/AN",
    "@REGION/1", "@REGION/2", "@REGION/3", "@GROUP/0", "@GROUP/1", "@GROUP/2", "@GROUP/3", "@GROUP/4",
    "@GROUP/5", "@GROUP/6", "@GROUP/7", "@GROUP/8", "@GROUP/9", "@COMMAND", "@CONTROL", "@NET", "@NTS",
    "@RESERVE/0", "@RESERVE/1", "@RESERVE/2", "@RESERVE/3", "@RESERVE/4", "@APRSIS", "@RAGCHEW", "@JS8",
    "@EMCOMM", "@ARES", "@MARS", "@AMRRON", "@RACES", "@RAYNET", "@RADAR", "@SKYWARN", "@CQ", "@HB",
    "@QSO", "@QSOPARTY", "@CONTEST", "@FIELDDAY", "@SOTA", "@IOTA", "@POTA", "@QRP", "@QRO",
  ].map((call, i) => [call, NBASECALL + 1 + i]),
);

const CQS: readonly string[] = ["CQ CQ CQ", "CQ DX", "CQ QRP", "CQ CONTEST", "CQ FIELD", "CQ FD", "CQ CQ", "CQ"];

// The directed commands by their number. Where two texts share a number, the
// one JS8Call shows is the first in its map's order (QMap::key).
const DIRECTED_CMDS: Readonly<Record<string, number>> = {
  " HEARTBEAT": -1, " HB": -1, " CQ": -1, " SNR?": 0, "?": 0, " DIT DIT": 1, " HEARING?": 3, " GRID?": 4,
  ">": 5, " STATUS?": 6, " STATUS": 7, " HEARING": 8, " MSG": 9, " MSG TO:": 10, " QUERY": 11,
  " QUERY MSGS": 12, " QUERY MSGS?": 12, " QUERY CALL": 13, " GRID": 15, " INFO?": 16, " INFO": 17,
  " FB": 18, " HW CPY?": 19, " SK": 20, " RR": 21, " QSL?": 22, " QSL": 23, " CMD": 24, " SNR": 25,
  " NO": 26, " YES": 27, " 73": 28, " NACK": 2, " ACK": 14, " HEARTBEAT SNR": 29, " AGN?": 30, "  ": 31, " ": 31,
};
const SNR_CMDS = new Set([25, 29]);

const CMD_TEXT: ReadonlyMap<number, string> = (() => {
  const out = new Map<number, string>();
  for (const key of Object.keys(DIRECTED_CMDS).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const value = DIRECTED_CMDS[key];
    if (!out.has(value)) out.set(value, key);
  }
  return out;
})();

const HUFF: Readonly<Record<string, string>> = {
  " ": "01", E: "100", T: "1101", A: "0011", O: "11111", I: "11100", N: "10111", S: "10100", H: "00011",
  R: "00000", D: "111011", L: "110011", C: "110001", U: "101101", M: "101011", W: "001011", F: "001001",
  G: "000101", Y: "000011", P: "1111011", B: "1111001", ".": "1110100", V: "1100101", K: "1100100",
  "-": "1100001", "+": "1100000", "?": "1011001", "!": "1011000", '"': "1010101", X: "1010100", "0": "0010101",
  J: "0010100", "1": "0010001", Q: "0010000", "2": "0001001", Z: "0001000", "3": "0000101", "5": "0000100",
  "4": "11110101", "9": "11110100", "8": "11110001", "6": "11110000", "7": "11101011", "/": "11101010",
};
const HUFF_KEYS = Object.keys(HUFF).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

// The 72 bits of a frame's 12 characters, most significant first: 64 and 8.
function unpack72(text: string): { value: bigint; rem: number } | null {
  let value = 0n;
  for (let i = 0; i < 10; i++) {
    const v = ALPHABET72.indexOf(text[i]);
    if (v < 0) return null;
    value |= BigInt(v) << BigInt(58 - 6 * i);
  }
  const high = ALPHABET72.indexOf(text[10]);
  const low = ALPHABET72.indexOf(text[11]);
  if (high < 0 || low < 0) return null;
  value |= BigInt(high >> 2);
  return { value, rem: ((high & 3) << 6) | low };
}

// `value` as `count` bits, most significant first.
function toBits(value: bigint | number, count: number): number[] {
  const v = BigInt(value);
  return Array.from({ length: count }, (_, i) => Number((v >> BigInt(count - 1 - i)) & 1n));
}

function fromBits(bits: readonly number[]): bigint {
  let v = 0n;
  for (const bit of bits) v = (v << 1n) | BigInt(bit);
  return v;
}

function frameBits(text: string): number[] | null {
  const packed = unpack72(text);
  return packed === null ? null : [...toBits(packed.value, 64), ...toBits(packed.rem, 8)];
}

function unpackAlphaNumeric50(packed: bigint): string {
  const word: string[] = new Array<string>(11);
  let p = packed;
  const take = (base: bigint): number => {
    const r = Number(p % base);
    p /= base;
    return r;
  };
  word[10] = ALPHANUMERIC[take(38n)];
  word[9] = ALPHANUMERIC[take(38n)];
  word[8] = ALPHANUMERIC[take(38n)];
  word[7] = take(2n) ? "/" : " ";
  word[6] = ALPHANUMERIC[take(38n)];
  word[5] = ALPHANUMERIC[take(38n)];
  word[4] = ALPHANUMERIC[take(38n)];
  word[3] = take(2n) ? "/" : " ";
  word[2] = ALPHANUMERIC[take(38n)];
  word[1] = ALPHANUMERIC[take(38n)];
  word[0] = ALPHANUMERIC[take(39n)] ?? "";
  return word.join("").replace(/ /g, "");
}

function unpackCallsign(value: number, portable: boolean): string {
  for (const [call, v] of Object.entries(BASECALLS)) if (v === value) return call;
  const word: string[] = new Array<string>(6);
  let v = value;
  word[5] = ALPHANUMERIC[(v % 27) + 10];
  v = Math.floor(v / 27);
  word[4] = ALPHANUMERIC[(v % 27) + 10];
  v = Math.floor(v / 27);
  word[3] = ALPHANUMERIC[(v % 27) + 10];
  v = Math.floor(v / 27);
  word[2] = ALPHANUMERIC[v % 10];
  v = Math.floor(v / 10);
  word[1] = ALPHANUMERIC[v % 36];
  v = Math.floor(v / 36);
  word[0] = ALPHANUMERIC[v] ?? "";
  let call = word.join("");
  if (call.startsWith("3D0")) call = `3DA0${call.slice(3)}`;
  if (call[0] === "Q" && call[1] >= "A" && call[1] <= "Z") call = `3X${call.slice(1)}`;
  if (portable) call = `${call.trim()}/P`;
  return call.trim();
}

// A grid number as its four-character locator ("" when out of range).
function unpackGrid(value: number): string {
  if (value > NBASEGRID) return "";
  const dlat = (value % 180) - 90;
  const dlong = Math.floor(value / 180) * 2 - 180 + 2;
  const nlong = Math.trunc((60 * (180 - dlong)) / 5);
  const nlat = Math.trunc((60 * (dlat + 90)) / 2.5);
  const lon1 = Math.trunc(nlong / 240);
  const lon2 = Math.trunc((nlong - 240 * lon1) / 24);
  const lat1 = Math.trunc(nlat / 240);
  const lat2 = Math.trunc((nlat - 240 * lat1) / 24);
  return `${String.fromCharCode(65 + lon1)}${String.fromCharCode(65 + lat1)}${lon2}${lat2}`;
}

function formatSnr(snr: number): string {
  if (snr < -60 || snr > 60) return "";
  const digits = String(Math.abs(snr)).padStart(2, "0");
  return `${snr >= 0 ? "+" : "-"}${digits}`;
}

function unpackCmd(value: number): { cmd: number; num: number } {
  if (value & (1 << 7)) return { cmd: value & (1 << 6) ? 29 : 25, num: value & ((1 << 6) - 1) };
  return { cmd: value & ((1 << 7) - 1), num: 0 };
}

// ---- The frame types

function unpackCompoundFrame(text: string): { call: string; type: number; num: number; bits3: number } | null {
  const bits = frameBits(text);
  if (bits === null) return null;
  const packed8 = Number(fromBits(bits.slice(64, 72)));
  const flag = Number(fromBits(bits.slice(0, 3)));
  if (flag === FRAME_DATA || flag === FRAME_DIRECTED) return null;
  const call = unpackAlphaNumeric50(fromBits(bits.slice(3, 53)));
  const packed11 = Number(fromBits(bits.slice(53, 64)));
  return { call, type: flag, num: (packed11 << 5) | (packed8 >> 3), bits3: packed8 & 7 };
}

function unpackDirected(text: string): string[] | null {
  const bits = frameBits(text);
  if (bits === null || Number(fromBits(bits.slice(0, 3))) !== FRAME_DIRECTED) return null;
  let extra = Number(fromBits(bits.slice(64, 72)));
  const from = unpackCallsign(Number(fromBits(bits.slice(3, 31))), ((extra >> 7) & 1) === 1);
  const to = unpackCallsign(Number(fromBits(bits.slice(31, 59))), ((extra >> 6) & 1) === 1);
  const cmdNumber = Number(fromBits(bits.slice(59, 64))) % 32;
  const cmd = CMD_TEXT.get(cmdNumber) ?? "";
  extra %= 64;
  const parts = [from, to, cmd];
  if (extra !== 0) parts.push(SNR_CMDS.has(cmdNumber) ? formatSnr(extra - 31) : String(extra - 31));
  return parts;
}

function huffDecode(bits: readonly number[]): string {
  let rest = bits.join("");
  let text = "";
  while (rest.length > 0) {
    let found = false;
    for (const key of HUFF_KEYS) {
      if (rest.startsWith(HUFF[key])) {
        text += key;
        rest = rest.slice(HUFF[key].length);
        found = true;
      }
    }
    if (!found) break;
  }
  return text;
}

// JSC: text compressed as indexes into a word list of 262144 entries
// (static/js8-words.json, built by web/scripts/js8-words.mjs).
export class Jsc {
  constructor(private readonly words: readonly string[]) {}

  decompress(bits: readonly number[]): string {
    const s = 7;
    const c = 16 - s;
    const base = [0, s];
    for (let k = 2; k < 8; k++) base.push(base[k - 1] + s * c ** (k - 1));
    const bytes: number[] = [];
    const separators: number[] = [];
    let i = 0;
    while (i + 4 <= bits.length) {
      const byte = Number(fromBits(bits.slice(i, i + 4)));
      bytes.push(byte);
      i += 4;
      if (byte < s) {
        if (bits.length - i > 0 && bits[i]) separators.push(bytes.length - 1);
        i += 1;
      }
    }
    let out = "";
    let start = 0;
    while (start < bytes.length) {
      let k = 0;
      let j = 0;
      while (start + k < bytes.length && bytes[start + k] >= s) {
        j = j * c + (bytes[start + k] - s);
        k++;
      }
      if (j >= this.words.length || start + k >= bytes.length) break;
      j = j * s + bytes[start + k] + base[k];
      if (j >= this.words.length) break;
      out += this.words[j];
      if (separators.length > 0 && separators[0] === start + k) {
        out += " ";
        separators.shift();
      }
      start += k + 1;
    }
    return out;
  }
}

function unpackData(text: string, jsc: Jsc): string {
  const all = frameBits(text);
  if (all === null || !all[0]) return "";
  const bits = all.slice(1);
  const compressed = bits[0] === 1;
  const n = bits.lastIndexOf(0);
  const payload = bits.slice(1, n);
  return compressed ? jsc.decompress(payload) : huffDecode(payload);
}

function unpackFastData(text: string, jsc: Jsc): string {
  const bits = frameBits(text);
  if (bits === null) return "";
  return jsc.decompress(bits.slice(0, bits.lastIndexOf(0)));
}

// ---- A frame as JS8Call shows it

export interface Js8Frame {
  type: FrameType;
  text: string; // as JS8Call writes it, e.g. "SP2EMW: @HB HEARTBEAT JO93 "
  from: string | null; // the sending callsign, when the frame names it
  to: string | null; // the callsign or group addressed, in a directed frame
  grid: string | null;
}

// The text of one frame (12 characters) with its 3 flag bits; the ways are
// tried in JS8Call's order, and a frame none of them reads is shown as it is.
export function unpackFrame(frame: string, flags: number, jsc: Jsc): Js8Frame {
  const raw: Js8Frame = { type: "unknown", text: frame, from: null, to: null, grid: null };
  const m = frame.trim();
  if (m.length < 12 || m.includes(" ")) return raw;
  const data = (flags & FLAG_DATA) === FLAG_DATA;
  if (data) {
    const text = unpackFastData(m, jsc);
    if (text !== "") return { ...raw, type: "data", text };
  } else {
    const text = unpackData(m, jsc);
    if (text !== "") return { ...raw, type: "data", text };
  }
  if (!data) {
    const hb = unpackCompoundFrame(m);
    if (hb !== null && hb.type === FRAME_HEARTBEAT) {
      const grid = unpackGrid(hb.num & ((1 << 15) - 1));
      const alt = (hb.num & (1 << 15)) !== 0;
      const what = alt ? `@ALLCALL ${CQS[hb.bits3] ?? ""}` : "@HB HEARTBEAT";
      return { type: "heartbeat", text: `${hb.call}: ${what} ${grid} `, from: hb.call, to: null, grid: grid || null };
    }
  }
  const compound = unpackCompoundFrame(m);
  if (compound !== null && !data && (compound.type === FRAME_COMPOUND || compound.type === FRAME_COMPOUND_DIRECTED)) {
    const extra: string[] = [];
    let grid: string | null = null;
    if (compound.num <= NBASEGRID) {
      grid = unpackGrid(compound.num);
      extra.push(` ${grid}`);
    } else if (NUSERGRID <= compound.num && compound.num < NMAXGRID) {
      const { cmd, num } = unpackCmd(compound.num - NUSERGRID);
      extra.push(CMD_TEXT.get(cmd) ?? "");
      if (SNR_CMDS.has(cmd)) extra.push(formatSnr(num - 31));
    }
    if (compound.type === FRAME_COMPOUND) {
      return { type: "compound", text: `${compound.call}: `, from: compound.call, to: null, grid };
    }
    return { type: "compound-directed", text: `${compound.call}${extra.join(" ")} `, from: compound.call, to: null, grid };
  }
  if (!data) {
    const parts = unpackDirected(m);
    if (parts !== null) {
      const text = parts.length === 3 || parts.length === 4 ? `${parts[0]}: ${parts[1]}${parts.slice(2).join(" ")} ` : parts.join("");
      return { type: "directed", text, from: parts[0], to: parts[1], grid: null };
    }
  }
  return raw;
}

// ---- Callsigns and groups in a message, for the list (owner's decision 2026-12-10)

export type Js8PartKind = "from" | "to" | "group" | "me" | null;

export interface Js8Part {
  text: string;
  kind: Js8PartKind;
  call: string | null; // what a click puts in "to"
}

const CALLSIGN = /^(?:[A-Z0-9]{1,4}\/)?[A-Z0-9]{0,3}[0-9][A-Z0-9]{0,4}(?:\/[A-Z0-9]{1,4})?$/;

function isCall(word: string): boolean {
  return CALLSIGN.test(word) && /[A-Z]/.test(word) && /[0-9]/.test(word);
}

function bare(call: string): string {
  return call.toUpperCase().replace(/\/P$/, "");
}

// A message as JS8Call writes it ("SENDER: TO TEXT") cut into parts: the
// sender, the station or group addressed, any other group, and this station's
// own callsign wherever it is; everything else is plain text.
export function messageParts(text: string, mycall: string): Js8Part[] {
  const parts: Js8Part[] = [];
  const me = bare(mycall);
  const colon = text.indexOf(":");
  const head = colon > 0 && isCall(text.slice(0, colon).trim()) ? colon : -1;
  let addressee = head >= 0; // the first word after "SENDER:" is the addressee
  for (const match of text.matchAll(/[^\s:]+|[\s:]+/g)) {
    const word = match[0];
    const start = match.index;
    if (/^[\s:]+$/.test(word)) {
      parts.push({ text: word, kind: null, call: null });
      continue;
    }
    const upper = word.toUpperCase();
    // A trailing "?" or "," is not part of the call ("SP2EMW?").
    const core = upper.replace(/[?,.!]+$/, "");
    const rest = word.slice(core.length);
    let kind: Js8PartKind = null;
    let call: string | null = null;
    if (head >= 0 && start < head) {
      kind = "from";
      call = core;
    } else if (core.startsWith("@") && core.length > 1) {
      kind = "group";
      call = core;
    } else if (addressee && isCall(core)) {
      kind = "to";
      call = core;
    }
    if (call !== null && bare(call) === me) kind = "me";
    else if (kind === null && isCall(core) && bare(core) === me) {
      kind = "me";
      call = core;
    }
    if (head >= 0 && start > head) addressee = false;
    if (kind === null) parts.push({ text: word, kind: null, call: null });
    else {
      parts.push({ text: word.slice(0, core.length), kind, call });
      if (rest !== "") parts.push({ text: rest, kind: null, call: null });
    }
  }
  // Neighbouring plain parts joined, for fewer elements.
  return parts.reduce<Js8Part[]>((out, part) => {
    const last = out[out.length - 1] as Js8Part | undefined;
    if (last !== undefined && last.kind === null && part.kind === null) last.text += part.text;
    else out.push({ ...part });
    return out;
  }, []);
}
