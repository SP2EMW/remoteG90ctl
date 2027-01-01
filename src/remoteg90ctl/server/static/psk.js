// SPDX-License-Identifier: GPL-3.0-or-later
//
// PSK31 and PSK63 reception (decisions.md D75): BPSK at 31.25 or 62.5 baud
// with the Varicode alphabet. Pure code, no browser APIs: the page feeds it
// the received audio before any processing (as FT8, D52).
//
// Our own code, written from the description of the mode by its author,
// Peter Martinez G3PLX: a phase reversal is a 0 bit, no reversal a 1; the
// amplitude follows a cosine across a reversal; characters are Varicode codes
// separated by two 0 bits, and an idle signal is reversals only. Ideas, no
// code, from fldigi (W1HKJ and others, GPL-3.0-or-later): the symbol timing
// taken where the amplitude is highest, the frequency followed from the
// phase between symbols. See docs/third-party.md.
import { fft } from "./rxdsp.js";
export const PSK_SPEEDS = [31, 63];
export const PSK_BAUD = { 31: 31.25, 63: 62.5 };
// The signal reaches this far each side of the tone (D75): the whole of it
// must lie within 200-2800 Hz of the radio's audio passband.
export const PSK_HALF_WIDTH_HZ = { 31: 50, 63: 100 };
// Where its power lies, for the signal to noise ratio (snr.ts).
export function pskSnrBands(toneHz, speed) {
    const half = 1.4 * PSK_BAUD[speed];
    return [[toneHz - half, toneHz + half]];
}
export const PSK_TONE_HZ = 1000;
export const PSK_TONE_MIN_HZ = 250;
export const PSK_TONE_MAX_HZ = 2750;
// Varicode, by ASCII code 0-127, as G3PLX published it: every code begins and
// ends with 1 and has no two 0 bits in a row, so "00" separates characters.
// The 88 codes of up to 9 bits and 40 of 10 bits; the commonest letters have
// the shortest.
export const VARICODE = [
    "1010101011", "1011011011", "1011101101", "1101110111", "1011101011", "1101011111", "1011101111", "1011111101",
    "1011111111", "11101111", "11101", "1101101111", "1011011101", "11111", "1101110101", "1110101011",
    "1011110111", "1011110101", "1110101101", "1110101111", "1101011011", "1101101011", "1101101101", "1101010111",
    "1101111011", "1101111101", "1110110111", "1101010101", "1101011101", "1110111011", "1011111011", "1101111111",
    "1", "111111111", "101011111", "111110101", "111011011", "1011010101", "1010111011", "101111111",
    "11111011", "11110111", "101101111", "111011111", "1110101", "110101", "1010111", "110101111",
    "10110111", "10111101", "11101101", "11111111", "101110111", "101011011", "101101011", "110101101",
    "110101011", "110110111", "11110101", "110111101", "111101101", "1010101", "111010111", "1010101111",
    "1010111101", "1111101", "11101011", "10101101", "10110101", "1110111", "11011011", "11111101",
    "101010101", "1111111", "111111101", "101111101", "11010111", "10111011", "11011101", "10101011",
    "11010101", "111011101", "10101111", "1101111", "1101101", "101010111", "110110101", "101011101",
    "101110101", "101111011", "1010101101", "111110111", "111101111", "111111011", "1010111111", "101101101",
    "1011011111", "1011", "1011111", "101111", "101101", "11", "111101", "1011011",
    "101011", "1101", "111101011", "10111111", "11011", "111011", "1111", "111",
    "111111", "110111111", "10101", "10111", "101", "110111", "1111011", "1101011",
    "11011111", "1011101", "111010101", "1010110111", "110111011", "1010110101", "1011010111", "1110110101",
];
const BY_CODE = new Map(VARICODE.map((code, ascii) => [code, ascii]));
// What a received code prints: the printable ASCII characters and a new line;
// nothing for the other control codes (CR included: LF ends a line).
export function varicodeChar(code) {
    const ascii = BY_CODE.get(code);
    if (ascii === undefined)
        return "";
    if (ascii === 10)
        return "\n";
    return ascii >= 32 && ascii < 127 ? String.fromCharCode(ascii) : "";
}
// Whether PSK carries a character (for the text typed to send).
export function carriesPsk(char) {
    if (char === "\n")
        return true;
    const code = char.charCodeAt(0);
    return char.length === 1 && code >= 32 && code < 127;
}
// What can be sent of a text: printable ASCII and new lines (the server
// refuses anything else).
export function pskSendable(text) {
    return [...text.replace(/\r\n?/g, "\n")].filter(carriesPsk).join("");
}
// The audio is first brought down to this rate: plenty for tones under 3 kHz.
const WORK_RATE = 8000;
// Samples of each symbol after the filter that follows the mixer.
const PER_SYMBOL = 16;
// The low-pass filter before that step: this many taps per decimated sample,
// cut off at this part of the decimated rate (31: 150 Hz; 63: 300 Hz).
const LOWPASS_SPAN = 8;
const LOWPASS_CUT = 0.3;
// Quality: how close the phase steps are to 0 or 180 degrees, averaged over
// this many symbols (1 for a clean signal, about 0 for noise); text shows
// above SQUELCH (noise stays under about 0.4).
const QUALITY_SYMBOLS = 16;
const SQUELCH = 0.45;
// AFC: the phase error between symbols moves the frequency by this part
// each symbol, while the signal is clean (quality above AFC_TRACK).
const AFC_GAIN = 0.05;
const AFC_TRACK = 0.6;
// Searching: the spectrum of the squared signal (BPSK squared is a tone at
// twice the offset) is looked at every quarter of a window, within
// AFC_RANGE_HZ of the set tone. Reversals add a line of a quarter of the
// power half the speed to each side: never taken for a signal.
const AFC_RANGE_HZ = { 31: 30, 63: 60 };
const SEARCH_FFT = 512;
const SEARCH_EVERY = SEARCH_FFT / 4;
const SEARCH_FIND = 12; // the peak this many times the average power: a signal
const SIDE_LINE = 2; // a line this many times weaker than one half the speed away is a side line
// Of several signals the one near the set tone is taken: one this far off
// counts for half its power.
const AFC_NEAR_HZ = { 31: 10, 63: 20 };
// The part of the symbols that are reversals, averaged over about this many
// seconds: text has at least one in six, idle nothing else. Below CARRIER it
// is a bare carrier, as clean in phase as the best signal (owner's report
// 2026-12-24): shown after about 2 s.
const REVERSALS_S = 1;
const CARRIER = 0.05;
// A station that fades is not lost: for this long after a clean signal the
// AFC jumps only to a line found at one place (within HOLD_NEAR_HZ) this many
// searches in a row, not to the noise (owner's report 2026-12-24).
const HOLD_S = 10;
const HOLD_SEARCHES = 4;
const HOLD_NEAR_HZ = 1.5;
const HOLD_SURE = 30; // a line this many times the average power is no noise: at once
// A character shows when the quality was above the squelch at it or this many
// symbols later: the quality is of the symbols before, so after a fade the
// first good characters would be cut.
const JUDGE_SYMBOLS = 12;
// A click with the AFC off: the station is looked for once, for at most this
// long, and the tone stays on it after this many clean symbols (long enough
// for the search to put right a lock half the speed off).
const SEEK_S = 10;
const SEEK_CLEAN = 48;
// The symbol timing: the amplitude at each of the PER_SYMBOL places in a
// symbol, averaged over about this many symbols.
const TIMING_SYMBOLS = 8;
export class PskDecoder {
    constructor(sampleRate = 48000) {
        this.sampleRate = sampleRate;
        this.onText = () => { };
        // The station looked for (seek) was found: the tone is on it now.
        this.onFound = () => { };
        this.gathered = 0;
        this.gatheredCount = 0;
        this.speedValue = 31;
        this.toneValue = PSK_TONE_HZ;
        this.offset = 0;
        this.afcOn = true;
        this.seekLeft = 0; // symbols left to look for the station; 0: not looking
        this.seekClean = 0;
        this.loPhase = 0;
        // At WORK_RATE: the mixed signal, kept for the low-pass filter.
        this.down = 0; // WORK_RATE samples per decimated sample
        this.taps = new Float64Array(0);
        this.histRe = new Float64Array(0);
        this.histIm = new Float64Array(0);
        this.histAt = 0;
        this.sinceOut = 0;
        // At PER_SYMBOL per symbol: the matched filter (a cosine over two symbols).
        this.matched = new Float64Array(2 * PER_SYMBOL);
        this.mRe = new Float64Array(2 * PER_SYMBOL);
        this.mIm = new Float64Array(2 * PER_SYMBOL);
        this.mAt = 0;
        this.timing = new Float64Array(PER_SYMBOL);
        this.place = 0; // where in the symbol the current sample is
        this.target = 0; // where a symbol is taken
        this.sinceSymbol = 0;
        this.prevRe = 0;
        this.prevIm = 0;
        this.qualityValue = 0;
        this.reversals = 0.5;
        this.hold = 0; // searches left of HOLD_S
        this.seenHz = 0; // the offset the last searches found, and how many of them
        this.seenCount = 0;
        this.waiting = []; // JUDGE_SYMBOLS
        this.bits = "";
        this.zeros = 0;
        // The signal before the matched filter, for the search.
        this.searchRe = new Float32Array(SEARCH_FFT);
        this.searchIm = new Float32Array(SEARCH_FFT);
        this.searchAt = 0;
        this.searchCount = 0;
        this.decimation = Math.max(1, Math.round(sampleRate / WORK_RATE));
        for (let i = 0; i < this.matched.length; i++) {
            this.matched[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / this.matched.length);
        }
        this.configure();
    }
    get workRate() {
        return this.sampleRate / this.decimation;
    }
    get speed() {
        return this.speedValue;
    }
    set speed(speed) {
        if (speed === this.speedValue)
            return;
        this.speedValue = speed;
        this.offset = 0;
        this.configure();
    }
    // The tone set (audio Hz); the AFC moves from it.
    get tone() {
        return this.toneValue;
    }
    set tone(hz) {
        this.toneValue = hz;
        this.offset = 0;
        this.reset();
    }
    // The tone decoded now: the set one, moved by the AFC.
    get toneNow() {
        return this.toneValue + this.offset;
    }
    get afc() {
        return this.afcOn;
    }
    // Turned off on a station, the tone stays where the AFC found it (to a whole
    // Hz): back on the set one the text would end (owner's report 2026-12-24).
    set afc(on) {
        if (on === this.afcOn)
            return;
        this.afcOn = on;
        this.hold = 0;
        if (on)
            this.seekLeft = 0; // it follows from where it is
        else
            this.settle();
    }
    // With the AFC off: looks once for a station near the set tone, as the AFC
    // does, and then stays on it. Nothing found: the set tone.
    seek() {
        if (this.afcOn)
            return;
        this.seekLeft = Math.round(SEEK_S * PSK_BAUD[this.speedValue]);
        this.seekClean = 0;
        this.hold = 0;
    }
    stopSeeking() {
        if (this.seekLeft === 0)
            return;
        this.seekLeft = 0;
        this.offset = 0;
    }
    get following() {
        return this.afcOn || this.seekLeft > 0;
    }
    // The tone decoded now becomes the set one, when there is a signal on it.
    settle() {
        if (this.locked)
            this.toneValue = Math.round(this.toneNow);
        this.offset = 0;
    }
    seeking() {
        if (this.seekLeft === 0)
            return;
        this.seekLeft--;
        if (this.qualityValue > AFC_TRACK)
            this.seekClean++;
        if (this.seekClean < SEEK_CLEAN && this.seekLeft > 0)
            return;
        this.seekLeft = 0;
        const found = this.locked;
        this.settle();
        if (found)
            this.onFound(this.toneValue);
    }
    // 0..1: how clean the signal is; text shows above the squelch.
    get quality() {
        return Math.max(0, this.qualityValue);
    }
    get locked() {
        return this.qualityValue > SQUELCH;
    }
    // A clean signal without PSK: a carrier, no reversals in it.
    get carrier() {
        return this.locked && this.reversals < CARRIER;
    }
    configure() {
        const symbol = this.workRate / PSK_BAUD[this.speedValue];
        this.down = Math.max(1, Math.round(symbol / PER_SYMBOL));
        const length = LOWPASS_SPAN * this.down;
        this.taps = new Float64Array(length);
        // The cut-off as a part of half the working rate: LOWPASS_CUT of the decimated rate.
        const cut = (2 * LOWPASS_CUT) / this.down;
        let sum = 0;
        for (let i = 0; i < length; i++) {
            const t = i - (length - 1) / 2;
            const sinc = t === 0 ? cut : Math.sin(Math.PI * cut * t) / (Math.PI * t);
            const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / length);
            this.taps[i] = sinc * w;
            sum += this.taps[i];
        }
        for (let i = 0; i < length; i++)
            this.taps[i] /= sum;
        this.histRe = new Float64Array(length);
        this.histIm = new Float64Array(length);
        this.reset();
    }
    reset() {
        this.stopSeeking();
        this.histRe.fill(0);
        this.histIm.fill(0);
        this.histAt = 0;
        this.sinceOut = 0;
        this.mRe.fill(0);
        this.mIm.fill(0);
        this.mAt = 0;
        this.timing.fill(0);
        this.place = 0;
        this.target = 0;
        this.sinceSymbol = 0;
        this.prevRe = 0;
        this.prevIm = 0;
        this.qualityValue = 0;
        this.reversals = 0.5;
        this.hold = 0;
        this.seenCount = 0;
        this.waiting = [];
        this.bits = "";
        this.zeros = 0;
        this.searchAt = 0;
        this.searchCount = 0;
    }
    push(samples) {
        let text = "";
        for (const x of samples) {
            this.gathered += x;
            if (++this.gatheredCount < this.decimation)
                continue;
            text += this.work(this.gathered / this.decimation);
            this.gathered = 0;
            this.gatheredCount = 0;
        }
        if (text !== "")
            this.onText(text);
    }
    // One sample at WORK_RATE: mixed down to the tone, filtered, decimated.
    work(x) {
        const step = (2 * Math.PI * this.toneNow) / this.workRate;
        this.loPhase = (this.loPhase + step) % (2 * Math.PI);
        this.histRe[this.histAt] = x * Math.cos(this.loPhase);
        this.histIm[this.histAt] = -x * Math.sin(this.loPhase);
        this.histAt = (this.histAt + 1) % this.taps.length;
        if (++this.sinceOut < this.down)
            return "";
        this.sinceOut = 0;
        let re = 0;
        let im = 0;
        const n = this.taps.length;
        for (let i = 0; i < n; i++) {
            const k = (this.histAt + i) % n;
            re += this.histRe[k] * this.taps[i];
            im += this.histIm[k] * this.taps[i];
        }
        return this.decimated(re, im);
    }
    // One sample at PER_SYMBOL per symbol.
    decimated(re, im) {
        if (this.following)
            this.gatherSearch(re, im);
        this.mRe[this.mAt] = re;
        this.mIm[this.mAt] = im;
        this.mAt = (this.mAt + 1) % this.matched.length;
        let yRe = 0;
        let yIm = 0;
        for (let i = 0; i < this.matched.length; i++) {
            const k = (this.mAt + i) % this.matched.length;
            yRe += this.mRe[k] * this.matched[i];
            yIm += this.mIm[k] * this.matched[i];
        }
        const amplitude = Math.hypot(yRe, yIm);
        this.timing[this.place] += (amplitude - this.timing[this.place]) / TIMING_SYMBOLS;
        let out = "";
        this.sinceSymbol++;
        const due = this.place === this.target && this.sinceSymbol >= PER_SYMBOL / 2;
        if (due || this.sinceSymbol >= (3 * PER_SYMBOL) / 2) {
            out = this.symbol(yRe, yIm);
            this.sinceSymbol = 0;
            this.retime();
        }
        this.place = (this.place + 1) % PER_SYMBOL;
        return out;
    }
    // The place of the highest amplitude, as a circular mean; it moves at most
    // one place a symbol.
    retime() {
        let c = 0;
        let s = 0;
        for (let k = 0; k < PER_SYMBOL; k++) {
            const a = (2 * Math.PI * k) / PER_SYMBOL;
            c += this.timing[k] * Math.cos(a);
            s += this.timing[k] * Math.sin(a);
        }
        if (c === 0 && s === 0)
            return;
        const best = (Math.round((Math.atan2(s, c) / (2 * Math.PI)) * PER_SYMBOL) + PER_SYMBOL) % PER_SYMBOL;
        const diff = ((best - this.target + PER_SYMBOL + PER_SYMBOL / 2) % PER_SYMBOL) - PER_SYMBOL / 2;
        this.target = (this.target + Math.sign(diff) + PER_SYMBOL) % PER_SYMBOL;
    }
    symbol(re, im) {
        // The phase step from the last symbol: about 0 is a 1, about 180 a 0.
        const dRe = re * this.prevRe + im * this.prevIm;
        const dIm = im * this.prevRe - re * this.prevIm;
        this.prevRe = re;
        this.prevIm = im;
        const power = dRe * dRe + dIm * dIm;
        if (power === 0)
            return "";
        const clean = (dRe * dRe - dIm * dIm) / power;
        this.qualityValue += (clean - this.qualityValue) / QUALITY_SYMBOLS;
        if (this.following && this.qualityValue > AFC_TRACK) {
            const error = Math.atan2(2 * dRe * dIm, dRe * dRe - dIm * dIm) / 2;
            this.move((AFC_GAIN * error * PSK_BAUD[this.speedValue]) / (2 * Math.PI));
        }
        this.reversals += ((dRe > 0 ? 0 : 1) - this.reversals) / (REVERSALS_S * PSK_BAUD[this.speedValue]);
        this.seeking();
        const text = this.judged();
        this.bit(dRe > 0 ? 1 : 0);
        return text;
    }
    // The characters whose JUDGE_SYMBOLS are over, without those in noise.
    judged() {
        let text = "";
        for (const c of this.waiting) {
            if (--c.left === 0 && Math.max(c.quality, this.qualityValue) > SQUELCH)
                text += c.char;
        }
        while (this.waiting.length > 0 && this.waiting[0].left === 0)
            this.waiting.shift();
        return text;
    }
    bit(bit) {
        if (bit === 1) {
            if (this.zeros === 1)
                this.bits += "0";
            this.zeros = 0;
            this.bits += "1";
            if (this.bits.length > 12)
                this.bits = ""; // no code is longer: noise
            return;
        }
        if (++this.zeros < 2)
            return;
        const char = this.bits === "" ? "" : varicodeChar(this.bits);
        this.bits = "";
        if (char !== "")
            this.waiting.push({ char, quality: this.qualityValue, left: JUDGE_SYMBOLS });
    }
    move(hz) {
        const range = AFC_RANGE_HZ[this.speedValue];
        this.offset = Math.max(-range, Math.min(range, this.offset + hz));
    }
    gatherSearch(re, im) {
        this.searchRe[this.searchAt] = re;
        this.searchIm[this.searchAt] = im;
        this.searchAt = (this.searchAt + 1) % SEARCH_FFT;
        if (++this.searchCount < SEARCH_EVERY)
            return;
        this.searchCount = 0;
        this.search();
    }
    // BPSK squared is a tone at twice the offset from the frequency mixed to.
    search() {
        const re = new Float32Array(SEARCH_FFT);
        const im = new Float32Array(SEARCH_FFT);
        for (let i = 0; i < SEARCH_FFT; i++) {
            const k = (this.searchAt + i) % SEARCH_FFT;
            const a = this.searchRe[k];
            const b = this.searchIm[k];
            const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SEARCH_FFT);
            re[i] = (a * a - b * b) * w;
            im[i] = 2 * a * b * w;
        }
        fft(re, im);
        const power = re.map((x, i) => x * x + im[i] * im[i]);
        const average = power.reduce((a, b) => a + b, 0) / SEARCH_FFT;
        if (!(average > 0))
            return;
        // The strongest of three bins: a tone between two of them is in both.
        const line = (bin) => {
            const at = (b) => power[(b + 2 * SEARCH_FFT) % SEARCH_FFT];
            return Math.max(at(bin - 1), at(bin), at(bin + 1));
        };
        // A bin is half of 1/SEARCH_FFT of the rate as an offset; the side lines
        // are the speed away in the squared signal: a whole number of bins.
        const binHz = (PER_SYMBOL * PSK_BAUD[this.speedValue]) / SEARCH_FFT / 2;
        const side = SEARCH_FFT / PER_SYMBOL;
        // A line that is a signal's own: strong enough, no side line of a
        // stronger one, nor one of the two that the product of two signals makes
        // a speed apart (with nothing between them).
        const isSignal = (bin, p) => p > SEARCH_FIND * average &&
            Math.max(line(bin - side), line(bin + side)) <= SIDE_LINE * p &&
            Math.max(line(bin - 2 * side), line(bin + 2 * side)) <= p / 2;
        if (this.qualityValue > AFC_TRACK) {
            this.hold = Math.round((HOLD_S * PER_SYMBOL * PSK_BAUD[this.speedValue]) / SEARCH_EVERY);
            this.seenCount = 0;
            // Half the speed off, reversals look like a clean carrier: the true
            // signal is then the line beside this one, with this and the one
            // beyond it as its side lines, alike and weaker.
            for (const bin of [-side, side]) {
                const [low, high] = [line(0), line(2 * bin)].sort((a, b) => a - b);
                if (line(bin) > SIDE_LINE * high && high < 4 * low && isSignal(bin, line(bin)))
                    this.retune(bin * binHz);
            }
            return;
        }
        const range = AFC_RANGE_HZ[this.speedValue];
        const near = AFC_NEAR_HZ[this.speedValue];
        let best = 0;
        let bestScore = 0;
        const reach = Math.ceil((2 * range) / binHz);
        for (let bin = -reach; bin <= reach; bin++) {
            const off = this.offset + bin * binHz; // from the set tone
            const p = power[(bin + SEARCH_FFT) % SEARCH_FFT];
            if (Math.abs(off) > range || !isSignal(bin, p))
                continue;
            const score = p / (1 + (off / near) ** 2);
            if (score > bestScore) {
                bestScore = score;
                best = bin;
            }
        }
        if (this.hold > 0)
            this.hold--;
        if (best === 0)
            this.seenCount = 0;
        else if (this.hold === 0 || power[(best + SEARCH_FFT) % SEARCH_FFT] > HOLD_SURE * average || this.steady(this.offset + best * binHz))
            this.retune(best * binHz);
    }
    // Whether the last HOLD_SEARCHES searches found a line at this offset.
    steady(hz) {
        this.seenCount = this.seenCount > 0 && Math.abs(hz - this.seenHz) < HOLD_NEAR_HZ ? this.seenCount + 1 : 1;
        this.seenHz = hz;
        return this.seenCount >= HOLD_SEARCHES;
    }
    // A jump of the frequency mixed to. The samples kept were mixed with the
    // old one: they are turned to the new, or the next search would find the
    // same offset in them and jump again (review 2026-12-23, Z2).
    retune(hz) {
        const before = this.offset;
        this.move(hz);
        const step = (2 * Math.PI * (this.offset - before)) / (PER_SYMBOL * PSK_BAUD[this.speedValue]);
        turn(this.searchRe, this.searchIm, this.searchAt, step);
        turn(this.mRe, this.mIm, this.mAt, step);
    }
}
// Turns the samples of a ring (the oldest at `at`) as if they had been mixed
// down with a frequency `step` radians a sample higher, the newest unchanged.
function turn(re, im, at, step) {
    const n = re.length;
    for (let i = 0; i < n; i++) {
        const k = (at + i) % n;
        const c = Math.cos(step * (n - 1 - i));
        const s = Math.sin(step * (n - 1 - i));
        const x = re[k];
        re[k] = x * c - im[k] * s;
        im[k] = x * s + im[k] * c;
    }
}
