// SPDX-License-Identifier: GPL-3.0-or-later
//
// EmComm messages as they go on the air by a digital mode, and back
// (decisions.md D69). Pure functions; nothing here transmits.
//
// RTTY has neither "=" nor "+", the separators of the IARU procedure, so "BT"
// and "AR" go as words on lines of their own.

import { missing, type Content, type Template } from "./emcomm.js";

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
  international: "EXERCISE EXERCISE EXERCISE",
  polish: "CWICZENIA CWICZENIA CWICZENIA",
};
const RTTY_LINE = 68; // printers and windows of 69 columns and more

// "NR 4 R SP1ABC 7 BYDGOSZCZ 1820 2026-12-13": what is there, in the order of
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

// The whole RTTY transmission, as it is written (toPlain makes it Baudot's).
export function rttyMessage(c: Content, me: string, to: string): string {
  const calls = `${to} DE ${me}`;
  const exercise = c.exercise ? [EXERCISE[c.template]] : [];
  const body =
    c.form === "free"
      ? [c.text]
      : [preamble(c), "BT", c.address, "BT", c.text, ...(c.signature === "" ? [] : ["BT", c.signature]), "AR"];
  return `\n${[calls, ...exercise, ...body, ...exercise, `${calls} K`].map(wrap).join("\n")}\n`;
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

// Why a message of ours cannot go yet, or "" when it can.
export function notReady(c: Content, ours: boolean): string {
  if (c.text === "") return "the text is empty";
  const lacks = ours ? missing(c) : [];
  return lacks.length === 0 ? "" : `it still needs: ${lacks.join(", ")}`;
}

export interface Received {
  content: Partial<Content> & { text: string };
  station: string; // who sent it, "" when the text does not say
}

// A message as received by a digital mode, put into the fields as far as it
// can be told. The operator checks it against what was received: noise makes
// any of it wrong. Nothing is thrown away: without the separators the whole
// text is the text, and what is not understood of the preamble goes to the
// place of origin.
export function readReceived(raw: string): Received {
  const text = raw.replace(/\r/g, "").trim();
  const calls = /\b[A-Z0-9/]{3,12} DE ([A-Z0-9/]*\d[A-Z0-9/]*[A-Z])\b/.exec(text);
  const station = calls?.[1] ?? "";
  const exercise = /\b(EXERCISE|CWICZENIA)\s+\1\b/.test(text);
  const polish = /\bCWICZENIA\s+CWICZENIA\b/.test(text);
  const common = { exercise, ...(polish ? { template: "polish" as const } : {}) };
  const start = text.search(/\bNR\s*\d/);
  const message = start < 0 ? text : text.slice(start);
  // "+" or AR ends it; AR only as a word of its own.
  const end = message.search(/(?:^|\s)(?:AR|\+)(?=\s|$)/);
  const parts = (end < 0 ? message : message.slice(0, end))
    .split(/(?:^|\s)(?:BT|=)(?=\s|$)/)
    .map((p) => p.replace(/\s+/g, " ").trim());
  if (start < 0 || parts.length < 3) return { content: { ...common, form: "free", text }, station };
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
  };
}

// The last message in a stretch of received text: from its "NR" on, with the
// line of the calls before it when there is one; "" when there is none.
export function lastMessage(text: string): string {
  const starts = [...text.matchAll(/\bNR\s*\d/g)];
  const last = starts[starts.length - 1]?.index;
  if (last === undefined) return "";
  const before = text.slice(0, last);
  const heard = [...before.matchAll(/\b[A-Z0-9/]{3,12} DE [A-Z0-9/]{3,12}\b/g)];
  const calls = heard[heard.length - 1]?.index;
  const near = calls !== undefined && before.length - calls < 200 ? calls : last;
  return text.slice(near, last + 3000).trim();
}
