// SPDX-License-Identifier: GPL-3.0-or-later
// Renewing a transmit lease from the page (AGENTS.md rules 4 and 5).
export const RENEW_MS = 500;
// Renews at once, then every RENEW_MS. The grant has already spent the link's
// delay on its way here: waiting another RENEW_MS for the first renewal would
// add to it, and on a slow link the lease could expire before any renewal
// arrived (seen 2026-12-14 over LTE).
// `keep` gets the timer (for clearInterval) before the first renewal: one that
// ends the transmission at once (the operator watchdog) then clears this timer,
// not the one before it (review 2026-12-16, D1).
export function startRenewing(renew, keep) {
    keep(setInterval(renew, RENEW_MS));
    renew();
}
// The lease of one transmission from a window (RTTY, PSK, SSTV), from the
// operator's click to its end (AGENTS.md section 10). A transmission stopped or
// a page hidden while the server still answers the request must not key later:
// each attempt has a number, and a lease that comes for an attempt that is over
// is given back at once (review 2026-12-23, Z1 and Z3).
export class TxLease {
    constructor(deps) {
        this.deps = deps;
        this.held = null;
        this.run = 0;
        this.opening = false;
        this.asking = Promise.resolve(); // the request under way, its late lease given back
        this.lastActivity = deps.now();
    }
    get id() {
        return this.held;
    }
    // From the click until the server has taken the signal.
    get starting() {
        return this.opening;
    }
    operatorActive() {
        this.lastActivity = this.deps.now();
    }
    // A new attempt, after the operator's click; its number. `byOperator` false:
    // it follows by itself on one that ended, which is no sign of the operator.
    begin(byOperator = true) {
        this.opening = true;
        if (byOperator)
            this.operatorActive();
        return ++this.run;
    }
    isCurrent(run) {
        return run === this.run && (this.opening || this.held !== null);
    }
    // The lease for this attempt, renewed from now on; null when it was refused
    // or the attempt is over (then the window has been told, by `stop` or before).
    async obtain(run) {
        const before = this.asking;
        let answered = () => { };
        this.asking = new Promise((resolve) => (answered = resolve));
        try {
            await before;
            if (!this.isCurrent(run) || this.stopIfHidden())
                return null;
            const granted = await this.deps.request("tx_request", { antenna_confirmed: true, purpose: "digital" });
            const lease = granted.ok === true && typeof granted.lease === "string" ? granted.lease : null;
            if (!this.isCurrent(run)) {
                if (lease !== null)
                    await this.deps.request("tx_release", { lease }); // stopped while waiting
                return null;
            }
            if (lease === null) {
                this.deps.stop(`${this.deps.name} transmission refused: ${String(granted.message ?? granted.error)}`);
                return null;
            }
            this.held = lease;
            if (this.stopIfHidden())
                return null;
            startRenewing(() => this.renew(lease), (timer) => (this.timer = timer));
            return this.held === lease ? lease : null; // the watchdog may have ended it
        }
        finally {
            answered();
        }
    }
    // The server answered the start of the signal; false: this attempt is over.
    started(run) {
        if (!this.isCurrent(run))
            return false;
        this.opening = false;
        return true;
    }
    pageHidden() {
        if (this.opening || this.held !== null)
            this.stopIfHidden();
    }
    giveBack() {
        if (this.held !== null)
            void this.deps.request("tx_release", { lease: this.held });
    }
    // The transmission is over: no renewal, and nothing later belongs to it.
    forget() {
        clearInterval(this.timer);
        this.timer = undefined;
        this.held = null;
        this.opening = false;
        this.run++;
    }
    stopIfHidden() {
        if (!this.deps.hidden())
            return false;
        this.deps.stop(`${this.deps.name} transmission stopped: the page was hidden`);
        return true;
    }
    renew(lease) {
        if (this.held !== lease)
            return;
        if (this.deps.now() - this.lastActivity > this.deps.watchdogMs) {
            this.deps.stop(`${this.deps.name} transmission stopped: 6 minutes without operator activity`);
            return;
        }
        void this.deps.request("tx_renew", { lease });
    }
}
// Why a text of `seconds` on the air cannot go in one transmission, or "": at
// the guard's limit it would be cut in the middle and transmitting locked
// (AGENTS.md rule 4). `status`: the server's answer; its limit may be shorter.
const HARD_LIMIT_S = 180;
const SPARE_S = 5; // the lease begins before the signal and ends after it
export function tooLong(seconds, status) {
    const guard = status.guard;
    const limit = guard?.limits?.hard_limit_s;
    const most = (typeof limit === "number" ? Math.min(limit, HARD_LIMIT_S) : HARD_LIMIT_S) - SPARE_S;
    return seconds <= most ? "" : `the text takes ${Math.ceil(seconds)} s and at most ${Math.floor(most)} s go in one transmission; shorten it`;
}
