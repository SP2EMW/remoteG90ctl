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
import { installHelp } from "./emcomm-help.js";
import { typingTarget } from "./keys.js";

type Answer = Record<string, unknown>;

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
}

type Pane = "log" | "message" | "read" | "frequencies";
const PANES: readonly Pane[] = ["log", "message", "read", "frequencies"];
const KEPT_KEY = "remoteg90ctl.emcomm"; // the place and the template used last
// Kept for this tab, also over a reload; a new login or tab starts without it.
const EXERCISE_KEY = "remoteg90ctl.emcomm.exercise";
const LIST_LIMIT = 200;
const HARD_LIMIT_S = 180; // AGENTS.md rule 4; the guard's own limit is read when it is lower
const WARN_BEFORE_S = 30;
const OWN_SPAN_HZ = 3000;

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

export class EmcommView {
  private readonly exercise = el<HTMLInputElement>("emcomm-exercise");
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
  private refreshRun = 0;
  private searchTimer: number | undefined;

  private parts: Part[] = [];
  private part = 0;
  private txSince: number | null = null;
  private limitS = HARD_LIMIT_S;

  constructor(private readonly deps: EmcommDeps) {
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
    installHelp(el("emcomm"), el("emcomm-bubble"), () => this.direction === "received", () => this.field.template.value as Template);
    this.field.template.value = this.kept().template; // the language of the help, before any message
    el("emcomm-own").hidden = !deps.admin;
    el<HTMLFormElement>("emcomm-own").addEventListener("submit", (e) => {
      e.preventDefault();
      void this.addFrequency();
    });
    el("emcomm-radio-now").addEventListener("click", () => this.fromRadio());
    el("emcomm-back").addEventListener("click", () => this.step(-1));
    el("emcomm-next").addEventListener("click", () => this.step(1));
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
      if (this.dirty) e.preventDefault();
    });
    window.setInterval(() => this.tick(), 500);
    deps.onEvent((message) => {
      if (message.event === "emcomm_changed" && this.active) void this.refresh();
      if (message.event === "emcomm_frequencies_changed" && this.active) void this.loadFrequencies();
      if (message.event === "radio_transmitting") {
        const on = message.active === true && message.leased === true;
        this.txSince = on ? (this.txSince ?? performance.now()) : null;
        this.tick();
      }
    });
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
    }
  }

  // The panes: beside the log on a wide screen, one at a time on a narrow one
  // (style.css).
  private openPane(pane: Pane): void {
    el("emcomm").dataset.pane = pane;
    for (const p of PANES) el(`emcomm-tab-${p}`).setAttribute("aria-pressed", String(p === pane));
    if (pane === "read") this.startReading();
  }

  private showExercise(): void {
    el("emcomm").classList.toggle("exercise", this.exercise.checked);
    this.showForm();
  }

  private tick(): void {
    if (!this.active) return;
    this.markNear();
    const now = new Date();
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

  // ---- The log

  private async refresh(): Promise<void> {
    const run = ++this.refreshRun;
    const answer = await this.deps.request("emcomm_list", { search: this.search.value, limit: LIST_LIMIT });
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

  private mayLeave(): boolean {
    return !this.dirty || window.confirm("What you typed here is not saved. Drop it?");
  }

  // ---- The message

  private begin(direction: "sent" | "received"): void {
    if (!this.mayLeave()) return;
    const kept = this.kept();
    const now = new Date().toISOString();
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
    this.message = message;
    this.direction = message.direction;
    this.messageExercise = message.content.exercise;
    this.correcting = this.dirty = false;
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
      origin: f.origin.value.trim().toUpperCase(),
      check,
      place: f.place.value.trim(),
      time: f.time.value.replace(/[:\s]/g, ""),
      date: f.date.value.trim(),
      address: f.address.value.trim(),
      text: f.text.value.trim(),
      signature: f.signature.value.trim(),
    };
  }

  private editable(): boolean {
    return this.direction !== null && (this.message === null || this.message.state === "draft" || this.correcting);
  }

  private showForm(): void {
    const open = this.message;
    const ours = this.direction === "sent";
    const isNew = open === null;
    const draft = open?.state === "draft";
    const editable = this.editable();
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
    el("emcomm-correct").hidden = isNew || draft || this.correcting;
    el("emcomm-discard").hidden = !(isNew || this.dirty || this.correcting);
    el("emcomm-delete").hidden = !draft;
    el("emcomm-print").hidden = isNew;
    // The event: from whom a new received message came, or what happened to a kept one.
    el("emcomm-event").hidden = isNew && ours;
    el("emcomm-event-title").textContent = isNew ? "Received from" : "What happened to it";
    for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>("#emcomm [data-mark]"))) {
      const sentState = ["sent", "confirmed", "undelivered"].includes(button.dataset.mark ?? "");
      button.hidden = isNew || sentState !== ours || (draft && button.dataset.mark !== "sent");
      button.disabled = this.dirty || this.correcting;
      button.title = button.disabled ? "Save the message first" : "Only a note in the log: nothing is transmitted";
    }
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
    this.fill(answer.message as Message);
    const lacks = this.direction === "sent" ? missing(content) : [];
    if (lacks.length > 0) this.error.textContent = `Saved. Before it is sent it still needs: ${lacks.join(", ")}.`;
  }

  // The operator says what happened; nothing is transmitted by it.
  private async mark(state: string): Promise<void> {
    const open = this.message;
    if (open === null || this.dirty || this.correcting) return;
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
    if (open === null || !window.confirm("Delete this draft?")) return;
    if ((await this.change("emcomm_delete", { message_id: open.id })) !== null) {
      this.close();
      void this.refresh();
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
