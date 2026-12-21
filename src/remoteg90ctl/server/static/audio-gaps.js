// SPDX-License-Identifier: GPL-3.0-or-later
//
// Gaps in the receive audio, gathered for the server's log (audio_gaps,
// rx_audio_gap): the server sends the audio to tailscaled, which holds it
// while the link stalls, so only the page can tell when the audio ran out.
// At most one report per this long; the server logs no more often.
export const GAP_REPORT_EVERY_MS = 5000;
export class GapLog {
    constructor() {
        this.gaps = 0;
        this.silentMs = 0;
        this.longestMs = 0;
        this.bufferMs = 0;
        this.delayMs = null;
        this.sentAt = null;
    }
    // Gaps that ended, in ms, with the buffer's target and the whole delay then.
    add(gapsMs, targetMs, delayMs) {
        for (const ms of gapsMs) {
            if (!(ms >= 0))
                continue;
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
    take(nowMs) {
        if (this.gaps === 0)
            return null;
        if (this.sentAt !== null && nowMs - this.sentAt < GAP_REPORT_EVERY_MS)
            return null;
        const silent = Math.round(this.silentMs);
        const report = {
            gaps: Math.min(this.gaps, 1000),
            silent_ms: Math.min(silent, 600000),
            longest_ms: Math.min(Math.round(this.longestMs), silent, 600000),
            buffer_ms: Math.max(0, Math.min(Math.round(this.bufferMs), 2000)),
            delay_ms: this.delayMs === null || !Number.isFinite(this.delayMs) ? null : Math.max(-60000, Math.min(Math.round(this.delayMs), 60000)),
        };
        this.gaps = this.silentMs = this.longestMs = 0;
        this.sentAt = nowMs;
        return report;
    }
}
