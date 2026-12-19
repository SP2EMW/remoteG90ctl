// SPDX-License-Identifier: GPL-3.0-or-later
//
// The NCDXF/IARU beacon scan (decisions.md D64 point 10; owner's decisions
// 2026-12-07): which beacon sends when, the audio of each 10-second slot, and
// what was heard in it. Pure functions; the BeaconScan class in app.ts tunes
// the radio and wires them.
//
// The beacons, their order, the frequencies and the form of a transmission
// are those the NCDXF publishes (https://www.ncdxf.org/beacon/, read
// 2026-12-07): 18 beacons, each sending for 10 s on 14.100, 18.110, 21.150,
// 24.930 and 28.200 MHz in turn, one band after another, in a 3-minute cycle;
// the callsign in CW at 22 WPM and four dashes of one second, the callsign and
// the first dash with 100 W, the others with 10 W, 1 W and 0.1 W. Where in the
// slot the callsign and the dashes lie is not published, so nothing here
// relies on it: the dashes are found by their length.

import { type ClockFrame, MAX_FROM_CLOCK_MS } from "./ft8.js";
import { readCw } from "./cw.js";
import { fft } from "./rxdsp.js";

export interface Beacon {
  call: string;
  place: string;
  grid: string; // Maidenhead locator, as published
}

// In the order of their slots.
export const BEACONS: readonly Beacon[] = [
  { call: "4U1UN", place: "United Nations, New York", grid: "FN30AS" },
  { call: "VE8AT", place: "Canada, Inuvik", grid: "CP38GH" },
  { call: "W6WX", place: "United States, Mt. Umunhum", grid: "CM97BD" },
  { call: "KH6RS", place: "Hawaii, Maui", grid: "BL10TS" },
  { call: "ZL6B", place: "New Zealand, Masterton", grid: "RE78TW" },
  { call: "VK6RBP", place: "Australia, Rolystone", grid: "OF87AV" },
  { call: "JA2IGY", place: "Japan, Mt. Asama", grid: "PM84JK" },
  { call: "RR9O", place: "Russia, Novosibirsk", grid: "NO14KX" },
  { call: "VR2B", place: "Hong Kong", grid: "OL72BG" },
  { call: "4S7B", place: "Sri Lanka, Colombo", grid: "MJ96WV" },
  { call: "ZS6DN", place: "South Africa, Pretoria", grid: "KG33XI" },
  { call: "5Z4B", place: "Kenya, Kimathi", grid: "KI88KV" },
  { call: "4X6TU", place: "Israel, Tel Aviv", grid: "KM72JB" },
  { call: "OH2B", place: "Finland, Lohja", grid: "KP20EH" },
  { call: "CS3B", place: "Madeira, São Jorge", grid: "IM12JT" },
  { call: "LU4AA", place: "Argentina, Buenos Aires", grid: "GF05TJ" },
  { call: "OA4B", place: "Peru, Lima", grid: "FH17MW" },
  { call: "YV5B", place: "Venezuela, Caracas", grid: "FK60ND" },
];

// The beacon frequencies, by band, in the order a beacon goes through them.
export const BEACON_BANDS: readonly { band: string; hz: number }[] = [
  { band: "20m", hz: 14_100_000 },
  { band: "17m", hz: 18_110_000 },
  { band: "15m", hz: 21_150_000 },
  { band: "12m", hz: 24_930_000 },
  { band: "10m", hz: 28_200_000 },
];

export const SLOT_MS = 10_000;
// The radio listens this far below the beacon in U-D: the beacon is this tone.
export const BEACON_TONE_HZ = 1000;
// The dashes' powers in watts, the first to the last.
export const DASH_WATTS: readonly number[] = [100, 10, 1, 0.1];

// The beacon (index in BEACONS) sending on `band` in the slot that holds
// `utcMs`: 4U1UN on 14.100 MHz at the full 3 minutes, and each beacon one
// band higher 10 s later.
export function beaconAt(band: string, utcMs: number): number {
  const b = BEACON_BANDS.findIndex((x) => x.band === band);
  const slot = Math.floor(utcMs / SLOT_MS) % BEACONS.length;
  return (((slot - b) % BEACONS.length) + BEACONS.length) % BEACONS.length;
}

// ---- The audio of one slot

const FRAME_MS = 20; // one audio frame of the stream (as ft8.ts)

export interface Slot {
  startMs: number; // UTC
  samples: Float32Array;
  coverage: number; // 0..1: the part of the slot that came
}

// Receive audio cut into the 10-second slots by the server's clock frames, as
// ft8.ts cuts it into FT8 cycles. A slot is given out when the next begins.
export class SlotCollector {
  private anchor: ClockFrame | null = null;
  private start: number | null = null;
  private buffer: Float32Array;
  private filled = 0;
  private readonly slotSamples: number;
  onSlot: (slot: Slot) => void = () => {};

  constructor(
    readonly sampleRate = 48000,
    private readonly slotMs = SLOT_MS, // other lengths: the JS8 window's periods
  ) {
    this.slotSamples = (slotMs * sampleRate) / 1000;
    this.buffer = new Float32Array(this.slotSamples);
  }

  setClock(clock: ClockFrame): void {
    this.anchor = clock;
  }

  // Forget the slot being filled (after retuning: it holds two frequencies).
  reset(): void {
    this.start = null;
  }

  push(seq: number, samples: Float32Array): void {
    const anchor = this.anchor;
    if (anchor === null) return; // no time yet
    const perMs = this.sampleRate / 1000;
    let timeMs = anchor.utcMs + (seq - anchor.seq) * FRAME_MS;
    if (Math.abs(timeMs - anchor.utcMs) > MAX_FROM_CLOCK_MS) return; // an earlier stream
    let from = 0;
    while (from < samples.length) {
      const slotStart = Math.floor(timeMs / this.slotMs) * this.slotMs;
      if (this.start !== null && slotStart < this.start) {
        if (this.start - slotStart <= this.slotMs) return; // late audio of a finished slot
        this.start = null; // the server's clock was set back: begin anew
      }
      if (slotStart !== this.start) {
        if (this.start !== null) {
          this.onSlot({ startMs: this.start, samples: this.buffer, coverage: Math.min(1, this.filled / this.slotSamples) });
          this.buffer = new Float32Array(this.slotSamples);
        } else {
          // After reset() the buffer still holds audio from before the
          // retuning: the new slot starts silent (as ft8.ts begin(); code
          // review 2026-12-11, E1).
          this.buffer.fill(0);
        }
        this.start = slotStart;
        this.filled = 0;
      }
      const offset = Math.min(this.slotSamples - 1, Math.max(0, Math.round((timeMs - slotStart) * perMs)));
      const count = Math.min(samples.length - from, this.slotSamples - offset);
      this.buffer.set(samples.subarray(from, from + count), offset);
      this.filled += count;
      from += count;
      timeMs += count / perMs;
    }
  }
}

// ---- What was heard in a slot

const WORK_RATE = 8000;
const FFT_SIZE = 512; // 64 ms, 15.6 Hz a bin
const HOP = 160; // 20 ms
const SEARCH_HZ = 150; // the tone is looked for this far from BEACON_TONE_HZ (the radio's dial error)
const NOISE_FROM_BINS = 5; // the noise beside the tone: these bins away...
const NOISE_TO_BINS = 16; // ...to these, on both sides
const SMOOTH_FRAMES = 5; // 100 ms
const DASH_DB = 6; // a dash stands this far above the noise in the tone's 47 Hz
const DASH_MIN_MS = 700; // CW elements at 22 WPM are 164 ms at most
const DASH_MAX_MS = 1400; // longer: a carrier, not a beacon
const GAP_MS = 60; // a drop this short does not end a dash
const SAME_LEVEL_DB = 4; // runs this close to the strongest are the callsign's power
const STEP_MIN_DB = 5; // each dash is 10 dB below the one before: this much...
const STEP_MAX_DB = 15; // ...to this, as measured

export interface SlotResult {
  dashes: number; // 0..4: one-second dashes found
  snrDb: number | null; // of the first dash (100 W), in the tone's 47 Hz; null with none
  dashDb: number[]; // of each dash found, the first (100 W) to the last, as snrDb
  toneHz: number; // where the tone was looked at
  firstDashMs: number; // where in the slot the first dash begins (the callsign is before it)
  firstDashEndMs: number;
  quietFromMs: number; // where the last dash ends (noise alone after it)
}

// The one-second dashes in a slot's audio. Each later dash is 10 dB weaker,
// so their number says how little power still gets through: 1 = only 100 W,
// 4 = also 0.1 W.
export function measureSlot(samples: Float32Array, sampleRate = 48000): SlotResult {
  const decimation = Math.max(1, Math.round(sampleRate / WORK_RATE));
  const rate = sampleRate / decimation;
  const n = Math.floor(samples.length / decimation);
  const low = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < decimation; k++) sum += samples[i * decimation + k];
    low[i] = sum / decimation;
  }
  const perHz = FFT_SIZE / rate;
  const first = Math.round((BEACON_TONE_HZ - SEARCH_HZ) * perHz) - NOISE_TO_BINS;
  const last = Math.round((BEACON_TONE_HZ + SEARCH_HZ) * perHz) + NOISE_TO_BINS;
  const width = last - first + 1;
  const frames = Math.max(0, Math.floor((n - FFT_SIZE) / HOP) + 1);
  const none: SlotResult = { dashes: 0, snrDb: null, dashDb: [], toneHz: BEACON_TONE_HZ, firstDashMs: 0, firstDashEndMs: 0, quietFromMs: 0 };
  if (frames < 50 || first < 1) return none;
  const power = new Float32Array(frames * width);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = low[f * HOP + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE));
      im[i] = 0;
    }
    fft(re, im);
    for (let b = 0; b < width; b++) power[f * width + b] = re[first + b] * re[first + b] + im[first + b] * im[first + b];
  }
  // The tone: the bin that is loudest while keyed (its 95th percentile in time).
  const column = new Float32Array(frames);
  const loud = (b: number): number => {
    for (let f = 0; f < frames; f++) column[f] = power[f * width + b];
    return Float32Array.from(column).sort()[Math.floor(frames * 0.95)];
  };
  let tone = NOISE_TO_BINS;
  let best = -1;
  for (let b = NOISE_TO_BINS; b < width - NOISE_TO_BINS; b++) {
    const p = loud(b);
    if (p > best) {
      best = p;
      tone = b;
    }
  }
  // The noise beside it: the median of the bins around, as a mean (an
  // exponential distribution's mean is its median / ln 2), for three bins.
  const beside: number[] = [];
  for (let f = 0; f < frames; f += 2) {
    for (let d = NOISE_FROM_BINS; d <= NOISE_TO_BINS; d++) beside.push(power[f * width + tone - d], power[f * width + tone + d]);
  }
  beside.sort((a, b) => a - b);
  const noise = (3 * beside[Math.floor(beside.length / 2)]) / Math.LN2;
  if (!(noise > 0)) return none;
  // The tone's level in time (three bins), smoothed.
  const level = new Float32Array(frames);
  for (let f = 0; f < frames; f++) level[f] = power[f * width + tone - 1] + power[f * width + tone] + power[f * width + tone + 1];
  const smooth = new Float32Array(frames);
  let sum = 0;
  for (let f = 0; f < frames; f++) {
    sum += level[f];
    if (f >= SMOOTH_FRAMES) sum -= level[f - SMOOTH_FRAMES];
    smooth[f] = sum / Math.min(f + 1, SMOOTH_FRAMES);
  }
  const frameMs = (HOP / rate) * 1000;
  const threshold = noise * 10 ** (DASH_DB / 10);
  // Runs of the tone as long as a dash: [first frame, last frame, dB above the noise].
  const runs: { from: number; to: number; db: number }[] = [];
  let runStart = -1;
  let lastOn = -1;
  const close = (): void => {
    if (runStart < 0) return;
    const ms = (lastOn - runStart + 1) * frameMs;
    if (ms >= DASH_MIN_MS && ms <= DASH_MAX_MS) {
      // Its level without the edges.
      let total = 0;
      let count = 0;
      for (let f = runStart + SMOOTH_FRAMES; f <= lastOn - SMOOTH_FRAMES; f++, count++) total += level[f];
      const signal = Math.max((count > 0 ? total / count : 0) - noise, noise * 1e-3);
      runs.push({ from: runStart, to: lastOn, db: 10 * Math.log10(signal / noise) });
    }
    runStart = -1;
  };
  for (let f = 0; f < frames; f++) {
    if (smooth[f] > threshold) {
      if (runStart < 0) runStart = f;
      lastOn = f;
    } else if (runStart >= 0 && (f - lastOn) * frameMs > GAP_MS) {
      close();
    }
  }
  close();
  const toneHz = (first + tone) / perHz;
  if (runs.length === 0) return { ...none, toneHz };
  // The first dash is as strong as the callsign, and a weak callsign's
  // elements can run together into a piece as long as a dash: so the first
  // dash is the last run of the strongest level, and each dash after it is
  // about 10 dB below the one before.
  const top = Math.max(...runs.map((r) => r.db));
  let at = runs.length - 1;
  while (runs[at].db < top - SAME_LEVEL_DB) at--;
  const firstDash = runs[at];
  let lastDash = firstDash;
  let dashes = 1;
  const dashDb = [Math.round(firstDash.db)];
  for (let i = at + 1; i < runs.length && dashes < DASH_WATTS.length; i++) {
    const step = lastDash.db - runs[i].db;
    if (step < STEP_MIN_DB || step > STEP_MAX_DB) break;
    lastDash = runs[i];
    dashDb.push(Math.round(runs[i].db));
    dashes++;
  }
  // A frame's time is its middle; the smoothing delays an edge by half its length.
  const edgeMs = (FFT_SIZE / 2 / rate) * 1000 - (SMOOTH_FRAMES / 2) * frameMs;
  return {
    dashes,
    snrDb: dashDb[0],
    dashDb,
    toneHz,
    firstDashMs: Math.max(0, firstDash.from * frameMs + edgeMs),
    firstDashEndMs: (firstDash.to + 1) * frameMs + edgeMs,
    quietFromMs: (lastDash.to + 1) * frameMs + edgeMs,
  };
}

// Whether the slot's callsign is the beacon's: the audio before the first dash
// is read by the CW skimmer's decoder (cw.ts), which first learns the level
// from the first dash and the noise from the audio after the last one, and
// starts at the beacons' speed. A beacon heard only weakly gives no callsign.
const CALL_MARGIN_MS = 150; // before the first dash, after the last
const QUIET_AFTER_DASH_MS = 500;
const BEACON_WPM = 22;

export function callHeard(samples: Float32Array, sampleRate: number, result: SlotResult, call: string): boolean {
  if (result.dashes === 0) return false;
  const at = (ms: number): number => Math.max(0, Math.min(samples.length, Math.round((ms * sampleRate) / 1000)));
  // Played to the decoder first: the noise after the last dash, the first
  // dash (the callsign's own level), a little noise again. It then knows both
  // when the callsign comes.
  const quiet = samples.subarray(at(result.quietFromMs + CALL_MARGIN_MS));
  const dash = samples.subarray(at(result.firstDashMs), at(result.firstDashEndMs));
  const after = quiet.subarray(0, at(QUIET_AFTER_DASH_MS));
  const lead = new Float32Array(quiet.length + dash.length + after.length);
  lead.set(quiet);
  lead.set(dash, quiet.length);
  lead.set(after, quiet.length + dash.length);
  const text = readCw(samples.subarray(0, at(result.firstDashMs - CALL_MARGIN_MS)), sampleRate, result.toneHz, lead, BEACON_WPM);
  return text.replace(/\s+/g, "").includes(call);
}

// ---- The results

export interface BeaconHeard {
  band: string;
  beacon: number; // index in BEACONS
  dashes: number; // 0: not heard
  snrDb: number | null;
  dashDb?: number[]; // of each dash heard (results saved before had none)
  confirmed: boolean; // the callsign was read by the CW skimmer
  at: number; // Unix ms: the slot's start
}

// The dashes heard with their levels above the noise, as text: "100 W +21 dB,
// 10 W +11 dB"; "" when the levels were not kept.
export function dashLevels(dashDb: readonly number[] | undefined): string {
  if (dashDb === undefined) return "";
  return dashDb
    .slice(0, DASH_WATTS.length)
    .map((db, i) => `${DASH_WATTS[i]} W ${db > 0 ? "+" : ""}${db} dB`)
    .join(", ");
}

// The weakest power heard, as text: "0.1 W" with all four dashes.
export function weakestWatts(dashes: number): string {
  return dashes < 1 ? "" : `${DASH_WATTS[Math.min(dashes, DASH_WATTS.length) - 1]} W`;
}

// One band of a scan in short, for the Propagation window's band table.
export interface BandSummary {
  measured: number; // beacons whose slot came
  heard: number;
  confirmed: number; // of those heard: the callsign read
  dashes: number; // the most dashes heard from one beacon (0: none heard)
  best: BeaconHeard | null; // the strongest first dash
}

export function bandSummary(heard: Iterable<BeaconHeard>, band: string): BandSummary {
  const out: BandSummary = { measured: 0, heard: 0, confirmed: 0, dashes: 0, best: null };
  for (const h of heard) {
    if (h.band !== band) continue;
    out.measured++;
    if (h.dashes === 0) continue;
    out.heard++;
    if (h.confirmed) out.confirmed++;
    out.dashes = Math.max(out.dashes, h.dashes);
    if (out.best === null || (h.snrDb ?? -Infinity) > (out.best.snrDb ?? -Infinity)) out.best = h;
  }
  return out;
}

// The band's colour in the table by the beacons heard (of 18): 5 and more
// good, 2-4 fair, fewer poor.
export function beaconGrade(heard: number): "good" | "fair" | "poor" {
  return heard >= 5 ? "good" : heard >= 2 ? "fair" : "poor";
}

// Results stay until the next scan, at most three hours (as the FT8 band scan).
export const BEACONS_KEPT_MS = 3 * 60 * 60 * 1000;

// Saved results that are still to be shown, or null.
export function keptBeacons(text: string | null, now: number): { at: number; bands: string[]; heard: BeaconHeard[] } | null {
  if (text === null) return null;
  try {
    const saved = JSON.parse(text) as { at?: unknown; bands?: unknown; heard?: unknown };
    if (typeof saved.at !== "number" || !Array.isArray(saved.bands) || !Array.isArray(saved.heard)) return null;
    if (now - saved.at > BEACONS_KEPT_MS || now < saved.at) return null;
    const bands = saved.bands.filter((b): b is string => BEACON_BANDS.some((x) => x.band === b));
    const heard = (saved.heard as Partial<BeaconHeard>[]).filter(
      (h): h is BeaconHeard =>
        typeof h === "object" &&
        h !== null &&
        typeof h.band === "string" &&
        bands.includes(h.band) &&
        typeof h.beacon === "number" &&
        Number.isInteger(h.beacon) &&
        h.beacon >= 0 &&
        h.beacon < BEACONS.length &&
        typeof h.dashes === "number" &&
        (h.snrDb === null || typeof h.snrDb === "number") &&
        (h.dashDb === undefined || (Array.isArray(h.dashDb) && h.dashDb.every((d) => typeof d === "number"))) &&
        typeof h.confirmed === "boolean" &&
        typeof h.at === "number",
    );
    return { at: saved.at, bands, heard };
  } catch {
    return null;
  }
}
