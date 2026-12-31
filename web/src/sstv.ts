// SPDX-License-Identifier: GPL-3.0-or-later
//
// SSTV reception (decisions.md D60): pictures from the receive audio, decoded
// in the browser before any processing, as FT8/FT4 (D52). Reception only: no
// path to transmitting or to CAT.
//
// A TypeScript port of the SSTV decoder of Robot36 by Ahmet Inan:
//   https://github.com/xdsopl/robot36 (branch v2, commit 2af2390954aa)
//   Copyright 2024 Ahmet Inan <xdsopl@gmail.com>, licence 0BSD:
//   "Permission to use, copy, modify, and/or distribute this software for any
//   purpose with or without fee is hereby granted."
// Ported from Demodulator.java, Decoder.java, RGBModes.java, RGBDecoder.java,
// Robot_36_Color.java, Robot_72_Color.java, PaulDon.java, ColorConverter.java
// and the small DSP classes (ComplexConvolution, Delay, ExponentialMovingAverage,
// Filter, FrequencyModulation, Kaiser, Phasor, SchmittTrigger,
// SimpleMovingAverage/SimpleMovingSum). Our changes: the Android scope and
// HF fax are left out; decoded lines go to a callback instead of a bitmap; a
// picture also starts when the sync pulses alone show a mode (joined after
// the VIS code); no manual mode lock; a VIS header off by up to 150 Hz is
// taken (robot36: 50 Hz), its break pulse found by a second, wider search and
// checked against the leader tone; the picture's frequency offset is reported
// with a tuning hint; a picture without sync pulses for LOST_LINES lines gives
// way to a new train of pulses of another transmission (robot36 draws it to
// its end by the timing first); with no picture, pulses in step with the last
// transmission count as its own only while it is still heard (robot36: also
// long after, so a new transmission in step never started); a VIS header off
// by up to FIND_OFFSET_HZ is found in the spectrum (HeaderFinder) and its
// picture decoded with the demodulator moved by the offset, the radio left
// where it is; a pixel is the mean over its width; lines with their sync
// pulse lost are drawn by the whole picture's line length; a sync pulse is
// taken up to 100 Hz off (robot36: 50 Hz); lines that go on after a whole
// picture are passed on to scroll it. Listed in docs/third-party.md.

import { fft } from "./rxdsp.js";

// ---- Small DSP blocks

class SimpleMovingSum {
  private readonly tree: Float32Array;
  private leaf: number;
  constructor(readonly length: number) {
    this.tree = new Float32Array(2 * length);
    this.leaf = length;
  }
  add(input: number): void {
    const tree = this.tree;
    tree[this.leaf] = input;
    for (let child = this.leaf, parent = this.leaf >> 1; parent > 0; child = parent, parent >>= 1) {
      tree[parent] = tree[child] + tree[child ^ 1];
    }
    if (++this.leaf >= tree.length) this.leaf = this.length;
  }
  sum(input: number): number {
    this.add(input);
    return this.tree[1];
  }
}

class SimpleMovingAverage extends SimpleMovingSum {
  avg(input: number): number {
    return this.sum(input) / this.length;
  }
}

class Delay {
  private readonly buf: Float32Array;
  private pos = 0;
  constructor(length: number) {
    this.buf = new Float32Array(length);
  }
  push(input: number): number {
    const out = this.buf[this.pos];
    this.buf[this.pos] = input;
    if (++this.pos >= this.buf.length) this.pos = 0;
    return out;
  }
}

class ExponentialMovingAverage {
  private alpha = 1;
  private prev = 0;
  avg(input: number): number {
    return (this.prev = this.prev * (1 - this.alpha) + this.alpha * input);
  }
  cutoff(freq: number, rate: number, order: number): void {
    const x = Math.cos((2 * Math.PI * freq) / rate);
    this.alpha = Math.pow(x - 1 + Math.sqrt(x * (x - 4) + 3), 1 / order);
  }
  reset(): void {
    this.prev = 0;
  }
}

class SchmittTrigger {
  private previous = false;
  constructor(
    private readonly low: number,
    private readonly high: number,
  ) {}
  latch(input: number): boolean {
    if (this.previous) {
      if (input < this.low) this.previous = false;
    } else if (input > this.high) {
      this.previous = true;
    }
    return this.previous;
  }
}

function sinc(x: number): number {
  if (x === 0) return 1;
  x *= Math.PI;
  return Math.sin(x) / x;
}

function lowPass(cutoff: number, rate: number, n: number, N: number): number {
  const f = (2 * cutoff) / rate;
  const x = n - (N - 1) / 2;
  return f * sinc(f * x);
}

// Zero-th order modified Bessel function of the first kind; the summands
// added smallest first.
function i0(x: number): number {
  const summands = new Float64Array(35);
  summands[0] = 1;
  let val = 1;
  for (let n = 1; n < summands.length; ++n) summands[n] = (val *= x / (2 * n)) ** 2;
  summands.sort();
  let sum = 0;
  for (let n = summands.length - 1; n >= 0; --n) sum += summands[n];
  return sum;
}

function kaiser(a: number, n: number, N: number): number {
  return i0(Math.PI * a * Math.sqrt(1 - ((2 * n) / (N - 1) - 1) ** 2)) / i0(Math.PI * a);
}

// ---- Colours (0xAARRGGBB)

function clamp255(value: number): number {
  return Math.min(Math.max(value, 0), 255);
}

function levelToByte(level: number): number {
  return clamp255(Math.round(255 * level));
}

function rgb(red: number, green: number, blue: number): number {
  return (0xff000000 | (levelToByte(red) << 16) | (levelToByte(green) << 8) | levelToByte(blue)) >>> 0;
}

function yuvBytesToRgb(Y: number, U: number, V: number): number {
  Y -= 16;
  U -= 128;
  V -= 128;
  const R = clamp255((298 * Y + 409 * V + 128) >> 8);
  const G = clamp255((298 * Y - 100 * U - 208 * V + 128) >> 8);
  const B = clamp255((298 * Y + 516 * U + 128) >> 8);
  return (0xff000000 | (R << 16) | (G << 8) | B) >>> 0;
}

function yuvToRgb(Y: number, U: number, V: number): number {
  return yuvBytesToRgb(levelToByte(Y), levelToByte(U), levelToByte(V));
}

function packedYuvToRgb(yuv: number): number {
  return yuvBytesToRgb((yuv >>> 16) & 0xff, (yuv >>> 8) & 0xff, yuv & 0xff);
}

// Our change (owner's choice 2026-12-06): a pixel is the mean of the filtered
// samples over its whole width (robot36: the one sample at its start), so it
// sits in its place and carries less noise.
function pixelAt(scratch: Float32Array, begin: number, i: number, samples: number, width: number): number {
  const from = begin + Math.floor((i * samples) / width);
  const to = Math.max(from + 1, begin + Math.floor(((i + 1) * samples) / width));
  let sum = 0;
  for (let k = from; k < to; ++k) sum += scratch[k];
  return sum / (to - from);
}

// Demodulated value (-1..1 for 1500..2300 Hz) to a level 0..1.
function freqToLevel(frequency: number, offset: number): number {
  return 0.5 * (frequency - offset + 1);
}

// ---- Demodulator: FM to a normalised frequency, and the sync pulses

const SYNC_PULSE_HZ = 1200;
// Lines without a sync pulse after which a picture counts as lost: about 3.6 s
// in Martin 1, 1.2 s in Robot 36 (owner's choice 2026-12-05).
const LOST_LINES = 8;
// Lines that go on after a whole picture scroll it from this many pulses on:
// the end of an ordinary transmission moves nothing.
const SCROLL_PULSES = 4;
// How many lines the mode's own line length counts as in the picture's (our change).
const LINE_PRIOR = 32;
// Our change: how far off a VIS header may be and still start a picture
// (the leader tone, and the break pulse measured against it); robot36 takes 50 Hz.
const HEADER_OFFSET_HZ = 150;
const BLACK_HZ = 1500;
const WHITE_HZ = 2300;

type PulseWidth = 5 | 9 | 20; // ms

class Demodulator {
  private readonly syncPulseFilter: SimpleMovingAverage;
  private readonly syncPulseValueDelay: Delay;
  private readonly syncPulseTrigger: SchmittTrigger;
  // Our change: the VIS header's break pulse found with thresholds halfway
  // between the break (1200 Hz) and the leader tone (1900 Hz), so a signal
  // off by up to HEADER_OFFSET_HZ still shows it; checked against the leader
  // tone in SstvDecoder.readHeader. The sync pulses are not affected.
  private readonly breakTrigger: SchmittTrigger;
  private readonly breakMinSamples: number;
  private readonly breakMaxSamples: number;
  private breakCounter = 0;
  breakOffset = 0;
  breakWidth = 0;
  breakFound = false;
  private readonly taps: Float32Array;
  private readonly bufRe: Float32Array;
  private readonly bufIm: Float32Array;
  private pos = 0;
  private oscRe = 1;
  private oscIm = 0;
  private readonly deltaRe: number;
  private readonly deltaIm: number;
  private prevPhase = 0;
  private readonly fmScale: number;
  private readonly centerHz: number;
  private readonly bandwidthHz: number;
  private readonly syncValue: number;
  private readonly syncTolerance: number;
  private readonly min5ms: number;
  private readonly max5ms: number;
  private readonly max9ms: number;
  private readonly max20ms: number;
  private readonly filterDelay: number;
  private counter = 0;
  pulseWidth: PulseWidth = 5;
  pulseOffset = 0;
  frequencyOffset = 0;

  // `shiftHz`: our change; the signal's tones are expected that far above
  // their place (the mixing moves, the demodulated values stay as without it).
  constructor(sampleRate: number, shiftHz = 0) {
    this.bandwidthHz = WHITE_HZ - BLACK_HZ;
    this.fmScale = sampleRate / (this.bandwidthHz * Math.PI);
    this.min5ms = Math.round((0.005 / 2) * sampleRate);
    this.max5ms = Math.round(((0.005 + 0.009) / 2) * sampleRate);
    this.max9ms = Math.round(((0.009 + 0.02) / 2) * sampleRate);
    this.max20ms = Math.round((0.02 + 0.005) * sampleRate);
    const filterSamples = Math.round((0.005 / 2) * sampleRate) | 1;
    this.filterDelay = (filterSamples - 1) / 2;
    this.syncPulseFilter = new SimpleMovingAverage(filterSamples);
    this.syncPulseValueDelay = new Delay(filterSamples);
    const lowestHz = 1000;
    const highestHz = 2800;
    const cutoffHz = (highestHz - lowestHz) / 2;
    const length = Math.round(0.002 * sampleRate) | 1;
    this.taps = new Float32Array(length);
    for (let i = 0; i < length; ++i) this.taps[i] = kaiser(2, i, length) * lowPass(cutoffHz, sampleRate, i, length);
    this.bufRe = new Float32Array(length);
    this.bufIm = new Float32Array(length);
    this.centerHz = (lowestHz + highestHz) / 2;
    const omega = (2 * Math.PI * -(this.centerHz + shiftHz)) / sampleRate;
    this.deltaRe = Math.cos(omega);
    this.deltaIm = Math.sin(omega);
    this.syncValue = this.normalize(SYNC_PULSE_HZ);
    // Our change (robot36: 50 Hz): a stronger station joined without its VIS
    // code, tuned further off, is drawn by its own pulses.
    this.syncTolerance = (100 * 2) / this.bandwidthHz;
    const porchHz = 1500;
    const highHz = (SYNC_PULSE_HZ + porchHz) / 2;
    const lowHz = (SYNC_PULSE_HZ + highHz) / 2;
    this.syncPulseTrigger = new SchmittTrigger(this.normalize(lowHz), this.normalize(highHz));
    this.breakTrigger = new SchmittTrigger(this.normalize(1450), this.normalize(1650));
    this.breakMinSamples = Math.round(0.007 * sampleRate);
    this.breakMaxSamples = Math.round(0.014 * sampleRate);
  }

  private normalize(hz: number): number {
    return ((hz - this.centerHz) * 2) / this.bandwidthHz;
  }

  // Demodulates `input` into `output`; true when a sync pulse ended in it
  // (its place, width and frequency offset are then set).
  process(input: Float32Array, output: Float32Array): boolean {
    let detected = false;
    this.breakFound = false;
    const taps = this.taps;
    const length = taps.length;
    for (let i = 0; i < input.length; ++i) {
      // Mix down to baseband around the centre.
      const re = this.oscRe * this.deltaRe - this.oscIm * this.deltaIm;
      const im = this.oscRe * this.deltaIm + this.oscIm * this.deltaRe;
      const abs = Math.hypot(re, im);
      this.oscRe = re / abs;
      this.oscIm = im / abs;
      this.bufRe[this.pos] = input[i] * this.oscRe;
      this.bufIm[this.pos] = input[i] * this.oscIm;
      if (++this.pos >= length) this.pos = 0;
      let sumRe = 0;
      let sumIm = 0;
      let p = this.pos;
      for (let k = 0; k < length; ++k) {
        sumRe += taps[k] * this.bufRe[p];
        sumIm += taps[k] * this.bufIm[p];
        if (++p >= length) p = 0;
      }
      // FM: the phase step.
      const phase = Math.atan2(sumIm, sumRe);
      let delta = phase - this.prevPhase;
      if (delta < -Math.PI) delta += 2 * Math.PI;
      else if (delta > Math.PI) delta -= 2 * Math.PI;
      this.prevPhase = phase;
      const frequency = this.fmScale * delta;
      const syncPulseValue = this.syncPulseFilter.avg(frequency);
      const delayed = this.syncPulseValueDelay.push(syncPulseValue);
      output[i] = frequency;
      if (!this.breakTrigger.latch(syncPulseValue)) {
        ++this.breakCounter;
      } else if (this.breakCounter > 0) {
        if (
          this.breakCounter >= this.breakMinSamples &&
          this.breakCounter <= this.breakMaxSamples
        ) {
          this.breakOffset = i - this.filterDelay;
          this.breakWidth = this.breakCounter;
          this.breakFound = true;
        }
        this.breakCounter = 0;
      }
      if (!this.syncPulseTrigger.latch(syncPulseValue)) {
        ++this.counter;
      } else if (
        this.counter < this.min5ms ||
        this.counter > this.max20ms ||
        Math.abs(delayed - this.syncValue) > this.syncTolerance
      ) {
        this.counter = 0;
      } else {
        this.pulseWidth = this.counter < this.max5ms ? 5 : this.counter < this.max9ms ? 9 : 20;
        this.pulseOffset = i - this.filterDelay;
        this.frequencyOffset = delayed - this.syncValue;
        detected = true;
        this.counter = 0;
      }
    }
    return detected;
  }
}

// ---- Modes

// Pixels of one or two decoded lines (0xAARRGGBB).
class PixelBuffer {
  pixels = new Uint32Array(800 * 2);
  width = 0;
  height = 0;
}

interface Mode {
  readonly name: string;
  readonly visCode: number;
  readonly width: number;
  readonly height: number;
  readonly firstPixelSampleIndex: number;
  readonly firstSyncPulseIndex: number;
  readonly scanLineSamples: number;
  resetState(): void;
  decodeScanLine(
    pixels: PixelBuffer,
    scratch: Float32Array,
    line: Float32Array,
    syncPulseIndex: number,
    scanLineSamples: number,
    frequencyOffset: number,
  ): boolean;
}

class RgbMode implements Mode {
  private readonly lowPassFilter = new ExponentialMovingAverage();
  readonly firstSyncPulseIndex: number;
  readonly scanLineSamples: number;
  readonly firstPixelSampleIndex: number;
  private readonly redBegin: number;
  private readonly redSamples: number;
  private readonly greenBegin: number;
  private readonly greenSamples: number;
  private readonly blueBegin: number;
  private readonly blueSamples: number;
  private readonly endSamples: number;

  constructor(
    readonly name: string,
    readonly visCode: number,
    readonly width: number,
    readonly height: number,
    firstSyncPulseSeconds: number,
    scanLineSeconds: number,
    beginSeconds: number,
    redBeginSeconds: number,
    redEndSeconds: number,
    greenBeginSeconds: number,
    greenEndSeconds: number,
    blueBeginSeconds: number,
    blueEndSeconds: number,
    endSeconds: number,
    sampleRate: number,
  ) {
    this.firstSyncPulseIndex = Math.round(firstSyncPulseSeconds * sampleRate);
    this.scanLineSamples = Math.round(scanLineSeconds * sampleRate);
    this.firstPixelSampleIndex = Math.round(beginSeconds * sampleRate);
    this.redBegin = Math.round(redBeginSeconds * sampleRate) - this.firstPixelSampleIndex;
    this.redSamples = Math.round((redEndSeconds - redBeginSeconds) * sampleRate);
    this.greenBegin = Math.round(greenBeginSeconds * sampleRate) - this.firstPixelSampleIndex;
    this.greenSamples = Math.round((greenEndSeconds - greenBeginSeconds) * sampleRate);
    this.blueBegin = Math.round(blueBeginSeconds * sampleRate) - this.firstPixelSampleIndex;
    this.blueSamples = Math.round((blueEndSeconds - blueBeginSeconds) * sampleRate);
    this.endSamples = Math.round(endSeconds * sampleRate);
  }

  resetState(): void {}

  decodeScanLine(
    pixels: PixelBuffer,
    scratch: Float32Array,
    line: Float32Array,
    syncPulseIndex: number,
    _scanLineSamples: number,
    frequencyOffset: number,
  ): boolean {
    const begin = this.firstPixelSampleIndex;
    if (syncPulseIndex + begin < 0 || syncPulseIndex + this.endSamples > line.length) return false;
    const filter = this.lowPassFilter;
    filter.cutoff(this.width, 2 * this.greenSamples, 2);
    filter.reset();
    const count = this.endSamples - begin;
    for (let i = 0; i < count; ++i) scratch[i] = filter.avg(line[syncPulseIndex + begin + i]);
    filter.reset();
    for (let i = count - 1; i >= 0; --i) scratch[i] = freqToLevel(filter.avg(scratch[i]), frequencyOffset);
    for (let i = 0; i < this.width; ++i) {
      pixels.pixels[i] = rgb(
        pixelAt(scratch, this.redBegin, i, this.redSamples, this.width),
        pixelAt(scratch, this.greenBegin, i, this.greenSamples, this.width),
        pixelAt(scratch, this.blueBegin, i, this.blueSamples, this.width),
      );
    }
    pixels.width = this.width;
    pixels.height = 1;
    return true;
  }
}

function martin(name: string, code: number, channelSeconds: number, sampleRate: number): RgbMode {
  const syncPulseSeconds = 0.004862;
  const separatorSeconds = 0.000572;
  const scanLineSeconds = syncPulseSeconds + separatorSeconds + 3 * (channelSeconds + separatorSeconds);
  const greenBegin = separatorSeconds;
  const greenEnd = greenBegin + channelSeconds;
  const blueBegin = greenEnd + separatorSeconds;
  const blueEnd = blueBegin + channelSeconds;
  const redBegin = blueEnd + separatorSeconds;
  const redEnd = redBegin + channelSeconds;
  return new RgbMode(`Martin ${name}`, code, 320, 256, 0, scanLineSeconds, greenBegin, redBegin, redEnd, greenBegin, greenEnd, blueBegin, blueEnd, redEnd, sampleRate);
}

function scottie(name: string, code: number, channelSeconds: number, sampleRate: number): RgbMode {
  const syncPulseSeconds = 0.009;
  const separatorSeconds = 0.0015;
  const firstSyncPulseSeconds = syncPulseSeconds + 2 * (separatorSeconds + channelSeconds);
  const scanLineSeconds = syncPulseSeconds + 3 * (channelSeconds + separatorSeconds);
  const blueEnd = -syncPulseSeconds;
  const blueBegin = blueEnd - channelSeconds;
  const greenEnd = blueBegin - separatorSeconds;
  const greenBegin = greenEnd - channelSeconds;
  const redBegin = separatorSeconds;
  const redEnd = redBegin + channelSeconds;
  return new RgbMode(`Scottie ${name}`, code, 320, 256, firstSyncPulseSeconds, scanLineSeconds, greenBegin, redBegin, redEnd, greenBegin, greenEnd, blueBegin, blueEnd, redEnd, sampleRate);
}

function wraaseSc2180(sampleRate: number): RgbMode {
  const syncPulseSeconds = 0.0055225;
  const syncPorchSeconds = 0.0005;
  const channelSeconds = 0.235;
  const scanLineSeconds = syncPulseSeconds + syncPorchSeconds + 3 * channelSeconds;
  const redBegin = syncPorchSeconds;
  const redEnd = redBegin + channelSeconds;
  const greenBegin = redEnd;
  const greenEnd = greenBegin + channelSeconds;
  const blueBegin = greenEnd;
  const blueEnd = blueBegin + channelSeconds;
  return new RgbMode("Wraase SC2-180", 55, 320, 256, 0, scanLineSeconds, redBegin, redBegin, redEnd, greenBegin, greenEnd, blueBegin, blueEnd, blueEnd, sampleRate);
}

class Robot36 implements Mode {
  readonly name = "Robot 36";
  readonly visCode = 8;
  readonly width = 320;
  readonly height = 240;
  readonly firstSyncPulseIndex = 0;
  readonly scanLineSamples: number;
  readonly firstPixelSampleIndex: number;
  private readonly lowPassFilter = new ExponentialMovingAverage();
  private readonly luminanceSamples: number;
  private readonly separatorSamples: number;
  private readonly chrominanceSamples: number;
  private readonly separatorBegin: number;
  private readonly chrominanceBegin: number;
  private readonly endSamples: number;
  private lastEven = false;

  constructor(sampleRate: number) {
    const syncPulseSeconds = 0.009;
    const syncPorchSeconds = 0.003;
    const luminanceSeconds = 0.088;
    const separatorSeconds = 0.0045;
    const porchSeconds = 0.0015;
    const chrominanceSeconds = 0.044;
    this.scanLineSamples = Math.round(
      (syncPulseSeconds + syncPorchSeconds + luminanceSeconds + separatorSeconds + porchSeconds + chrominanceSeconds) * sampleRate,
    );
    this.luminanceSamples = Math.round(luminanceSeconds * sampleRate);
    this.separatorSamples = Math.round(separatorSeconds * sampleRate);
    this.chrominanceSamples = Math.round(chrominanceSeconds * sampleRate);
    const luminanceBegin = syncPorchSeconds;
    this.firstPixelSampleIndex = Math.round(luminanceBegin * sampleRate);
    const separatorBegin = luminanceBegin + luminanceSeconds;
    this.separatorBegin = Math.round(separatorBegin * sampleRate);
    const chrominanceBegin = separatorBegin + separatorSeconds + porchSeconds;
    this.chrominanceBegin = Math.round(chrominanceBegin * sampleRate);
    this.endSamples = Math.round((chrominanceBegin + chrominanceSeconds) * sampleRate);
  }

  resetState(): void {
    this.lastEven = false;
  }

  decodeScanLine(
    pixels: PixelBuffer,
    scratch: Float32Array,
    line: Float32Array,
    syncPulseIndex: number,
    _scanLineSamples: number,
    frequencyOffset: number,
  ): boolean {
    const begin = this.firstPixelSampleIndex;
    if (syncPulseIndex + begin < 0 || syncPulseIndex + this.endSamples > line.length) return false;
    // The separator tells the line with V (1500 Hz) from the one with U (2300 Hz).
    let separator = 0;
    for (let i = 0; i < this.separatorSamples; ++i) separator += line[syncPulseIndex + this.separatorBegin + i];
    separator /= this.separatorSamples;
    separator -= frequencyOffset;
    let even = separator < 0;
    if (separator < -1.1 || (separator > -0.9 && separator < 0.9) || separator > 1.1) even = !this.lastEven;
    this.lastEven = even;
    const filter = this.lowPassFilter;
    filter.cutoff(this.width, 2 * this.luminanceSamples, 2);
    filter.reset();
    for (let i = begin; i < this.endSamples; ++i) scratch[i] = filter.avg(line[syncPulseIndex + i]);
    filter.reset();
    for (let i = this.endSamples - 1; i >= begin; --i) scratch[i] = freqToLevel(filter.avg(scratch[i]), frequencyOffset);
    for (let i = 0; i < this.width; ++i) {
      const luminance = pixelAt(scratch, begin, i, this.luminanceSamples, this.width);
      const chrominance = pixelAt(scratch, this.chrominanceBegin, i, this.chrominanceSamples, this.width);
      if (even) {
        // Kept as packed YUV until the odd line brings U.
        pixels.pixels[i] = rgb(luminance, 0, chrominance);
      } else {
        const evenYuv = pixels.pixels[i];
        const oddYuv = rgb(luminance, chrominance, 0);
        pixels.pixels[i] = packedYuvToRgb((evenYuv & 0x00ff00ff) | (oddYuv & 0x0000ff00));
        pixels.pixels[i + this.width] = packedYuvToRgb((oddYuv & 0x00ffff00) | (evenYuv & 0x000000ff));
      }
    }
    pixels.width = this.width;
    pixels.height = 2;
    return !even;
  }
}

class Robot72 implements Mode {
  readonly name = "Robot 72";
  readonly visCode = 12;
  readonly width = 320;
  readonly height = 240;
  readonly firstSyncPulseIndex = 0;
  readonly scanLineSamples: number;
  readonly firstPixelSampleIndex: number;
  private readonly lowPassFilter = new ExponentialMovingAverage();
  private readonly luminanceSamples: number;
  private readonly chrominanceSamples: number;
  private readonly vBegin: number;
  private readonly uBegin: number;
  private readonly endSamples: number;

  constructor(sampleRate: number) {
    const syncPulseSeconds = 0.009;
    const syncPorchSeconds = 0.003;
    const luminanceSeconds = 0.138;
    const separatorSeconds = 0.0045;
    const porchSeconds = 0.0015;
    const chrominanceSeconds = 0.069;
    this.scanLineSamples = Math.round(
      (syncPulseSeconds + syncPorchSeconds + luminanceSeconds + 2 * (separatorSeconds + porchSeconds + chrominanceSeconds)) * sampleRate,
    );
    this.luminanceSamples = Math.round(luminanceSeconds * sampleRate);
    this.chrominanceSamples = Math.round(chrominanceSeconds * sampleRate);
    const yBegin = syncPorchSeconds;
    this.firstPixelSampleIndex = Math.round(yBegin * sampleRate);
    const vBegin = yBegin + luminanceSeconds + separatorSeconds + porchSeconds;
    this.vBegin = Math.round(vBegin * sampleRate);
    const uBegin = vBegin + chrominanceSeconds + separatorSeconds + porchSeconds;
    this.uBegin = Math.round(uBegin * sampleRate);
    this.endSamples = Math.round((uBegin + chrominanceSeconds) * sampleRate);
  }

  resetState(): void {}

  decodeScanLine(
    pixels: PixelBuffer,
    scratch: Float32Array,
    line: Float32Array,
    syncPulseIndex: number,
    _scanLineSamples: number,
    frequencyOffset: number,
  ): boolean {
    const begin = this.firstPixelSampleIndex;
    if (syncPulseIndex + begin < 0 || syncPulseIndex + this.endSamples > line.length) return false;
    const filter = this.lowPassFilter;
    filter.cutoff(this.width, 2 * this.luminanceSamples, 2);
    filter.reset();
    for (let i = begin; i < this.endSamples; ++i) scratch[i] = filter.avg(line[syncPulseIndex + i]);
    filter.reset();
    for (let i = this.endSamples - 1; i >= begin; --i) scratch[i] = freqToLevel(filter.avg(scratch[i]), frequencyOffset);
    for (let i = 0; i < this.width; ++i) {
      const y = pixelAt(scratch, begin, i, this.luminanceSamples, this.width);
      const u = pixelAt(scratch, this.uBegin, i, this.chrominanceSamples, this.width);
      const v = pixelAt(scratch, this.vBegin, i, this.chrominanceSamples, this.width);
      pixels.pixels[i] = yuvToRgb(y, u, v);
    }
    pixels.width = this.width;
    pixels.height = 1;
    return true;
  }
}

// PD modes: two lines per sync pulse, sharing U and V.
class PaulDon implements Mode {
  readonly name: string;
  readonly firstSyncPulseIndex = 0;
  readonly scanLineSamples: number;
  readonly firstPixelSampleIndex: number;
  private readonly lowPassFilter = new ExponentialMovingAverage();
  private readonly channelSamples: number;
  private readonly vAvgBegin: number;
  private readonly uAvgBegin: number;
  private readonly yOddBegin: number;
  private readonly endSamples: number;

  constructor(
    name: string,
    readonly visCode: number,
    readonly width: number,
    readonly height: number,
    channelSeconds: number,
    sampleRate: number,
  ) {
    this.name = `PD ${name}`;
    const syncPulseSeconds = 0.02;
    const syncPorchSeconds = 0.00208;
    this.scanLineSamples = Math.round((syncPulseSeconds + syncPorchSeconds + 4 * channelSeconds) * sampleRate);
    this.channelSamples = Math.round(channelSeconds * sampleRate);
    const yEvenBegin = syncPorchSeconds;
    this.firstPixelSampleIndex = Math.round(yEvenBegin * sampleRate);
    const vAvgBegin = yEvenBegin + channelSeconds;
    this.vAvgBegin = Math.round(vAvgBegin * sampleRate);
    const uAvgBegin = vAvgBegin + channelSeconds;
    this.uAvgBegin = Math.round(uAvgBegin * sampleRate);
    const yOddBegin = uAvgBegin + channelSeconds;
    this.yOddBegin = Math.round(yOddBegin * sampleRate);
    this.endSamples = Math.round((yOddBegin + channelSeconds) * sampleRate);
  }

  resetState(): void {}

  decodeScanLine(
    pixels: PixelBuffer,
    scratch: Float32Array,
    line: Float32Array,
    syncPulseIndex: number,
    _scanLineSamples: number,
    frequencyOffset: number,
  ): boolean {
    const begin = this.firstPixelSampleIndex;
    if (syncPulseIndex + begin < 0 || syncPulseIndex + this.endSamples > line.length) return false;
    const filter = this.lowPassFilter;
    filter.cutoff(this.width, 2 * this.channelSamples, 2);
    filter.reset();
    for (let i = begin; i < this.endSamples; ++i) scratch[i] = filter.avg(line[syncPulseIndex + i]);
    filter.reset();
    for (let i = this.endSamples - 1; i >= begin; --i) scratch[i] = freqToLevel(filter.avg(scratch[i]), frequencyOffset);
    for (let i = 0; i < this.width; ++i) {
      const u = pixelAt(scratch, this.uAvgBegin, i, this.channelSamples, this.width);
      const v = pixelAt(scratch, this.vAvgBegin, i, this.channelSamples, this.width);
      pixels.pixels[i] = yuvToRgb(pixelAt(scratch, begin, i, this.channelSamples, this.width), u, v);
      pixels.pixels[i + this.width] = yuvToRgb(pixelAt(scratch, this.yOddBegin, i, this.channelSamples, this.width), u, v);
    }
    pixels.width = this.width;
    pixels.height = 2;
    return true;
  }
}

// ---- HeaderFinder: a VIS header anywhere within FIND_OFFSET_HZ (our change)

// Owner's request 2026-12-06: a picture off by up to about 1 kHz is decoded
// without retuning. The demodulator takes a header up to HEADER_OFFSET_HZ off;
// further off, the leader tone (1900 Hz, 610 ms with its break) followed by
// the VIS bits (1100-1300 Hz, 300 ms) are looked for in the spectrum.
export const FIND_OFFSET_HZ = 1000;
// Offsets from this on are moved to (closer ones the demodulator takes).
const FIND_MIN_HZ = 100;
const FIND_SIZE = 1024; // 21 ms at 48 kHz, 47 Hz a bin
const FIND_LEADER_BLOCKS = 26; // 520 ms of the leader tone
const FIND_LEADER_MIN = 22; // of them at its frequency
const FIND_LEADER_HZ = 25;
const FIND_VIS_BLOCKS = 14; // 280 ms of VIS bits
const FIND_VIS_MIN = 10; // of them between 1050 and 1350 Hz (as moved)
const FIND_PEAK_OVER_MEDIAN = 6; // a peak: this much above the median power
const FIND_COOLDOWN_BLOCKS = 50; // one header found once

class HeaderFinder {
  private readonly ring = new Float32Array(FIND_SIZE);
  private ringPos = 0;
  private readonly hann = new Float32Array(FIND_SIZE);
  private readonly re = new Float32Array(FIND_SIZE);
  private readonly im = new Float32Array(FIND_SIZE);
  private readonly power: Float32Array;
  private readonly lowBin: number;
  private readonly highBin: number;
  private readonly peaks: number[] = []; // Hz per block, NaN: no clear peak
  private cooldown = 0;

  constructor(private readonly sampleRate: number) {
    for (let i = 0; i < FIND_SIZE; i++) this.hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FIND_SIZE);
    // The VIS bits 1100 Hz up to the leader 1900 Hz, FIND_OFFSET_HZ off.
    this.lowBin = Math.floor(((1100 - FIND_OFFSET_HZ - 100) * FIND_SIZE) / sampleRate);
    this.highBin = Math.ceil(((1900 + FIND_OFFSET_HZ + 100) * FIND_SIZE) / sampleRate);
    this.power = new Float32Array(this.highBin - this.lowBin + 1);
  }

  // A block of audio; the leader tone's frequency when a header just showed.
  push(block: Float32Array): number | null {
    for (const v of block) {
      this.ring[this.ringPos] = v;
      this.ringPos = (this.ringPos + 1) % FIND_SIZE;
    }
    this.peaks.push(this.peak());
    if (this.peaks.length > FIND_LEADER_BLOCKS + FIND_VIS_BLOCKS) this.peaks.shift();
    if (this.cooldown > 0) {
      this.cooldown--;
      return null;
    }
    const leader = this.leader();
    if (leader !== null) this.cooldown = FIND_COOLDOWN_BLOCKS;
    return leader;
  }

  private peak(): number {
    for (let i = 0; i < FIND_SIZE; i++) {
      this.re[i] = this.ring[(this.ringPos + i) % FIND_SIZE] * this.hann[i];
      this.im[i] = 0;
    }
    fft(this.re, this.im);
    let best = this.lowBin;
    for (let k = this.lowBin; k <= this.highBin; k++) {
      const p = this.re[k] * this.re[k] + this.im[k] * this.im[k];
      this.power[k - this.lowBin] = p;
      if (p > this.power[best - this.lowBin]) best = k;
    }
    const top = this.power[best - this.lowBin];
    const median = Float32Array.from(this.power).sort()[this.power.length >> 1];
    if (!(top > FIND_PEAK_OVER_MEDIAN * median) || best <= this.lowBin || best >= this.highBin) return NaN;
    // Parabolic interpolation over the log power of the neighbours.
    const a = Math.log(this.power[best - 1 - this.lowBin] + 1e-20);
    const b = Math.log(top + 1e-20);
    const c = Math.log(this.power[best + 1 - this.lowBin] + 1e-20);
    const den = a - 2 * b + c;
    const delta = den === 0 ? 0 : (0.5 * (a - c)) / den;
    return ((best + delta) * this.sampleRate) / FIND_SIZE;
  }

  // The leader tone's frequency when the blocks kept are a leader tone
  // followed by VIS bits.
  private leader(): number | null {
    const peaks = this.peaks;
    if (peaks.length < FIND_LEADER_BLOCKS + FIND_VIS_BLOCKS) return null;
    const leader = peaks.slice(0, FIND_LEADER_BLOCKS).filter((hz) => !Number.isNaN(hz));
    if (leader.length < FIND_LEADER_MIN) return null;
    const median = [...leader].sort((x, y) => x - y)[leader.length >> 1];
    const steady = leader.filter((hz) => Math.abs(hz - median) <= FIND_LEADER_HZ);
    if (steady.length < FIND_LEADER_MIN) return null;
    const hz = steady.reduce((x, y) => x + y, 0) / steady.length;
    if (Math.abs(hz - 1900) > FIND_OFFSET_HZ) return null;
    const bits = peaks.slice(FIND_LEADER_BLOCKS).filter((p) => p >= hz - 850 && p <= hz - 550);
    return bits.length >= FIND_VIS_MIN ? hz : null;
  }
}

// ---- Decoder

export interface SstvPicture {
  mode: string;
  width: number;
  height: number;
  vis: boolean; // started by its VIS code (false: found by its sync pulses)
  offsetHz: number; // how far its tones are from where they should be (+: higher)
}

// Our change (owner's choice 2026-12-03): the hint shown beside a picture
// whose tones are off by SSTV_HINT_HZ or more: how far to tune the radio to
// bring them back. In the upper sideband the audio rises with the signal, so
// the dial goes up by the offset; in the lower sideband, down. Display only.
export const SSTV_HINT_HZ = 20;

// Tuning lines on the waterfall (owner's request 2026-12-06): where the sync
// (1200 Hz), black (1500 Hz) and white (2300 Hz) of a picture fall for the
// radio's frequency; below it in the lower sideband.
export function sstvTuningLines(dialHz: number, lowerSideband: boolean): { sync: number; black: number; white: number } {
  const side = lowerSideband ? -1 : 1;
  return { sync: dialHz + side * 1200, black: dialHz + side * 1500, white: dialHz + side * 2300 };
}

// A click on the waterfall with the SSTV window open (owner's request
// 2026-12-06): the radio's frequency that puts the sync line (1200 Hz) on the
// clicked place, to SSTV_CLICK_STEP_HZ whatever the page's tuning step (the
// decoder takes sync pulses up to 50 Hz off).
export const SSTV_CLICK_STEP_HZ = 10;

export function sstvDialForSync(clickedHz: number, lowerSideband: boolean): number {
  const dial = clickedHz + (lowerSideband ? 1200 : -1200);
  return Math.round(dial / SSTV_CLICK_STEP_HZ) * SSTV_CLICK_STEP_HZ;
}

export function sstvTuneHint(offsetHz: number, lowerSideband: boolean): string {
  const rounded = Math.round(offsetHz / 5) * 5;
  if (Math.abs(offsetHz) < SSTV_HINT_HZ || rounded === 0) return "";
  const signed = (hz: number): string => `${hz > 0 ? "+" : "−"}${Math.abs(hz)} Hz`;
  return `offset ${signed(rounded)} → tune ${signed(lowerSideband ? -rounded : rounded)}`;
}

interface PulseHistory {
  modes: Mode[];
  pulses: Int32Array; // the last sync pulses (sample index)
  lines: Int32Array; // the last line lengths
  offsets: Float32Array; // their frequency offsets
}

const BLOCK = 960; // samples demodulated at once (20 ms at 48 kHz)
// Audio kept to decode a header found by HeaderFinder once more, moved.
const REPLAY_S = 1.6;
// How long a move waits for its picture to start.
const SHIFT_HOLD_S = 1;

export class SstvDecoder {
  // A picture begins; its lines follow; it is complete (or replaced).
  onPicture: (picture: SstvPicture) => void = () => {};
  // `rows` lines from `first`, `width` pixels each, RGBA.
  onLines: (first: number, rows: number, width: number, rgba: Uint8ClampedArray) => void = () => {};
  onEnd: () => void = () => {};
  // Lines after the end of a whole picture, from a transmission still going on
  // (owner's order 2026-12-30): the picture moves up, these come in below.
  onScroll: (rows: number, width: number, rgba: Uint8ClampedArray) => void = () => {};

  private demodulator: Demodulator;
  private readonly finder: HeaderFinder;
  private readonly replay: Float32Array;
  private replayPos = 0;
  private replayFilled = 0;
  private shiftHz = 0; // how far the demodulator is moved
  private shiftHoldUntil = 0; // in samples of `clock`
  private clock = 0; // samples taken
  private readonly pulseFilter: SimpleMovingAverage;
  private readonly pulseFilterDelay: number;
  private readonly pixelBuffer = new PixelBuffer();
  private readonly scanLineBuffer: Float32Array;
  private readonly scratchBuffer: Float32Array;
  private readonly frequencies = new Float32Array(BLOCK);
  private readonly visBitHz = new Float32Array(10);
  private readonly scanLineMinSamples: number;
  private readonly syncPulseToleranceSamples: number;
  private readonly scanLineToleranceSamples: number;
  private readonly leaderToneSamples: number;
  private readonly leaderToneToleranceSamples: number;
  private readonly transitionSamples: number;
  private readonly visCodeBitSamples: number;
  private readonly visCodeSamples: number;
  private readonly rawMode: Mode | null = null; // no mode: line lengths that fit none
  private readonly history5ms: PulseHistory;
  private readonly history9ms: PulseHistory;
  private readonly history20ms: PulseHistory;

  private currentMode: Mode | null;
  private currentSample = 0;
  private leaderBreakIndex = 0;
  private headerBreakIndex = 0;
  private headerBreakWidth = 0;
  private lastSyncPulseIndex = 0;
  private currentScanLineSamples: number;
  private lastFrequencyOffset = 0;
  // The picture being drawn: its mode and the next line; null between pictures.
  private picture: { mode: Mode; line: number } | null = null;
  // Our change (owner's choice 2026-12-06): the line length of the picture
  // being drawn, from all its lines so far (robot36: the last four). Lines
  // with their sync pulse lost in noise are drawn by it; four noisy lines
  // were off by up to 8 samples a line, and the picture ran off sideways.
  private lineTotal = 0;
  private lineCount = 0;
  // Lines drawn by the timing alone since the last sync pulse. From LOST_LINES
  // on there is no transmission to go on with: at the start, after the operator
  // ended the picture, or when the pulses stopped.
  private missedLines = LOST_LINES;
  // After a whole picture, while its sync pulses go on: the lines not passed
  // on yet (none is, until a pulse shows the transmission is still there, so
  // the noise after it does not push the picture away).
  private tail: { mode: Mode; held: { rows: number; rgba: Uint8ClampedArray }[]; pulses: number; sent: number } | null = null;

  constructor(readonly sampleRate: number) {
    this.demodulator = new Demodulator(sampleRate);
    this.finder = new HeaderFinder(sampleRate);
    this.replay = new Float32Array(Math.round(REPLAY_S * sampleRate));
    const pulseFilterSamples = Math.round(0.0025 * sampleRate) | 1;
    this.pulseFilterDelay = (pulseFilterSamples - 1) / 2;
    this.pulseFilter = new SimpleMovingAverage(pulseFilterSamples);
    this.scanLineBuffer = new Float32Array(Math.round(7 * sampleRate));
    this.scratchBuffer = new Float32Array(Math.round(1.1 * sampleRate));
    this.leaderToneSamples = Math.round(0.3 * sampleRate);
    this.leaderToneToleranceSamples = Math.round(0.3 * 0.2 * sampleRate);
    this.transitionSamples = Math.round(0.0005 * sampleRate);
    this.visCodeBitSamples = Math.round(0.03 * sampleRate);
    this.visCodeSamples = Math.round(0.3 * sampleRate);
    this.scanLineMinSamples = Math.round(0.05 * sampleRate);
    this.syncPulseToleranceSamples = Math.round(0.03 * sampleRate);
    this.scanLineToleranceSamples = Math.round(0.001 * sampleRate);
    const history = (modes: Mode[]): PulseHistory => ({
      modes,
      pulses: new Int32Array(5),
      lines: new Int32Array(4),
      offsets: new Float32Array(5),
    });
    const robot36 = new Robot36(sampleRate);
    this.history5ms = history([wraaseSc2180(sampleRate), martin("1", 44, 0.146432, sampleRate), martin("2", 40, 0.073216, sampleRate)]);
    this.history9ms = history([
      robot36,
      new Robot72(sampleRate),
      scottie("1", 60, 0.13824, sampleRate),
      scottie("2", 56, 0.088064, sampleRate),
      scottie("DX", 76, 0.3456, sampleRate),
    ]);
    this.history20ms = history([
      new PaulDon("50", 93, 320, 256, 0.09152, sampleRate),
      new PaulDon("90", 99, 320, 256, 0.17024, sampleRate),
      new PaulDon("120", 95, 640, 496, 0.1216, sampleRate),
      new PaulDon("160", 98, 512, 400, 0.195584, sampleRate),
      new PaulDon("180", 96, 640, 496, 0.18304, sampleRate),
      new PaulDon("240", 97, 640, 496, 0.24448, sampleRate),
      new PaulDon("290", 94, 800, 616, 0.2288, sampleRate),
    ]);
    this.currentMode = robot36;
    this.currentScanLineSamples = robot36.scanLineSamples;
  }

  // Audio at `sampleRate`, any length.
  push(samples: Float32Array): void {
    for (let from = 0; from < samples.length; from += BLOCK) {
      const block = samples.subarray(from, Math.min(samples.length, from + BLOCK));
      this.keep(block);
      this.process(block);
      this.follow(this.finder.push(block));
    }
  }

  private keep(block: Float32Array): void {
    this.clock += block.length;
    for (const v of block) {
      this.replay[this.replayPos] = v;
      this.replayPos = (this.replayPos + 1) % this.replay.length;
    }
    this.replayFilled = Math.min(this.replay.length, this.replayFilled + block.length);
  }

  // A header found off (leader tone at `leaderHz`): with no picture under way
  // the demodulator moves there and the audio kept is decoded once more; a
  // move with no picture to go with goes back.
  private follow(leaderHz: number | null): void {
    const idle = this.picture === null || this.missedLines >= LOST_LINES;
    if (leaderHz !== null && idle) {
      const offset = leaderHz - 1900;
      const move = Math.abs(offset) < FIND_MIN_HZ ? 0 : Math.round(offset);
      if (Math.abs(offset - this.shiftHz) >= FIND_MIN_HZ) {
        this.moveTo(move);
        this.decodeAgain();
        return;
      }
    }
    if (this.shiftHz !== 0 && idle && this.tail === null && this.clock > this.shiftHoldUntil) this.moveTo(0);
  }

  private moveTo(shiftHz: number): void {
    this.shiftHz = shiftHz;
    this.shiftHoldUntil = this.clock + SHIFT_HOLD_S * this.sampleRate;
    this.demodulator = new Demodulator(this.sampleRate, shiftHz);
  }

  // The audio kept, from a clean start (a lost picture ends).
  private decodeAgain(): void {
    this.tail = null;
    if (this.picture !== null) {
      this.picture = null;
      this.onEnd();
    }
    this.currentSample = 0;
    this.leaderBreakIndex = 0;
    this.headerBreakIndex = 0;
    this.lastSyncPulseIndex = 0;
    this.missedLines = LOST_LINES;
    for (const history of [this.history5ms, this.history9ms, this.history20ms]) {
      history.pulses.fill(0);
      history.lines.fill(0);
      history.offsets.fill(0);
    }
    const length = this.replay.length;
    const start = (this.replayPos - this.replayFilled + length) % length;
    const audio = new Float32Array(this.replayFilled);
    for (let i = 0; i < audio.length; i++) audio[i] = this.replay[(start + i) % length];
    for (let from = 0; from < audio.length; from += BLOCK) this.process(audio.subarray(from, Math.min(audio.length, from + BLOCK)));
  }

  // Ends the picture being drawn, if any (the operator's "clear", a retune).
  //
  // The same transmission may then start a new picture, joined late (owner's
  // choice 2026-12-05): its pulses no longer count as the old picture's.
  endPicture(): void {
    this.tail = null;
    this.missedLines = LOST_LINES;
    if (this.picture === null) return;
    this.picture = null;
    this.onEnd();
  }

  private process(block: Float32Array): void {
    const frequencies = this.frequencies.subarray(0, block.length);
    const detected = this.demodulator.process(block, frequencies);
    let syncPulseIndex = this.currentSample + this.demodulator.pulseOffset;
    if (this.demodulator.breakFound) {
      this.headerBreakIndex = this.currentSample + this.demodulator.breakOffset;
      this.headerBreakWidth = this.demodulator.breakWidth;
    }
    for (let j = 0; j < frequencies.length; ++j) {
      this.scanLineBuffer[this.currentSample++] = frequencies[j];
      if (this.currentSample >= this.scanLineBuffer.length) {
        this.shiftSamples(this.currentScanLineSamples);
        syncPulseIndex -= this.currentScanLineSamples;
      }
    }
    if (detected) {
      switch (this.demodulator.pulseWidth) {
        case 5:
          this.processSyncPulse(this.history5ms, syncPulseIndex);
          break;
        case 9:
          this.leaderBreakIndex = syncPulseIndex;
          this.processSyncPulse(this.history9ms, syncPulseIndex);
          break;
        case 20:
          this.leaderBreakIndex = syncPulseIndex;
          this.processSyncPulse(this.history20ms, syncPulseIndex);
          break;
      }
    } else if (this.handleHeader()) {
      // a new picture, from its VIS code
    } else if (this.currentSample > this.lastSyncPulseIndex + Math.floor((this.currentScanLineSamples * 5) / 4)) {
      // No sync pulse where one was due: the line by the timing so far.
      this.decodeLine(this.lastSyncPulseIndex, this.currentScanLineSamples, this.lastFrequencyOffset);
      this.lastSyncPulseIndex += this.currentScanLineSamples;
      this.missedLines++;
      if (this.missedLines >= LOST_LINES) this.tail = null;
    }
  }

  private shiftSamples(shift: number): void {
    if (shift <= 0 || shift > this.currentSample) return;
    this.currentSample -= shift;
    this.leaderBreakIndex -= shift;
    this.headerBreakIndex -= shift;
    this.lastSyncPulseIndex -= shift;
    for (const history of [this.history5ms, this.history9ms, this.history20ms]) {
      for (let i = 0; i < history.pulses.length; ++i) history.pulses[i] -= shift;
    }
    this.scanLineBuffer.copyWithin(0, shift, shift + this.currentSample);
  }

  // `frequencyOffset` as the demodulator gives it (400 Hz per unit).
  private startPicture(mode: Mode, vis: boolean, frequencyOffset: number): void {
    this.tail = null;
    if (this.picture !== null) this.onEnd();
    this.picture = { mode, line: 0 };
    this.missedLines = 0;
    this.lineTotal = 0;
    this.lineCount = 0;
    const offsetHz = Math.round(this.shiftHz + frequencyOffset * ((WHITE_HZ - BLACK_HZ) / 2));
    this.shiftHoldUntil = this.clock + SHIFT_HOLD_S * this.sampleRate;
    this.onPicture({ mode: mode.name, width: mode.width, height: mode.height, vis, offsetHz });
  }

  private decodeLine(syncPulseIndex: number, scanLineSamples: number, frequencyOffset: number): void {
    const mode = this.currentMode;
    if (mode === null) return;
    const okay = mode.decodeScanLine(this.pixelBuffer, this.scratchBuffer, this.scanLineBuffer, syncPulseIndex, scanLineSamples, frequencyOffset);
    if (okay) this.copyLines();
  }

  private copyLines(): void {
    const picture = this.picture;
    const buffer = this.pixelBuffer;
    const mode = picture?.mode ?? this.tail?.mode;
    if (mode === undefined || mode !== this.currentMode || buffer.width !== mode.width) return;
    if (picture === null) {
      if (buffer.height > 0) this.tail?.held.push({ rows: buffer.height, rgba: this.rgba(buffer.height) });
      return;
    }
    const rows = Math.min(buffer.height, mode.height - picture.line);
    if (rows <= 0) return;
    this.onLines(picture.line, rows, buffer.width, this.rgba(rows));
    picture.line += rows;
    if (picture.line >= mode.height) {
      this.picture = null;
      this.tail = { mode, held: [], pulses: 0, sent: 0 };
      this.onEnd();
    }
  }

  // The first `rows` of the line buffer as canvas pixels.
  private rgba(rows: number): Uint8ClampedArray {
    const { pixels, width } = this.pixelBuffer;
    const rgba = new Uint8ClampedArray(rows * width * 4);
    for (let i = 0; i < rows * width; ++i) {
      const p = pixels[i];
      rgba[4 * i] = (p >>> 16) & 0xff;
      rgba[4 * i + 1] = (p >>> 8) & 0xff;
      rgba[4 * i + 2] = p & 0xff;
      rgba[4 * i + 3] = 255;
    }
    return rgba;
  }

  // A sync pulse after a whole picture: the lines held so far go out, at most
  // one picture height in all.
  private scroll(): void {
    const tail = this.tail;
    if (tail === null) return;
    if (tail.mode !== this.currentMode) {
      this.tail = null;
      return;
    }
    if (++tail.pulses < SCROLL_PULSES) return;
    for (const { rows, rgba } of tail.held) {
      if (tail.sent + rows > tail.mode.height) {
        this.tail = null;
        return;
      }
      tail.sent += rows;
      this.onScroll(rows, tail.mode.width, rgba);
    }
    tail.held = [];
  }

  private findMode(code: number): [Mode, PulseHistory] | null {
    for (const history of [this.history5ms, this.history9ms, this.history20ms]) {
      const mode = history.modes.find((m) => m.visCode === code);
      if (mode !== undefined) return [mode, history];
    }
    return null;
  }

  private detectMode(modes: Mode[], line: number): Mode | null {
    let best: Mode | null = this.rawMode;
    let bestDist = Number.MAX_SAFE_INTEGER;
    for (const mode of modes) {
      const dist = Math.abs(line - mode.scanLineSamples);
      if (dist <= this.scanLineToleranceSamples && dist < bestDist) {
        bestDist = dist;
        best = mode;
      }
    }
    return best;
  }

  // The leader tone, the break, the leader again and the VIS code.
  private due(breakIndex: number): boolean {
    return (
      breakIndex >= this.visCodeBitSamples + this.leaderToneToleranceSamples &&
      this.currentSample >= breakIndex + this.leaderToneSamples + this.leaderToneToleranceSamples + this.visCodeSamples + this.visCodeBitSamples
    );
  }

  private handleHeader(): boolean {
    if (this.due(this.leaderBreakIndex)) {
      const breakPulseIndex = this.leaderBreakIndex;
      this.leaderBreakIndex = 0;
      if (this.readHeader(breakPulseIndex, null)) {
        this.headerBreakIndex = 0;
        return true;
      }
    }
    if (this.due(this.headerBreakIndex)) {
      const breakPulseIndex = this.headerBreakIndex;
      this.headerBreakIndex = 0;
      return this.readHeader(breakPulseIndex, this.headerBreakWidth);
    }
    return false;
  }

  // `breakWidth` null: robot36's check. Otherwise the break pulse is that
  // many samples long, ending at breakPulseIndex; its frequency is measured
  // over the middle of it.
  private readHeader(breakPulseIndex: number, breakWidth: number | null): boolean {
    const line = this.scanLineBuffer;
    const tolerance = this.leaderToneToleranceSamples;
    let preBreakFreq = 0;
    for (let i = 0; i < tolerance; ++i) preBreakFreq += line[breakPulseIndex - this.visCodeBitSamples - tolerance + i];
    const leaderToneHz = 1900;
    const centerHz = 1900;
    const toleranceHz = 50;
    const halfBandWidth = 400;
    preBreakFreq = (preBreakFreq * halfBandWidth) / tolerance + centerHz;
    let leaderFreq = 0;
    for (let i = this.transitionSamples; i < this.leaderToneSamples - tolerance; ++i) leaderFreq += line[breakPulseIndex + i];
    const leaderFreqOffset = leaderFreq / (this.leaderToneSamples - this.transitionSamples - tolerance);
    leaderFreq = leaderFreqOffset * halfBandWidth + centerHz;
    if (breakWidth === null) {
      if (Math.abs(preBreakFreq - leaderToneHz) > toleranceHz) return false;
      if (Math.abs(leaderFreq - leaderToneHz) > toleranceHz) return false;
    } else {
      const offsetHz = leaderFreq - leaderToneHz;
      if (Math.abs(offsetHz) > HEADER_OFFSET_HZ) return false;
      if (Math.abs(preBreakFreq - leaderFreq) > toleranceHz) return false;
      const edge = Math.round(breakWidth / 4);
      let breakFreq = 0;
      for (let i = breakPulseIndex - breakWidth + edge; i < breakPulseIndex - edge; ++i) breakFreq += line[i];
      const breakHz = (breakFreq / (breakWidth - 2 * edge)) * halfBandWidth + centerHz;
      if (Math.abs(breakHz - (SYNC_PULSE_HZ + offsetHz)) > toleranceHz) return false;
    }
    const stopBitHz = 1200;
    const pulseThreshold = ((stopBitHz + leaderToneHz) / 2 - centerHz) / halfBandWidth;
    let visBegin = breakPulseIndex + this.leaderToneSamples - tolerance;
    let visEnd = breakPulseIndex + this.leaderToneSamples + tolerance + this.visCodeBitSamples;
    for (let i = 0; i < this.pulseFilter.length; ++i) this.pulseFilter.avg(line[visBegin++] - leaderFreqOffset);
    while (++visBegin < visEnd) if (this.pulseFilter.avg(line[visBegin] - leaderFreqOffset) < pulseThreshold) break;
    if (visBegin >= visEnd) return false;
    visBegin -= this.pulseFilterDelay;
    visEnd = visBegin + this.visCodeSamples;
    const bits = this.visBitHz;
    bits.fill(0);
    for (let j = 0; j < 10; ++j) {
      for (let i = this.transitionSamples; i < this.visCodeBitSamples - this.transitionSamples; ++i) {
        bits[j] += line[visBegin + this.visCodeBitSamples * j + i] - leaderFreqOffset;
      }
    }
    for (let i = 0; i < 10; ++i) bits[i] = (bits[i] * halfBandWidth) / (this.visCodeBitSamples - 2 * this.transitionSamples) + centerHz;
    if (Math.abs(bits[0] - stopBitHz) > toleranceHz || Math.abs(bits[9] - stopBitHz) > toleranceHz) return false;
    const oneBitHz = 1100;
    const zeroBitHz = 1300;
    for (let i = 1; i < 9; ++i) {
      if (Math.abs(bits[i] - oneBitHz) > toleranceHz && Math.abs(bits[i] - zeroBitHz) > toleranceHz) return false;
    }
    let visCode = 0;
    for (let i = 0; i < 8; ++i) visCode |= (bits[i + 1] < stopBitHz ? 1 : 0) << i;
    let check = true;
    for (let i = 0; i < 8; ++i) check = check !== ((visCode & (1 << i)) !== 0);
    visCode &= 127;
    if (!check) return false;
    const syncPorchHz = 1500;
    const syncThreshold = ((SYNC_PULSE_HZ + syncPorchHz) / 2 - centerHz) / halfBandWidth;
    let syncPulseIndex = visEnd - this.visCodeBitSamples;
    const syncPulseMaxIndex = visEnd + this.visCodeBitSamples;
    for (let i = 0; i < this.pulseFilter.length; ++i) this.pulseFilter.avg(line[syncPulseIndex++] - leaderFreqOffset);
    while (++syncPulseIndex < syncPulseMaxIndex) if (this.pulseFilter.avg(line[syncPulseIndex] - leaderFreqOffset) > syncThreshold) break;
    if (syncPulseIndex >= syncPulseMaxIndex) return false;
    syncPulseIndex -= this.pulseFilterDelay;
    const found = this.findMode(visCode);
    if (found === null) return false; // a mode we do not know
    const [mode, history] = found;
    mode.resetState();
    this.currentMode = mode;
    this.startPicture(mode, true, leaderFreqOffset);
    this.lastSyncPulseIndex = syncPulseIndex + mode.firstSyncPulseIndex;
    this.currentScanLineSamples = mode.scanLineSamples;
    this.lastFrequencyOffset = leaderFreqOffset;
    let oldest = this.lastSyncPulseIndex - (history.pulses.length - 1) * this.currentScanLineSamples;
    if (mode.firstSyncPulseIndex > 0) oldest -= this.currentScanLineSamples;
    for (let i = 0; i < history.pulses.length; ++i) history.pulses[i] = oldest + i * this.currentScanLineSamples;
    history.lines.fill(this.currentScanLineSamples);
    this.shiftSamples(this.lastSyncPulseIndex + mode.firstPixelSampleIndex);
    return true;
  }

  private processSyncPulse(history: PulseHistory, latestSyncIndex: number): void {
    const { pulses, lines, offsets } = history;
    pulses.copyWithin(0, 1);
    pulses[pulses.length - 1] = latestSyncIndex;
    lines.copyWithin(0, 1);
    lines[lines.length - 1] = pulses[pulses.length - 1] - pulses[pulses.length - 2];
    offsets.copyWithin(0, 1);
    offsets[pulses.length - 1] = this.demodulator.frequencyOffset;
    if (lines[0] === 0) return;
    let mean = 0;
    for (const diff of lines) mean += diff;
    mean /= lines.length;
    const scanLineSamples = Math.round(mean);
    if (scanLineSamples < this.scanLineMinSamples || scanLineSamples > this.scratchBuffer.length) return;
    let variance = 0;
    for (const diff of lines) variance += (diff - mean) ** 2;
    if (Math.sqrt(variance / lines.length) > this.scanLineToleranceSamples) return;
    let frequencyOffset = 0;
    for (const offset of offsets) frequencyOffset += offset;
    frequencyOffset /= offsets.length;
    let pictureChanged = false;
    // A picture without sync pulses for a while (owner's request 2026-12-05:
    // the signal faded or stopped): new pulses are looked at as with no
    // picture, so another transmission joined without its VIS code starts its
    // own; the same one coming back (same mode and timing) goes on.
    const lost = this.picture !== null && this.missedLines >= LOST_LINES;
    if (this.picture !== null && !lost) {
      // A picture under way keeps its mode.
      const mode = this.currentMode;
      if (mode !== null && Math.abs(scanLineSamples - mode.scanLineSamples) > this.scanLineToleranceSamples) return;
    } else {
      const previous = this.currentMode;
      const detected = this.detectMode(history.modes, scanLineSamples);
      // Pulses of no known mode do not end a lost picture.
      if (lost && detected === null) return;
      this.currentMode = detected;
      // With no picture, pulses go on with the last transmission only while it
      // is still heard: the timing runs on after it, and a new transmission
      // falling in step with it was taken for the old one and never started
      // (robot36; about 40% of Robot 36 pictures joined late).
      const goesOn = this.picture !== null || this.missedLines < LOST_LINES;
      pictureChanged =
        !goesOn ||
        this.currentMode !== previous ||
        Math.abs(this.currentScanLineSamples - scanLineSamples) > this.scanLineToleranceSamples ||
        Math.abs(this.lastSyncPulseIndex + scanLineSamples - pulses[pulses.length - 1]) > this.syncPulseToleranceSamples;
      // Joined after the VIS code: the sync pulses alone show the mode.
      if (pictureChanged && this.currentMode !== null) {
        this.currentMode.resetState();
        this.startPicture(this.currentMode, false, frequencyOffset);
      }
    }
    if (pulses[0] >= scanLineSamples && pictureChanged) {
      // The lines already in the buffer, before the pulses that showed the mode.
      // Spaced by the mode's own line length (our change): four noisy lines
      // are no good measure for lines further back.
      const endPulse = pulses[0];
      const step = this.currentMode?.scanLineSamples ?? scanLineSamples;
      const extrapolate = Math.floor(endPulse / step);
      const firstPulse = endPulse - extrapolate * step;
      for (let pulse = firstPulse; pulse < endPulse; pulse += step) this.decodeLine(pulse, step, frequencyOffset);
    }
    for (let i = pictureChanged ? 0 : lines.length - 1; i < lines.length; ++i) this.decodeLine(pulses[i], lines[i], frequencyOffset);
    this.lastSyncPulseIndex = pulses[pulses.length - 1];
    this.currentScanLineSamples = scanLineSamples;
    const mode = this.currentMode;
    if (this.picture !== null && mode !== null) {
      for (let i = pictureChanged ? 0 : lines.length - 1; i < lines.length; ++i) {
        if (Math.abs(lines[i] - mode.scanLineSamples) > this.scanLineToleranceSamples) continue;
        this.lineTotal += lines[i];
        this.lineCount++;
      }
      // The mode's own length counts as LINE_PRIOR lines: until the picture
      // has shown its own, lines drawn by the timing keep to the mode.
      const total = this.lineTotal + LINE_PRIOR * mode.scanLineSamples;
      this.currentScanLineSamples = Math.round(total / (this.lineCount + LINE_PRIOR));
    }
    this.lastFrequencyOffset = frequencyOffset;
    this.missedLines = 0;
    this.scroll();
    const first = this.currentMode?.firstPixelSampleIndex ?? 0;
    this.shiftSamples(this.lastSyncPulseIndex + first);
  }
}
