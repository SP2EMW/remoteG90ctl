// SPDX-License-Identifier: GPL-3.0-or-later
//
// EmComm messages as they go on the air by a digital mode, and back
// (decisions.md D69). Pure functions; nothing here transmits.
//
// RTTY has neither "=" nor "+", the separators of the IARU procedure, so "BT"
// and "AR" go as words on lines of their own. JS8 has both: a message goes in
// one line, as a MSG to a station. PSK (D75) goes as RTTY, but with "=" and
// "+": it carries all of ASCII.

import { missing, type Content, type Template } from "./emcomm.js";
import { isMailGroup, withoutChecksum } from "./js8-mailbox.js";
import { PSK_BAUD, type PskSpeed, VARICODE } from "./psk.js";

// Letters and signs a mode has no code for, and what goes instead; accents
// (ą, é, ü) are taken off by decomposition.
const INSTEAD: Readonly<Record<string, string>> = {
  Ł: "L", Đ: "D", Ø: "O", Æ: "AE", Œ: "OE", ß: "SS", Þ: "TH", ı: "I",
  "„": '"', "”": '"', "“": '"', "«": '"', "»": '"', "’": "'", "‘": "'", "‚": ",",
  "–": "-", "—": "-", "−": "-", "…": "...", "\u00a0": " ", "\t": " ",
};

export interface Plain {
  text: string; // capitals, only what the mode carries
  changed: string[]; // "ł → L", each once
  unknown: string[]; // signs with nothing to send for them
}

// `carries`: whether the mode has a code for a (capital) character.
export function toPlain(text: string, carries: (char: string) => boolean): Plain {
  let out = "";
  const changed = new Set<string>();
  const unknown = new Set<string>();
  for (const char of text.normalize("NFC").replace(/\r\n?/g, "\n")) {
    const upper = char.toUpperCase();
    if (char === "\n" || (upper.length === 1 && carries(upper))) {
      out += upper;
      continue;
    }
    const instead =
      INSTEAD[char] ?? [...upper].map((c) => INSTEAD[c] ?? c.normalize("NFD").replace(/\p{M}/gu, "")).join("");
    if (instead !== "" && [...instead].every(carries)) {
      out += instead;
      changed.add(`${char} → ${instead}`);
    } else unknown.add(char);
  }
  return { text: out, changed: [...changed], unknown: [...unknown] };
}

const EXERCISE: Readonly<Record<Template, string>> = {
  international: "EXERCISE",
  polish: "CWICZENIA",
};
const RTTY_LINE = 68; // printers and windows of 69 columns and more

// "NR 7 R SP1ABC 7 LODZ 1916 2026-12-14": what is there, in the order of
// the procedure.
export function preamble(c: Content): string {
  if (c.form === "free") return "";
  // The procedure spells out "emergency"; the Polish versions write E.
  const precedence = c.precedence === "E" && c.template === "international" ? "EMERGENCY" : c.precedence;
  const parts =
    c.form === "full"
      ? [c.number, precedence, c.origin, c.check, c.place, c.time, c.date]
      : [c.number, c.origin, c.time];
  const [number, ...rest] = parts.map((p) => (p === null ? "" : String(p)));
  return [number === "" ? "" : `NR ${number}`, ...rest].filter((p) => p !== "").join(" ");
}

// Lines of at most RTTY_LINE characters, broken at spaces: no word changes.
function wrap(text: string): string {
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    let now = "";
    for (const word of line.split(/\s+/).filter((w) => w !== "")) {
      if (now !== "" && now.length + 1 + word.length > RTTY_LINE) {
        lines.push(now);
        now = word;
      } else now = now === "" ? word : `${now} ${word}`;
    }
    if (now !== "") lines.push(now);
  }
  return lines.join("\n");
}

// The parts after the preamble, with `mark` between them and `end` after the
// last. Free text alone needs neither; its address and signature go too when
// they are filled in (owner's report 2026-12-13: they were left out).
function bodyParts(c: Content, mark: string, end: string): string[] {
  if (c.form !== "free") return [preamble(c), mark, c.address, mark, c.text, ...(c.signature === "" ? [] : [mark, c.signature]), end];
  const filled = [c.address, c.text, c.signature].filter((part) => part !== "");
  return filled.length < 2 ? filled : [...filled.flatMap((part, i) => (i === 0 ? [part] : [mark, part])), end];
}

// The whole RTTY transmission, as it is written (toPlain makes it Baudot's).
export function rttyMessage(c: Content, me: string, to: string): string {
  const calls = `${to} DE ${me}`;
  // Three times: RTTY corrects no errors, and it takes only seconds.
  const word = EXERCISE[c.template];
  const exercise = c.exercise ? [`${word} ${word} ${word}`] : [];
  const body = bodyParts(c, "BT", "AR");
  return `\n${[calls, ...exercise, ...body, ...exercise, `${calls} K`].map(wrap).join("\n")}\n`;
}

// The whole PSK transmission (D75): as RTTY, with the procedure's own "=" and "+".
export function pskMessage(c: Content, me: string, to: string): string {
  const calls = `${to} DE ${me}`;
  const word = EXERCISE[c.template];
  const exercise = c.exercise ? [`${word} ${word} ${word}`] : [];
  const body = bodyParts(c, "=", "+");
  return `\n${[calls, ...exercise, ...body, ...exercise, `${calls} K`].map(wrap).join("\n")}\n`;
}

// The message as JS8 sends it, after the calls: one line, the procedure's own
// separators. An exercise says so once before and once after it (owner's
// decision 2026-12-13): every word costs time, and MSG has a checksum.
export function js8Message(c: Content): string {
  const exercise = c.exercise ? [EXERCISE[c.template]] : [];
  return ["MSG", ...exercise, ...bodyParts(c, "=", "+"), ...exercise].join(" ").replace(/\s+/g, " ").trim();
}

// Why a message cannot go to `to`, or "" when it can: a station, or in JS8
// also a group, whose stations keep a MSG to it (owner's decision 2026-12-13).
// Not @ALLCALL and the like: nobody keeps those.
export function wrongAddressee(to: string, js8: boolean): string {
  if (!to.startsWith("@")) return /^(?=.*[0-9A-Z])[A-Z0-9/]{1,20}$/.test(to) ? "" : "To which station? Type its callsign.";
  if (!js8) return "RTTY and PSK have no groups: type the callsign of a station.";
  return isMailGroup(to) ? "" : `${to}: no station keeps a message to this group. Type a callsign, or a group such as @R1EMCOR.`;
}

// Whether JS8 has a code for a capital letter, a figure or a sign.
export function carriesJs8(char: string): boolean {
  return /^[ -`{-~]$/.test(char);
}

// What in a message JS8 would take for something else, or "".
export function js8Clash(c: Content): string {
  if (c.form === "free") {
    // "MSG TO:" is JS8Call's command to keep mail for another station.
    const first = c.address === "" ? c.text : c.address;
    if (!c.exercise && /^\s*TO:/i.test(first)) return "a text beginning with “TO:” is taken as mail for another station";
    if (c.address === "" && c.signature === "") return "";
  }
  const alone = [c.form === "full" ? c.place : "", c.address, c.text, c.signature].some((part) => /(?:^|\s)[=+](?=\s|$)/.test(part));
  return alone ? "“=” or “+” standing alone separates the parts of a message" : "";
}

// The same for PSK: "=" or "+" standing alone separates the parts (as JS8).
export function pskClash(c: Content): string {
  if (c.form === "free" && c.address === "" && c.signature === "") return "";
  const alone = [c.form === "full" ? c.place : "", c.address, c.text, c.signature].some((part) => /(?:^|\s)[=+](?=\s|$)/.test(part));
  return alone ? "“=” or “+” standing alone separates the parts of a message" : "";
}

// The same for RTTY, whose separators are the words BT and AR.
export function rttyClash(c: Content): string {
  if (c.form === "free" && c.address === "" && c.signature === "") return "";
  const alone = [c.form === "full" ? c.place : "", c.address, c.text, c.signature].some((part) => /(?:^|\s)(?:BT|AR)(?=\s|$)/i.test(part));
  return alone ? "“BT” or “AR” as a word of its own separates the parts of a message" : "";
}

// Seconds the transmitter is keyed for a JS8 message: each frame is a lease of
// its own, from a little before its period to a little after its signal.
const JS8_KEYED_EXTRA_S = 0.8;
export function js8Seconds(frames: number, frameS: number, startDelayS: number): number {
  return frames * (frameS + startDelayS + JS8_KEYED_EXTRA_S);
}

const BAUD = 45.45;
const BITS = 7.5; // start, 5 data, 1.5 stop

// Seconds on the air of plain text, as the server keys it (rtty_tx.py): 0.3 s
// of mark, two LTRS, the characters with their shifts, 0.2 s of mark.
export function rttySeconds(text: string): number {
  let codes = 2;
  let figures = false;
  for (const char of text) {
    if (char === "\n") codes += 2;
    else if (char === " ") {
      codes += 1;
      figures = false;
    } else {
      const figure = !(char >= "A" && char <= "Z");
      codes += figure === figures ? 1 : 2;
      figures = figure;
    }
  }
  return 0.5 + (codes * BITS) / BAUD;
}

// Seconds on the air of plain text by PSK, as the server keys it (psk_tx.py):
// a rising symbol, about 1 s of reversals, each character's code and two 0 bits (a
// new line is CR LF), 16 symbols of plain tone and a falling one.
export function pskSeconds(text: string, speed: PskSpeed): number {
  const baud = PSK_BAUD[speed];
  let bits = 0;
  for (const char of text) {
    if (char === "\n") bits += VARICODE[13].length + VARICODE[10].length + 4;
    else bits += (VARICODE[char.charCodeAt(0)] ?? "").length + 2;
  }
  const lead = speed === 31 ? 31 : 62; // round(1 s), as Python rounds 62.5
  return (1 + lead + bits + 16 + 1) / baud;
}

// Why a message of ours cannot go yet, or "" when it can.
export function notReady(c: Content, ours: boolean): string {
  if (c.text === "") return "the text is empty";
  const lacks = ours ? missing(c) : [];
  return lacks.length === 0 ? "" : `it still needs: ${lacks.join(", ")}`;
}

export interface Received {
  content: Partial<Content> & { text: string };
  station: string; // who sent it, "" when the text does not say
  checksum: boolean | null; // a JS8 MSG's: whether it matches; null: none to check
}

// A message as received by a digital mode, put into the fields as far as it
// can be told. The operator checks it against what was received: noise makes
// any of it wrong. Nothing is thrown away: without the separators the whole
// text is the text, and what is not understood of the preamble goes to the
// place of origin.
export function readReceived(raw: string): Received {
  let text = raw.replace(/\r/g, "").trim();
  // "SP1ABC: DL1ABC MSG text checksum", as the JS8 window shows it.
  const js8 = /(?:^|\s)([A-Z0-9/]{3,12}): @?[A-Z0-9/]{3,12} MSG\s+(\S.*)$/s.exec(text);
  let checksum: boolean | null = null;
  if (js8 !== null) {
    const whole = withoutChecksum(js8[2].replace(/\s+/g, " "));
    checksum = whole !== null;
    text = whole ?? js8[2];
  }
  const calls = /\b[A-Z0-9/]{3,12} DE ([A-Z0-9/]*\d[A-Z0-9/]*[A-Z])\b/.exec(text);
  const station = js8?.[1] ?? calls?.[1] ?? "";
  const start = text.search(/\bNR\s*\d/);
  const message = start < 0 ? text : text.slice(start);
  const end = messageEnd(message);
  // The mark of an exercise: repeated (RTTY), or once outside the message
  // (JS8). Once inside, it is only a word of the text.
  const around = start < 0 ? null : /\b(EXERCISE|CWICZENIA)\b/.exec(text.slice(0, start)) ?? (end < 0 ? null : /^\s*(?:AR|\+)\s+(EXERCISE|CWICZENIA)\b/.exec(message.slice(end)));
  const framed = start < 0 && js8 !== null ? /^(EXERCISE|CWICZENIA) (.*) \1$/s.exec(text) : null;
  if (framed !== null) text = framed[2];
  const mark = (/\b(EXERCISE|CWICZENIA)\s+\1\b/.exec(text) ?? around ?? framed)?.[1];
  const common = { exercise: mark !== undefined, ...(mark === "CWICZENIA" ? { template: "polish" as const } : {}) };
  const parts = (end < 0 ? message : message.slice(0, end))
    .split(/(?:^|\s)(?:BT|=)(?=\s|$)/)
    .map((p) => p.replace(/\s+/g, " ").trim());
  if (start < 0) {
    // Without a preamble: address, text and signature can be told apart only
    // when all three are there; the calls and the mark of an exercise before
    // the address are not a part of it.
    const from = js8 === null && calls !== null ? text.slice(calls.index + calls[0].length) : text;
    const stop = messageEnd(from);
    const three = stop < 0 ? [] : from.slice(0, stop).split(/(?:^|\s)(?:BT|=)(?=\s|$)/).map((p) => p.replace(/\s+/g, " ").trim());
    if (three.length === 3) {
      const address = three[0].replace(/^(?:(?:EXERCISE|CWICZENIA) ?){3}/, "");
      return { content: { ...common, form: "free", address, text: three[1], signature: three[2] }, station, checksum };
    }
  }
  if (start < 0 || parts.length < 3) return { content: { ...common, form: "free", text }, station, checksum };
  const [head, address, body, ...signature] = parts;
  const words = head.replace(/^NR\s*/, "").split(" ");
  const take = (test: RegExp, from = 0): string => {
    const i = words.findIndex((w, at) => at >= from && test.test(w));
    return i < 0 ? "" : words.splice(i, 1)[0];
  };
  const number = take(/^\d{1,5}$/);
  const date = take(/^\d{4}-\d{2}-\d{2}$/);
  const precedence = take(/^(E|P|R|EMERGENCY)$/);
  const origin = take(/^(?=.*[A-Z])(?=.*\d)[A-Z0-9/]{3,20}$/);
  const last = words.length - 1;
  const time = last >= 0 && /^([01]\d|2[0-3])[0-5]\d$/.test(words[last]) ? (words.pop() ?? "") : "";
  const check = words.length > 0 && /^\d{1,3}$/.test(words[0]) ? (words.shift() ?? "") : "";
  const full = precedence !== "" || check !== "" || date !== "" || words.length > 0;
  return {
    content: {
      ...common,
      form: full ? "full" : "quick",
      number: number === "" ? null : Number(number),
      precedence: precedence === "" ? "" : precedence[0],
      origin,
      check: check === "" ? null : Number(check),
      place: words.join(" "),
      time,
      date,
      address,
      text: body,
      signature: signature.join(" "),
    },
    station,
    checksum,
  };
}

// Where "+" or AR ends a message, -1 when nothing does. AR may also be a word
// of the text: the end is the one with nothing after it but the mark of an
// exercise or the calls; without such a one (noise after it), the last.
function messageEnd(text: string): number {
  const ends = [...text.matchAll(/(?:^|\s)(?:AR|\+)(?=\s|$)/g)];
  const proper = ends.find((m) => /^\s*(?:$|EXERCISE\b|CWICZENIA\b|K\b|SK\b|[A-Z0-9/]{3,20} DE )/.test(text.slice(m.index + m[0].length)));
  return (proper ?? ends[ends.length - 1])?.index ?? -1;
}

// Where a message's preamble begins: "NR 4 R SP1ABC" or "NR 4 SP1ABC" rather
// than the "NR 5" of an address, and rather at the beginning of a line.
const NUMBERED = [
  /(?<=^|\n)[^\S\n]*NR\s*\d+\s+(?:(?:E|P|R|EMERGENCY)\s|[A-Z0-9/]*\d[A-Z0-9/]*[A-Z]\b)/g,
  /\bNR\s*\d+\s+(?:(?:E|P|R|EMERGENCY)\s|[A-Z0-9/]*\d[A-Z0-9/]*[A-Z]\b)/g,
  /\bNR\s*\d/g,
];

// The last of several texts that is a message, else one with a number at all.
export function lastNumbered(texts: readonly string[]): string {
  for (const pattern of NUMBERED.slice(1)) {
    const found = texts.filter((t) => t.search(pattern) >= 0);
    if (found.length > 0) return found[found.length - 1].trim();
  }
  return "";
}

// The last message in a stretch of received text: from its "NR" on, with the
// line of the calls before it when there is one; "" when there is none.
export function lastMessage(text: string): string {
  const starts = NUMBERED.map((pattern) => [...text.matchAll(pattern)]).find((found) => found.length > 0) ?? [];
  const last = starts[starts.length - 1]?.index;
  if (last === undefined) return "";
  const before = text.slice(0, last);
  const heard = [...before.matchAll(/\b[A-Z0-9/]{3,12} DE [A-Z0-9/]{3,12}\b/g)];
  const calls = heard[heard.length - 1]?.index;
  const near = calls !== undefined && before.length - calls < 200 ? calls : last;
  return text.slice(near, last + 3000).trim();
}
