// SPDX-License-Identifier: GPL-3.0-or-later
//
// The audio filters' coefficients (decisions.md D49). Our own code; pure
// functions, no Web Audio.

// The sections of a 4th-order Butterworth filter (24 dB/octave). Web Audio
// takes the Q of a "lowpass" and "highpass" in decibels: given as plain
// numbers (0.54, 1.31) they made a filter 2 dB up at its edge instead of 3 down.
export const BUTTERWORTH_Q_DB = [0.5412, 1.3066].map((q) => 20 * Math.log10(q));

// The sharp filter for a voice: 6 dB down at an edge, some 50 dB down 100 Hz
// beyond it. All frequencies are delayed alike, by half its length.
export const SHARP_TAPS = 1025;
export const SHARP_DELAY = (SHARP_TAPS - 1) / 2; // samples

// A windowed-sinc band-pass (Hamming window), 1 at the middle of the band;
// `lowHz` 0 or less: a low-pass.
export function sharpBand(lowHz: number, highHz: number, sampleRate: number): Float32Array {
  const low = Math.max(0, lowHz) / sampleRate;
  const high = Math.min(sampleRate / 2, highHz) / sampleRate;
  const taps = new Float64Array(SHARP_TAPS);
  const sinc = (f: number, n: number): number => (n === 0 ? 2 * f : Math.sin(2 * Math.PI * f * n) / (Math.PI * n));
  for (let i = 0; i < SHARP_TAPS; i++) {
    const n = i - SHARP_DELAY;
    const window = 0.54 + 0.46 * Math.cos((Math.PI * n) / SHARP_DELAY);
    taps[i] = window * (sinc(high, n) - sinc(low, n));
  }
  const middle = low === 0 ? 0 : (low + high) / 2;
  let gain = 0;
  for (let i = 0; i < SHARP_TAPS; i++) gain += taps[i] * Math.cos(2 * Math.PI * middle * (i - SHARP_DELAY));
  return Float32Array.from(taps, (v) => v / gain);
}
