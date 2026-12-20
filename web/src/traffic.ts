// SPDX-License-Identifier: GPL-3.0-or-later
//
// The network line of the Resources window: what the link really carried (the
// kernel's count, after the WebSocket's compression; owner's request
// 2026-12-20), and what that was made of before the compression.

export interface Traffic {
  waterfall: number;
  audio: number;
  messages: number;
  received: number;
}

export interface Wire {
  sent: number; // to the browser
  received: number;
}

export interface NetworkStats {
  browser: Traffic;
  server: Traffic;
  connected_s: number;
  wire?: { browser: Wire; server: Wire } | null; // null: the system does not tell
}

const MONTH_S = 30 * 24 * 3600;

function total(t: Traffic): number {
  return t.waterfall + t.audio + t.messages + t.received;
}

function kbps(bytes: number, seconds: number): string {
  return seconds > 0 ? `${((Math.max(0, bytes) * 8) / seconds / 1000).toFixed(0)} kbit/s` : "…";
}

// The lines shown, from two samples `dt` seconds apart. The monthly figure
// assumes the current rate all month (what matters on a metered mobile link).
export function trafficLines(now: NetworkStats, last: NetworkStats, dt: number, size: (bytes: number) => string): string[] {
  const b = now.browser;
  const lb = last.browser;
  const parts =
    `waterfall ${kbps(b.waterfall - lb.waterfall, dt)}, audio ${kbps(b.audio - lb.audio, dt)}, ` +
    `other ${kbps(b.messages + b.received - lb.messages - lb.received, dt)}`;
  const month = (bytes: number): string => (dt > 0 ? size((Math.max(0, bytes) / dt) * MONTH_S) : "…");
  if (now.wire && last.wire) {
    const [w, lw, s, ls] = [now.wire.browser, last.wire.browser, now.wire.server, last.wire.server];
    const used = w.sent + w.received - lw.sent - lw.received;
    return [
      `network, this browser: ↓ ${kbps(w.sent - lw.sent, dt)}, ↑ ${kbps(w.received - lw.received, dt)}; ` +
        `since connecting ${size(w.sent + w.received)}; about ${month(used)}/month. ` +
        `Whole server: ${kbps(s.sent + s.received - ls.sent - ls.received, dt)}, total ${size(s.sent + s.received)}`,
      `before compression: ${parts}`,
    ];
  }
  const used = total(b) - total(lb);
  return [
    `network before compression, this browser: ${kbps(used, dt)} (${parts}); ` +
      `since connecting ${size(total(b))}; about ${month(used)}/month. ` +
      `Whole server: ${kbps(total(now.server) - total(last.server), dt)}, total ${size(total(now.server))}`,
  ];
}
