// SPDX-License-Identifier: GPL-3.0-or-later
//
// Gaps in the receive audio, gathered for the server's log (audio_gaps,
// rx_audio_gap): the server sends the audio to tailscaled, which holds it
// while the link stalls, so only the page can tell when the audio ran out.

// At most one report per this long; the server logs no more often.
export const GAP_REPORT_EVERY_MS = 5000;

export interface GapReport {
  gaps: number;
  silent_ms: number;
  longest_ms: number;
  buffer_ms: number;
  delay_ms: number | null;
}

export class GapLog {
  private gaps = 0;
  private silentMs = 0;
  private longestMs = 0;
  private bufferMs = 0;
  private delayMs: number | null = null;
  private sentAt: number | null = null;

  // Gaps that ended, in ms, with the buffer's target and the whole delay then.
  add(gapsMs: readonly number[], targetMs: number, delayMs: number | null): void {
    for (const ms of gapsMs) {
      if (!(ms >= 0)) continue;
      this.gaps++;
      this.silentMs += ms;
      this.longestMs = Math.max(this.longestMs, ms);
    }
    if (gapsMs.length > 0) {
      this.bufferMs = targetMs;
      this.delayMs = delayMs;
    }
  }

  // The report to send now, or null: nothing new, or the last one too recent.
  take(nowMs: number): GapReport | null {
    if (this.gaps === 0) return null;
    if (this.sentAt !== null && nowMs - this.sentAt < GAP_REPORT_EVERY_MS) return null;
    const silent = Math.round(this.silentMs);
    const report: GapReport = {
      gaps: Math.min(this.gaps, 1000),
      silent_ms: Math.min(silent, 600_000),
      longest_ms: Math.min(Math.round(this.longestMs), silent, 600_000),
      buffer_ms: Math.max(0, Math.min(Math.round(this.bufferMs), 2000)),
      delay_ms: this.delayMs === null || !Number.isFinite(this.delayMs) ? null : Math.max(-60_000, Math.min(Math.round(this.delayMs), 60_000)),
    };
    this.gaps = this.silentMs = this.longestMs = 0;
    this.sentAt = nowMs;
    return report;
  }
}
