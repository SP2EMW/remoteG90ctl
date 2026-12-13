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
import { MAX_REQUEST_BYTES, STATE_NAMES, countWords, eventLine, isNear, missing, onAirMode, parseKhz, parseUtc, printable, readingParts, requestBytes, shownMode, spell, utc, } from "./emcomm.js";
import { installHelp } from "./emcomm-help.js";
import { typingTarget } from "./keys.js";
const PANES = ["log", "message", "read", "frequencies"];
const KEPT_KEY = "remoteg90ctl.emcomm"; // the place and the template used last
// Kept for this tab, also over a reload; a new login or tab starts without it.
const EXERCISE_KEY = "remoteg90ctl.emcomm.exercise";
const LIST_LIMIT = 200;
const HARD_LIMIT_S = 180; // AGENTS.md rule 4; the guard's own limit is read when it is lower
const WARN_BEFORE_S = 30;
const OWN_SPAN_HZ = 3000;
function el(id) {
    const found = document.getElementById(id);
    if (found === null)
        throw new Error(`missing element #${id}`);
    return found;
}
function make(tag, text, className = "") {
    const e = document.createElement(tag);
    e.textContent = text;
    if (className !== "")
        e.className = className;
    return e;
}
export class EmcommView {
    constructor(deps) {
        this.deps = deps;
        this.exercise = el("emcomm-exercise");
        this.rows = el("emcomm-rows");
        this.search = el("emcomm-search");
        this.form = el("emcomm-form");
        this.error = el("emcomm-error");
        this.field = {
            form: el("emcomm-kind"),
            template: el("emcomm-template"),
            number: el("emcomm-number"),
            precedence: el("emcomm-precedence"),
            origin: el("emcomm-origin"),
            check: el("emcomm-check"),
            place: el("emcomm-place"),
            time: el("emcomm-time"),
            date: el("emcomm-date"),
            address: el("emcomm-address"),
            text: el("emcomm-text"),
            signature: el("emcomm-signature"),
        };
        this.station = el("emcomm-station");
        this.readStation = el("emcomm-read-station"); // the same, while reading
        this.freq = el("emcomm-freq");
        this.mode = el("emcomm-mode");
        this.at = el("emcomm-at");
        this.note = el("emcomm-note");
        this.active = false;
        this.message = null; // the one open, as the server has it
        this.direction = null; // of what the form holds
        this.correcting = false;
        this.dirty = false;
        this.busy = false;
        this.messageExercise = false; // the open message's own mark
        this.refreshRun = 0;
        this.parts = [];
        this.part = 0;
        this.txSince = null;
        this.limitS = HARD_LIMIT_S;
        el("view-radio").addEventListener("click", () => this.show(false));
        el("view-emcomm").addEventListener("click", () => this.show(true));
        for (const pane of PANES)
            el(`emcomm-tab-${pane}`).addEventListener("click", () => this.openPane(pane));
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
            if (this.message !== null)
                this.print(printable(this.message));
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
            if (!this.mayLeave())
                return;
            const open = this.message;
            if (open === null)
                this.close();
            else
                this.fill(open);
        });
        el("emcomm-delete").addEventListener("click", () => void this.remove());
        for (const button of Array.from(document.querySelectorAll("#emcomm [data-mark]"))) {
            button.addEventListener("click", () => void this.mark(button.dataset.mark ?? ""));
        }
        installHelp(el("emcomm"), el("emcomm-bubble"), () => this.direction === "received", () => this.field.template.value);
        this.field.template.value = this.kept().template; // the language of the help, before any message
        el("emcomm-own").hidden = !deps.admin;
        el("emcomm-own").addEventListener("submit", (e) => {
            e.preventDefault();
            void this.addFrequency();
        });
        el("emcomm-radio-now").addEventListener("click", () => this.fromRadio());
        el("emcomm-back").addEventListener("click", () => this.step(-1));
        el("emcomm-next").addEventListener("click", () => this.step(1));
        this.readStation.addEventListener("input", () => (this.station.value = this.readStation.value));
        // While reading, the arrows turn the parts over: elsewhere they tune the
        // radio (keys.ts), which must not happen in the middle of a message.
        window.addEventListener("keydown", (e) => {
            if (!this.active || el("emcomm").dataset.pane !== "read" || typingTarget(e.target))
                return;
            if (e.ctrlKey || e.metaKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight"))
                return;
            e.preventDefault();
            e.stopImmediatePropagation();
            this.step(e.key === "ArrowRight" ? 1 : -1);
        }, true);
        window.addEventListener("beforeunload", (e) => {
            if (this.dirty)
                e.preventDefault();
        });
        window.setInterval(() => this.tick(), 500);
        deps.onEvent((message) => {
            if (message.event === "emcomm_changed" && this.active)
                void this.refresh();
            if (message.event === "emcomm_frequencies_changed" && this.active)
                void this.loadFrequencies();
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
    show(on) {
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
    openPane(pane) {
        el("emcomm").dataset.pane = pane;
        for (const p of PANES)
            el(`emcomm-tab-${p}`).setAttribute("aria-pressed", String(p === pane));
        if (pane === "read")
            this.startReading();
    }
    showExercise() {
        el("emcomm").classList.toggle("exercise", this.exercise.checked);
        this.showForm();
    }
    tick() {
        if (!this.active)
            return;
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
    async readLimit() {
        const answer = await this.deps.request("status");
        const guard = answer.guard;
        const limit = guard?.limits?.hard_limit_s;
        if (typeof limit === "number" && limit > 0)
            this.limitS = Math.min(HARD_LIMIT_S, limit);
        this.tick();
    }
    // ---- The log
    async refresh() {
        const run = ++this.refreshRun;
        const answer = await this.deps.request("emcomm_list", { search: this.search.value, limit: LIST_LIMIT });
        if (run !== this.refreshRun)
            return; // a newer list is on its way
        if (answer.ok !== true) {
            el("emcomm-total").textContent = `The log cannot be read: ${String(answer.message ?? answer.error)}`;
            return;
        }
        const messages = answer.messages;
        const total = Number(answer.total);
        el("emcomm-total").textContent =
            total > messages.length ? `the newest ${messages.length} of ${total}` : `${total} message${total === 1 ? "" : "s"}`;
        this.rows.replaceChildren(...messages.map((m) => this.row(m)));
        // The open message changed elsewhere; what is being typed stays.
        const open = this.message;
        if (open !== null && !this.dirty && !this.correcting && !this.busy) {
            const same = await this.deps.request("emcomm_get", { message_id: open.id });
            if (same.ok === true && this.message === open && !this.dirty && !this.correcting)
                this.fill(same.message, false);
        }
    }
    row(m) {
        const tr = document.createElement("tr");
        tr.dataset.id = String(m.id);
        if (m.id === this.message?.id)
            tr.className = "open";
        if (m.content.exercise)
            tr.classList.add("exercise");
        const station = m.last_event?.station ?? "";
        const first = m.content.text.split("\n").join(" ");
        tr.append(make("td", utc(m.last_event?.at ?? m.created).slice(5)), make("td", m.direction === "sent" ? "→" : "←"), make("td", m.content.number === null ? "" : String(m.content.number)), make("td", m.content.precedence, `precedence-${m.content.precedence}`), make("td", station), make("td", `${m.content.exercise ? "EXERCISE " : ""}${first}`, "emcomm-words"), make("td", (STATE_NAMES[m.state] ?? m.state) + (m.check_ok === false ? " ⚠" : "")));
        tr.title = m.check_ok === false ? `The check does not agree: ${m.words} words, check ${String(m.content.check)}` : "";
        tr.tabIndex = 0;
        const open = () => void this.open(m.id);
        tr.addEventListener("click", open);
        tr.addEventListener("keydown", (e) => {
            if (e.key === "Enter")
                open();
        });
        return tr;
    }
    async open(id) {
        if (this.message?.id === id) {
            this.openPane("message");
            return;
        }
        if (!this.mayLeave())
            return;
        const answer = await this.deps.request("emcomm_get", { message_id: id });
        if (answer.ok !== true) {
            el("emcomm-total").textContent = String(answer.message ?? answer.error);
            return;
        }
        this.fill(answer.message);
        this.openPane("message");
    }
    mayLeave() {
        return !this.dirty || window.confirm("What you typed here is not saved. Drop it?");
    }
    // ---- The message
    begin(direction) {
        if (!this.mayLeave())
            return;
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
    kept() {
        try {
            const kept = JSON.parse(this.deps.load(KEPT_KEY) ?? "{}");
            return {
                place: typeof kept.place === "string" ? kept.place : "",
                template: kept.template === "polish" ? "polish" : "international",
            };
        }
        catch {
            return { place: "", template: "international" };
        }
    }
    close() {
        this.message = null;
        this.direction = null;
        this.correcting = this.dirty = false;
        this.error.textContent = "";
        this.showForm();
        this.markOpenRow();
        this.openPane("log");
    }
    // newly: opened by the operator, not only read again.
    fill(message, newly = true) {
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
        if (el("emcomm").dataset.pane === "read")
            this.startReading(false);
    }
    markOpenRow() {
        for (const tr of Array.from(this.rows.querySelectorAll("tr"))) {
            tr.classList.toggle("open", tr.dataset.id === String(this.message?.id));
        }
    }
    put(c) {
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
    content() {
        const f = this.field;
        const whole = (input, name) => {
            const typed = input.value.trim();
            if (typed === "")
                return null;
            return /^\d+$/.test(typed) ? Number(typed) : `${name}: a whole number expected`;
        };
        const number = whole(f.number, "number");
        if (typeof number === "string")
            return number;
        const check = whole(f.check, "check");
        if (typeof check === "string")
            return check;
        return {
            form: f.form.value,
            template: f.template.value,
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
    editable() {
        return this.direction !== null && (this.message === null || this.message.state === "draft" || this.correcting);
    }
    showForm() {
        const open = this.message;
        const ours = this.direction === "sent";
        const isNew = open === null;
        const draft = open?.state === "draft";
        const editable = this.editable();
        el("emcomm-empty").hidden = this.direction !== null;
        el("emcomm-open").hidden = this.direction === null;
        if (this.direction === null)
            return;
        const form = this.field.form.value;
        const state = isNew ? "not saved yet" : (STATE_NAMES[open.state] ?? open.state);
        el("emcomm-heading").textContent = `${ours ? "Message to send" : "Message received"} — ${state}${this.dirty && !isNew ? ", changed" : ""}`;
        el("emcomm-message-exercise").hidden = !this.messageExercise;
        for (const input of Object.values(this.field))
            input.disabled = !editable;
        // Ours: the server counts the check, and gives the number if none is typed.
        const words = countWords(this.field.text.value);
        if (ours)
            this.field.check.value = form === "full" ? String(words) : "";
        this.field.check.readOnly = ours;
        this.field.number.placeholder = ours ? "next" : "";
        for (const row of Array.from(this.form.querySelectorAll("[data-forms]"))) {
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
        for (const button of Array.from(document.querySelectorAll("#emcomm [data-mark]"))) {
            const sentState = ["sent", "confirmed", "undelivered"].includes(button.dataset.mark ?? "");
            button.hidden = isNew || sentState !== ours || (draft && button.dataset.mark !== "sent");
            button.disabled = this.dirty || this.correcting;
            button.title = button.disabled ? "Save the message first" : "Only a note in the log: nothing is transmitted";
        }
        this.showHistory();
    }
    showHistory() {
        const open = this.message;
        const list = el("emcomm-history");
        const versions = (open?.history ?? []).filter(() => (open?.versions ?? 0) > 1);
        list.replaceChildren(...(open?.events ?? []).map((e) => make("li", eventLine(e))), ...versions.map((v) => make("li", `version ${v.n}, ${utc(v.at)} UTC, by ${v.account}: ${[v.content.number, v.content.precedence, v.content.origin, v.content.check, v.content.place, v.content.time, v.content.date, v.content.address, v.content.text, v.content.signature].filter((x) => x !== null && x !== "").join(" · ")}`)));
        el("emcomm-history-title").hidden = list.childElementCount === 0;
    }
    clearEvent() {
        this.station.value = this.note.value = "";
        this.fromRadio();
    }
    // Frequency and mode as the radio has them now, and the time.
    fromRadio() {
        const hz = this.deps.frequencyHz();
        this.freq.value = hz === null ? "" : String(hz / 1000);
        this.mode.value = onAirMode(this.deps.modeName());
        this.at.value = ""; // empty: the time of the click
    }
    event() {
        const hz = parseKhz(this.freq.value);
        if (hz === undefined)
            return "frequency: kHz expected, for example 3760";
        const event = {
            station: this.station.value.trim().toUpperCase(),
            freq_hz: hz,
            mode: this.mode.value.trim().toUpperCase(),
            note: this.note.value.trim(),
        };
        if (this.at.value.trim() !== "") {
            const at = parseUtc(this.at.value);
            if (at === undefined)
                return "time: YYYY-MM-DD HH:MM in UTC expected, or empty for now";
            event.at = at;
        }
        return event;
    }
    // One change at a time: a double click does not save or mark twice.
    async change(type, fields) {
        if (this.busy)
            return null;
        if (requestBytes(fields) > MAX_REQUEST_BYTES) {
            this.error.textContent = "The message is too long to be kept: shorten the text.";
            return null;
        }
        this.busy = true;
        this.error.textContent = "";
        try {
            const answer = await this.deps.request(type, fields);
            if (answer.ok === true)
                return answer;
            this.error.textContent = String(answer.message ?? answer.error);
            return null;
        }
        finally {
            this.busy = false;
        }
    }
    async save() {
        const content = this.content();
        if (typeof content === "string") {
            this.error.textContent = content;
            return;
        }
        const open = this.message;
        let answer;
        if (open !== null) {
            answer = await this.change("emcomm_update", { message_id: open.id, content });
        }
        else if (this.direction === "sent") {
            answer = await this.change("emcomm_add", { direction: "sent", content });
        }
        else {
            const event = this.event();
            if (typeof event === "string") {
                this.error.textContent = event;
                return;
            }
            answer = await this.change("emcomm_add", { direction: "received", content, event });
        }
        if (answer === null)
            return;
        if (this.direction === "sent")
            this.deps.save(KEPT_KEY, JSON.stringify({ place: content.place, template: content.template }));
        this.fill(answer.message);
        const lacks = this.direction === "sent" ? missing(content) : [];
        if (lacks.length > 0)
            this.error.textContent = `Saved. Before it is sent it still needs: ${lacks.join(", ")}.`;
    }
    // The operator says what happened; nothing is transmitted by it.
    async mark(state) {
        const open = this.message;
        if (open === null || this.dirty || this.correcting)
            return;
        const event = this.event();
        if (typeof event === "string") {
            this.error.textContent = event;
            this.openPane("message");
            return;
        }
        const answer = await this.change("emcomm_mark", { message_id: open.id, state, event });
        if (answer !== null)
            this.fill(answer.message);
        this.openPane("message");
    }
    async remove() {
        const open = this.message;
        if (open === null || !window.confirm("Delete this draft?"))
            return;
        if ((await this.change("emcomm_delete", { message_id: open.id })) !== null) {
            this.close();
            void this.refresh();
        }
    }
    // ---- Reading by voice
    startReading(fromStart = true) {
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
    step(by) {
        this.part = Math.max(0, Math.min(this.parts.length - 1, this.part + by));
        this.showPart();
    }
    showPart() {
        const part = this.parts[this.part];
        if (part === undefined)
            return;
        const template = this.message?.content.template ?? "international";
        el("emcomm-say").textContent = part.say;
        const spelled = el("emcomm-spelled");
        spelled.textContent = part.spelled;
        el("emcomm-words").replaceChildren(...part.words.split(" ").filter((w) => w !== "").map((word) => {
            const button = make("button", word);
            button.type = "button";
            button.title = "Spell this word";
            button.addEventListener("click", () => (spelled.textContent = spell(word, template)));
            return button;
        }));
        el("emcomm-back").disabled = this.part === 0;
        el("emcomm-next").disabled = this.part === this.parts.length - 1;
        el("emcomm-step").textContent = `${this.part + 1} / ${this.parts.length}`;
        el("emcomm-parts").replaceChildren(...this.parts.map((p, i) => {
            const li = make("li", [p.say, p.words].filter((x) => x !== "").join(": "));
            if (i === this.part)
                li.className = "now";
            else if (i < this.part)
                li.className = "done";
            li.addEventListener("click", () => {
                this.part = i;
                this.showPart();
            });
            return li;
        }));
        // Only the list scrolls: the time on the air and the words stay in sight.
        const list = el("emcomm-parts");
        const now = list.children[this.part];
        if (now instanceof HTMLElement)
            list.scrollTop = now.offsetTop - list.clientHeight / 2;
    }
    // ---- Emergency frequencies
    async loadFrequencies() {
        const answer = await this.deps.request("emcomm_frequencies");
        if (answer.ok === true)
            this.showFrequencies(answer);
        else
            el("emcomm-freq-state").textContent = String(answer.message ?? answer.error);
    }
    showFrequencies(answer) {
        const region = answer.region;
        const span = Number(answer.span_hz);
        const source = el("emcomm-freq-source");
        source.href = String(answer.source);
        source.textContent = `IARU Region 1 page of ${String(answer.source_date)}`;
        el("emcomm-freq-state").textContent =
            region === null
                ? "Your account has no QTH locator, so its region is not known: the IARU's list cannot be chosen."
                : `IARU Region ${String(region)}. These are centres of activity: listen up to ${span / 1000} kHz either side.`;
        el("emcomm-own-state").textContent = typeof answer.station_error === "string" ? answer.station_error : "";
        const iaru = answer.iaru.map((freq_hz) => ({ id: null, freq_hz, mode: "SSB", name: "IARU centre of activity", source: "IARU" }));
        const own = answer.station;
        el("emcomm-iaru-rows").replaceChildren(...iaru.map((f) => this.frequencyRow(f, span)));
        el("emcomm-own-rows").replaceChildren(...own.map((f) => this.frequencyRow(f, span)));
        el("emcomm-own-empty").hidden = own.length > 0;
        this.markNear();
    }
    frequencyRow(f, span) {
        const tr = document.createElement("tr");
        tr.dataset.hz = String(f.freq_hz);
        // Around a centre of activity; an own frequency is meant as it is (RTTY and
        // CW are tuned beside the signal, within OWN_SPAN_HZ).
        tr.dataset.span = String(f.id === null ? span : OWN_SPAN_HZ);
        const tune = make("button", "Set radio");
        tune.type = "button";
        tune.title = "Sets the radio to this frequency and its mode; transmits nothing";
        tune.addEventListener("click", () => this.deps.tune(f));
        const cell = document.createElement("td");
        cell.append(tune);
        tr.append(make("td", (f.freq_hz / 1000).toLocaleString("en", { useGrouping: false, maximumFractionDigits: 3 })), make("td", shownMode(f)), cell);
        if (f.id !== null) {
            tr.append(make("td", f.name), make("td", f.source, "emcomm-source"));
            if (this.deps.admin) {
                const remove = make("button", "×");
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
    markNear() {
        const hz = this.deps.frequencyHz();
        for (const tr of Array.from(document.querySelectorAll("#emcomm-frequencies tr[data-hz]"))) {
            tr.classList.toggle("near", isNear(hz, Number(tr.dataset.hz), Number(tr.dataset.span)));
        }
    }
    async addFrequency() {
        const state = el("emcomm-own-state");
        const typed = el("emcomm-own-khz");
        const name = el("emcomm-own-name");
        const source = el("emcomm-own-source");
        const freq_hz = parseKhz(typed.value);
        if (freq_hz === undefined || freq_hz === null) {
            state.textContent = "frequency: kHz expected, for example 3740";
            return;
        }
        const mode = el("emcomm-own-mode").value;
        const answer = await this.deps.request("emcomm_frequency_add", { freq_hz, mode, name: name.value, source: source.value });
        if (answer.ok !== true) {
            state.textContent = String(answer.message ?? answer.error);
            return;
        }
        typed.value = name.value = source.value = "";
        this.showFrequencies(answer);
    }
    async deleteFrequency(f) {
        if (!window.confirm(`Take ${f.freq_hz / 1000} kHz (${f.name}) off the station's list?`))
            return;
        const answer = await this.deps.request("emcomm_frequency_delete", { frequency_id: f.id });
        if (answer.ok === true)
            this.showFrequencies(answer);
        else
            el("emcomm-own-state").textContent = String(answer.message ?? answer.error);
    }
    // ---- Print
    async printLog() {
        try {
            const response = await fetch("/api/emcomm.txt", { credentials: "same-origin" });
            if (!response.ok)
                throw new Error(`the server answered ${response.status}`);
            this.print(await response.text());
        }
        catch (err) {
            el("emcomm-total").textContent = `The log cannot be printed: ${String(err instanceof Error ? err.message : err)}`;
        }
    }
    // style.css prints only this element when it is filled.
    print(text) {
        const area = el("print-area");
        area.textContent = text;
        document.body.classList.add("printing");
        const done = () => {
            document.body.classList.remove("printing");
            area.textContent = "";
        };
        window.addEventListener("afterprint", done, { once: true });
        window.print();
    }
}
