// SPDX-License-Identifier: GPL-3.0-or-later AND GPL-3.0-only
//
// JS8 reception (decisions.md D67): the decoder. One period of receive audio
// at 12 kHz in, the frames found in it out (12 characters and 3 flag bits
// each; js8-message.ts reads them). Runs in a Web Worker (js8-worker.ts), on
// the audio before any processing, as FT8 (D52). Reception only.
//
// JS8 is the first FT8 (79 symbols of 8-FSK, three 7x7 Costas arrays, LDPC
// (174,87) with a 12-bit CRC) at the timing of each submode. Our own
// TypeScript decoder, after the decoder of JS8Call-improved
// (https://github.com/JS8Call-improved/JS8Call-improved, JS8_Mode/JS8.cpp,
// JS8_Include/commons.h, commit a455f08; GPL-3.0; (C) Jordan Sherer
// KN4CRD, Allan Bazinet W6BAZ and the JS8Call-improved developers): the same
// submodes, Costas arrays, LDPC parity-check table, CRC and bit order; the
// search and the demodulation are the plain ones of its first, Fortran
// version, without its later refinements (subtraction, coherent and aided
// passes).

export interface Js8Submode {
  name: "Normal" | "Fast" | "Turbo" | "Slow";
  nsps: number; // samples a symbol at 12 kHz
  seconds: number; // the period
  ndownsps: number; // samples a symbol after downsampling
  startDelayMs: number; // where in the period a transmission begins
  costas: readonly (readonly number[])[];
}

const COSTAS_ORIGINAL = [
  [4, 2, 5, 6, 1, 3, 0],
  [4, 2, 5, 6, 1, 3, 0],
  [4, 2, 5, 6, 1, 3, 0],
];
const COSTAS_MODIFIED = [
  [0, 6, 2, 3, 5, 4, 1],
  [1, 5, 0, 2, 3, 6, 4],
  [2, 5, 0, 6, 4, 1, 3],
];

export const SUBMODES: readonly Js8Submode[] = [
  { name: "Normal", nsps: 1920, seconds: 15, ndownsps: 32, startDelayMs: 500, costas: COSTAS_ORIGINAL },
  { name: "Fast", nsps: 1200, seconds: 10, ndownsps: 20, startDelayMs: 200, costas: COSTAS_MODIFIED },
  { name: "Turbo", nsps: 600, seconds: 6, ndownsps: 12, startDelayMs: 100, costas: COSTAS_MODIFIED },
  { name: "Slow", nsps: 3840, seconds: 30, ndownsps: 32, startDelayMs: 500, costas: COSTAS_MODIFIED },
];

// Where JS8 is (JS8Call-improved's default_frequency_list, D67): the dial in U-D.
export const JS8_DIAL_HZ: Readonly<Record<string, number>> = {
  "160m": 1_843_500,
  "80m": 3_578_000,
  "60m": 5_353_000,
  "40m": 7_078_000,
  "30m": 10_130_000,
  "20m": 14_078_000,
  "17m": 18_104_000,
  "15m": 21_078_000,
  "12m": 24_922_000,
  "10m": 28_078_000,
};

// Frames of one message, joined as they come, as JS8Call does: by submode and
// tone (within 10 Hz), FLAG_FIRST starting one and FLAG_LAST ending it
// (owner's report 2026-12-09). A frame whose first one was not decoded starts
// a fragment ("… HELLO"); a message with no next frame for STALE_PERIODS
// periods, or cut off by a new first frame on its tone, is closed as
// incomplete. The sender is not guessed from the tone.
export interface Js8Line {
  key: string;
  submode: Js8Submode["name"];
  freq: number;
  startMs: number; // UTC of its first period
  lastMs: number;
  snr: number; // the strongest of its frames
  firstSnr: number; // its first frame's, the one with the command (JS8Call's SNR? answer)
  text: string;
  open: boolean; // more frames may come
  fragment: boolean; // its first frame was not decoded
  incomplete: boolean; // closed before its last frame
  note?: string; // our own message cut short: "sent 2/4 frames: stopped"
  full?: string; // then the whole of what was to be sent
}

const STALE_PERIODS = 2;

function periodMs(submode: Js8Submode["name"]): number {
  return (SUBMODES.find((m) => m.name === submode)?.seconds ?? 15) * 1000;
}

// Closes the messages that waited too long for their next frame (at `nowMs`,
// the start of the newest period decoded).
export function closeStale(lines: Js8Line[], nowMs: number): void {
  for (const line of lines) {
    if (line.open && nowMs - line.lastMs > STALE_PERIODS * periodMs(line.submode)) {
      line.open = false;
      line.incomplete = true;
    }
  }
}

export function addFrame(
  lines: Js8Line[],
  frame: { submode: Js8Submode["name"]; freq: number; snr: number; text: string; flags: number },
  startMs: number,
  kept = 200,
): Js8Line {
  const first = (frame.flags & 1) === 1;
  const last = (frame.flags & 2) === 2;
  closeStale(lines, startMs);
  const sameTone = (l: Js8Line): boolean => l.open && l.submode === frame.submode && Math.abs(l.freq - frame.freq) <= 10 && l.lastMs < startMs;
  if (first) {
    for (const l of lines) {
      if (sameTone(l)) {
        l.open = false;
        l.incomplete = true;
      }
    }
  }
  let line = first ? undefined : lines.find(sameTone);
  if (line === undefined) {
    line = {
      key: `${frame.submode}:${startMs}:${frame.freq}`,
      submode: frame.submode,
      freq: frame.freq,
      startMs,
      lastMs: startMs,
      snr: frame.snr,
      firstSnr: frame.snr,
      text: first ? "" : "… ",
      open: true,
      fragment: !first,
      incomplete: false,
    };
    lines.push(line);
    if (lines.length > kept) lines.splice(0, lines.length - kept);
  }
  line.text += frame.text;
  line.lastMs = startMs;
  line.snr = Math.max(line.snr, frame.snr);
  if (last) line.open = false;
  return line;
}

// A free place for a heartbeat, closely after JS8Call-improved's
// findFreeFreqOffset (JS8_UI/mainwindow.cpp, GPL-3.0; owner's
// decision 2026-12-10): a tone in fmin..fmax (steps of `step` first, then any)
// with nothing heard within `step` Hz in the last 30 s; fmin when none is.
export function findFreeTone(activity: ReadonlyMap<number, number>, nowMs: number, random: () => number, fmin = 500, fmax = 1000, step = 50): number {
  const free = (f: number): boolean => {
    for (const [offset, at] of activity) if (nowMs - at < 30_000 && Math.abs(offset - f) < step) return false;
    return true;
  };
  const slots = Math.floor((fmax - fmin) / step);
  for (let i = 0; i < slots; i++) {
    const f = fmin + step * Math.floor(random() * slots);
    if (free(f)) return f;
  }
  for (let i = 0; i < slots; i++) {
    const f = fmin + Math.floor(random() * (fmax - fmin));
    if (free(f)) return f;
  }
  return fmin;
}

export const RATE = 12000;
const N = 174;
const K = 87;
const M = N - K;
const NN = 79;
const NFOS = 2; // spectrogram bins a tone
const NSSY = 4; // spectrogram steps a symbol
const SYNC_MIN = 1.5;
const MAX_CANDIDATES = 120;
const SCALE = 2.83; // LLR scale, as the first decoders

// ---- FFT of any length (radix 2, and Bluestein for the others), double precision

function radix2(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

const bluesteinPlans = new Map<number, { m: number; cr: Float64Array; ci: Float64Array; br: Float64Array; bi: Float64Array }>();

function bluesteinPlan(n: number): { m: number; cr: Float64Array; ci: Float64Array; br: Float64Array; bi: Float64Array } {
  const known = bluesteinPlans.get(n);
  if (known !== undefined) return known;
  let m = 1;
  while (m < 2 * n - 1) m <<= 1;
  const cr = new Float64Array(n);
  const ci = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const angle = (Math.PI * ((k * k) % (2 * n))) / n;
    cr[k] = Math.cos(angle);
    ci[k] = Math.sin(angle);
  }
  const br = new Float64Array(m);
  const bi = new Float64Array(m);
  br[0] = cr[0];
  bi[0] = ci[0];
  for (let k = 1; k < n; k++) {
    br[k] = br[m - k] = cr[k];
    bi[k] = bi[m - k] = ci[k];
  }
  radix2(br, bi, false);
  const plan = { m, cr, ci, br, bi };
  bluesteinPlans.set(n, plan);
  return plan;
}

// In place; the inverse is not scaled.
export function fftAny(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if ((n & (n - 1)) === 0) {
    radix2(re, im, inverse);
    return;
  }
  const { m, cr, ci, br, bi } = bluesteinPlan(n);
  const s = inverse ? -1 : 1; // the chirp's sign
  const ar = new Float64Array(m);
  const ai = new Float64Array(m);
  for (let k = 0; k < n; k++) {
    // x[k] * conj(chirp) for the forward transform
    const wr = cr[k];
    const wi = -s * ci[k];
    ar[k] = re[k] * wr - im[k] * wi;
    ai[k] = re[k] * wi + im[k] * wr;
  }
  radix2(ar, ai, false);
  for (let k = 0; k < m; k++) {
    const bri = br[k];
    const bii = s * bi[k];
    const r = ar[k] * bri - ai[k] * bii;
    ai[k] = ar[k] * bii + ai[k] * bri;
    ar[k] = r;
  }
  radix2(ar, ai, true);
  for (let k = 0; k < n; k++) {
    const r = ar[k] / m;
    const i = ai[k] / m;
    const wr = cr[k];
    const wi = -s * ci[k];
    re[k] = r * wr - i * wi;
    im[k] = r * wi + i * wr;
  }
}

// ---- LDPC (174,87): the bits each parity check joins (JS8.cpp Mn: three checks a bit)

const MN = new Int16Array([
  0,24,68,1,4,72,2,31,67,3,50,60,5,62,69,6,32,78,7,49,85,8,36,42,9,40,64,10,13,63,11,74,76,12,22,80,14,15,81,16,
  55,65,17,52,59,18,30,51,19,66,83,20,28,71,21,23,43,25,34,75,26,35,37,27,39,41,29,53,54,33,48,86,38,56,57,44,
  73,82,45,61,79,46,47,84,58,70,77,0,49,52,1,46,83,2,24,78,3,5,13,4,6,79,7,33,54,8,35,68,9,42,82,10,22,73,11,16,
  43,12,56,75,14,26,55,15,27,28,17,18,58,19,39,62,20,34,51,21,53,63,23,61,77,25,31,76,29,71,84,30,64,86,32,38,
  50,36,47,74,37,69,70,40,41,67,44,66,85,45,80,81,48,65,72,57,59,65,60,64,84,0,13,20,1,12,58,2,66,81,3,31,72,4,
  35,53,5,42,45,6,27,74,7,32,70,8,48,75,9,57,63,10,47,67,11,18,44,14,49,60,15,21,25,16,71,79,17,39,54,19,34,50,
  22,24,33,23,62,86,26,38,73,28,77,82,29,69,76,30,68,83,21,36,85,37,40,80,41,43,56,46,52,61,51,55,78,59,74,80,0,
  38,76,1,15,40,2,30,53,3,35,77,4,44,64,5,56,84,6,13,48,7,20,45,8,14,71,9,19,61,10,16,70,11,33,46,12,67,85,17,
  22,42,18,63,72,23,47,78,24,69,82,25,79,86,26,31,39,27,55,68,28,62,65,29,41,49,32,36,81,34,59,73,37,54,83,43,
  51,60,50,52,71,57,58,66,46,55,75,0,18,36,1,60,74,2,7,65,3,59,83,4,33,38,5,25,52,6,31,56,8,51,66,9,11,14,10,50,
  68,12,13,64,15,30,42,16,19,35,17,79,85,20,47,58,21,39,45,22,32,61,23,29,73,24,41,63,26,48,84,27,37,72,28,43,
  80,34,67,69,40,62,75,44,48,70,49,57,86,47,53,82,12,54,78,76,77,81,0,1,23,2,5,74,3,55,86,4,43,52,6,49,82,7,9,
  27,8,54,61,10,28,66,11,32,39,13,15,19,14,34,72,16,30,38,17,35,56,18,45,75,20,41,83,21,33,58,22,25,60,24,59,64,
  26,63,79,29,36,65,31,44,71,37,50,85,40,76,78,42,55,67,46,73,81,39,51,77,53,60,70,45,57,68,
]);

const NM: readonly number[][] = (() => {
  const out: number[][] = Array.from({ length: M }, () => []);
  for (let bit = 0; bit < N; bit++) for (let k = 0; k < 3; k++) out[MN[bit * 3 + k]].push(bit);
  return out;
})();

// Belief propagation; the codeword's 174 hard bits and the checks left, or null.
export function bpDecode(llr: Float64Array, maxIterations = 30): { cw: Uint8Array; errors: number } | null {
  const tov = new Float64Array(N * 3); // check -> bit, by the bit's three checks
  const toc: Float64Array[] = NM.map((bits) => new Float64Array(bits.length));
  const zn = new Float64Array(N);
  const cw = new Uint8Array(N);
  let last = 0;
  let count = 0;
  for (let iter = 0; iter <= maxIterations; iter++) {
    for (let i = 0; i < N; i++) {
      zn[i] = Math.max(-8, Math.min(8, llr[i])) + tov[i * 3] + tov[i * 3 + 1] + tov[i * 3 + 2];
      cw[i] = zn[i] > 0 ? 1 : 0;
    }
    let checks = 0;
    for (const bits of NM) {
      let parity = 0;
      for (const b of bits) parity ^= cw[b];
      checks += parity;
    }
    if (checks === 0) {
      let errors = 0;
      for (let i = 0; i < N; i++) if ((2 * cw[i] - 1) * llr[i] < 0) errors++;
      return { cw, errors };
    }
    if (iter > 0) {
      count = checks - last < 0 ? 0 : count + 1;
      if (count >= 5 && iter >= 10 && checks > 15) return null;
    }
    last = checks;
    // bit -> check: everything but what came from that check
    NM.forEach((bits, c) => {
      bits.forEach((b, j) => {
        const k = MN[b * 3] === c ? 0 : MN[b * 3 + 1] === c ? 1 : 2;
        toc[c][j] = Math.tanh(-(zn[b] - tov[b * 3 + k]) / 2);
      });
    });
    // check -> bit
    NM.forEach((bits, c) => {
      bits.forEach((b, j) => {
        let product = 1;
        for (let q = 0; q < bits.length; q++) if (q !== j) product *= toc[c][q];
        const limit = 1 - 1e-7;
        const k = MN[b * 3] === c ? 0 : MN[b * 3 + 1] === c ? 1 : 2;
        tov[b * 3 + k] = 2 * Math.atanh(-Math.max(-limit, Math.min(limit, product)));
      });
    });
  }
  return null;
}

// ---- CRC-12 (boost::augmented_crc<12, 0xc06>, then ^ 42)

function augmentedCrc12(bytes: Uint8Array): number {
  let rem = 0;
  for (const byte of bytes) {
    for (let b = 7; b >= 0; b--) {
      const top = rem & 0x800;
      rem = ((rem << 1) | ((byte >> b) & 1)) & 0xfff;
      if (top) rem ^= 0xc06;
    }
  }
  return rem;
}

export function crc12(bytes: Uint8Array): number {
  return augmentedCrc12(bytes) ^ 42;
}

// The 87 decoded bits (72 of text, 3 of flags, 12 of CRC) as bytes, MSB first.
function bitsToBytes(bits: ArrayLike<number>): Uint8Array {
  const bytes = new Uint8Array(11);
  for (let i = 0; i < K; i++) if (bits[i]) bytes[i >> 3] |= 1 << (7 - (i & 7));
  return bytes;
}

export function crcOk(bits: ArrayLike<number>): boolean {
  const bytes = bitsToBytes(bits);
  const received = ((bytes[9] & 0x1f) << 7) | (bytes[10] >> 1);
  bytes[9] &= 0xe0;
  bytes[10] = 0;
  return received === crc12(bytes);
}

const TEXT_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-+";

export function frameOf(bits: ArrayLike<number>): { frame: string; flags: number } {
  let frame = "";
  for (let i = 0; i < 12; i++) {
    let v = 0;
    for (let b = 0; b < 6; b++) v = (v << 1) | bits[i * 6 + b];
    frame += TEXT_ALPHABET[v];
  }
  return { frame, flags: (bits[72] << 2) | (bits[73] << 1) | bits[74] };
}

// ---- One period

export interface Js8Decode {
  submode: Js8Submode["name"];
  frame: string;
  flags: number;
  freq: number; // Hz of the lowest tone, in the audio
  dt: number; // s, from the expected start
  snr: number; // dB in 2500 Hz
}

interface Candidate {
  freq: number;
  dt: number;
  sync: number;
}

// The spectrogram (power, half a tone a bin, a quarter symbol a step) and the
// Costas sync of every bin and time.
function candidates(x: Float32Array, mode: Js8Submode, fmin: number, fmax: number): Candidate[] {
  const nfft = 2 * mode.nsps;
  const step = mode.nsps / NSSY;
  const nmax = mode.seconds * RATE;
  const steps = Math.floor(nmax / step) - 3;
  const bins = mode.nsps;
  const s = new Float32Array(steps * bins);
  const window = new Float64Array(mode.nsps);
  for (let i = 0; i < mode.nsps; i++) {
    const t = (2 * Math.PI * i) / mode.nsps;
    window[i] = 0.3635819 - 0.4891775 * Math.cos(t) + 0.1365995 * Math.cos(2 * t) - 0.0106411 * Math.cos(3 * t);
  }
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  for (let j = 0; j < steps; j++) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < mode.nsps; i++) re[i] = (x[j * step + i] ?? 0) * window[i];
    fftAny(re, im);
    for (let i = 0; i < bins; i++) s[j * bins + i] = re[i] * re[i] + im[i] * im[i];
  }
  const df = RATE / nfft;
  const tstep = step / RATE;
  const jstart = Math.round(mode.startDelayMs / 1000 / tstep);
  const jz = Math.round(2.5 / tstep); // up to 2.5 s early or late
  const ia = Math.max(1, Math.round(fmin / df));
  const ib = Math.min(bins - NFOS * 8, Math.round(fmax / df));
  const best: { j: number; sync: number }[] = [];
  for (let i = ia; i <= ib; i++) {
    let top = { j: 0, sync: 0 };
    for (let lag = -jz; lag <= jz; lag++) {
      let t = 0;
      let t0 = 0;
      let tbc = 0;
      let t0bc = 0;
      for (let n = 0; n < 3; n++) {
        for (let k = 0; k < 7; k++) {
          const m = lag + jstart + NSSY * (k + 36 * n);
          if (m < 0 || m >= steps) continue;
          const row = m * bins + i;
          const tone = s[row + NFOS * mode.costas[n][k]];
          let all = 0;
          for (let q = 0; q < 7; q++) all += s[row + NFOS * q];
          t += tone;
          t0 += all;
          if (n > 0) {
            tbc += tone;
            t0bc += all;
          }
        }
      }
      const a = t0 > t ? t / ((t0 - t) / 6) : 0;
      const b = t0bc > tbc ? tbc / ((t0bc - tbc) / 6) : 0;
      const sync = Math.max(a, b);
      if (sync > top.sync) top = { j: lag, sync };
    }
    best.push(top);
  }
  const sorted = best.map((b) => b.sync).sort((a, b) => a - b);
  const base = sorted[Math.floor(sorted.length * 0.4)] || 1;
  const found: Candidate[] = [];
  best.forEach((b, n) => {
    const sync = b.sync / base;
    if (sync < SYNC_MIN) return;
    const left = best[n - 1]?.sync ?? 0;
    const right = best[n + 1]?.sync ?? 0;
    if (b.sync < left || b.sync < right) return; // a peak only
    found.push({ freq: (ia + n) * df, dt: (b.j * step) / RATE, sync });
  });
  found.sort((a, b) => b.sync - a.sync);
  // Not two within 4 Hz of each other.
  const out: Candidate[] = [];
  for (const c of found) {
    if (out.some((o) => Math.abs(o.freq - c.freq) < 4)) continue;
    out.push(c);
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

// The whole period's spectrum, once; candidates take their band of it.
interface Spectrum {
  re: Float64Array;
  im: Float64Array;
  df: number;
  ndown: number; // decimation
  n2: number; // samples after it
}

function spectrumOf(x: Float32Array, mode: Js8Submode): Spectrum {
  const ndown = mode.nsps / mode.ndownsps;
  const nmax = mode.seconds * RATE;
  let n2 = 1;
  while (n2 < nmax / ndown) n2 <<= 1;
  const n = n2 * ndown;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < Math.min(x.length, nmax); i++) re[i] = x[i];
  fftAny(re, im);
  return { re, im, df: RATE / n, ndown, n2 };
}

// The candidate's band brought down to baseband: ndownsps samples a symbol,
// the lowest tone at 0 Hz.
function downsample(spec: Spectrum, mode: Js8Submode, f0: number): { re: Float64Array; im: Float64Array } {
  const baud = RATE / mode.nsps;
  const re = new Float64Array(spec.n2);
  const im = new Float64Array(spec.n2);
  const i0 = Math.round(f0 / spec.df);
  const lo = Math.round((f0 - 1.5 * baud) / spec.df);
  const hi = Math.round((f0 + 8.5 * baud) / spec.df);
  const taper = Math.max(1, Math.round(baud / spec.df));
  for (let i = lo; i <= hi; i++) {
    const k = (((i - i0) % spec.n2) + spec.n2) % spec.n2;
    const edge = Math.min(1, (i - lo) / taper, (hi - i) / taper);
    const w = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, edge));
    re[k] = spec.re[i] * w;
    im[k] = spec.im[i] * w;
  }
  fftAny(re, im, true);
  let power = 0;
  for (let i = 0; i < spec.n2; i++) power += re[i] * re[i] + im[i] * im[i];
  const scale = power > 0 ? 1 / Math.sqrt(power / spec.n2) : 1;
  for (let i = 0; i < spec.n2; i++) {
    re[i] *= scale;
    im[i] *= scale;
  }
  return { re, im };
}

// The 8 tones of a symbol starting at sample `at` of the baseband signal,
// `shift` Hz off; complex amplitudes.
function toneBins(cd: { re: Float64Array; im: Float64Array }, at: number, nds: number, fs2: number, shift: number, outRe: Float64Array, outIm: Float64Array): void {
  for (let t = 0; t < 8; t++) {
    let r = 0;
    let q = 0;
    for (let n = 0; n < nds; n++) {
      const idx = at + n;
      if (idx < 0 || idx >= cd.re.length) continue;
      const angle = (-2 * Math.PI * (t / nds + shift / fs2) * n);
      const c = Math.cos(angle);
      const sn = Math.sin(angle);
      r += cd.re[idx] * c - cd.im[idx] * sn;
      q += cd.re[idx] * sn + cd.im[idx] * c;
    }
    outRe[t] = r;
    outIm[t] = q;
  }
}

function syncPower(cd: { re: Float64Array; im: Float64Array }, mode: Js8Submode, start: number, fs2: number, shift: number): number {
  const nds = mode.ndownsps;
  const r = new Float64Array(8);
  const q = new Float64Array(8);
  let sync = 0;
  for (let n = 0; n < 3; n++) {
    for (let k = 0; k < 7; k++) {
      toneBins(cd, start + (k + 36 * n) * nds, nds, fs2, shift, r, q);
      const t = mode.costas[n][k];
      sync += r[t] * r[t] + q[t] * q[t];
    }
  }
  return sync;
}

function decodeCandidate(spec: Spectrum, mode: Js8Submode, c: Candidate): Js8Decode | null {
  const nds = mode.ndownsps;
  const fs2 = RATE / spec.ndown;
  const cd = downsample(spec, mode, c.freq);
  // Fine time, then fine frequency (+-2.5 Hz), then time again.
  const expected = Math.round(((mode.startDelayMs / 1000 + c.dt) * fs2));
  let start = expected;
  let best = -1;
  for (let i = expected - nds; i <= expected + nds; i++) {
    const p = syncPower(cd, mode, i, fs2, 0);
    if (p > best) {
      best = p;
      start = i;
    }
  }
  let shift = 0;
  best = -1;
  for (let d = -2.5; d <= 2.5; d += 0.5) {
    const p = syncPower(cd, mode, start, fs2, d);
    if (p > best) {
      best = p;
      shift = d;
    }
  }
  best = -1;
  const around = start;
  for (let i = around - 4; i <= around + 4; i++) {
    const p = syncPower(cd, mode, i, fs2, shift);
    if (p > best) {
      best = p;
      start = i;
    }
  }
  // The 79 symbols' tone amplitudes.
  const s2 = new Float64Array(NN * 8);
  const power = new Float64Array(NN * 8);
  const r = new Float64Array(8);
  const q = new Float64Array(8);
  for (let sym = 0; sym < NN; sym++) {
    toneBins(cd, start + sym * nds, nds, fs2, shift, r, q);
    for (let t = 0; t < 8; t++) {
      power[sym * 8 + t] = r[t] * r[t] + q[t] * q[t];
      s2[sym * 8 + t] = Math.sqrt(power[sym * 8 + t]);
    }
  }
  let nsync = 0;
  for (let n = 0; n < 3; n++) {
    for (let k = 0; k < 7; k++) {
      const sym = k + 36 * n;
      let top = 0;
      for (let t = 1; t < 8; t++) if (s2[sym * 8 + t] > s2[sym * 8 + top]) top = t;
      if (top === mode.costas[n][k]) nsync++;
    }
  }
  if (nsync <= 6) return null;
  // Soft bits: the codeword's parity (symbols 7-35) then its message (43-71),
  // three bits a symbol, most significant first, no Gray code.
  const metric = (log: boolean): Float64Array => {
    const bits = new Float64Array(N);
    let i = 0;
    for (const sym of [...Array.from({ length: 29 }, (_, k) => 7 + k), ...Array.from({ length: 29 }, (_, k) => 43 + k)]) {
      const ps = Array.from({ length: 8 }, (_, t) => (log ? Math.log(s2[sym * 8 + t] + 1e-12) : s2[sym * 8 + t]));
      for (let b = 2; b >= 0; b--) {
        let one = -Infinity;
        let zero = -Infinity;
        for (let t = 0; t < 8; t++) {
          if ((t >> b) & 1) one = Math.max(one, ps[t]);
          else zero = Math.max(zero, ps[t]);
        }
        bits[i++] = one - zero;
      }
    }
    let sum = 0;
    let sum2 = 0;
    for (const v of bits) {
      sum += v;
      sum2 += v * v;
    }
    const sd = Math.sqrt(Math.max(1e-12, sum2 / N - (sum / N) ** 2));
    for (let k = 0; k < N; k++) bits[k] = (SCALE * bits[k]) / sd;
    return bits;
  };
  const llra = metric(false);
  const llrb = metric(true);
  const passes = [llra, llrb, llra.map((v, k) => (k < 24 ? 0 : v)), llra.map((v, k) => (k >= 24 && k < 48 ? 0 : v))];
  for (let pass = 0; pass < passes.length; pass++) {
    const result = bpDecode(passes[pass]);
    if (result === null) continue;
    if (result.errors >= 60 || (pass >= 2 && result.errors > 39)) continue;
    const message = result.cw.subarray(M);
    if (!crcOk(message)) continue;
    const { frame, flags } = frameOf(message);
    // SNR: the decoded tones against the others, in 2500 Hz.
    let signal = 0;
    let noise = 0;
    const tones = tonesOf(result.cw, mode);
    for (let sym = 0; sym < NN; sym++) {
      for (let t = 0; t < 8; t++) {
        if (t === tones[sym]) signal += power[sym * 8 + t];
        else noise += power[sym * 8 + t];
      }
    }
    noise /= 7;
    const ratio = noise > 0 ? signal / noise - 1 : 1e6;
    const baud = RATE / mode.nsps;
    const snr = Math.round(10 * Math.log10(Math.max(ratio, 1e-3)) + 10 * Math.log10(baud / 2500));
    return {
      submode: mode.name,
      frame,
      flags,
      freq: Math.round(c.freq + shift),
      dt: Math.round((start / fs2 - mode.startDelayMs / 1000) * 10) / 10,
      snr: Math.max(-30, snr),
    };
  }
  return null;
}

// The 79 tones of a codeword (Costas, parity, Costas, message, Costas).
export function tonesOf(cw: ArrayLike<number>, mode: Js8Submode): number[] {
  const tones = new Array<number>(NN).fill(0);
  for (let n = 0; n < 3; n++) for (let k = 0; k < 7; k++) tones[36 * n + k] = mode.costas[n][k];
  for (let s = 0; s < 29; s++) {
    tones[7 + s] = (cw[3 * s] << 2) | (cw[3 * s + 1] << 1) | cw[3 * s + 2];
    tones[43 + s] = (cw[K + 3 * s] << 2) | (cw[K + 3 * s + 1] << 1) | cw[K + 3 * s + 2];
  }
  return tones;
}

// Receive audio (48 kHz, or any whole multiple of 12 kHz) brought to 12 kHz:
// a windowed-sinc low-pass at 5 kHz, then every n-th sample.
export function to12k(samples: Float32Array, sampleRate: number): Float32Array {
  const d = Math.round(sampleRate / RATE);
  if (d <= 1) return samples;
  const taps = 16 * d - 1;
  const h = new Float64Array(taps);
  const fc = 5000 / sampleRate;
  for (let i = 0; i < taps; i++) {
    const t = i - (taps - 1) / 2;
    const sinc = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
    h[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)));
  }
  const out = new Float32Array(Math.floor(samples.length / d));
  const half = (taps - 1) / 2;
  for (let n = 0; n < out.length; n++) {
    let sum = 0;
    const centre = n * d;
    for (let k = 0; k < taps; k++) {
      const i = centre + k - half;
      if (i >= 0 && i < samples.length) sum += samples[i] * h[k];
    }
    out[n] = sum;
  }
  return out;
}

// Where the decoder looks for a frame's lowest tone, Hz; shown on the waterfall.
export const JS8_DECODE_BAND_HZ: [number, number] = [200, 2900];

// The frames in one period of audio at 12 kHz (its first sample at the
// period's start), with their lowest tone within fmin..fmax Hz.
export function decodePeriod(x: Float32Array, mode: Js8Submode, fmin = JS8_DECODE_BAND_HZ[0], fmax = JS8_DECODE_BAND_HZ[1]): Js8Decode[] {
  const found = candidates(x, mode, fmin, fmax);
  if (found.length === 0) return [];
  const spec = spectrumOf(x, mode);
  const out: Js8Decode[] = [];
  for (const c of found) {
    const d = decodeCandidate(spec, mode, c);
    if (d === null) continue;
    // The same frame on another tone too (images of a strong or distorted
    // signal; owner's report 2026-12-09): once, the strongest.
    const same = out.findIndex((o) => o.frame === d.frame && o.flags === d.flags);
    if (same >= 0) {
      if (d.snr > out[same].snr) out[same] = d;
      continue;
    }
    out.push(d);
  }
  return out;
}

// Leaves at most `most` entries in `map`, without the oldest by `at`.
export function dropOldest<K, V>(map: Map<K, V>, most: number, at: (value: V) => number): void {
  if (map.size <= most) return;
  const oldest = [...map].sort((a, b) => at(a[1]) - at(b[1])).slice(0, map.size - most);
  for (const [key] of oldest) map.delete(key);
}
