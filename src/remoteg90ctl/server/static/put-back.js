// SPDX-License-Identifier: GPL-3.0-or-later
//
// Putting the radio back after a band scan (decisions.md D64, points 9, 10 and
// 13), also when the connection to the server broke during the scan: what could
// not be sent then is done once the connection is back, if the radio still is
// where the scan left it (owner's decision 2026-12-29).
// At a page's return the server first sets the radio as the account's settings
// say, which may be those of the scan, and then says so. Only after that, or
// after this long without a word of it, is it the page's turn.
export const SETTINGS_WAIT_MS = 10000;
export class PutBack {
    constructor(
    // The radio's frequency, freshly read; null when the server cannot be asked.
    readHz, set, say) {
        this.readHz = readHz;
        this.set = set;
        this.say = say;
        this.pending = null;
        this.applying = false;
    }
    // A scan ended. `left`: where it leaves the radio if the settings do not
    // arrive. They are sent at once; an answer to a later request shows that they
    // got there (a broken connection may look open for a while).
    put(before, left, name) {
        const pending = { before, left: left.filter((hz) => hz !== null), name };
        this.pending = pending;
        this.apply(before);
        void this.readHz().then((hz) => {
            if (hz !== null && this.pending === pending)
                this.pending = null;
        });
    }
    // For a scan started before the radio was put back: that is what it brings back.
    take() {
        const before = this.pending?.before ?? null;
        this.drop();
        return before;
    }
    // The operator set something on this page: the radio is theirs.
    changed(type) {
        if (!this.applying && type.startsWith("set_"))
            this.drop();
    }
    connected() {
        clearTimeout(this.timer);
        if (this.pending !== null)
            this.timer = setTimeout(() => void this.check(), SETTINGS_WAIT_MS);
    }
    disconnected() {
        clearTimeout(this.timer);
    }
    // The server has set the radio as the account's settings say.
    settingsRestored() {
        clearTimeout(this.timer);
        void this.check();
    }
    drop() {
        this.pending = null;
        clearTimeout(this.timer);
    }
    apply(before) {
        this.applying = true;
        try {
            this.set(before);
        }
        finally {
            this.applying = false;
        }
    }
    async check() {
        const pending = this.pending;
        if (pending === null)
            return;
        const hz = await this.readHz();
        if (hz === null || this.pending !== pending)
            return; // gone again, or no longer wanted
        if (!pending.left.includes(hz)) {
            this.drop();
            return; // put back after all, or changed meanwhile
        }
        this.put(pending.before, pending.left, pending.name);
        this.say(`${pending.name}: the connection broke before the radio was put back; it is now as before the scan`);
    }
}
