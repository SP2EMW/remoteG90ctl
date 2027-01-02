// SPDX-License-Identifier: GPL-3.0-or-later
//
// A tap on the waterfall chooses the signal for the window that decodes one
// (RTTY, PSK, Olivia, CW; owner's decision 2027-01-01). A finger covers many
// pixels and a pixel can be tens of Hz, so the place goes to the middle of the
// signal beside it. Only for touch: the mouse points exactly. Pure code.

import type { SeekLine } from "./seek.js";

// What the open window decodes: where the radio stands, the side it hears, and
// the signal's width (null: the window finds the tone near the place by itself).
export interface TouchTone {
  dialHz: number;
  sideband: -1 | 1;
  widthHz: number | null;
}

// Heard through the radio; not the filter set now, which the CW window narrows
// to one station.
const TONES_HZ = [200, 2800] as const;
// Around a fingertip, in CSS pixels, and the most in Hz.
const FINGER_PX = 20;
const REACH_MAX_HZ = 150;
// Power in the signal's width against the noise, to be a signal.
const CLEAR = 1.6;
const NOISE_HZ = 1000; // the noise: the median this far to each side
const FLAT = 0.9; // windows with this much of the best one hold the same signal
const MAX_PEAKS = 8;

export function inPassband(tone: TouchTone, hz: number): boolean {
  const toneHz = tone.sideband * (hz - tone.dialHz);
  return toneHz >= TONES_HZ[0] && toneHz <= TONES_HZ[1];
}

// The middle of the strongest signal of `widthHz` within a finger of `hz`; `hz`
// itself when none stands out. `lines`: the newest first.
export function pullToSignal(lines: readonly SeekLine[], hz: number, widthHz: number, hzPerPx: number): number {
  const first = lines[0];
  if (first === undefined || first.bins.length === 0) return hz;
  const n = first.bins.length;
  const bin = first.spanHz / n;
  const wide = Math.round(widthHz / bin);
  if (wide < 2) return hz; // seen from too far to tell
  const zero = first.centerHz - first.spanHz / 2;
  const from = Math.max(0, Math.floor((hz - NOISE_HZ - zero) / bin));
  const to = Math.min(n, Math.ceil((hz + NOISE_HZ - zero) / bin));
  if (to - from < 2 * wide) return hz;
  const power = new Float64Array(to - from);
  for (const line of lines) {
    if (line.centerHz !== first.centerHz || line.bins.length !== n || line.spanHz !== first.spanHz) break; // tuned since
    const scale = (line.maxDb - line.minDb) / 255;
    for (let i = from; i < to; i++) power[i - from] += 10 ** ((line.minDb + line.bins[i] * scale) / 10);
  }
  const noise = power.slice().sort()[power.length >> 1];
  // What is above the noise in a window of the signal's width, by its middle.
  const middle = (i: number): number => zero + (from + i + wide / 2) * bin;
  const above: number[] = [];
  let sum = 0;
  for (let i = 0; i < power.length; i++) {
    sum += power[i] - (i >= wide ? power[i - wide] : 0);
    if (i >= wide - 1) above.push(sum - noise * wide);
  }
  // The peaks from the strongest; one beside the finger's reach is another
  // station, and its slope must not draw the place to it.
  const reach = Math.min(REACH_MAX_HZ, FINGER_PX * hzPerPx);
  const near = above.map((_, i) => Math.abs(middle(i) - hz) <= reach + widthHz);
  for (let peak = 0; peak < MAX_PEAKS; peak++) {
    let best = -1;
    near.forEach((open, i) => {
      if (open && (best < 0 || above[i] > above[best])) best = i;
    });
    if (best < 0 || above[best] < (CLEAR - 1) * noise * wide) return hz;
    let low = best;
    let high = best;
    while (low > 0 && above[low - 1] >= FLAT * above[best]) low--;
    while (high < above.length - 1 && above[high + 1] >= FLAT * above[best]) high++;
    const at = (middle(low) + middle(high)) / 2;
    if (Math.abs(at - hz) <= reach) return at;
    while (low > 0 && above[low - 1] <= above[low]) low--;
    while (high < above.length - 1 && above[high + 1] <= above[high]) high++;
    for (let i = low; i <= high; i++) near[i] = false;
  }
  return hz;
}
