// SPDX-License-Identifier: GPL-3.0-or-later
//
// EmComm messages (decisions.md D69): the form of the IARU HF International
// Emergency Operating Procedure, the words to say when a message is read by
// voice, and the spelling alphabets. Pure functions; emcomm-view.ts shows
// them. Nothing here transmits.

import { tuneFor } from "./cluster.js";

export type Form = "full" | "quick" | "free";
export type Template = "international" | "polish";

// As the server keeps it (docs/server-protocol.md, "EmComm message log").
export interface Content {
  form: Form;
  template: Template;
  exercise: boolean;
  number: number | null;
  precedence: string; // "E", "P", "R" or ""
  origin: string;
  check: number | null;
  place: string;
  time: string; // HHMM, UTC
  date: string; // YYYY-MM-DD, UTC
  address: string;
  text: string;
  signature: string;
}

export interface LogEvent {
  state: string;
  at: number; // UTC seconds
  account: string;
  station: string;
  freq_hz: number | null;
  mode: string;
  note: string;
}

export interface Message {
  id: number;
  direction: "received" | "sent";
  account: string;
  created: number;
  state: string;
  versions: number;
  content: Content;
  words: number;
  check_ok: boolean | null;
  last_event: LogEvent | null;
  history?: { n: number; at: number; account: string; content: Content }[];
  events?: LogEvent[];
}

// The check: the words of the text as divided by spaces, as the server counts
// them (server/emcomm.py count_words).
export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => w !== "").length;
}

const SPELLING: Readonly<Record<Template, { letters: string; digits: string; slash: string; hyphen: string }>> = {
  international: {
    letters:
      "Alfa Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett Kilo Lima Mike November Oscar Papa Quebec " +
      "Romeo Sierra Tango Uniform Victor Whiskey X-ray Yankee Zulu",
    digits: "zero one two three four five six seven eight nine",
    slash: "stroke",
    hyphen: "hyphen",
  },
  polish: {
    letters:
      "Adam Barbara Celina Dorota Ewa Franciszek Grażyna Henryk Irena Jadwiga Karol Ludwik Maria Natalia Olga " +
      "Paweł Quebec Roman Stanisław Tadeusz Urszula Violetta Wanda Xawery Ypsylon Zygmunt",
    digits: "zero jeden dwa trzy cztery pięć sześć siedem osiem dziewięć",
    slash: "łamane",
    hyphen: "łącznik",
  },
};

// "A", "Alfa", "Adam" and so on, then the figures: both alphabets side by side.
export function spellingTable(): string[][] {
  const { international, polish } = SPELLING;
  const column = (signs: string, a: string, b: string): string[][] => {
    const [first, second] = [a.split(" "), b.split(" ")];
    return [...signs].map((sign, i) => [sign, first[i], second[i]]);
  };
  return [
    ...column("ABCDEFGHIJKLMNOPQRSTUVWXYZ", international.letters, polish.letters),
    ...column("0123456789", international.digits, polish.digits),
    ["/", international.slash, polish.slash],
  ];
}

// A letter without its marks: ą is spelled as a, ł as l.
function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L");
}

// "SP1A" -> "Sierra Papa one Alfa"; what has no name (a comma) is left out.
export function spell(text: string, template: Template): string {
  const table = SPELLING[template];
  const letters = table.letters.split(" ");
  const digits = table.digits.split(" ");
  const said: string[] = [];
  for (const char of plain(text).toUpperCase()) {
    if (char >= "A" && char <= "Z") said.push(letters[char.charCodeAt(0) - 65]);
    else if (char >= "0" && char <= "9") said.push(digits[Number(char)]);
    else if (char === "/") said.push(table.slash);
    else if (char === "-") said.push(table.hyphen);
  }
  return said.join(" ");
}

// The words said around the parts. Polish: after the procedure as EmCom
// Polska and the Polish translation have it, in our own words.
export const PHRASES = {
  international: {
    begin: "message begins",
    exercise: "exercise, exercise, exercise",
    number: "number",
    precedence: "precedence",
    E: "emergency",
    P: "priority",
    R: "routine",
    origin: "station of origin",
    check: "check",
    place: "place",
    time: "time, UTC",
    date: "date",
    address: "address",
    text: "text",
    signature: "signature",
    end: "message ends, over",
  },
  polish: {
    begin: "nadaję wiadomość",
    exercise: "ćwiczenia, ćwiczenia, ćwiczenia",
    number: "numer",
    precedence: "ważność",
    E: "alarmowa",
    P: "pilna",
    R: "zwykła",
    origin: "stacja nadania",
    check: "liczba słów",
    place: "miejsce",
    time: "czas UTC",
    date: "data",
    address: "adresat",
    text: "tekst",
    signature: "podpis",
    end: "koniec wiadomości, odbiór",
  },
} as const;

// One step of reading: what to say first, what to read, and its spelling.
export interface Part {
  say: string;
  words: string; // "" for a phrase alone
  spelled: string; // "" when it is read as words
}

const CHUNK_WORDS = 8;

// The text in pieces that can be read and written down at once: up to the
// next "stop" or "X", at a new line, or after CHUNK_WORDS words.
export function chunks(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    let piece: string[] = [];
    const done = (): void => {
      if (piece.length > 0) out.push(piece.join(" "));
      piece = [];
    };
    for (const word of line.split(/\s+/).filter((w) => w !== "")) {
      piece.push(word);
      if (/^(stop|x)$/i.test(word) || piece.length >= CHUNK_WORDS) done();
    }
    done();
  }
  return out;
}

// The whole message in the order it is read. An empty field is left out: what
// was not received cannot be read.
export function readingParts(content: Content): Part[] {
  const t = content.template;
  const phrase = PHRASES[t];
  const parts: Part[] = [];
  const add = (say: string, words: string, spelled = ""): void => {
    if (words !== "") parts.push({ say, words, spelled });
  };
  const alone = (say: string): void => void parts.push({ say, words: "", spelled: "" });
  if (content.exercise) alone(phrase.exercise);
  alone(phrase.begin);
  if (content.form !== "free") {
    const number = content.number === null ? "" : String(content.number);
    add(phrase.number, number, spell(number, t));
    if (content.form === "full" && (content.precedence === "E" || content.precedence === "P" || content.precedence === "R")) {
      add(phrase.precedence, phrase[content.precedence]);
    }
    add(phrase.origin, content.origin, spell(content.origin, t));
    if (content.form === "full") {
      const check = content.check === null ? "" : String(content.check);
      add(phrase.check, check, spell(check, t));
      add(phrase.place, content.place);
    }
    add(phrase.time, content.time, spell(content.time, t));
    if (content.form === "full") add(phrase.date, content.date);
  }
  for (const [say, value] of [
    [phrase.address, content.address],
    [phrase.text, content.text],
    [phrase.signature, content.signature],
  ] as const) {
    chunks(value).forEach((piece, i) => add(i === 0 ? say : "", piece));
  }
  if (content.exercise) alone(phrase.exercise);
  alone(phrase.end);
  return parts;
}

// What is still empty in a message of ours, as the server asks for it
// (server/emcomm.py missing_fields); the number is given by the server.
export function missing(content: Content): string[] {
  const needed: Record<Form, (keyof Content)[]> = {
    full: ["precedence", "origin", "place", "time", "date", "address", "text", "signature"],
    quick: ["origin", "time", "address", "text"],
    free: ["text"],
  };
  return needed[content.form].filter((name) => content[name] === "" || content[name] === null);
}

export const STATE_NAMES: Readonly<Record<string, string>> = {
  draft: "draft",
  sent: "sent",
  interrupted: "interrupted",
  confirmed: "confirmed",
  undelivered: "not delivered",
  received: "received",
  passed_on: "passed on",
  delivered: "delivered",
};

export function utc(at: number): string {
  return new Date(at * 1000).toISOString().slice(0, 16).replace("T", " ");
}

// One message to print, with its history.
export function printable(message: Message): string {
  const c = message.content;
  const preamble = [
    c.number === null ? "" : `NR ${c.number}`,
    c.precedence,
    c.origin,
    c.check === null ? "" : String(c.check),
    c.place,
    c.time,
    c.date,
  ].filter((p) => p !== "");
  const lines = [
    ...(c.exercise ? ["*** EXERCISE ***"] : []),
    `EmComm message ${message.direction}, ${STATE_NAMES[message.state] ?? message.state}`,
    "",
    preamble.join("  "),
    "",
    ...(c.address === "" ? [] : ["To:", c.address, ""]),
    c.text,
    "",
    ...(c.signature === "" ? [] : ["Signed:", c.signature, ""]),
    ...(message.check_ok === false ? [`CHECK DOES NOT AGREE: ${message.words} words, check ${String(c.check)}`, ""] : []),
    ...(message.versions > 1 ? [`Corrected: version ${message.versions}`] : []),
    ...(message.events ?? []).map(eventLine),
    ...(c.exercise ? ["", "*** EXERCISE ***"] : []),
  ];
  return lines.join("\n");
}

export function eventLine(event: LogEvent): string {
  const details = [
    event.station,
    event.freq_hz === null ? "" : `${event.freq_hz / 1000} kHz`,
    event.mode,
    event.note,
    `by ${event.account}`,
  ].filter((d) => d !== "");
  return `${utc(event.at)} UTC  ${STATE_NAMES[event.state] ?? event.state}: ${details.join(", ")}`;
}

// A frequency typed in kHz ("3760", "7,110.5" is refused) to Hz; null: empty.
export function parseKhz(text: string): number | null | undefined {
  const typed = text.trim().replace(",", ".");
  if (typed === "") return null;
  const khz = Number(typed);
  return Number.isFinite(khz) && khz > 0 ? Math.round(khz * 1000) : undefined;
}

// "2026-12-13 10:05" (UTC) to seconds; undefined when it is no time.
export function parseUtc(text: string): number | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):?(\d{2})$/.exec(text.trim());
  if (m === null) return undefined;
  const ms = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`);
  return Number.isNaN(ms) || utc(ms / 1000) !== `${m[1]} ${m[2]}:${m[3]}` ? undefined : ms / 1000;
}

// A request is one line of at most 4096 bytes for the server; a longer one
// would break the connection, with a transmission on it.
export const MAX_REQUEST_BYTES = 4000;

export function requestBytes(fields: object): number {
  return new TextEncoder().encode(JSON.stringify(fields)).length + 80; // v, id, type
}

// The radio's U-D and L-D are USB and LSB with the audio through the DE-19:
// on the air, and for anyone who reads the log, plain USB and LSB (owner's
// decision 2026-12-13).
export function onAirMode(mode: string | null): string {
  return mode === "U-D" ? "USB" : mode === "L-D" ? "LSB" : (mode ?? "");
}

// How far this device's clock is from the server's, seconds (positive: it is
// behind): the answer was made between sending the request and hearing it.
export function clockOffset(serverS: number, askedMs: number, heardMs: number): number {
  return serverS - (askedMs + heardMs) / 2000;
}

const CLOCK_WARN_S = 5;

// What the operator has to know about the clocks, or "". offset: null until
// the server has answered; the time shown is then this device's.
export function clockNote(offset: number | null, synchronized: unknown): string {
  if (offset === null) return "by this device's clock";
  const notes: string[] = [];
  if (synchronized !== true) notes.push("the server's clock is not synchronised: check the time");
  const off = Math.abs(offset);
  if (off > CLOCK_WARN_S) {
    const by = off < 120 ? `${Math.round(off)} s` : off < 7200 ? `${Math.round(off / 60)} min` : `${Math.round(off / 3600)} h`;
    notes.push(`this device's clock is ${by} ${offset > 0 ? "behind" : "ahead"}; the server's is used`);
  }
  return notes.join("; ");
}

// An emergency frequency: one of the IARU's centres, or the station's own.
export type FrequencyMode = "SSB" | "CW" | "RTTY" | "PSK" | "JS8";

export interface Frequency {
  id: number | null; // null: built in
  freq_hz: number;
  mode: FrequencyMode;
  name: string;
  source: string;
}

// An emergency frequency on the scale and over the spectrum: to be seen, not
// clicked. spanHz: how far around it the traffic may be, 0 for an exact one.
export interface EmergencyMark {
  hz: number;
  spanHz: number;
  text: string;
  title: string;
}

// The marks of an answer to emcomm_frequencies: the IARU's centres for the
// region and the station's own list.
export function emergencyMarks(answer: Record<string, unknown>): EmergencyMark[] {
  const khz = (hz: number): string => `${hz / 1000} kHz`;
  const spanHz = Number(answer.span_hz) || 0;
  const iaru = Array.isArray(answer.iaru) ? (answer.iaru as number[]) : [];
  const own = Array.isArray(answer.station) ? (answer.station as Frequency[]) : [];
  return [
    ...iaru.map((hz) => ({ hz, spanHz, text: "EmComm", title: `IARU emergency centre of activity ${khz(hz)}, ±${spanHz / 1000} kHz` })),
    ...own.map((f) => ({ hz: f.freq_hz, spanHz: 0, text: f.name, title: `${f.name}: ${khz(f.freq_hz)} ${shownMode(f)} (${f.source})` })),
  ].sort((a, b) => a.hz - b.hz);
}

// What the marks say at a frequency, `nearHz` either side of an exact one.
export function emergencyAt(marks: readonly EmergencyMark[], hz: number, nearHz: number): string {
  return marks
    .filter((m) => Math.abs(m.hz - hz) <= Math.max(m.spanHz, nearHz))
    .map((m) => m.title)
    .join("; ");
}

// Where "Set radio" puts the radio (D64 point 12): voice on the frequency itself
// in L-D below 10 MHz and U-D above, on 60 m in U-D (USB is used there); JS8 on its dial in U-D; CW and RTTY as a
// spot of the DX cluster, so that the signal is heard at the usual tone; PSK
// in U-D (D75) with the signal on the tone set in its window.
export function tuneTarget(f: Pick<Frequency, "freq_hz" | "mode">, rttyMarkHz: number, pskToneHz: number): { hz: number; mode: string } {
  if (f.mode === "PSK") return { hz: f.freq_hz - pskToneHz, mode: "U-D" };
  const on60m = f.freq_hz >= 5_000_000 && f.freq_hz < 6_000_000;
  if (f.mode === "JS8" || (f.mode === "SSB" && on60m)) return { hz: f.freq_hz, mode: "U-D" };
  return tuneFor({ freq_khz: f.freq_hz / 1000 }, f.mode, { FT8: [], FT4: [] }, rttyMarkHz);
}

// As the list shows it: the sideband the others use.
export function shownMode(f: Pick<Frequency, "freq_hz" | "mode">): string {
  return f.mode === "SSB" ? onAirMode(tuneTarget(f, 0, 0).mode) : f.mode;
}

// The radio within the span of a centre of activity (or of an own frequency).
export function isNear(radioHz: number | null, hz: number, spanHz: number): boolean {
  return radioHz !== null && Math.abs(radioHz - hz) <= spanHz;
}
