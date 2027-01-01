// SPDX-License-Identifier: GPL-3.0-or-later
// Text typed in the RTTY, PSK or Olivia window, from Enter (or TX) to the server
// (owner's request 2026-12-24). Enter starts a transmission; during one it adds
// the text to it, and the text that comes too late, or does not fit in the
// 180 s, goes in the next one. Text the server has not taken when it all stops
// (Stop, a refusal, a lost lease, a hidden page) is back in the text field;
// what the server had taken is dropped with the transmission.
// What was typed, as it begins a transmission: on a new line, so that at the
// other end it does not follow what was read from the noise (owner's decision
// 2026-12-26). Not after a transmission it follows by itself: that one ended
// with a new line.
export function onNewLine(text, chained) {
    return chained || text.startsWith("\n") ? text : `\n${text}`;
}
export class TypedQueue {
    constructor(deps) {
        this.deps = deps;
        this.waiting = "";
        this.lent = ""; // the field's text in a macro the server does not have yet
        this.launching = false;
        this.giving = false;
        this.refused = false; // this transmission takes no more
        this.run = 0; // of the transmission: a late answer does not touch the next one
    }
    // From Enter until the server has the text's transmission, also before the lease.
    get pending() {
        return this.launching || this.waiting !== "";
    }
    // Enter or TX: takes the text from the field, with a new line at its end.
    // False: nothing is typed.
    enter() {
        const text = this.deps.clean(this.deps.area.value).trimEnd();
        if (text.trim() === "")
            return false;
        this.deps.area.value = "";
        this.waiting += `${text}\n`;
        if (this.launching)
            return true; // goes on when the start is over
        if (this.deps.busy())
            this.pump();
        else
            void this.launch(false);
        return true;
    }
    // For a macro with {TEXT}: takes the text from the field, so that Enter does
    // not send it again. It returns there if the macro's transmission does not
    // start (giveUp, giveBack), until the server has it (macroTaken).
    lend() {
        this.lent = this.deps.area.value;
        this.deps.area.value = "";
    }
    macroTaken() {
        this.lent = "";
    }
    giveBack() {
        if (this.lent === "")
            return;
        const typed = this.deps.area.value;
        this.deps.area.value = typed === "" ? this.lent : `${this.lent.trimEnd()}\n${typed}`;
        this.lent = "";
    }
    // The server has the first `text` of this queue: it is on its way.
    taken(text) {
        if (this.waiting.startsWith(text))
            this.waiting = this.waiting.slice(text.length);
    }
    // The transmission has started, or takes text again.
    pump() {
        const text = this.waiting;
        if (text === "" || this.giving || this.refused || !this.deps.open())
            return;
        if (!this.deps.fits(text)) {
            this.refused = true; // it waits for the next transmission, and what follows with it
            return;
        }
        this.giving = true;
        const run = this.run;
        void this.deps
            .give(text)
            .catch(() => false)
            .then((ok) => {
            // Ended meanwhile: the text is in the field or in the next transmission.
            if (run !== this.run)
                return;
            this.giving = false;
            if (!ok) {
                this.refused = true;
                return;
            }
            this.taken(text);
            this.pump();
        });
    }
    // The transmission was cut or did not start: the text returns to the field.
    giveUp() {
        if (this.waiting !== "") {
            this.deps.area.value = this.waiting + this.deps.area.value;
            this.waiting = "";
        }
        this.giveBack();
        this.fresh();
    }
    // The transmission ended in full; `tidy` gives its lease back and forgets
    // it. What still waits goes in the next one.
    async finished(tidy) {
        const next = this.waiting;
        this.waiting = "";
        if (next !== "")
            this.launching = true;
        this.fresh();
        const done = tidy(); // synchronously: the window is idle from here on
        this.waiting = next + this.waiting;
        if (next === "")
            return done;
        try {
            await done;
        }
        finally {
            this.launching = false;
        }
        if (this.waiting === "")
            return; // stopped meanwhile: it is in the field
        if (this.deps.busy())
            return; // another transmission began: it goes there, or after it
        await this.launch(true);
    }
    async launch(chained) {
        this.launching = true;
        this.fresh();
        try {
            await this.deps.transmit(this.waiting, chained);
        }
        finally {
            this.launching = false;
            if (this.deps.busy())
                this.pump();
            else
                this.giveUp(); // not begun: the question about the antenna, the window
        }
    }
    fresh() {
        this.run++;
        this.giving = false;
        this.refused = false;
    }
}
