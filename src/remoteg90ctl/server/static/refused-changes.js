// SPDX-License-Identifier: GPL-3.0-or-later
//
// After a refused change the page reads the radio again, since its controls
// already show what was asked for. Only then, and once at a time: it used to
// read again after every failed answer, a failed read included, so with a
// radio that did not answer each failure asked seven more times (seen
// 2026-12-19: 25 000 errors in minutes, the server's memory growing without end).
export class RefusedChanges {
    constructor() {
        this.changes = new Set(); // sent, not answered yet
        this.reads = new Set(); // reading again, not answered yet
    }
    // A request sent (`id` 0: it was not): the radio's controls send "set_...".
    sent(id, type) {
        if (id !== 0 && type.startsWith("set_"))
            this.changes.add(id);
    }
    // An answer: whether the radio is to be read again now.
    answered(id, ok) {
        if (typeof id !== "number")
            return false;
        this.reads.delete(id);
        return this.changes.delete(id) && ok === false && this.reads.size === 0;
    }
    // The ids of the reads that followed.
    reading(ids) {
        for (const id of ids)
            if (id !== 0)
                this.reads.add(id);
    }
    // The connection is gone, and every answer with it.
    clear() {
        this.changes.clear();
        this.reads.clear();
    }
}
