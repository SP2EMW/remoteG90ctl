// SPDX-License-Identifier: GPL-3.0-or-later
//
// The audio buffers the operator sets (owner's decision 2026-12-21): for
// receive, the playback buffer in this browser; for transmit, the server's
// margin before the voice goes to the radio. Each has a start (where it begins
// and the least it falls back to) and a most (where it stops growing after
// gaps). Both are kept on the account.
export const RX_BUFFER = { startMin: 60, startMax: 250, maxMax: 500, startDefault: 100, maxDefault: 250 };
// The server's defaults: 160 ms up to [audio] tx_jitter_ms (200 unless set).
export const TX_BUFFER = { startMin: 0, startMax: 500, maxMax: 500, startDefault: 160, maxDefault: 200 };
// The pair kept in order: the field just changed wins, the other follows it.
export function orderBuffer(range, buffer, changed) {
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(v)));
    let startMs = clamp(buffer.startMs, range.startMin, range.startMax);
    let maxMs = clamp(buffer.maxMs, range.startMin, range.maxMax);
    if (startMs > maxMs) {
        if (changed === "start")
            maxMs = startMs;
        else
            startMs = maxMs;
    }
    return { startMs, maxMs };
}
// A saved pair ("100-250"), or the defaults when there is none or it is broken.
export function parseBuffer(range, saved) {
    const match = saved === null ? null : /^(\d+)-(\d+)$/.exec(saved);
    if (match === null)
        return { startMs: range.startDefault, maxMs: range.maxDefault };
    return orderBuffer(range, { startMs: Number(match[1]), maxMs: Number(match[2]) }, "start");
}
export function formatBuffer(buffer) {
    return `${buffer.startMs}-${buffer.maxMs}`;
}
