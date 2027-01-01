// SPDX-License-Identifier: GPL-3.0-or-later
//
// The signal to noise ratio of the station read in the RTTY, PSK and Olivia
// windows (owner's request 2027-01-01), against the noise of 2500 Hz, as FT8,
// JS8 and WSPR give it. Our own code, pure: the received audio comes before
// any processing (as FT8, D52).
//
// From the averaged spectrum: the noise of a Hz is taken beside the signal, its
// quieter part, so that stations beside do not count as noise; what stands
// above that noise where the signal is, is the signal.
import { fft } from "./rxdsp.js";
const WORK_RATE = 8000;
const SIZE = 1024; // 7.8 Hz a bin, 0.13 s
const HOP = SIZE / 2;
const AVERAGE = 32; // spectra: about 2 s
const NOISE_BANDWIDTH_HZ = 2500;
const GUARD_HZ = 100; // left out beside the signal: its own skirts
const BESIDE_HZ = 400; // the noise is taken this far to each side
// Not outside the radio's filter, where there is no noise.
const AUDIO_LOW_HZ = 250;
const AUDIO_HIGH_HZ = 2750;
// The place in the sorted bins where the noise is read, and what it lies under
// the average there, with spectra averaged as above.
const QUIET = 0.35;
const QUIET_TO_MEAN = 1.06;
const LEAST = 0.1; // in noises of the signal's own width: less is no signal
export class SnrMeter {
    constructor(sampleRate = 48000) {
        this.sampleRate = sampleRate;
        this.gathered = 0;
        this.gatheredCount = 0;
        this.ring = new Float32Array(SIZE);
        this.at = 0;
        this.since = 0;
        this.spectra = 0;
        this.power = new Float64Array(SIZE / 2);
        this.re = new Float32Array(SIZE);
        this.im = new Float32Array(SIZE);
        this.window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / SIZE));
        this.decimation = Math.max(1, Math.round(sampleRate / WORK_RATE));
    }
    get binHz() {
        return this.sampleRate / this.decimation / SIZE;
    }
    reset() {
        this.ring.fill(0);
        this.power.fill(0);
        this.since = 0;
        this.spectra = 0;
    }
    push(samples) {
        for (const x of samples) {
            this.gathered += x;
            if (++this.gatheredCount < this.decimation)
                continue;
            this.ring[this.at] = this.gathered / this.decimation;
            this.at = (this.at + 1) % SIZE;
            this.gathered = 0;
            this.gatheredCount = 0;
            if (++this.since < (this.spectra === 0 ? SIZE : HOP))
                continue;
            this.since = 0;
            this.look();
        }
    }
    look() {
        for (let i = 0; i < SIZE; i++)
            this.re[i] = this.ring[(this.at + i) % SIZE] * this.window[i];
        this.im.fill(0);
        fft(this.re, this.im);
        this.spectra++;
        const part = 1 / Math.min(this.spectra, AVERAGE);
        for (let k = 0; k < this.power.length; k++) {
            this.power[k] += (this.re[k] * this.re[k] + this.im[k] * this.im[k] - this.power[k]) * part;
        }
    }
    // The ratio in dB of the signal that lies in `bands` (from low to high), or
    // null when nothing stands above the noise, or too little was heard yet.
    snr(bands) {
        if (this.spectra < AVERAGE / 4 || bands.length === 0)
            return null;
        const low = bands[0][0] - GUARD_HZ;
        const high = bands[bands.length - 1][1] + GUARD_HZ;
        const beside = [...this.bins(Math.max(AUDIO_LOW_HZ, low - BESIDE_HZ), low), ...this.bins(high, Math.min(AUDIO_HIGH_HZ, high + BESIDE_HZ))];
        if (beside.length === 0)
            return null;
        beside.sort((a, b) => a - b);
        const noise = beside[Math.floor(beside.length * QUIET)] * QUIET_TO_MEAN;
        if (!(noise > 0))
            return null;
        let signal = 0;
        let width = 0;
        for (const [from, to] of bands) {
            for (const p of this.bins(from, to)) {
                signal += p - noise;
                width++;
            }
        }
        if (signal < LEAST * noise * width)
            return null;
        return 10 * Math.log10((signal * this.binHz) / (noise * NOISE_BANDWIDTH_HZ));
    }
    bins(fromHz, toHz) {
        const from = Math.max(1, Math.round(fromHz / this.binHz));
        return this.power.subarray(from, Math.max(from, Math.round(toHz / this.binHz) + 1));
    }
}
// As the FT8 list gives it: whole dB with the sign.
export function snrText(db) {
    if (db === null)
        return "";
    const whole = Math.round(db);
    return `SNR ${whole < 0 ? "-" : "+"}${Math.abs(whole)} dB`;
}
