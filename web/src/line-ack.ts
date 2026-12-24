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
  private seq = 0;
  private cameAt = 0;
  private sentAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: (frame: ArrayBuffer) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  // A line came.
  got(seq: number): void {
    this.seq = seq;
    this.cameAt = this.now();
    const left = this.sentAt + ACK_EVERY_MS - this.cameAt;
    if (left <= 0) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), left);
  }

  // The connection closed: nothing waits for the next one.
  reset(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.sentAt = -Infinity;
  }

  private flush(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.sentAt = this.now();
    const view = new DataView(new ArrayBuffer(ACK_BYTES));
    view.setUint8(0, FRAME_LINE_ACK);
    view.setUint16(2, Math.min(0xffff, Math.round(this.sentAt - this.cameAt)), true);
    view.setUint32(4, this.seq, true);
    this.send(view.buffer as ArrayBuffer);
  }
}
