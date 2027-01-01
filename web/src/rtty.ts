// SPDX-License-Identifier: GPL-3.0-or-later
//
// RTTY reception (decisions.md D61): 45.45 baud, 170 Hz shift, Baudot (ITA2
// with the US figures, as amateurs use them). Pure code, no browser APIs: the
// page feeds it the received audio before any processing (as FT8, D52).
//
// Our own code. Ideas, no code, taken from fldigi (W1HKJ and others, GPL-3.0-or-later:
// a matched filter per tone, a threshold that follows the strength of each
// tone separately, unshift on space) and minimodem (Kamal Mostafa,
// GPL-3.0-or-later: framing checked bit by bit, the stop bit must be mark).
// See docs/third-party.md.

import { fft } from "./rxdsp.js";

export const RTTY_BAUD = 45.45;
export const RTTY_SHIFT_HZ = 170;
// Audio frequency of the mark tone in L-D; the space tone is 170 Hz above it.
export const RTTY_MARK_HZ = 2125;
export const RTTY_MARK_MIN_HZ = 300;
export const RTTY_MARK_MAX_HZ = 2500;

// Where its power lies, for the signal to noise ratio (snr.ts): around each tone.
export function rttySnrBands(tones: { mark: number; space: number }): [number, number][] {
  return [Math.min(tones.mark, tones.space), Math.max(tones.mark, tones.space)].map((hz) => [hz - RTTY_BAUD, hz + RTTY_BAUD]);
}

// Baudot code, letters and figures; index = the 5 bits, the first bit sent
// lowest. "" for codes that print nothing here (NUL, CR, the shifts, the bell).
const LTRS = "\0E\nA SIU\rDRJNFCKTZLWHYPQOBG\x1bMXV\x1f";
const FIGS = "\x003\n- \x0787\r$4',!:(5\")2#6019?&\x1b./;\x1f";
const CODE_FIGS = 0x1b;
const CODE_LTRS = 0x1f;
const CODE_SPACE = 0x04;

export function baudotChar(code: number, figures: boolean): string {
  const c = (figures ? FIGS : LTRS)[code & 0x1f];
  return c === "\n" || c === " " || /[A-Z0-9\-$',!:()"#?&./;]/.test(c) ? c : "";
}

// Squelch (owner's report 2026-11-24: noise printed between the overs).
const CLARITY_BITS = 12; // averaged over this many bits (about 1.6 characters)
// Noise stays under about 0.3; a signal readable at -6 dB in 3 kHz is above.
const SQUELCH = 0.38;

// AFC (owner's request 2026-11-24): stations a little off the set tones are
// followed, up to AFC_RANGE_HZ, and a shift of AFC_SHIFT_MIN..MAX Hz (170
// mostly, 200 by some) is taken as it comes.
const AFC_FFT = 4096; // at WORK_RATE: about 2 Hz a bin, 0.5 s
const AFC_EVERY = 2000; // samples at WORK_RATE between looks (0.25 s)
const AFC_RANGE_HZ = 100;
const AFC_SHIFT_MIN_HZ = 150;
const AFC_SHIFT_MAX_HZ = 220;
const AFC_WINDOW_HZ = 60; // each tone's power is looked for this far each side
const AFC_FLOOR_HZ = 250; // the noise floor is taken this far around the tones
const AFC_SETTLE_LOOKS = 8; // no move in the first looks (2 s): the average settles
const AFC_FIND = 0.5; // above the floor by this much a bin on average: a signal
const AFC_KEEP = 0.8; // the spectrum averaged over about 1.25 s
const AFC_GAIN = 0.5; // the part of the way moved at each look

// The audio is first brought down to this rate: plenty for tones under 3 kHz.
const WORK_RATE = 8000;

// A moving sum of complex values: the matched filter of one tone over one bit.
class MovingSum {
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private at = 0;
  private sumRe = 0;
  private sumIm = 0;

  constructor(length: number) {
    this.re = new Float64Array(length);
    this.im = new Float64Array(length);
  }

  push(re: number, im: number): number {
    this.sumRe += re - this.re[this.at];
    this.sumIm += im - this.im[this.at];
    this.re[this.at] = re;
    this.im[this.at] = im;
    this.at = (this.at + 1) % this.re.length;
    return Math.hypot(this.sumRe, this.sumIm);
  }

  clear(): void {
    this.re.fill(0);
    this.im.fill(0);
    this.sumRe = 0;
    this.sumIm = 0;
  }
}

type Frame = "idle" | "start" | "data" | "stop";

export class RttyDecoder {
  // Called with each piece of text as it is decoded.
  onText: (text: string) => void = () => {};
  private readonly decimation: number;
  private readonly bitSamples: number; // at WORK_RATE
  private gathered = 0;
  private gatheredCount = 0;
  private markPhase = 0;
  private spacePhase = 0;
  private markHz = RTTY_MARK_HZ;
  private reverse = false;
  // AFC: on or off; the found offset of the lower tone and the shift.
  private afcOn = true;
  private offsetHz = 0;
  private shiftHz = RTTY_SHIFT_HZ;
  private readonly ring = new Float32Array(AFC_FFT);
  private ringAt = 0;
  private sinceLook = 0;
  private power: Float64Array | null = null;
  private looks = 0; // since the spectrum was started anew
  private readonly mark: MovingSum;
  private readonly space: MovingSum;
  private markEnv = 0;
  private spaceEnv = 0;
  private readonly attack: number;
  private readonly decay: number;
  // Framing (one character: a start bit, 5 data bits, at least 1 stop bit).
  private frame: Frame = "idle";
  private wait = 0; // samples to the middle of the next bit
  private bits = 0;
  private bitCount = 0;
  private lastBit = 1;
  private figures = false;
  // Squelch: how clearly one tone stands over the other, averaged over a
  // few bits (a signal: near 1, one tone on at a time; noise: both alike).
  private clarity = 0;
  private readonly clarityRate: number;

  constructor(readonly sampleRate = 48000) {
    this.decimation = Math.max(1, Math.round(sampleRate / WORK_RATE));
    this.bitSamples = this.rate / RTTY_BAUD;
    const length = Math.round(this.bitSamples);
    this.mark = new MovingSum(length);
    this.space = new MovingSum(length);
    this.attack = 1 / (this.bitSamples / 4);
    this.decay = 1 / (this.bitSamples * 16);
    this.clarityRate = 1 / (this.bitSamples * CLARITY_BITS);
  }

  private get rate(): number {
    return this.sampleRate / this.decimation;
  }

  setTones(markHz: number, reverse: boolean): void {
    this.markHz = markHz;
    this.reverse = reverse;
    this.offsetHz = 0;
    this.shiftHz = RTTY_SHIFT_HZ;
    this.power = null;
    this.looks = 0;
    this.reset();
  }

  get afc(): boolean {
    return this.afcOn;
  }

  set afc(on: boolean) {
    this.afcOn = on;
    if (!on) {
      this.offsetHz = 0;
      this.shiftHz = RTTY_SHIFT_HZ;
    }
  }

  // The tones decoded now (the set ones moved by the AFC), audio Hz.
  get tones(): { mark: number; space: number } {
    const low = this.markHz + this.offsetHz;
    const high = low + this.shiftHz;
    return this.reverse ? { mark: high, space: low } : { mark: low, space: high };
  }

  // A signal is there: text shows.
  get locked(): boolean {
    return this.clarity >= SQUELCH;
  }

  reset(): void {
    this.mark.clear();
    this.space.clear();
    this.markEnv = 0;
    this.spaceEnv = 0;
    this.frame = "idle";
    this.lastBit = 1;
    this.figures = false;
    this.clarity = 0;
  }

  push(samples: Float32Array): void {
    let text = "";
    for (const x of samples) {
      this.gathered += x;
      if (++this.gatheredCount < this.decimation) continue;
      const y = this.gathered / this.decimation;
      const c = this.step(y);
      this.ring[this.ringAt] = y;
      this.ringAt = (this.ringAt + 1) % AFC_FFT;
      if (this.afcOn && ++this.sinceLook >= AFC_EVERY) {
        this.sinceLook = 0;
        this.look();
      }
      this.gathered = 0;
      this.gatheredCount = 0;
      if (c !== "") text += c;
    }
    if (text !== "") this.onText(text);
  }

  // One sample at the working rate; the character it completes, or "".
  private step(x: number): string {
    const { mark: markHz, space: spaceHz } = this.tones;
    this.markPhase = (this.markPhase + (2 * Math.PI * markHz) / this.rate) % (2 * Math.PI);
    this.spacePhase = (this.spacePhase + (2 * Math.PI * spaceHz) / this.rate) % (2 * Math.PI);
    const m = this.mark.push(x * Math.cos(this.markPhase), -x * Math.sin(this.markPhase));
    const s = this.space.push(x * Math.cos(this.spacePhase), -x * Math.sin(this.spacePhase));
    // Each tone's own strength, followed fast upwards and slowly down, so a
    // fade of one tone (selective fading) does not shift the threshold.
    this.markEnv += (m - this.markEnv) * (m > this.markEnv ? this.attack : this.decay);
    this.spaceEnv += (s - this.spaceEnv) * (s > this.spaceEnv ? this.attack : this.decay);
    this.clarity += (Math.abs(m - s) / (m + s + 1e-12) - this.clarity) * this.clarityRate;
    const d = Math.min(m, this.markEnv) - Math.min(s, this.spaceEnv) - 0.5 * (this.markEnv - this.spaceEnv);
    const bit = d > 0 ? 1 : 0;
    const c = this.frameStep(bit);
    this.lastBit = bit;
    return c;
  }

  // AFC: each tone moves towards the centre of the power around it (above
  // the noise floor). Noise is flat, so it moves nothing; a signal pulls each
  // tone onto itself, also from up to AFC_WINDOW_HZ away.
  private look(): void {
    const re = new Float32Array(AFC_FFT);
    const im = new Float32Array(AFC_FFT);
    for (let i = 0; i < AFC_FFT; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / AFC_FFT);
      re[i] = this.ring[(this.ringAt + i) % AFC_FFT] * w;
    }
    fft(re, im);
    const bins = AFC_FFT / 2;
    if (this.power === null) this.power = new Float64Array(bins);
    const power = this.power;
    for (let k = 0; k < bins; k++) power[k] = AFC_KEEP * power[k] + (1 - AFC_KEEP) * (re[k] * re[k] + im[k] * im[k]);
    const perHz = AFC_FFT / this.rate;
    const low = this.markHz + this.offsetHz;
    // The floor near the tones, not over the whole audio band: the radio's
    // filter shapes the noise, and a floor taken outside it made the noise
    // inside stand above it, so the AFC wandered with no signal.
    const nearFrom = Math.max(1, Math.round((low - AFC_FLOOR_HZ) * perHz));
    const nearTo = Math.min(bins, Math.round((low + this.shiftHz + AFC_FLOOR_HZ) * perHz));
    const near = Array.from(power.slice(nearFrom, nearTo)).sort((a, b) => a - b);
    const floor = near[Math.floor(near.length / 2)] || 1e-12;
    // The centre of the power above the floor within AFC_WINDOW_HZ of `hz`,
    // and how much stands above the floor there (in floors per bin).
    const centre = (hz: number): { hz: number; strength: number } => {
      let sum = 0;
      let moment = 0;
      const from = Math.max(1, Math.round((hz - AFC_WINDOW_HZ) * perHz));
      const to = Math.min(bins - 1, Math.round((hz + AFC_WINDOW_HZ) * perHz));
      for (let k = from; k <= to; k++) {
        const p = Math.max(0, power[k] - floor);
        sum += p;
        moment += p * (k / perHz);
      }
      return { hz: sum > 0 ? moment / sum : hz, strength: sum / floor / (to - from + 1) };
    };
    const lowFound = centre(low);
    const highFound = centre(low + this.shiftHz);
    // Until the average has settled, a moment of noise could look like a signal.
    if (++this.looks < AFC_SETTLE_LOOKS) return;
    if (lowFound.strength < AFC_FIND || highFound.strength < AFC_FIND) return; // no signal: stay
    const newLow = low + (lowFound.hz - low) * AFC_GAIN;
    const newHigh = low + this.shiftHz + (highFound.hz - low - this.shiftHz) * AFC_GAIN;
    this.shiftHz = Math.min(AFC_SHIFT_MAX_HZ, Math.max(AFC_SHIFT_MIN_HZ, newHigh - newLow));
    this.offsetHz = Math.min(AFC_RANGE_HZ, Math.max(-AFC_RANGE_HZ, newLow - this.markHz));
  }

  private frameStep(bit: number): string {
    switch (this.frame) {
      case "idle":
        if (this.lastBit === 1 && bit === 0) {
          this.frame = "start";
          this.wait = this.bitSamples / 2; // to the middle of the start bit
        }
        return "";
      case "start":
        if (--this.wait > 0) return "";
        if (bit !== 0) {
          this.frame = "idle"; // a spike, not a start bit
          return "";
        }
        this.frame = "data";
        this.bits = 0;
        this.bitCount = 0;
        this.wait += this.bitSamples;
        return "";
      case "data":
        if (--this.wait > 0) return "";
        this.bits |= bit << this.bitCount;
        this.wait += this.bitSamples;
        if (++this.bitCount === 5) this.frame = "stop";
        return "";
      case "stop":
        if (--this.wait > 0) return "";
        this.frame = "idle";
        return bit === 1 ? this.character(this.bits) : ""; // no stop bit: noise
    }
  }

  private character(code: number): string {
    // The shifts are followed whatever the squelch says; text is printed
    // only from a clear signal.
    if (code !== CODE_LTRS && code !== CODE_FIGS && this.clarity < SQUELCH) {
      if (code === CODE_SPACE) this.figures = false;
      return "";
    }
    if (code === CODE_LTRS) {
      this.figures = false;
      return "";
    }
    if (code === CODE_FIGS) {
      this.figures = true;
      return "";
    }
    const c = baudotChar(code, this.figures);
    if (code === CODE_SPACE) this.figures = false; // unshift on space
    return c;
  }
}

// ---- Transmission (D61): the text the page sends; the server keys it out.

// What can be sent: the Baudot characters, a space and a new line (the server
// refuses anything else; lower case goes in capitals).
const SENDABLE = new Set<string>();
for (let code = 0; code < 32; code++) {
  for (const figures of [false, true]) {
    const c = baudotChar(code, figures);
    if (c !== "" && c !== "\n") SENDABLE.add(c);
  }
}

// Whether Baudot has a code for a capital letter, a figure or a sign.
export function carriesRtty(char: string): boolean {
  return SENDABLE.has(char);
}

export function sendable(text: string): string {
  let out = "";
  for (const c of text.toUpperCase().replace(/\r\n?/g, "\n")) {
    if (c === "\n" || SENDABLE.has(c)) out += c;
  }
  return out;
}

// The rows the macros stand in (owner's request 2027-01-01), in the order of a contact.
export const MACRO_ROWS = ["start", "answers", "questions", "end", "parts", "contest", "own"] as const;
export type MacroRow = (typeof MACRO_ROWS)[number];

export interface Macro {
  name: string;
  text: string;
  row: MacroRow;
}

// Default macros (owner's choice 2027-01-01): a contact goes CQ or answer,
// report, info, station, 73. Each says one thing: it answers or it asks,
// never both. Each starts on a new line at the other end; {TEXT} is what is typed.
export const DEFAULT_MACROS: readonly Macro[] = [
  { row: "start", name: "QRL?", text: "\nQRL? DE {MYCALL}\n" },
  { row: "start", name: "CQ", text: "\nCQ CQ CQ DE {MYCALL} {MYCALL} {MYCALL} PSE K\n" },
  { row: "start", name: "answer", text: "\n{CALL} {CALL} DE {MYCALL} {MYCALL} K\n" },
  { row: "answers", name: "report", text: "\n{CALL} DE {MYCALL} R R UR RST {RST} {RST}. {CALL} DE {MYCALL} K\n" },
  {
    row: "answers",
    name: "info",
    text: "\n{CALL} DE {MYCALL} NAME {MYNAME} {MYNAME}. QTH {MYQTH} {MYQTH}. LOC {MYLOC} {MYLOC}. {CALL} DE {MYCALL} K\n",
  },
  { row: "answers", name: "station", text: "\n{CALL} DE {MYCALL} RIG XIEGU G90. PWR 10 W. ANT DIPOLE. {CALL} DE {MYCALL} K\n" },
  { row: "answers", name: "reply", text: "\n{CALL} DE {MYCALL} {TEXT} {CALL} DE {MYCALL} K\n" },
  { row: "questions", name: "RST?", text: "\n{CALL} DE {MYCALL} PSE UR RST? {CALL} DE {MYCALL} K\n" },
  { row: "questions", name: "info?", text: "\n{CALL} DE {MYCALL} PSE UR NAME ES QTH? {CALL} DE {MYCALL} K\n" },
  { row: "questions", name: "station?", text: "\n{CALL} DE {MYCALL} PSE UR RIG ES ANT? {CALL} DE {MYCALL} K\n" },
  { row: "questions", name: "AGN?", text: "\n{CALL} DE {MYCALL} PSE AGN? {CALL} DE {MYCALL} K\n" },
  { row: "questions", name: "QRZ?", text: "\nQRZ? DE {MYCALL} K\n" },
  { row: "end", name: "73", text: "\n{CALL} DE {MYCALL} TNX FER QSO. 73 GL. {CALL} DE {MYCALL} SK\n" },
  { row: "end", name: "73 QSL", text: "\n{CALL} DE {MYCALL} TNX FER QSO. QSL VIA LOTW. 73 GL. {CALL} DE {MYCALL} SK\n" },
  { row: "parts", name: "call", text: "\n{CALL}\n" },
  { row: "parts", name: "my call", text: "\n{MYCALL}\n" },
  { row: "parts", name: "call de", text: "\n{CALL} DE {MYCALL}\n" },
  { row: "parts", name: "BTU", text: "\nBTU {CALL} DE {MYCALL} K\n" },
  { row: "parts", name: "PSE K", text: "\nPSE K\n" },
  { row: "contest", name: "CQ TEST", text: "\nCQ TEST {MYCALL} {MYCALL} TEST\n" },
  { row: "contest", name: "exchange", text: "\n{CALL} 599 {NR} {NR}\n" },
  { row: "contest", name: "TU", text: "\nTU {MYCALL} TEST\n" },
];
export const MACRO_SET = 4; // saved with the list
export const MAX_MACROS = 90; // three lists of 30, put together (typed-macros.ts)

// The default texts of sets 1 to 3: a saved macro with one of them was not
// changed by the operator.
const OLD_TEXTS = new Set(
  [
    "{CALL} DE {MYCALL} TNX FER CALL. UR RST 599 599. NAME {MYNAME} {MYNAME}. QTH {MYQTH}. LOC {MYLOC}. HW? {CALL} DE {MYCALL} K",
    "CQ CQ CQ DE {MYCALL} {MYCALL} {MYCALL} PSE K",
    "{CALL} {CALL} DE {MYCALL} {MYCALL} K",
    "{CALL} DE {MYCALL} TNX FER CALL. UR RST {RST} {RST}. NAME {MYNAME} {MYNAME}. QTH {MYQTH}. LOC {MYLOC}. HW? {CALL} DE {MYCALL} K",
    "BTU {CALL} DE {MYCALL} K",
    "{CALL} TNX FER QSO 73 GL. {CALL} DE {MYCALL} SK",
    "CQ TEST {MYCALL} {MYCALL} TEST",
    "{CALL} 599 {NR} {NR}",
    "TU {MYCALL} TEST",
    "AGN AGN",
    "{MYCALL}",
    "{CALL} DE {MYCALL}",
    "PSE K",
    "{CALL}",
    "QRZ? DE {MYCALL} K",
    "{CALL} DE {MYCALL} PSE RPT UR CALL ES RST K",
    "RIG XIEGU G90. PWR 10 W. ANT DIPOLE.",
    "QRL? DE {MYCALL}",
    "{CALL} DE {MYCALL} {TEXT} BTU {CALL} DE {MYCALL} K",
    "{CALL} DE {MYCALL} R R TNX FER RPRT. UR RST {RST} {RST}. NAME {MYNAME} {MYNAME}. QTH {MYQTH} {MYQTH}. BTU {CALL} DE {MYCALL} K",
    "{CALL} DE {MYCALL} RIG XIEGU G90. PWR 10 W. ANT DIPOLE. HW ABT UR STN? BTU {CALL} DE {MYCALL} K",
    "{CALL} DE {MYCALL} TNX FER NICE QSO. QSL VIA LOTW. 73 ES GL. {CALL} DE {MYCALL} SK",
    "73 {CALL} TNX DE {MYCALL} SK",
    "{CALL} DE {MYCALL} PSE RPT UR NAME ES QTH K",
  ],
);
// Those that say the same in set 4: the operator's own version takes the place.
const SAME_IN_SET_4 = new Set([
  "CQ", "answer", "BTU", "73", "CQ TEST", "exchange", "TU", "my call", "call de", "PSE K", "call", "QRZ?", "QRL?", "reply", "station", "73 QSL",
]);

// The macros from the saved settings, or null when there are none. A list
// saved with an earlier set becomes the default one, once, with what the
// operator changed: in its place, or in the row "own".
export function savedMacros(saved: unknown, set: unknown): Macro[] | null {
  if (!Array.isArray(saved) || !saved.every((m) => typeof m?.name === "string" && typeof m?.text === "string")) return null;
  const rowOf = (row: unknown): MacroRow => MACRO_ROWS.find((r) => r === row) ?? "own";
  const macros: Macro[] = saved.map((m: Macro) => ({ row: rowOf(m.row), name: m.name, text: m.text }));
  if (typeof set === "number" && set >= MACRO_SET) return macros.slice(0, MAX_MACROS);
  const list: Macro[] = DEFAULT_MACROS.map((m) => ({ ...m }));
  const replaced = new Set<string>();
  for (const { name, text } of macros) {
    const plain = text.trim();
    const same = list.find((m) => m.text.trim() === plain);
    if (same !== undefined) {
      if (same.row !== "own") same.name = name; // at most its name was changed
      continue;
    }
    if (plain === "" || OLD_TEXTS.has(plain)) continue;
    const place = SAME_IN_SET_4.has(name) && !replaced.has(name) ? list.find((m) => m.name === name && m.row !== "own") : undefined;
    if (place !== undefined) {
      place.text = text;
      replaced.add(name);
    } else list.push({ row: "own", name: freeName(list, name, "own"), text });
  }
  return list.slice(0, MAX_MACROS);
}

// `name`, or with `what` after it when another macro has it already.
export function freeName(macros: readonly Macro[], name: string, what: string): string {
  const taken = (n: string): boolean => macros.some((m) => m.name === n);
  if (!taken(name)) return name;
  let free = `${name} (${what})`;
  for (let n = 2; taken(free); n++) free = `${name} (${what} ${n})`;
  return free;
}

export interface MacroValues {
  MYCALL: string;
  MYLOC: string;
  MYNAME: string;
  MYQTH: string;
  CALL: string;
  RST: string; // the report given to the other station
  TEXT: string; // typed in the text field; goes as it is, letter case too
  NR: number;
}

// A macro's text from its one-line field: \n is a new line; \N too, as RTTY's
// field shows it in capitals.
export function macroFromField(text: string): string {
  return text.replace(/\\n/gi, "\n");
}

// Whether the macro sends what is typed in the text field.
export function usesText(macro: Macro): boolean {
  return macro.text.includes("{TEXT}");
}

// The macro with its {NAMES} filled in; null when it needs a value that is
// empty (e.g. {CALL} with no call yet). The contest number has three digits.
// `clean`: what the mode can send of it (RTTY by default; PSK keeps lower case).
export function expandMacro(text: string, values: MacroValues, clean: (text: string) => string = sendable): string | null {
  let missing = false;
  const filled = text.replace(/\{([A-Z]+)\}/g, (whole, name: string) => {
    if (name === "NR") return String(values.NR).padStart(3, "0");
    if (!(name in values)) return whole;
    const typed = String(values[name as keyof MacroValues]);
    const value = name === "TEXT" ? clean(typed).trim() : typed.trim().toUpperCase();
    if (value === "") missing = true;
    return value;
  });
  return missing ? null : clean(filled);
}

// The text field after Shift and a click on a macro: nothing is sent, the
// macro comes after what is typed, or around it when it has {TEXT}. Null as
// for expandMacro; an empty field is no obstacle here.
export function composeMacro(
  text: string,
  values: MacroValues,
  clean: (text: string) => string = sendable,
): string | null {
  const typed = values.TEXT.trim();
  const around = text.includes("{TEXT}");
  const parts = around && clean(typed).trim() === "" ? text.replace(/ ?\{TEXT\}/g, "") : text;
  const filled = expandMacro(parts, values, clean)?.trim();
  if (filled === undefined) return null;
  return around || typed === "" ? filled : `${values.TEXT.trimEnd()}${/\n\s*$/.test(values.TEXT) ? "\n" : " "}${filled}`;
}
