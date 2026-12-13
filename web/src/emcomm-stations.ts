// SPDX-License-Identifier: GPL-3.0-or-later
//
// The stations in an emergency net (decisions.md D69): who is checked in, the
// last contact with each, and who took over the duty. One list for the
// station, kept by the server. Nothing here transmits or changes the radio,
// and nobody is checked in but by the operator's click. What was typed or
// heard is shown as text only (textContent), never as HTML.

import { isCallsign } from "./callsign.js";
import { parseKhz } from "./emcomm.js";

export interface NetStation {
  call: string;
  place: string;
  power: string;
  note: string;
  account: string;
  checked_in: number; // UTC seconds
  last_contact: number;
  mode: string; // of the last contact
  checked_out: number | null;
}

export interface Duty {
  at: number;
  operator: string;
  account: string;
  note: string;
  exercise: boolean;
}

// A station the JS8 window has heard.
export interface HeardStation {
  call: string;
  grid: string | null;
  snr: number;
  at: number; // UTC ms, by the server's clock
  ago: number; // seconds since then
}

const CANDIDATE_S = 3600; // heard within this time: perhaps still there
const MAX_CANDIDATES = 20;

// In the order they checked in, or the longest silent first; those checked
// out always last.
export function ordered(stations: readonly NetStation[], bySilence: boolean): NetStation[] {
  const at = (s: NetStation): number => (bySilence ? s.last_contact : s.checked_in);
  return [...stations].sort((a, b) => Number(a.checked_out !== null) - Number(b.checked_out !== null) || at(a) - at(b) || a.call.localeCompare(b.call));
}

// "18:42 (12 min)", with the day when it was not today.
export function contactTime(at: number, now: number): string {
  const when = new Date(at * 1000).toISOString();
  const today = new Date(now * 1000).toISOString().slice(0, 10) === when.slice(0, 10);
  const minutes = Math.max(0, Math.floor((now - at) / 60));
  const ago = minutes < 120 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
  return `${today ? "" : `${when.slice(5, 10)} `}${when.slice(11, 16)} (${ago})`;
}

// Stations heard by JS8 that are not in the net, the latest first.
export function candidates(heard: readonly HeardStation[], stations: readonly NetStation[]): HeardStation[] {
  const inNet = new Set(stations.filter((s) => s.checked_out === null).map((s) => s.call));
  return heard
    .filter((h) => isCallsign(h.call) && !inNet.has(h.call) && h.ago <= CANDIDATE_S)
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_CANDIDATES);
}

export interface StationsDeps {
  request(type: string, fields?: Record<string, unknown>): Promise<Record<string, unknown>>;
  // Where the radio is now: kHz as text and the mode as it is on the air.
  radio(): { khz: string; mode: string };
  exercise(): boolean;
  js8Heard(): HeardStation[];
  sendTo(call: string): void; // the call into "send to" of a message
}

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`missing element #${id}`);
  return found as T;
}

function cell(text: string, className = ""): HTMLTableCellElement {
  const td = document.createElement("td");
  td.textContent = text;
  if (className !== "") td.className = className;
  return td;
}

function button(label: string, title: string, action: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.title = title;
  b.addEventListener("click", action);
  return b;
}

export class StationsPane {
  private readonly call = el<HTMLInputElement>("emcomm-net-call");
  private readonly place = el<HTMLInputElement>("emcomm-net-place");
  private readonly power = el<HTMLInputElement>("emcomm-net-power");
  private readonly note = el<HTMLInputElement>("emcomm-net-note");
  private readonly state = el("emcomm-net-state");
  private stations: NetStation[] = [];
  private bySilence = false;
  private busy = false;
  private shownHeard = "";
  private offset = 0; // the server's clock less this device's, seconds: the list has the server's times
  private filled = ""; // the station whose details the form holds

  constructor(private readonly deps: StationsDeps) {
    this.call.addEventListener("input", () => this.known());
    el<HTMLFormElement>("emcomm-net-form").addEventListener("submit", (e) => {
      e.preventDefault();
      void this.checkIn();
    });
    el("emcomm-net-silence").addEventListener("click", () => {
      this.bySilence = !this.bySilence;
      el("emcomm-net-silence").setAttribute("aria-pressed", String(this.bySilence));
      this.show();
    });
    el<HTMLFormElement>("emcomm-duty-form").addEventListener("submit", (e) => {
      e.preventDefault();
      void this.handOver();
    });
  }

  async load(): Promise<void> {
    const answer = await this.deps.request("emcomm_stations");
    if (answer.ok === true) this.take(answer);
    else this.state.textContent = String(answer.message ?? answer.error);
  }

  // Once in a while: the minutes since the last contact, and who is heard now.
  // Only the texts change, so that a button does not move under a click.
  tick(): void {
    const now = this.now();
    for (const td of Array.from(el("emcomm-net-rows").querySelectorAll<HTMLElement>("td[data-at]"))) {
      const text = contactTime(Number(td.dataset.at), now);
      if (td.textContent !== text) td.textContent = text;
    }
    this.showHeard();
  }

  private now(): number {
    return Date.now() / 1000 + this.offset;
  }

  private take(answer: Record<string, unknown>): void {
    if (typeof answer.now === "number") this.offset = answer.now - Date.now() / 1000;
    this.stations = answer.stations as NetStation[];
    this.show();
    const duty = answer.duty as Duty[];
    el("emcomm-duty-list").replaceChildren(
      ...duty.map((d) => {
        const li = document.createElement("li");
        const when = new Date(d.at * 1000).toISOString().slice(0, 16).replace("T", " ");
        li.textContent = `${when} UTC ${d.operator}${d.note === "" ? "" : `: ${d.note}`} (by ${d.account})${d.exercise ? " EXERCISE" : ""}`;
        return li;
      }),
    );
  }

  // One change at a time: a double click is one entry.
  private async change(type: string, fields: Record<string, unknown>): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.state.textContent = "";
    try {
      const answer = await this.deps.request(type, { ...fields, exercise: this.deps.exercise() });
      if (answer.ok === true) this.take(answer);
      else this.state.textContent = String(answer.message ?? answer.error);
      return answer.ok === true;
    } finally {
      this.busy = false;
    }
  }

  private where(): Record<string, unknown> {
    const { khz, mode } = this.deps.radio();
    return { freq_hz: parseKhz(khz) ?? null, mode };
  }

  // A station already in the net typed again: its details come into the form,
  // so that Enter does not wipe them.
  private known(): void {
    const call = this.call.value.trim().toUpperCase();
    const station = this.stations.find((s) => s.call === call && s.checked_out === null);
    if (station !== undefined) this.edit(station);
    else if (this.filled !== "") this.clearDetails();
  }

  private edit(station: NetStation): void {
    if (this.call.value.trim().toUpperCase() !== station.call) this.call.value = station.call;
    this.place.value = station.place;
    this.power.value = station.power;
    this.note.value = station.note;
    this.filled = station.call;
  }

  private clearDetails(): void {
    this.place.value = this.power.value = this.note.value = "";
    this.filled = "";
  }

  private async checkIn(): Promise<void> {
    const done = await this.change("emcomm_station_in", {
      call: this.call.value,
      place: this.place.value,
      power: this.power.value,
      note: this.note.value,
      ...this.where(),
    });
    if (!done) return;
    this.call.value = "";
    this.clearDetails();
    this.call.focus();
  }

  private async handOver(): Promise<void> {
    const operator = el<HTMLInputElement>("emcomm-duty-who");
    const note = el<HTMLInputElement>("emcomm-duty-note");
    if (await this.change("emcomm_hand_over", { operator: operator.value, note: note.value })) operator.value = note.value = "";
  }

  private show(): void {
    const now = this.now();
    const inNet = this.stations.filter((s) => s.checked_out === null).length;
    el("emcomm-net-count").textContent = `${inNet} in the net`;
    el("emcomm-net-rows").replaceChildren(
      ...ordered(this.stations, this.bySilence).map((s) => {
        const tr = document.createElement("tr");
        const call = cell("");
        const contact = cell(contactTime(s.last_contact, now));
        contact.dataset.at = String(s.last_contact);
        contact.title = s.mode;
        const actions = cell("", "emcomm-net-actions");
        if (s.checked_out === null) {
          call.append(
            button(s.call, "Its details into the form above, to change them", () => {
              this.edit(s);
              this.place.focus();
            }),
          );
          actions.append(
            button("Heard", "A contact with this station now; only a note in the log", () => void this.change("emcomm_station_heard", { call: s.call, ...this.where() })),
            button("send to", "Its callsign into “send to” of a message; nothing is transmitted", () => this.deps.sendTo(s.call)),
            button("Check out", "The station leaves the net", () => void this.change("emcomm_station_out", { call: s.call, ...this.where() })),
          );
        } else {
          tr.className = "out";
          call.textContent = s.call;
          actions.append(`checked out ${new Date(s.checked_out * 1000).toISOString().slice(11, 16)} `);
        }
        actions.append(
          button("×", "Take this callsign off the list: it was typed by mistake", () => {
            if (window.confirm(`Take ${s.call} off the list? Only for a callsign typed by mistake: the log says so. A station that leaves the net is checked out.`)) {
              void this.change("emcomm_station_remove", { call: s.call });
            }
          }),
        );
        tr.append(call, cell(s.place), cell(s.power), cell(s.note), contact, actions);
        return tr;
      }),
    );
    el("emcomm-net-empty").hidden = this.stations.length > 0;
    this.showHeard();
  }

  private showHeard(): void {
    const heard = candidates(this.deps.js8Heard(), this.stations);
    const key = JSON.stringify(heard.map((h) => ({ ...h, ago: 0 })));
    const shownAt = performance.now();
    if (key === this.shownHeard) return;
    this.shownHeard = key;
    el("emcomm-net-heard").hidden = heard.length === 0;
    el("emcomm-net-heard-rows").replaceChildren(
      ...heard.map((h) => {
        const tr = document.createElement("tr");
        const actions = cell("");
        const snr = `${h.snr < 0 ? "−" : "+"}${Math.abs(h.snr)} dB`;
        actions.append(
          button("Check in", "Into the net, with its locator as the place", () =>
            void this.change("emcomm_station_in", { call: h.call, place: h.grid ?? "", ago_s: h.ago + (performance.now() - shownAt) / 1000, freq_hz: parseKhz(this.deps.radio().khz) ?? null, mode: "JS8" }),
          ),
        );
        tr.append(cell(h.call), cell(h.grid ?? ""), cell(snr), cell(new Date(h.at).toISOString().slice(11, 16)), actions);
        return tr;
      }),
    );
  }
}
