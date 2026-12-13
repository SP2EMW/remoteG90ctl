// SPDX-License-Identifier: GPL-3.0-or-later
//
// The stations in an emergency net (decisions.md D69): who is checked in, the
// last contact with each, and who took over the duty. One list for the
// station, kept by the server. Nothing here transmits or changes the radio,
// and nobody is checked in but by the operator's click. What was typed or
// heard is shown as text only (textContent), never as HTML.
import { isCallsign } from "./callsign.js";
import { parseKhz } from "./emcomm.js";
const CANDIDATE_S = 3600; // heard within this time: perhaps still there
const MAX_CANDIDATES = 20;
// In the order they checked in, or the longest silent first; those checked
// out always last.
export function ordered(stations, bySilence) {
    const at = (s) => (bySilence ? s.last_contact : s.checked_in);
    return [...stations].sort((a, b) => Number(a.checked_out !== null) - Number(b.checked_out !== null) || at(a) - at(b) || a.call.localeCompare(b.call));
}
// "18:42 (12 min)", with the day when it was not today.
export function contactTime(at, now) {
    const when = new Date(at * 1000).toISOString();
    const today = new Date(now * 1000).toISOString().slice(0, 10) === when.slice(0, 10);
    const minutes = Math.max(0, Math.floor((now - at) / 60));
    const ago = minutes < 120 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
    return `${today ? "" : `${when.slice(5, 10)} `}${when.slice(11, 16)} (${ago})`;
}
// Stations heard by JS8 that are not in the net, the latest first.
export function candidates(heard, stations) {
    const inNet = new Set(stations.filter((s) => s.checked_out === null).map((s) => s.call));
    return heard
        .filter((h) => isCallsign(h.call) && !inNet.has(h.call) && h.ago <= CANDIDATE_S)
        .sort((a, b) => b.at - a.at)
        .slice(0, MAX_CANDIDATES);
}
function el(id) {
    const found = document.getElementById(id);
    if (found === null)
        throw new Error(`missing element #${id}`);
    return found;
}
function cell(text, className = "") {
    const td = document.createElement("td");
    td.textContent = text;
    if (className !== "")
        td.className = className;
    return td;
}
function button(label, title, action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = title;
    b.addEventListener("click", action);
    return b;
}
export class StationsPane {
    constructor(deps) {
        this.deps = deps;
        this.call = el("emcomm-net-call");
        this.place = el("emcomm-net-place");
        this.power = el("emcomm-net-power");
        this.note = el("emcomm-net-note");
        this.state = el("emcomm-net-state");
        this.stations = [];
        this.bySilence = false;
        this.busy = false;
        this.shownHeard = "";
        this.offset = 0; // the server's clock less this device's, seconds: the list has the server's times
        this.filled = ""; // the station whose details the form holds
        this.call.addEventListener("input", () => this.known());
        el("emcomm-net-form").addEventListener("submit", (e) => {
            e.preventDefault();
            void this.checkIn();
        });
        el("emcomm-net-silence").addEventListener("click", () => {
            this.bySilence = !this.bySilence;
            el("emcomm-net-silence").setAttribute("aria-pressed", String(this.bySilence));
            this.show();
        });
        el("emcomm-duty-form").addEventListener("submit", (e) => {
            e.preventDefault();
            void this.handOver();
        });
    }
    async load() {
        const answer = await this.deps.request("emcomm_stations");
        if (answer.ok === true)
            this.take(answer);
        else
            this.state.textContent = String(answer.message ?? answer.error);
    }
    // Once in a while: the minutes since the last contact, and who is heard now.
    // Only the texts change, so that a button does not move under a click.
    tick() {
        const now = this.now();
        for (const td of Array.from(el("emcomm-net-rows").querySelectorAll("td[data-at]"))) {
            const text = contactTime(Number(td.dataset.at), now);
            if (td.textContent !== text)
                td.textContent = text;
        }
        this.showHeard();
    }
    now() {
        return Date.now() / 1000 + this.offset;
    }
    take(answer) {
        if (typeof answer.now === "number")
            this.offset = answer.now - Date.now() / 1000;
        this.stations = answer.stations;
        this.show();
        const duty = answer.duty;
        el("emcomm-duty-list").replaceChildren(...duty.map((d) => {
            const li = document.createElement("li");
            const when = new Date(d.at * 1000).toISOString().slice(0, 16).replace("T", " ");
            li.textContent = `${when} UTC ${d.operator}${d.note === "" ? "" : `: ${d.note}`} (by ${d.account})${d.exercise ? " EXERCISE" : ""}`;
            return li;
        }));
    }
    // One change at a time: a double click is one entry.
    async change(type, fields) {
        if (this.busy)
            return false;
        this.busy = true;
        this.state.textContent = "";
        try {
            const answer = await this.deps.request(type, { ...fields, exercise: this.deps.exercise() });
            if (answer.ok === true)
                this.take(answer);
            else
                this.state.textContent = String(answer.message ?? answer.error);
            return answer.ok === true;
        }
        finally {
            this.busy = false;
        }
    }
    where() {
        const { khz, mode } = this.deps.radio();
        return { freq_hz: parseKhz(khz) ?? null, mode };
    }
    // A station already in the net typed again: its details come into the form,
    // so that Enter does not wipe them.
    known() {
        const call = this.call.value.trim().toUpperCase();
        const station = this.stations.find((s) => s.call === call && s.checked_out === null);
        if (station !== undefined)
            this.edit(station);
        else if (this.filled !== "")
            this.clearDetails();
    }
    edit(station) {
        if (this.call.value.trim().toUpperCase() !== station.call)
            this.call.value = station.call;
        this.place.value = station.place;
        this.power.value = station.power;
        this.note.value = station.note;
        this.filled = station.call;
    }
    clearDetails() {
        this.place.value = this.power.value = this.note.value = "";
        this.filled = "";
    }
    async checkIn() {
        const done = await this.change("emcomm_station_in", {
            call: this.call.value,
            place: this.place.value,
            power: this.power.value,
            note: this.note.value,
            ...this.where(),
        });
        if (!done)
            return;
        this.call.value = "";
        this.clearDetails();
        this.call.focus();
    }
    async handOver() {
        const operator = el("emcomm-duty-who");
        const note = el("emcomm-duty-note");
        if (await this.change("emcomm_hand_over", { operator: operator.value, note: note.value }))
            operator.value = note.value = "";
    }
    show() {
        const now = this.now();
        const inNet = this.stations.filter((s) => s.checked_out === null).length;
        el("emcomm-net-count").textContent = `${inNet} in the net`;
        el("emcomm-net-rows").replaceChildren(...ordered(this.stations, this.bySilence).map((s) => {
            const tr = document.createElement("tr");
            const call = cell("");
            const contact = cell(contactTime(s.last_contact, now));
            contact.dataset.at = String(s.last_contact);
            contact.title = s.mode;
            const actions = cell("", "emcomm-net-actions");
            if (s.checked_out === null) {
                call.append(button(s.call, "Its details into the form above, to change them", () => {
                    this.edit(s);
                    this.place.focus();
                }));
                actions.append(button("Heard", "A contact with this station now; only a note in the log", () => void this.change("emcomm_station_heard", { call: s.call, ...this.where() })), button("send to", "Its callsign into “send to” of a message; nothing is transmitted", () => this.deps.sendTo(s.call)), button("Check out", "The station leaves the net", () => void this.change("emcomm_station_out", { call: s.call, ...this.where() })));
            }
            else {
                tr.className = "out";
                call.textContent = s.call;
                actions.append(`checked out ${new Date(s.checked_out * 1000).toISOString().slice(11, 16)} `);
            }
            actions.append(button("×", "Take this callsign off the list: it was typed by mistake", () => {
                if (window.confirm(`Take ${s.call} off the list? Only for a callsign typed by mistake: the log says so. A station that leaves the net is checked out.`)) {
                    void this.change("emcomm_station_remove", { call: s.call });
                }
            }));
            tr.append(call, cell(s.place), cell(s.power), cell(s.note), contact, actions);
            return tr;
        }));
        el("emcomm-net-empty").hidden = this.stations.length > 0;
        this.showHeard();
    }
    showHeard() {
        const heard = candidates(this.deps.js8Heard(), this.stations);
        const key = JSON.stringify(heard.map((h) => ({ ...h, ago: 0 })));
        const shownAt = performance.now();
        if (key === this.shownHeard)
            return;
        this.shownHeard = key;
        el("emcomm-net-heard").hidden = heard.length === 0;
        el("emcomm-net-heard-rows").replaceChildren(...heard.map((h) => {
            const tr = document.createElement("tr");
            const actions = cell("");
            const snr = `${h.snr < 0 ? "−" : "+"}${Math.abs(h.snr)} dB`;
            actions.append(button("Check in", "Into the net, with its locator as the place", () => void this.change("emcomm_station_in", { call: h.call, place: h.grid ?? "", ago_s: h.ago + (performance.now() - shownAt) / 1000, freq_hz: parseKhz(this.deps.radio().khz) ?? null, mode: "JS8" })));
            tr.append(cell(h.call), cell(h.grid ?? ""), cell(snr), cell(new Date(h.at).toISOString().slice(11, 16)), actions);
            return tr;
        }));
    }
}
