// SPDX-License-Identifier: GPL-3.0-or-later
//
// "free TX" in the FT8/FT4 and JS8 windows (owner's request 2026-12-17): the
// quietest place for our signal in what was heard lately. Measured in the
// audio the decoder gets, so signals that were not decoded count too. The
// button only sets the tone: nothing here transmits.

import { fft } from "./rxdsp.js";

export const BAND_RATE = 12_000; // the audio's rate, as the decoders take it
const SIZE = 2048;
export const BIN_HZ = BAND_RATE / SIZE; // 5.86 Hz
const BINS = Math.ceil(3000 / BIN_HZ);

// The whole signal lies within these (AGENTS.md section 10).
export const LOWEST_HZ = 200;
export const HIGHEST_HZ = 2800;

const MARGIN_HZ = 12; // kept clear on both sides of our signal
const FREE_BELOW = 1.6; // times the noise around: about an FT8 signal at -20 dB
const NOISE_WITHIN_HZ = 400;
const NOISE_SHARE = 0.2; // the noise is the level this share of the bins stays below
const NOISE_SLOPE = 4; // the noise differs by no more than this across the band (6 dB): a crowd is not noise
const DEAF_BELOW = 0.1; // noise this much under the usual: outside the radio's filter

/** Mean power in each bin up to 3 kHz, over one cycle at 12 kHz. */
export function bandPower(samples: Float32Array): Float32Array {
  const sum = new Float64Array(BINS);
  const window = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  const re = new Float32Array(SIZE);
  const im = new Float32Array(SIZE);
  let blocks = 0;
  for (let at = 0; at + SIZE <= samples.length; at += SIZE / 2) {
    for (let i = 0; i < SIZE; i++) re[i] = samples[at + i] * window[i];
    im.fill(0);
    fft(re, im);
    for (let b = 0; b < BINS; b++) sum[b] += re[b] * re[b] + im[b] * im[b];
    blocks++;
  }
  return Float32Array.from(sum, (p) => (blocks > 0 ? p / blocks : 0));
}

function quantile(values: Float32Array, share: number): number {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.floor(share * (sorted.length - 1))];
}

/** Each bin's power over the noise around it; Infinity where the radio's filter lets nothing through. */
function overNoise(power: Float32Array): Float32Array {
  // Neighbours together: the noise itself then varies less.
  const smooth = power.map((p, b) => (p + power[Math.max(0, b - 1)] + power[Math.min(BINS - 1, b + 1)]) / 3);
  const reach = Math.round(NOISE_WITHIN_HZ / BIN_HZ);
  const first = Math.ceil(LOWEST_HZ / BIN_HZ);
  const last = Math.floor(HIGHEST_HZ / BIN_HZ);
  const noise = smooth.map((_, b) => quantile(smooth.subarray(Math.max(first, b - reach), Math.min(last, b + reach) + 1), NOISE_SHARE));
  const usual = quantile(noise.subarray(first, last + 1), 0.5);
  if (usual === 0) return smooth.fill(Infinity); // silence
  // The filter cuts from the ends; a quiet place between signals is no filter.
  let low = first;
  while (low < last && smooth[low] < DEAF_BELOW * usual) low++;
  let high = last;
  while (high > low && smooth[high] < DEAF_BELOW * usual) high--;
  const quietest = quantile(smooth.subarray(low, high + 1), 0.02);
  return smooth.map((p, b) => (b < low || b > high ? Infinity : p / Math.max(1e-30, Math.min(noise[b], NOISE_SLOPE * quietest))));
}

export interface FreePlace {
  toneHz: number; // the signal's lowest tone
  free: boolean; // false: nothing is free, this is the least busy place
}

/** The middle of the widest free place for a signal `widthHz` wide, or the least busy one. */
export function quietestTone(spectra: readonly Float32Array[], widthHz: number): FreePlace | null {
  if (spectra.length === 0) return null;
  // A place counts as busy when it was in any of the cycles.
  const busy = new Float32Array(BINS);
  for (const spectrum of spectra) overNoise(spectrum).forEach((x, b) => (busy[b] = Math.max(busy[b], x)));
  const highestTone = Math.floor(HIGHEST_HZ - widthHz);
  let least: { toneHz: number; level: number } | null = null;
  let run: number | null = null; // the first tone of the free place being followed
  let widest: { from: number; to: number } | null = null;
  for (let tone = LOWEST_HZ; tone <= highestTone; tone++) {
    const from = Math.round(Math.max(LOWEST_HZ, tone - MARGIN_HZ) / BIN_HZ);
    const to = Math.round(Math.min(HIGHEST_HZ, tone + widthHz + MARGIN_HZ) / BIN_HZ);
    let level = 0;
    for (let b = from; b <= to; b++) level = Math.max(level, busy[b]);
    if (least === null || level < least.level) least = { toneHz: tone, level };
    if (level >= FREE_BELOW) {
      run = null;
      continue;
    }
    run ??= tone;
    if (widest === null || tone - run > widest.to - widest.from) widest = { from: run, to: tone };
  }
  if (widest !== null) return { toneHz: Math.round((widest.from + widest.to) / 2), free: true };
  // Nothing passed the filter anywhere: that says nothing about the band.
  return least === null || least.level === Infinity ? null : { toneHz: least.toneHz, free: false };
}

interface Heard {
  startMs: number;
  dialHz: number;
  power: Float32Array;
}

const KEPT = 40;
const CYCLES = 3; // so many of the newest cycles are looked at
export const HEARD_FOR_MS = 180_000; // older ones say little about the band now

/** What the last cycles sounded like, for the button. */
export class BandHeard {
  private heard: Heard[] = [];

  add(startMs: number, dialHz: number | null, power: Float32Array | undefined): void {
    if (dialHz === null || power === undefined) return;
    this.heard.push({ startMs, dialHz, power });
    if (this.heard.length > KEPT) this.heard.shift();
  }

  clear(): void {
    this.heard = [];
  }

  /**
   * The place for a signal on this dial. `ours` picks the cycles we transmit in:
   * a signal there is what ours would cover. Without
   * one heard lately (we were sending ourselves), the others are looked at.
   */
  place(nowMs: number, dialHz: number | null, widthHz: number, ours: (startMs: number) => boolean = () => true): FreePlace | null {
    const fresh = this.heard.filter((h) => h.dialHz === dialHz && nowMs - h.startMs <= HEARD_FOR_MS);
    const own = fresh.filter((h) => ours(h.startMs));
    const used = (own.length > 0 ? own : fresh).slice(-CYCLES);
    return quietestTone(used.map((h) => h.power), widthHz);
  }
}

export function placeText(place: FreePlace | null): string {
  if (place === null) return "free TX: no whole cycle heard here yet";
  return place.free ? `TX ${place.toneHz} Hz: a free place` : `TX ${place.toneHz} Hz: no free place, this is the least busy`;
}
