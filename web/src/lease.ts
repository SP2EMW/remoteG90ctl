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
export function startRenewing(renew: () => void, keep: (timer: ReturnType<typeof setInterval>) => void): void {
  keep(setInterval(renew, RENEW_MS));
  renew();
}
