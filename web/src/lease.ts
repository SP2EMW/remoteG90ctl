// SPDX-License-Identifier: GPL-3.0-or-later
// Renewing a transmit lease from the page (AGENTS.md rules 4 and 5).

export const RENEW_MS = 500;

// Renews at once, then every RENEW_MS; returns the timer for clearInterval.
// The grant has already spent the link's delay on its way here: waiting another
// RENEW_MS for the first renewal would add to it, and on a slow link the lease
// could expire before any renewal arrived (seen 2026-12-14 over LTE).
export function startRenewing(renew: () => void): ReturnType<typeof setInterval> {
  const timer = setInterval(renew, RENEW_MS);
  renew();
  return timer;
}
