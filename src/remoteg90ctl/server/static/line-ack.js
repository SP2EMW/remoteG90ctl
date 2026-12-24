// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tells the server which waterfall lines came (audio review 2026-12-23): it
// sends no more of them than the link carries, so the audio does not wait
// behind them (src/remoteg90ctl/server/line_flow.py). At most ten small
// messages a second; each says how long that line has been here, so waiting
// to send it does not look like a slow link.
export const FRAME_LINE_ACK = 0x06;
const ACK_BYTES = 8;
const ACK_EVERY_MS = 100;
export class LineAcks {
    constructor(send, now = () => performance.now()) {
        this.send = send;
        this.now = now;
        this.seq = 0;
        this.cameAt = 0;
        this.sentAt = -Infinity;
        this.timer = null;
    }
    // A line came.
    got(seq) {
        this.seq = seq;
        this.cameAt = this.now();
        const left = this.sentAt + ACK_EVERY_MS - this.cameAt;
        if (left <= 0)
            this.flush();
        else
            this.timer ?? (this.timer = setTimeout(() => this.flush(), left));
    }
    // The connection closed: nothing waits for the next one.
    reset() {
        if (this.timer !== null)
            clearTimeout(this.timer);
        this.timer = null;
        this.sentAt = -Infinity;
    }
    flush() {
        if (this.timer !== null)
            clearTimeout(this.timer);
        this.timer = null;
        this.sentAt = this.now();
        const view = new DataView(new ArrayBuffer(ACK_BYTES));
        view.setUint8(0, FRAME_LINE_ACK);
        view.setUint16(2, Math.min(0xffff, Math.round(this.sentAt - this.cameAt)), true);
        view.setUint32(4, this.seq, true);
        this.send(view.buffer);
    }
}
