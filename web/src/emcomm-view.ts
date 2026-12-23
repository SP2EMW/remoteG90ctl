// SPDX-License-Identifier: GPL-3.0-or-later
//
// The EmComm view (decisions.md D69; AGENTS.md section 10): the station's
// message log, the form of a message and reading it by voice, in place of the
// waterfall and the setting blocks; the radio's bar and PTT stay.
//
// Nothing here transmits: the operator reads a message with the ordinary PTT,
// and says here that it was sent. The radio changes only on a click on "Set radio"
// at an emergency frequency (D64 point 12). What the log holds is
// shown as text only (textContent), never as HTML.

import {
  MAX_REQUEST_BYTES,
  clockNote,
  clockOffset,
  STATE_NAMES,
  countWords,
  eventLine,
  isNear,
  missing,
  onAirMode,
  parseKhz,
  parseUtc,
  printable,
  readingParts,
  requestBytes,
  shownMode,
  spell,
  utc,
  type Content,
  type Form,
  type Frequency,
  type FrequencyMode,
  type Message,
  type Part,
  type Template,
} from "./emcomm.js";
import { showGuide, SOURCES } from "./emcomm-guide.js";
import { installHelp } from "./emcomm-help.js";
import { Journal, type Kept } from "./emcomm-journal.js";
import { StationsPane, type HeardStation } from "./emcomm-stations.js";
import { carriesJs8, js8Clash, js8Message, notReady, pskClash, pskMessage, pskSeconds, readReceived, rttyClash, rttyMessage, rttySeconds, toPlain, wrongAddressee } from "./emcomm-text.js";
import { carriesPsk, type PskSpeed } from "./psk.js";
import { typingTarget } from "./keys.js";
import { carriesRtty } from "./rtty.js";

type Answer = Record<string, unknown>;

// How a transmission of a message ended.
export interface SendResult {
  complete: boolean;
  onAir: boolean; // some of it may have been sent
  why: string; // why it was cut or did not begin
}

// A digital mode's own window, which transmits: leases of this page, renewed
// by it, with all the limits (D61, D68). The view gives it a text, only on
// the operator's click on "Transmit".
interface Carrier {
  notReady(): string; // why a message cannot go now; "" when it can
  hz(): number | null; // where it is on the air
  stop(): void;
}

// progress: the part sent, 0 to 1.
export interface RttyCarrier extends Carrier {
  send(text: string, progress: (part: number) => void): Promise<SendResult>;
}

// PSK (D75): as RTTY; the speed set in its window.
export interface PskCarrier extends RttyCarrier {
  speed(): PskSpeed;
}

// A JS8 message as it would go now: one frame a period.
export interface Js8Plan {
  shown: string; // what the other stations will read
  submode: string;
  tone: number; // Hz of the lowest tone
  frames: number;
  seconds: number; // the transmitter keyed, all frames
  lasts: number; // from the first period to the last
}

export interface Js8Carrier extends Carrier {
  plan(to: string, text: string): Promise<Js8Plan | null>; // null: JS8 cannot send it
  send(to: string, text: string, progress: (part: number) => void): Promise<SendResult>;
}

type SendMode = "RTTY" | "JS8" | "PSK";

// A message ready to go, as shown to the operator before "Transmit".
interface Prepared {
  mode: SendMode;
  message: Message;
  text: string; // as given to the mode's window
  shown: string; // as it is read on the air
  changed: string[];
  to: string;
  hz: number | null;
  seconds: number; // the transmitter keyed
  power: string;
  how: string; // JS8: the submode, the frames and the time they take
}

export interface EmcommDeps {
  request(type: string, fields?: Record<string, unknown>): Promise<Answer>;
  onEvent(handler: (message: Answer) => void): void;
  frequencyHz(): number | null;
  modeName(): string | null;
  callsign: string;
  admin: boolean;
  // The radio to an emergency frequency (D64 point 12): only from a click on
  // "Set radio"; nothing is transmitted.
  tune(frequency: Frequency): void;
  load(key: string): string | null;
  save(key: string, value: string): void;
  // The view came or went: the waterfall is hidden, so its data can slow down.
  shown(on: boolean): void;
  power(): string; // as the header shows it
  rtty: RttyCarrier;
  js8: Js8Carrier;
  psk: PskCarrier;
  js8Heard(): HeardStation[]; // the stations the JS8 window has heard
}

type Pane = "log" | "message" | "read" | "stations" | "frequencies" | "guide";
const PANES: readonly Pane[] = ["log", "message", "read", "stations", "frequencies", "guide"];
const KEPT_KEY = "remoteg90ctl.emcomm"; // the place and the template used last
// Kept for this tab, also over a reload; a new login or tab starts without it.
const EXERCISE_KEY = "remoteg90ctl.emcomm.exercise";
const JOURNAL_KEY = "remoteg90ctl.emcomm.unwritten"; // sent, not in the log yet; by account
const LIST_LIMIT = 200;
const HARD_LIMIT_S = 180; // AGENTS.md rule 4; the guard's own limit is read when it is lower
const WARN_BEFORE_S = 30;
const OWN_SPAN_HZ = 3000;
const CLOCK_AGAIN_MS = 5 * 60_000; // the server's clock asked for again
const SPARE_S = 5; // a message ends at least this long before a limit

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`missing element #${id}`);
  return found as T;
}

function make(tag: string, text: string, className = ""): HTMLElement {
  const e = document.createElement(tag);
  e.textContent = text;
  if (className !== "") e.className = className;
  return e;
}

function sameMessage(a: Message, b: Message): boolean {
  return a.id === b.id && JSON.stringify(a.content) === JSON.stringify(b.content);
}

function duration(seconds: number): string {
  const whole = Math.round(seconds);
  return whole < 60 ? `${whole} s` : `${Math.floor(whole / 60)} min${whole % 60 === 0 ? "" : ` ${whole % 60} s`}`;
}

export class EmcommView {
  private readonly exercise = el<HTMLInputElement>("emcomm-exercise");
  private dutyMost = 420; // the guard's duty_max_tx_s (D31, D71), read with the limits
  private dutyWindow = 600; // and its duty_window_s (review 2026-12-16, D2)
  private readonly rows = el<HTMLElement>("emcomm-rows");
  private readonly search = el<HTMLInputElement>("emcomm-search");
  private readonly form = el<HTMLFormElement>("emcomm-form");
  private readonly error = el<HTMLElement>("emcomm-error");
  private readonly field = {
    form: el<HTMLSelectElement>("emcomm-kind"),
    template: el<HTMLSelectElement>("emcomm-template"),
    number: el<HTMLInputElement>("emcomm-number"),
    precedence: el<HTMLSelectElement>("emcomm-precedence"),
    origin: el<HTMLInputElement>("emcomm-origin"),
    check: el<HTMLInputElement>("emcomm-check"),
    place: el<HTMLInputElement>("emcomm-place"),
    time: el<HTMLInputElement>("emcomm-time"),
    date: el<HTMLInputElement>("emcomm-date"),
    address: el<HTMLTextAreaElement>("emcomm-address"),
    text: el<HTMLTextAreaElement>("emcomm-text"),
    signature: el<HTMLTextAreaElement>("emcomm-signature"),
  };
  private readonly station = el<HTMLInputElement>("emcomm-station");
  private readonly readStation = el<HTMLInputElement>("emcomm-read-station"); // the same, while reading
  private readonly freq = el<HTMLInputElement>("emcomm-freq");
  private readonly mode = el<HTMLInputElement>("emcomm-mode");
  private readonly at = el<HTMLInputElement>("emcomm-at");
  private readonly note = el<HTMLInputElement>("emcomm-note");

  private active = false;
  private message: Message | null = null; // the one open, as the server has it
  private direction: "sent" | "received" | null = null; // of what the form holds
  private correcting = false;
  private dirty = false;
  private busy = false;
  private messageExercise = false; // the open message's own mark
  private clock: number | null = null; // the server's clock less this device's, seconds
  private clockAsked = 0; // performance.now()
  private refreshRun = 0;
  private searchTimer: number | undefined;

  private parts: Part[] = [];
  private part = 0;
  private txSince: number | null = null;

  private readonly stations: StationsPane;
  private nextTo = ""; // a station chosen for the message opened next

  private prepared: Prepared | null = null;
  private sending: Prepared | null = null;
  // What happened to a message and is not in the log yet: the connection that
  // broke a transmission also keeps its end from the log, until it is back.
  private readonly unwritten: Kept[] = [];
  private readonly journal: Journal;
  private writing = false;
  private radioTyped = false; // frequency or mode typed by the operator, not the radio's
  private limitS = HARD_LIMIT_S;

  constructor(private readonly deps: EmcommDeps) {
    this.journal = new Journal(`${JOURNAL_KEY}.${deps.callsign}.`);
    this.journal.recover((left) => this.unwritten.push(...left)); // written at the next tick
    el("view-radio").addEventListener("click", () => this.show(false));
    el("view-emcomm").addEventListener("click", () => this.show(true));
    for (const pane of PANES) el(`emcomm-tab-${pane}`).addEventListener("click", () => this.openPane(pane));
    this.exercise.checked = sessionStorage.getItem(EXERCISE_KEY) === "1";
    this.exercise.addEventListener("change", () => {
      sessionStorage.setItem(EXERCISE_KEY, this.exercise.checked ? "1" : "0");
      // A message being written goes with the switch; a kept one has its own mark.
      if (this.editable()) {
        this.messageExercise = this.exercise.checked;
        this.dirty = true;
      }
      this.showExercise();
    });
    el("emcomm-new").addEventListener("click", () => this.begin("sent"));
    el("emcomm-received").addEventListener("click", () => this.begin("received"));
    el("emcomm-print-log").addEventListener("click", () => void this.printLog());
    el("emcomm-print").addEventListener("click", () => {
      if (this.message !== null) this.print(printable(this.message));
    });
    this.search.addEventListener("input", () => {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => void this.refresh(), 300);
    });
    this.form.addEventListener("input", () => {
      this.dirty = true;
      this.showForm();
    });
    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.save();
    });
    el("emcomm-correct").addEventListener("click", () => {
      this.correcting = true;
      this.showForm();
      this.field.text.focus();
    });
    el("emcomm-discard").addEventListener("click", () => {
      if (!this.mayLeave()) return;
      const open = this.message;
      if (open === null) this.close();
      else this.fill(open);
    });
    el("emcomm-delete").addEventListener("click", () => void this.remove());
    for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>("#emcomm [data-mark]"))) {
      button.addEventListener("click", () => void this.mark(button.dataset.mark ?? ""));
    }
    this.stations = new StationsPane({
      request: (type, fields) => deps.request(type, fields),
      radio: () => {
        const hz = deps.frequencyHz();
        return { khz: hz === null ? "" : String(hz / 1000), mode: onAirMode(deps.modeName()) };
      },
      exercise: () => this.exercise.checked,
      js8Heard: () => deps.js8Heard(),
      sendTo: (call) => this.sendTo(call),
    });
    installHelp(el("emcomm"), el("emcomm-bubble"), () => this.direction === "received", () => this.field.template.value as Template);
    this.field.template.value = this.kept().template; // the language of the help, before any message
    this.showGuide(this.kept().template);
    for (const language of ["polish", "international"] as const) el(`emcomm-guide-${language}`).addEventListener("click", () => this.showGuide(language));
    el("emcomm-guide-sources").replaceChildren(
      ...SOURCES.map((source) => {
        const a = make("a", source.name) as HTMLAnchorElement;
        a.href = source.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        const li = document.createElement("li");
        li.append(a);
        return li;
      }),
    );
    el("emcomm-own").hidden = !deps.admin;
    el<HTMLFormElement>("emcomm-own").addEventListener("submit", (e) => {
      e.preventDefault();
      void this.addFrequency();
    });
    for (const input of [this.freq, this.mode]) input.addEventListener("input", () => (this.radioTyped = true));
    el("emcomm-radio-now").addEventListener("click", () => this.fromRadio());
    el("emcomm-back").addEventListener("click", () => this.step(-1));
    el("emcomm-next").addEventListener("click", () => this.step(1));
    el("emcomm-send-rtty").addEventListener("click", () => void this.prepare("RTTY"));
    el("emcomm-send-js8").addEventListener("click", () => void this.prepare("JS8"));
    el("emcomm-send-psk").addEventListener("click", () => void this.prepare("PSK"));
    el("emcomm-send-cancel").addEventListener("click", () => this.unprepare());
    el("emcomm-transmit").addEventListener("click", () => void this.transmit());
    el("emcomm-onair-stop").addEventListener("click", () => this.carrier(this.sending?.mode ?? "RTTY").stop());
    el<HTMLInputElement>("emcomm-send-to").addEventListener("input", () => this.unprepare());
    this.readStation.addEventListener("input", () => (this.station.value = this.readStation.value));
    // While reading, the arrows turn the parts over: elsewhere they tune the
    // radio (keys.ts), which must not happen in the middle of a message.
    window.addEventListener(
      "keydown",
      (e) => {
        if (!this.active || el("emcomm").dataset.pane !== "read" || typingTarget(e.target)) return;
        if (e.ctrlKey || e.metaKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        this.step(e.key === "ArrowRight" ? 1 : -1);
      },
      true,
    );
    window.addEventListener("beforeunload", (e) => {
      if (this.dirty || this.sending !== null || this.unwritten.length > 0) e.preventDefault();
    });
    window.setInterval(() => this.tick(), 500);
    deps.onEvent((message) => {
      if (message.event === "emcomm_changed" && this.active) void this.refresh();
      // A message is a contact with its station too.
      if ((message.event === "emcomm_changed" || message.event === "emcomm_stations_changed") && this.active) void this.stations.load();
      if (message.event === "emcomm_frequencies_changed" && this.active) void this.loadFrequencies();
      if (message.event === "radio_transmitting") {
        const on = message.active === true && message.leased === true;
        this.txSince = on ? (this.txSince ?? performance.now()) : null;
        this.tick();
      }
    });
    el("emcomm-clock").textContent = clockNote(null, null);
    this.openPane("log");
    this.showExercise();
    this.showForm();
  }

  private show(on: boolean): void {
    this.active = on;
    document.body.classList.toggle("emcomm", on);
    el("emcomm").hidden = !on;
    el("view-radio").setAttribute("aria-pressed", String(!on));
    el("view-emcomm").setAttribute("aria-pressed", String(on));
    this.deps.shown(on);
    if (on) {
      this.tick();
      void this.refresh();
      void this.readLimit();
      void this.loadFrequencies();
      void this.stations.load();
    }
  }

  // The panes: beside the log on a wide screen, one at a time on a narrow one
  // (style.css).
  private openPane(pane: Pane): void {
    el("emcomm").dataset.pane = pane;
    for (const p of PANES) el(`emcomm-tab-${p}`).setAttribute("aria-pressed", String(p === pane));
    if (pane === "read") this.startReading();
  }

  // In the language of the template used last, until the other is chosen.
  private showGuide(language: Template): void {
    showGuide(el("emcomm-guide-text"), language);
    for (const l of ["polish", "international"]) el(`emcomm-guide-${l}`).setAttribute("aria-pressed", String(l === language));
  }

  private showExercise(): void {
    el("emcomm").classList.toggle("exercise", this.exercise.checked);
    this.showForm();
  }

  private tick(): void {
    if (this.unwritten.length > 0) void this.writePending();
    if (!this.active) return;
    this.followRadio();
    this.markNear();
    if (el("emcomm").dataset.pane === "stations") this.stations.tick();
    if (performance.now() - this.clockAsked > CLOCK_AGAIN_MS) void this.readClock();
    const now = this.now();
    el("emcomm-utc").textContent = `${now.toISOString().slice(11, 19)} UTC`;
    el("emcomm-local").textContent = `${now.toISOString().slice(0, 10)}, local ${now.toLocaleTimeString([], { hour12: false })}`;
    const tx = el("emcomm-tx");
    const on = this.txSince === null ? null : (performance.now() - this.txSince) / 1000;
    tx.textContent = on === null ? `receiving — at most ${this.limitS} s at a time` : `on the air ${Math.floor(on)} s of ${this.limitS} s`;
    tx.className = on === null ? "" : on >= this.limitS - WARN_BEFORE_S ? "warn" : "on";
  }

  // The guard's limit of one transmission, when the installation's is shorter.
  private async readLimit(): Promise<void> {
    const answer = await this.deps.request("status");
    const guard = answer.guard as { limits?: { hard_limit_s?: unknown } } | null | undefined;
    const limit = guard?.limits?.hard_limit_s;
    if (typeof limit === "number" && limit > 0) this.limitS = Math.min(HARD_LIMIT_S, limit);
    this.tick();
  }

  // The time by the server's clock: a message's filing time goes on the air,
  // and a phone's clock may be wrong (owner's decision 2026-12-13).
  private now(): Date {
    return new Date(Date.now() + 1000 * (this.clock ?? 0));
  }

  private async readClock(): Promise<void> {
    await this.list("", 1);
  }

  private async list(search: string, limit: number): Promise<Answer> {
    const asked = Date.now();
    this.clockAsked = performance.now();
    const answer = await this.deps.request("emcomm_list", { search, limit });
    if (answer.ok === true && typeof answer.now === "number") {
      this.clock = clockOffset(answer.now, asked, Date.now());
      el("emcomm-clock").textContent = clockNote(this.clock, answer.clock_synchronized);
    }
    return answer;
  }

  // ---- The log

  private async refresh(): Promise<void> {
    const run = ++this.refreshRun;
    const answer = await this.list(this.search.value, LIST_LIMIT);
    if (run !== this.refreshRun) return; // a newer list is on its way
    if (answer.ok !== true) {
      el("emcomm-total").textContent = `The log cannot be read: ${String(answer.message ?? answer.error)}`;
      return;
    }
    const messages = answer.messages as Message[];
    const total = Number(answer.total);
    el("emcomm-total").textContent =
      total > messages.length ? `the newest ${messages.length} of ${total}` : `${total} message${total === 1 ? "" : "s"}`;
    this.rows.replaceChildren(...messages.map((m) => this.row(m)));
    // The open message changed elsewhere; what is being typed stays.
    const open = this.message;
    if (open !== null && !this.dirty && !this.correcting && !this.busy) {
      const same = await this.deps.request("emcomm_get", { message_id: open.id });
      if (same.ok === true && this.message === open && !this.dirty && !this.correcting) this.fill(same.message as Message, false);
    }
  }

  private row(m: Message): HTMLElement {
    const tr = document.createElement("tr");
    tr.dataset.id = String(m.id);
    if (m.id === this.message?.id) tr.className = "open";
    if (m.content.exercise) tr.classList.add("exercise");
    const station = m.last_event?.station ?? "";
    const first = m.content.text.split("\n").join(" ");
    tr.append(
      make("td", utc(m.last_event?.at ?? m.created).slice(5)),
      make("td", m.direction === "sent" ? "→" : "←"),
      make("td", m.content.number === null ? "" : String(m.content.number)),
      make("td", m.content.precedence, `precedence-${m.content.precedence}`),
      make("td", station),
      make("td", `${m.content.exercise ? "EXERCISE " : ""}${first}`, "emcomm-words"),
      make("td", (STATE_NAMES[m.state] ?? m.state) + (m.check_ok === false ? " ⚠" : "")),
    );
    tr.title = m.check_ok === false ? `The check does not agree: ${m.words} words, check ${String(m.content.check)}` : "";
    tr.tabIndex = 0;
    const open = (): void => void this.open(m.id);
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (e) => {
      if (e.key === "Enter") open();
    });
    return tr;
  }

  private async open(id: number): Promise<void> {
    if (this.message?.id === id) {
      this.openPane("message");
      return;
    }
    if (!this.mayLeave()) return;
    const answer = await this.deps.request("emcomm_get", { message_id: id });
    if (answer.ok !== true) {
      el("emcomm-total").textContent = String(answer.message ?? answer.error);
      return;
    }
    this.fill(answer.message as Message);
    this.openPane("message");
  }

  // Text received by a digital mode, put into the form of a message received;
  // the operator checks it against what was received and saves it.
  receive(raw: string, mode: string, hz: number | null): void {
    if (!this.mayLeave()) return;
    this.dirty = false;
    this.show(true);
    this.begin("received");
    const { content, station, checksum } = readReceived(raw);
    this.messageExercise = this.messageExercise || content.exercise === true;
    this.put({
      form: "full",
      number: null,
      precedence: "",
      origin: "",
      check: null,
      place: "",
      time: "",
      date: "",
      address: "",
      signature: "",
      ...content,
      template: content.template ?? this.kept().template,
      exercise: this.messageExercise,
    });
    this.station.value = station;
    this.mode.value = mode;
    this.freq.value = hz === null ? "" : String(hz / 1000);
    this.dirty = true;
    this.showForm();
    this.error.textContent =
      (checksum === false ? "The JS8 checksum does not match: part of the message is wrong or missing. " : "") +
      "Check every field against the received text, then save.";
  }

  private mayLeave(): boolean {
    return !this.dirty || window.confirm("What you typed here is not saved. Drop it?");
  }

  // ---- The message

  private begin(direction: "sent" | "received"): void {
    if (!this.mayLeave()) return;
    const kept = this.kept();
    const now = this.now().toISOString();
    this.message = null;
    this.direction = direction;
    this.correcting = this.dirty = false;
    this.messageExercise = this.exercise.checked;
    this.put({
      form: "full",
      template: kept.template,
      exercise: this.messageExercise,
      number: null,
      precedence: direction === "sent" ? "R" : "",
      origin: direction === "sent" ? this.deps.callsign : "",
      check: null,
      place: direction === "sent" ? kept.place : "",
      time: direction === "sent" ? now.slice(11, 13) + now.slice(14, 16) : "",
      date: direction === "sent" ? now.slice(0, 10) : "",
      address: "",
      text: "",
      signature: "",
    });
    this.clearEvent();
    this.error.textContent = "";
    this.showForm();
    this.markOpenRow();
    this.openPane("message");
    (direction === "sent" ? this.field.address : this.station).focus();
  }

  private kept(): { place: string; template: Template } {
    try {
      const kept = JSON.parse(this.deps.load(KEPT_KEY) ?? "{}") as Record<string, unknown>;
      return {
        place: typeof kept.place === "string" ? kept.place : "",
        template: kept.template === "polish" ? "polish" : "international",
      };
    } catch {
      return { place: "", template: "international" };
    }
  }

  private close(): void {
    this.message = null;
    this.direction = null;
    this.correcting = this.dirty = false;
    this.error.textContent = "";
    this.showForm();
    this.markOpenRow();
    this.openPane("log");
  }

  // newly: opened by the operator, not only read again.
  private fill(message: Message, newly = true): void {
    const another = this.message?.id !== message.id;
    const same = !newly && this.message !== null && sameMessage(this.message, message);
    this.message = message;
    this.direction = message.direction;
    this.messageExercise = message.content.exercise;
    this.correcting = this.dirty = false;
    if (another) {
      const last = [...(message.events ?? [])].reverse().find((e) => e.state !== "received" && e.station !== "");
      el<HTMLInputElement>("emcomm-send-to").value = this.nextTo !== "" ? this.nextTo : (last?.station ?? "");
      this.nextTo = "";
    }
    // Something else changed in the log: what is shown before "Transmit" stays.
    if (!same) {
      if (this.prepared !== null && !newly) this.error.textContent = "The message was changed meanwhile: look at it, and at the preview, again.";
      this.unprepare();
    }
    this.put(message.content);
    if (newly) {
      this.clearEvent();
      this.error.textContent = "";
    }
    this.showForm();
    this.markOpenRow();
    if (el("emcomm").dataset.pane === "read") this.startReading(false);
  }

  private markOpenRow(): void {
    for (const tr of Array.from(this.rows.querySelectorAll("tr"))) {
      tr.classList.toggle("open", tr.dataset.id === String(this.message?.id));
    }
  }

  private put(c: Content): void {
    const f = this.field;
    f.form.value = c.form;
    f.template.value = c.template;
    f.number.value = c.number === null ? "" : String(c.number);
    f.precedence.value = c.precedence;
    f.origin.value = c.origin;
    f.check.value = c.check === null ? "" : String(c.check);
    f.place.value = c.place;
    f.time.value = c.time;
    f.date.value = c.date;
    f.address.value = c.address;
    f.text.value = c.text;
    f.signature.value = c.signature;
  }

  // What the form holds, or what is wrong with it.
  private content(): Content | string {
    const f = this.field;
    // Capitals, as the form shows them while typing (style.css; owner's decision 2026-12-13).
    const capitals = (input: HTMLInputElement | HTMLTextAreaElement): string => input.value.trim().toUpperCase();
    const whole = (input: HTMLInputElement, name: string): number | null | string => {
      const typed = input.value.trim();
      if (typed === "") return null;
      return /^\d+$/.test(typed) ? Number(typed) : `${name}: a whole number expected`;
    };
    const number = whole(f.number, "number");
    if (typeof number === "string") return number;
    const check = whole(f.check, "check");
    if (typeof check === "string") return check;
    return {
      form: f.form.value as Form,
      template: f.template.value as Template,
      exercise: this.messageExercise,
      number,
      precedence: f.precedence.value,
      origin: capitals(f.origin),
      check,
      place: capitals(f.place),
      time: f.time.value.replace(/[:\s]/g, ""),
      date: f.date.value.trim(),
      address: capitals(f.address),
      text: capitals(f.text),
      signature: capitals(f.signature),
    };
  }

  private editable(): boolean {
    return this.direction !== null && !this.locked() && (this.message === null || this.message.state === "draft" || this.correcting);
  }

  // Being sent, or sent and not in the log yet: the message stays as it goes out.
  private locked(): boolean {
    const id = this.message?.id;
    return id !== undefined && (this.sending?.message.id === id || this.unwritten.some((p) => p.id === id));
  }

  private showForm(): void {
    const open = this.message;
    const ours = this.direction === "sent";
    const isNew = open === null;
    const draft = open?.state === "draft";
    const editable = this.editable();
    const locked = this.locked();
    el("emcomm-empty").hidden = this.direction !== null;
    el("emcomm-open").hidden = this.direction === null;
    if (this.direction === null) return;
    const form = this.field.form.value as Form;
    const state = isNew ? "not saved yet" : (STATE_NAMES[open.state] ?? open.state);
    el("emcomm-heading").textContent = `${ours ? "Message to send" : "Message received"} — ${state}${this.dirty && !isNew ? ", changed" : ""}`;
    el("emcomm-message-exercise").hidden = !this.messageExercise;
    for (const input of Object.values(this.field)) input.disabled = !editable;
    // Ours: the server counts the check, and gives the number if none is typed.
    const words = countWords(this.field.text.value);
    if (ours) this.field.check.value = form === "full" ? String(words) : "";
    this.field.check.readOnly = ours;
    this.field.number.placeholder = ours ? "next" : "";
    for (const row of Array.from(this.form.querySelectorAll<HTMLElement>("[data-forms]"))) {
      row.hidden = !(row.dataset.forms ?? "").split(" ").includes(form);
    }
    const check = this.field.check.value.trim();
    const wrong = !ours && form !== "free" && check !== "" && Number(check) !== words;
    const count = el("emcomm-count");
    count.textContent = `${words} word${words === 1 ? "" : "s"}${wrong ? ` — the check says ${check}: ask for a repeat` : ""}`;
    count.className = wrong ? "warn" : "";
    el("emcomm-save").hidden = !editable;
    el("emcomm-save").textContent = this.correcting ? "Save correction" : ours ? "Save draft" : "Save";
    el("emcomm-correct").hidden = isNew || draft || this.correcting || locked;
    el("emcomm-discard").hidden = !(isNew || this.dirty || this.correcting);
    el("emcomm-delete").hidden = !draft || locked;
    el("emcomm-print").hidden = isNew;
    // The event: from whom a new received message came, or what happened to a kept one.
    el("emcomm-event").hidden = isNew && ours;
    el("emcomm-event-title").textContent = isNew ? "Received from" : "What happened to it";
    for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>("#emcomm [data-mark]"))) {
      const sentState = ["sent", "confirmed", "undelivered"].includes(button.dataset.mark ?? "");
      button.hidden = isNew || sentState !== ours || (draft && button.dataset.mark !== "sent");
      button.disabled = this.dirty || this.correcting || this.sending !== null || locked;
      button.title = this.dirty || this.correcting ? "Save the message first" : button.disabled ? "A message is being sent" : "Only a note in the log: nothing is transmitted";
    }
    el("emcomm-send").hidden = isNew;
    for (const id of ["emcomm-send-rtty", "emcomm-send-js8", "emcomm-send-psk"]) {
      el<HTMLButtonElement>(id).disabled = this.dirty || this.correcting || this.sending !== null || locked;
    }
    if (this.dirty || this.correcting) this.unprepare();
    this.showHistory();
  }

  private showHistory(): void {
    const open = this.message;
    const list = el("emcomm-history");
    const versions = (open?.history ?? []).filter(() => (open?.versions ?? 0) > 1);
    list.replaceChildren(
      ...(open?.events ?? []).map((e) => make("li", eventLine(e))),
      ...versions.map((v) =>
        make("li", `version ${v.n}, ${utc(v.at)} UTC, by ${v.account}: ${[v.content.number, v.content.precedence, v.content.origin, v.content.check, v.content.place, v.content.time, v.content.date, v.content.address, v.content.text, v.content.signature].filter((x) => x !== null && x !== "").join(" · ")}`),
      ),
    );
    el("emcomm-history-title").hidden = list.childElementCount === 0;
  }

  private clearEvent(): void {
    this.station.value = this.note.value = "";
    this.fromRadio();
  }

  // Frequency and mode as the radio has them now, and the time.
  private fromRadio(): void {
    const hz = this.deps.frequencyHz();
    this.freq.value = hz === null ? "" : String(hz / 1000);
    this.mode.value = onAirMode(this.deps.modeName());
    this.at.value = ""; // empty: the time of the click
    this.radioTyped = false;
  }

  // What happens to a kept message happens where the radio is now, not where
  // it was when the message was opened; what the operator typed stays.
  private followRadio(): void {
    if (this.message === null || this.radioTyped) return;
    const hz = this.deps.frequencyHz();
    const khz = hz === null ? "" : String(hz / 1000);
    const mode = onAirMode(this.deps.modeName());
    if (this.freq.value !== khz) this.freq.value = khz;
    if (this.mode.value !== mode) this.mode.value = mode;
  }

  private event(): Record<string, unknown> | string {
    const hz = parseKhz(this.freq.value);
    if (hz === undefined) return "frequency: kHz expected, for example 3760";
    const event: Record<string, unknown> = {
      station: this.station.value.trim().toUpperCase(),
      freq_hz: hz,
      mode: this.mode.value.trim().toUpperCase(),
      note: this.note.value.trim(),
    };
    if (this.at.value.trim() !== "") {
      const at = parseUtc(this.at.value);
      if (at === undefined) return "time: YYYY-MM-DD HH:MM in UTC expected, or empty for now";
      event.at = at;
    }
    return event;
  }

  // One change at a time: a double click does not save or mark twice.
  private async change(type: string, fields: Record<string, unknown>): Promise<Answer | null> {
    if (this.busy) return null;
    if (requestBytes(fields) > MAX_REQUEST_BYTES) {
      this.error.textContent = "The message is too long to be kept: shorten the text.";
      return null;
    }
    this.busy = true;
    this.error.textContent = "";
    try {
      const answer = await this.deps.request(type, fields);
      if (answer.ok === true) return answer;
      this.error.textContent = String(answer.message ?? answer.error);
      return null;
    } finally {
      this.busy = false;
    }
  }

  private async save(): Promise<void> {
    const content = this.content();
    if (typeof content === "string") {
      this.error.textContent = content;
      return;
    }
    const open = this.message;
    let answer: Answer | null;
    if (open !== null) {
      answer = await this.change("emcomm_update", { message_id: open.id, content });
    } else if (this.direction === "sent") {
      answer = await this.change("emcomm_add", { direction: "sent", content });
    } else {
      const event = this.event();
      if (typeof event === "string") {
        this.error.textContent = event;
        return;
      }
      answer = await this.change("emcomm_add", { direction: "received", content, event });
    }
    if (answer === null) return;
    if (this.direction === "sent") this.deps.save(KEPT_KEY, JSON.stringify({ place: content.place, template: content.template }));
    // A station chosen for "send to" is not for a message just received.
    const next = this.nextTo;
    if (open === null && this.direction === "received") this.nextTo = "";
    this.fill(answer.message as Message);
    if (this.direction === "received") this.nextTo = next;
    const lacks = this.direction === "sent" ? missing(content) : [];
    if (lacks.length > 0) this.error.textContent = `Saved. Before it is sent it still needs: ${lacks.join(", ")}.`;
  }

  // The operator says what happened; nothing is transmitted by it.
  private async mark(state: string): Promise<void> {
    const open = this.message;
    if (open === null || this.dirty || this.correcting || this.locked()) return;
    this.followRadio();
    const event = this.event();
    if (typeof event === "string") {
      this.error.textContent = event;
      this.openPane("message");
      return;
    }
    const answer = await this.change("emcomm_mark", { message_id: open.id, state, event });
    if (answer !== null) this.fill(answer.message as Message);
    this.openPane("message");
  }

  private async remove(): Promise<void> {
    const open = this.message;
    if (open === null || this.locked() || !window.confirm("Delete this draft?")) return;
    if ((await this.change("emcomm_delete", { message_id: open.id })) !== null) {
      this.close();
      void this.refresh();
    }
  }

  // A station of the net as the one to send to: of the message open, or of the
  // one opened next. Nothing is transmitted.
  private sendTo(call: string): void {
    if (this.message === null) {
      this.nextTo = call;
      el("emcomm-net-state").textContent = `${call} will be in “send to” of the message you open or save next.`;
      return;
    }
    el<HTMLInputElement>("emcomm-send-to").value = call;
    this.unprepare();
    this.openPane("message");
    el("emcomm-send").scrollIntoView({ block: "nearest" });
  }

  // ---- Sending by RTTY, JS8 and PSK (D69, D61, D68, D75)

  private carrier(mode: SendMode): Carrier {
    return mode === "RTTY" ? this.deps.rtty : mode === "PSK" ? this.deps.psk : this.deps.js8;
  }

  private carrierOf(mode: "RTTY" | "PSK"): RttyCarrier {
    return mode === "RTTY" ? this.deps.rtty : this.deps.psk;
  }

  private unprepare(): void {
    this.prepared = null;
    el("emcomm-preview").hidden = true;
  }

  // Seconds that may still be transmitted: what is left of the guard's duty
  // cycle, and for RTTY and PSK, one transmission, the guard's limit of one. A JS8
  // frame is a transmission of its own, far below that limit.
  private async room(mode: SendMode): Promise<number | null> {
    const answer = await this.deps.request("status");
    const guard = answer.guard as { limits?: Record<string, unknown>; duty?: Record<string, unknown> } | null | undefined;
    const hard = guard?.limits?.hard_limit_s;
    const most = guard?.limits?.duty_max_tx_s;
    const used = guard?.duty?.used_s;
    if (typeof hard !== "number" || typeof most !== "number" || typeof used !== "number") return null;
    this.dutyMost = most;
    const span = guard?.limits?.duty_window_s;
    if (typeof span === "number" && span > 0) this.dutyWindow = span;
    return mode === "JS8" ? most - used : Math.min(hard, most - used);
  }

  // What would go on the air, with every reason not to send it; nothing is
  // transmitted by this.
  private async check(message: Message, mode: SendMode): Promise<Prepared | string> {
    const ours = message.direction === "sent";
    const lacking = notReady(message.content, ours);
    if (lacking !== "") return `The message cannot go: ${lacking}.`;
    const to = el<HTMLInputElement>("emcomm-send-to").value.trim().toUpperCase();
    const wrong = wrongAddressee(to, mode === "JS8");
    if (wrong !== "") return wrong;
    const busy = this.carrier(mode).notReady();
    if (busy !== "") return `${mode}: ${busy}.`;
    const otherwise = ours ? "write it in words" : "it must go on exactly as received, so pass it on by voice";
    const clash = mode === "JS8" ? js8Clash(message.content) : mode === "PSK" ? pskClash(message.content) : rttyClash(message.content);
    if (clash !== "") return `${mode}: ${clash}: ${otherwise}.`;
    const plain =
      mode === "RTTY"
        ? toPlain(rttyMessage(message.content, this.deps.callsign, to), carriesRtty)
        : mode === "PSK"
          ? toPlain(pskMessage(message.content, this.deps.callsign, to), carriesPsk)
          : toPlain(js8Message(message.content), carriesJs8);
    if (plain.unknown.length > 0) {
      return `${mode} cannot send ${plain.unknown.map((c) => `“${c}”`).join(" ")}: ${otherwise}.`;
    }
    let shown = plain.text.trim();
    let seconds: number;
    let how = "";
    if (mode === "RTTY") seconds = rttySeconds(plain.text);
    else if (mode === "PSK") {
      const speed = this.deps.psk.speed();
      seconds = pskSeconds(plain.text, speed);
      how = `PSK${speed}`;
    } else {
      let plan: Js8Plan | null;
      try {
        plan = await this.deps.js8.plan(to, plain.text);
      } catch (err) {
        return `JS8: ${err instanceof Error ? err.message : String(err)}.`;
      }
      // What the stations will read must be the message, whole.
      if (plan === null || !plan.shown.includes(plain.text)) return `JS8 cannot send this message to ${to}.`;
      shown = plan.shown;
      seconds = plan.seconds;
      how = `${plan.submode}, tone ${plan.tone} Hz, ${plan.frames} frames in ${duration(plan.lasts)}`;
    }
    const room = await this.room(mode);
    if (room === null) return "The limits of the transmitter cannot be read; nothing was sent.";
    if ((mode !== "JS8" && plain.text.length > 1000) || seconds + SPARE_S > room) {
      return `Too long now: ${Math.ceil(seconds)} s${how === "" ? "" : ` (${how})`}, and ${Math.max(0, Math.floor(room - SPARE_S))} s may be transmitted. Shorten it, or wait for the duty cycle.`;
    }
    return { mode, message, text: plain.text, shown, changed: plain.changed, to, hz: this.carrier(mode).hz(), power: this.deps.power(), seconds, how };
  }

  private async prepare(mode: SendMode): Promise<void> {
    const open = this.message;
    if (open === null || this.dirty || this.correcting || this.sending !== null) return;
    this.unprepare();
    this.error.textContent = "";
    const prepared = await this.check(open, mode);
    if (this.message === null || !sameMessage(this.message, open) || this.dirty || this.correcting) return;
    if (typeof prepared === "string") {
      this.error.textContent = prepared;
      return;
    }
    this.prepared = prepared;
    const share = Math.round((100 * prepared.seconds) / this.dutyMost);
    el("emcomm-preview-facts").textContent =
      `${mode} to ${prepared.to}, ${mode === "RTTY" ? "mark on" : mode === "PSK" ? "signal on" : "dial"} ${prepared.hz === null ? "?" : (prepared.hz / 1000).toFixed(3)} kHz, ${prepared.power}. ` +
      (prepared.how === "" ? "" : `${prepared.how}. `) +
      `About ${Math.ceil(prepared.seconds)} s on the air (${share} % of the ${this.dutyMost} s allowed in ${Math.round(this.dutyWindow / 60)} minutes).`;
    el("emcomm-preview-changed").textContent = prepared.changed.length === 0 ? "" : `Replaced for ${mode}: ${prepared.changed.join(", ")}`;
    // Somebody else's words under the operator's callsign (D68, Third parties).
    el("emcomm-preview-group").hidden = !prepared.to.startsWith("@");
    el("emcomm-preview-third").hidden = open.direction === "sent";
    el("emcomm-preview-text").textContent = prepared.shown;
    el("emcomm-preview").hidden = false;
    el("emcomm-transmit").scrollIntoView({ block: "nearest" });
  }

  // The operator's click on "Transmit": the text shown, and no other.
  private async transmit(): Promise<void> {
    const shown = this.prepared;
    if (shown === null || this.sending !== null || this.message?.id !== shown.message.id) return;
    this.sending = shown; // a second click does nothing
    this.showForm(); // nor is the message changed from here on
    const again = await this.check(shown.message, shown.mode);
    if (typeof again === "string" || again.shown !== shown.shown || again.hz !== shown.hz || again.power !== shown.power || again.how !== shown.how) {
      this.sending = null;
      this.unprepare();
      this.error.textContent = typeof again === "string" ? again : "The radio or the message changed meanwhile: look at the preview again.";
      this.showForm();
      return;
    }
    this.unprepare();
    this.showForm();
    const name = shown.message.content.number === null ? "the message" : `No. ${shown.message.content.number}`;
    const bar = el("emcomm-onair");
    const progress = (part: number): void => {
      el("emcomm-onair-text").textContent = `Sending ${name} to ${shown.to} by ${shown.mode}: ${Math.round(100 * part)} %`;
    };
    progress(0);
    bar.hidden = false;
    const began = Date.now();
    const passing = shown.message.direction === "received";
    // Written down first, as if it were cut: so it stays if the page goes now.
    const entry = {
      id: shown.message.id,
      state: "interrupted",
      content: shown.message.content,
      began,
      event: {
        station: shown.to,
        freq_hz: shown.hz === null ? null : Math.round(shown.hz),
        mode: shown.mode,
        note: "the page was closed while it was being sent; a part may have been on the air",
      },
    };
    const kept = this.journal.keep(entry);
    const result = await (shown.mode === "JS8"
      ? this.deps.js8.send(shown.to, shown.text, progress)
      : this.carrierOf(shown.mode).send(shown.text, progress));
    bar.hidden = true;
    if (result.complete || result.onAir) {
      const took = Math.round((Date.now() - began) / 1000);
      const note = (result.complete ? `sent in full, ${took} s` : `cut after ${took} s: ${result.why}`).slice(0, 200);
      const state = result.complete ? (passing ? "passed_on" : "sent") : "interrupted";
      this.unwritten.push(this.journal.keep({ ...entry, state, event: { ...entry.event, note } }, kept.key));
      this.sending = null;
      await this.writePending();
    } else {
      this.sending = null;
      this.journal.drop(kept);
      if (this.unwritten.length === 0) this.journal.release();
    }
    if (!result.complete) this.error.textContent = result.onAir ? `Interrupted: ${result.why}. The message does not count as sent.` : `Nothing was sent: ${result.why}.`;
    this.showForm();
  }

  // What was on the air goes to the log, also after the connection broke.
  private async writePending(): Promise<void> {
    if (this.writing || this.busy) return;
    this.writing = true;
    try {
      while (this.unwritten.length > 0) {
        const entry = this.unwritten[0];
        const { id, state, content } = entry;
        // Seconds ago, not a time: this device's clock may be wrong.
        const event = { ...entry.event, ago_s: Math.max(0, (Date.now() - entry.began) / 1000) };
        const fields = { message_id: id, state, event, content };
        // Too long with its text for one request (it would break the connection): without it.
        let answer = await this.deps.request("emcomm_mark", requestBytes(fields) > MAX_REQUEST_BYTES ? { message_id: id, state, event } : fields);
        if (answer.error === "unknown_message") {
          // Deleted from another page meanwhile: what was sent belongs in the log.
          answer = await this.deps.request("emcomm_add", { direction: "sent", content });
          if (answer.ok === true) {
            entry.id = (answer.message as Message).id;
            continue;
          }
        }
        if (answer.ok !== true && answer.error === "disconnected") return; // again at the next tick
        this.unwritten.shift();
        this.journal.drop(entry);
        if (answer.ok !== true) this.error.textContent = `Not written to the log: ${String(answer.message ?? answer.error)}`;
        else if (this.message?.id === id && !this.dirty && !this.correcting) this.fill(answer.message as Message, false);
      }
      if (this.sending === null) this.journal.release();
    } finally {
      this.writing = false;
      this.showForm();
    }
  }

  // ---- Reading by voice

  private startReading(fromStart = true): void {
    // Only what is kept is read: the log then says what went on the air.
    const open = this.dirty || this.correcting ? null : this.message;
    this.parts = open === null ? [] : readingParts(open.content);
    this.part = fromStart ? 0 : Math.min(this.part, Math.max(0, this.parts.length - 1));
    el("emcomm-read-empty").hidden = this.parts.length > 0;
    el("emcomm-reading").hidden = this.parts.length === 0;
    el("emcomm-read-empty").textContent =
      this.direction === null ? "Open a message from the log to read it by voice." : "Save the message first: what is read is what the log holds.";
    if (open !== null && fromStart) {
      this.fromRadio();
      this.readStation.value = this.station.value;
    }
    this.showPart();
  }

  private step(by: number): void {
    this.part = Math.max(0, Math.min(this.parts.length - 1, this.part + by));
    this.showPart();
  }

  private showPart(): void {
    const part = this.parts[this.part];
    if (part === undefined) return;
    const template = this.message?.content.template ?? "international";
    el("emcomm-say").textContent = part.say;
    const spelled = el("emcomm-spelled");
    spelled.textContent = part.spelled;
    el("emcomm-words").replaceChildren(
      ...part.words.split(" ").filter((w) => w !== "").map((word) => {
        const button = make("button", word) as HTMLButtonElement;
        button.type = "button";
        button.title = "Spell this word";
        button.addEventListener("click", () => (spelled.textContent = spell(word, template)));
        return button;
      }),
    );
    el<HTMLButtonElement>("emcomm-back").disabled = this.part === 0;
    el<HTMLButtonElement>("emcomm-next").disabled = this.part === this.parts.length - 1;
    el("emcomm-step").textContent = `${this.part + 1} / ${this.parts.length}`;
    el("emcomm-parts").replaceChildren(
      ...this.parts.map((p, i) => {
        const li = make("li", [p.say, p.words].filter((x) => x !== "").join(": "));
        if (i === this.part) li.className = "now";
        else if (i < this.part) li.className = "done";
        li.addEventListener("click", () => {
          this.part = i;
          this.showPart();
        });
        return li;
      }),
    );
    // Only the list scrolls: the time on the air and the words stay in sight.
    const list = el("emcomm-parts");
    const now = list.children[this.part];
    if (now instanceof HTMLElement) list.scrollTop = now.offsetTop - list.clientHeight / 2;
  }

  // ---- Emergency frequencies

  private async loadFrequencies(): Promise<void> {
    const answer = await this.deps.request("emcomm_frequencies");
    if (answer.ok === true) this.showFrequencies(answer);
    else el("emcomm-freq-state").textContent = String(answer.message ?? answer.error);
  }

  private showFrequencies(answer: Answer): void {
    const region = answer.region;
    const span = Number(answer.span_hz);
    const source = el<HTMLAnchorElement>("emcomm-freq-source");
    source.href = String(answer.source);
    source.textContent = `IARU Region 1 page of ${String(answer.source_date)}`;
    el("emcomm-freq-state").textContent =
      region === null
        ? "Your account has no QTH locator, so its region is not known: the IARU's list cannot be chosen."
        : `IARU Region ${String(region)}. These are centres of activity: listen up to ${span / 1000} kHz either side.`;
    el("emcomm-own-state").textContent = typeof answer.station_error === "string" ? answer.station_error : "";
    const iaru = (answer.iaru as number[]).map((freq_hz): Frequency => ({ id: null, freq_hz, mode: "SSB", name: "IARU centre of activity", source: "IARU" }));
    const own = answer.station as Frequency[];
    el("emcomm-iaru-rows").replaceChildren(...iaru.map((f) => this.frequencyRow(f, span)));
    el("emcomm-own-rows").replaceChildren(...own.map((f) => this.frequencyRow(f, span)));
    el("emcomm-own-empty").hidden = own.length > 0;
    this.markNear();
  }

  private frequencyRow(f: Frequency, span: number): HTMLElement {
    const tr = document.createElement("tr");
    tr.dataset.hz = String(f.freq_hz);
    // Around a centre of activity; an own frequency is meant as it is (RTTY and
    // CW are tuned beside the signal, within OWN_SPAN_HZ).
    tr.dataset.span = String(f.id === null ? span : OWN_SPAN_HZ);
    const tune = make("button", "Set radio") as HTMLButtonElement;
    tune.type = "button";
    tune.title = "Sets the radio to this frequency and its mode; transmits nothing";
    tune.addEventListener("click", () => this.deps.tune(f));
    const cell = document.createElement("td");
    cell.append(tune);
    tr.append(make("td", (f.freq_hz / 1000).toLocaleString("en", { useGrouping: false, maximumFractionDigits: 3 })), make("td", shownMode(f)), cell);
    if (f.id !== null) {
      tr.append(make("td", f.name), make("td", f.source, "emcomm-source"));
      if (this.deps.admin) {
        const remove = make("button", "×") as HTMLButtonElement;
        remove.type = "button";
        remove.title = "Take this frequency off the station's list";
        remove.addEventListener("click", () => void this.deleteFrequency(f));
        const last = document.createElement("td");
        last.append(remove);
        tr.append(last);
      }
    }
    return tr;
  }

  // The frequencies the radio is at now.
  private markNear(): void {
    const hz = this.deps.frequencyHz();
    for (const tr of Array.from(document.querySelectorAll<HTMLElement>("#emcomm-frequencies tr[data-hz]"))) {
      tr.classList.toggle("near", isNear(hz, Number(tr.dataset.hz), Number(tr.dataset.span)));
    }
  }

  private async addFrequency(): Promise<void> {
    const state = el("emcomm-own-state");
    const typed = el<HTMLInputElement>("emcomm-own-khz");
    const name = el<HTMLInputElement>("emcomm-own-name");
    const source = el<HTMLInputElement>("emcomm-own-source");
    const freq_hz = parseKhz(typed.value);
    if (freq_hz === undefined || freq_hz === null) {
      state.textContent = "frequency: kHz expected, for example 3740";
      return;
    }
    const mode = el<HTMLSelectElement>("emcomm-own-mode").value as FrequencyMode;
    const answer = await this.deps.request("emcomm_frequency_add", { freq_hz, mode, name: name.value, source: source.value });
    if (answer.ok !== true) {
      state.textContent = String(answer.message ?? answer.error);
      return;
    }
    typed.value = name.value = source.value = "";
    this.showFrequencies(answer);
  }

  private async deleteFrequency(f: Frequency): Promise<void> {
    if (!window.confirm(`Take ${f.freq_hz / 1000} kHz (${f.name}) off the station's list?`)) return;
    const answer = await this.deps.request("emcomm_frequency_delete", { frequency_id: f.id });
    if (answer.ok === true) this.showFrequencies(answer);
    else el("emcomm-own-state").textContent = String(answer.message ?? answer.error);
  }

  // ---- Print

  private async printLog(): Promise<void> {
    try {
      const response = await fetch("/api/emcomm.txt", { credentials: "same-origin" });
      if (!response.ok) throw new Error(`the server answered ${response.status}`);
      this.print(await response.text());
    } catch (err) {
      el("emcomm-total").textContent = `The log cannot be printed: ${String(err instanceof Error ? err.message : err)}`;
    }
  }

  // style.css prints only this element when it is filled.
  private print(text: string): void {
    const area = el("print-area");
    area.textContent = text;
    document.body.classList.add("printing");
    const done = (): void => {
      document.body.classList.remove("printing");
      area.textContent = "";
    };
    window.addEventListener("afterprint", done, { once: true });
    window.print();
  }
}
