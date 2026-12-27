// SPDX-License-Identifier: GPL-3.0-or-later
//
// WSPR reception (decisions.md D77): the decoder. One 2-minute slot of receive
// audio at 12 kHz in, the stations found in it out. Runs in a Web Worker
// (wspr-worker.ts), on the audio before any processing, as FT8 (D52).
// Reception only: there is no transmission of WSPR in this program.
//
// WSPR (Joe Taylor, K1JT): 162 symbols of 4-FSK, 1.4648 baud and as many Hz
// apart, from 1 s after an even UTC minute; 50 bits (callsign, locator, power)
// in a K = 32, rate 1/2 convolutional code, interleaved, with a known sync bit
// in every symbol.
//
// Our own TypeScript, after wsprd of WSJT-X (lib/wsprd: wsprd.c,
// wsprd_utils.c; read at https://github.com/pavel-demin/wsprd; GPL-3.0-or-later;
// (C) 2001-2018 Joe Taylor, K1JT, 2014-2018 Steven Franke, K9AN): the
// search for candidates, the refinement of time, frequency and drift with the
// sync bits, the detection of blocks of 1 to 3 symbols, the subtraction of a
// decoded signal, the three passes with their limits, the sync vector and the
// layout of the messages. Not taken over: its FFT downsampling (here FIR
// filters), its simulated metric tables (here a formula), the ordered
// statistics decoder. The hash of a callsign is Bob Jenkins' lookup3
// (hashlittle, 2006, public domain).
import { convolve, fanoDecode } from "./fano.js";
import { fft } from "./rxdsp.js";
export const WSPR_SLOT_MS = 120000;
// The signal ends 111.6 s into the slot; a late one a little after it.
export const WSPR_DECODE_AT_MS = 114000;
// The band scan counts a slot the radio reached this late (its signals start
// 1 s in and last 110 s; the first seconds missing cost 0.2 dB).
export const WSPR_LATE_MS = 5000;
// Dial frequencies in U-D (the signals are 1400-1600 Hz above), as in WSJT-X;
// 60 m, which it does not list, on 5.3647 MHz (owner's decision 2026-12-27).
export const WSPR_DIAL_HZ = {
    "160m": 1836600,
    "80m": 3568600,
    "60m": 5364700,
    "40m": 7038600,
    "30m": 10138700,
    "20m": 14095600,
    "17m": 18104600,
    "15m": 21094600,
    "12m": 24924600,
    "10m": 28124600,
};
const SYMBOLS = 162;
const RATE = 375; // Hz, after the downsampling
const SPS = 256; // samples a symbol at that rate
const TONE = RATE / SPS; // Hz between two tones
const CENTER = 1500; // Hz of audio
// The sync bit of every symbol (data of the protocol).
export const SYNC = Uint8Array.from("110000001000111000100101111000000010010100000010110011010001101000011010101010010010110001101010001000001001001110110011010001110000010100110000000110101100011000", Number);
// Where each code symbol goes: the bit-reversed counts below 162.
const PLACE = (() => {
    const out = new Uint8Array(SYMBOLS);
    let n = 0;
    for (let i = 0; n < SYMBOLS; i++) {
        let r = 0;
        for (let b = 0; b < 8; b++)
            if ((i >> b) & 1)
                r |= 128 >> b;
        if (r < SYMBOLS)
            out[n++] = r;
    }
    return out;
})();
// The 162 tones (0-3) of a message's 81 bits.
export function tonesOf(bits) {
    const code = convolve(bits);
    const tones = new Uint8Array(SYMBOLS);
    for (let i = 0; i < SYMBOLS; i++)
        tones[PLACE[i]] = 2 * code[i];
    for (let i = 0; i < SYMBOLS; i++)
        tones[i] += SYNC[i];
    return tones;
}
// Bob Jenkins' lookup3, hashlittle (2006, public domain), of an ASCII text.
export function hashLittle(text, seed) {
    const byte = (i) => (i < text.length ? text.charCodeAt(i) & 255 : 0);
    const word = (i) => byte(i) | (byte(i + 1) << 8) | (byte(i + 2) << 16) | (byte(i + 3) << 24);
    const rot = (x, k) => (x << k) | (x >>> (32 - k));
    let a = (0xdeadbeef + text.length + seed) | 0;
    let b = a;
    let c = a;
    let at = 0;
    for (; text.length - at > 12; at += 12) {
        a = (a + word(at)) | 0;
        b = (b + word(at + 4)) | 0;
        c = (c + word(at + 8)) | 0;
        a = ((a - c) | 0) ^ rot(c, 4);
        c = (c + b) | 0;
        b = ((b - a) | 0) ^ rot(a, 6);
        a = (a + c) | 0;
        c = ((c - b) | 0) ^ rot(b, 8);
        b = (b + a) | 0;
        a = ((a - c) | 0) ^ rot(c, 16);
        c = (c + b) | 0;
        b = ((b - a) | 0) ^ rot(a, 19);
        a = (a + c) | 0;
        c = ((c - b) | 0) ^ rot(b, 4);
        b = (b + a) | 0;
    }
    if (text.length === at)
        return c >>> 0;
    a = (a + word(at)) | 0;
    b = (b + word(at + 4)) | 0;
    c = (c + word(at + 8)) | 0;
    c = ((c ^ b) - rot(b, 14)) | 0;
    a = ((a ^ c) - rot(c, 11)) | 0;
    b = ((b ^ a) - rot(a, 25)) | 0;
    c = ((c ^ b) - rot(b, 16)) | 0;
    a = ((a ^ c) - rot(c, 4)) | 0;
    b = ((b ^ a) - rot(a, 14)) | 0;
    c = ((c ^ b) - rot(b, 24)) | 0;
    return c >>> 0;
}
// The 15-bit number a station with a compound callsign sends in its place.
export const callHash = (call) => hashLittle(call, 146) & 0x7fff;
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ ";
const CALL = /^[A-Z0-9]{1,2}[0-9][A-Z]{1,3}$/;
const STANDARD_CALLS = 262177560; // numbers above are no callsign
const GRIDS = 32400;
// Six characters of a callsign: the third one always a digit.
function callOf(n) {
    if (n >= STANDARD_CALLS)
        return null;
    let text = "";
    for (let i = 0; i < 3; i++) {
        text = CHARS[(n % 27) + 10] + text;
        n = Math.floor(n / 27);
    }
    text = String(n % 10) + text;
    n = Math.floor(n / 10);
    return CHARS[Math.floor(n / 36)] + CHARS[n % 36] + text;
}
function gridOf(n) {
    const lat = n % 180; // degrees from the south pole
    const lon = 179 - Math.floor(n / 180); // 2 degrees each, from the date line
    const letter = (i) => String.fromCharCode(65 + i);
    return letter(Math.floor(lon / 10)) + letter(Math.floor(lat / 10)) + String(lon % 10) + String(lat % 10);
}
// A prefix of up to 3 characters, or a suffix of 1 or 2.
function compound(n, call) {
    if (n < 60000) {
        let prefix = "";
        for (let i = 0; i < 3; i++) {
            prefix = CHARS[n % 37] + prefix;
            n = Math.floor(n / 37);
        }
        prefix = prefix.trim();
        return /^[A-Z0-9]+$/.test(prefix) ? `${prefix}/${call}` : null;
    }
    const suffix = n - 60000;
    if (suffix < 36)
        return `${call}/${CHARS[suffix]}`;
    return suffix < 126 ? `${call}/${suffix - 26}` : null;
}
const POWERS = new Set([0, 3, 7]); // the last digit of a power in dBm
// The station of a message's bits; null for bits that no station sends (a false
// decode). `hashes`: the callsigns heard, by their hash; added to here.
export function readMessage(bits, hashes) {
    let n1 = 0;
    let n2 = 0;
    for (let i = 0; i < 28; i++)
        n1 = n1 * 2 + bits[i];
    for (let i = 28; i < 50; i++)
        n2 = n2 * 2 + bits[i];
    const text = callOf(n1);
    if (text === null)
        return null;
    const type = (n2 & 127) - 64;
    const rest = n2 >> 7;
    if (type < 0) {
        // A hash, a locator of 6 characters (its first one last) and the power.
        const dbm = -(type + 1);
        const grid = (text[5] + text.slice(0, 5)).trim();
        if (dbm > 60 || !POWERS.has(dbm % 10) || !/^[A-R]{2}[0-9]{2}([A-X]{2})?$/.test(grid))
            return null;
        return { call: hashes.get(rest) ?? "<...>", grid, dbm };
    }
    const call = text.trim();
    if (type > 62 || !CALL.test(call))
        return null;
    if (POWERS.has(type % 10)) {
        if (rest >= GRIDS || type > 60)
            return null;
        hashes.set(callHash(call), call);
        return { call, grid: gridOf(rest), dbm: type };
    }
    // A compound callsign and the power; no locator.
    const digit = type % 10;
    const add = digit > 7 ? digit - 7 : digit > 3 ? digit - 3 : digit;
    const dbm = type - add;
    const whole = compound(rest + 32768 * (add - 1), call);
    if (whole === null)
        return null;
    hashes.set(callHash(whole), whole);
    return { call: whole, grid: null, dbm };
}
// --- The signal --------------------------------------------------------------
// A low-pass filter (windowed sinc, Blackman), cut at `cut` of the sample rate.
function lowPass(taps, cut) {
    const h = new Float64Array(taps);
    const mid = (taps - 1) / 2;
    let sum = 0;
    for (let i = 0; i < taps; i++) {
        const x = i - mid;
        const w = 0.42 + 0.5 * Math.cos((Math.PI * x) / (mid + 1)) + 0.08 * Math.cos((2 * Math.PI * x) / (mid + 1));
        h[i] = w * (x === 0 ? 2 * cut : Math.sin(2 * Math.PI * cut * x) / (Math.PI * x));
        sum += h[i];
    }
    return h.map((v) => v / sum);
}
function decimate(x, h, by) {
    const out = new Float32Array(Math.floor(x.length / by));
    const mid = (h.length - 1) / 2; // no delay: the output is centred on its sample
    for (let i = 0; i < out.length; i++) {
        const from = i * by - mid;
        let sum = 0;
        for (let k = Math.max(0, -from); k < h.length && from + k < x.length; k++)
            sum += h[k] * x[from + k];
        out[i] = sum;
    }
    return out;
}
// 12 kHz audio to 375 Hz around 1500 Hz.
export function toBaseband(audio) {
    // 1500 Hz is an eighth of 12 kHz: the oscillator repeats after 8 samples.
    const mix = (phase) => {
        const wave = Array.from({ length: 8 }, (_, k) => phase((2 * Math.PI * k) / 8));
        return audio.map((v, i) => v * wave[i & 7]);
    };
    const first = lowPass(63, 0.045); // 12 kHz to 1500 Hz
    const second = lowPass(95, 0.125); // 1500 to 375 Hz: flat to 130 Hz, from 245 Hz on nothing
    const down = (x) => decimate(decimate(x, first, 8), second, 4);
    return { re: down(mix(Math.cos)), im: down(mix((p) => -Math.sin(p))) };
}
const HALF_BIN = TONE / 2; // the spectra's bins
const NFFT = 512;
const STEP = 128;
const SEARCH_HZ = 110;
const NOISE_BINS = 411; // +-150 Hz
const NOISE_AT = 122; // the 30th percentile
const SNR_SCALE = 26.3; // dB from the smoothed bins to 2500 Hz
const MIN_SNR = 10 ** -0.8;
// The amplitude spectra: 2 symbols each, every half a symbol; [time][bin].
function spectra(x) {
    const count = Math.max(0, Math.floor((x.re.length - NFFT) / STEP) + 1);
    const re = new Float32Array(NFFT);
    const im = new Float32Array(NFFT);
    return Array.from({ length: count }, (_, t) => {
        for (let j = 0; j < NFFT; j++) {
            const w = Math.sin((Math.PI * (j + 0.5)) / NFFT);
            re[j] = x.re[t * STEP + j] * w;
            im[j] = x.im[t * STEP + j] * w;
        }
        fft(re, im);
        // The lowest frequency first.
        return Float32Array.from({ length: NFFT }, (_, j) => Math.hypot(re[(j + 256) & 511], im[(j + 256) & 511]));
    });
}
function candidatesIn(amps) {
    const average = new Float64Array(NFFT);
    for (const a of amps)
        for (let j = 0; j < NFFT; j++)
            average[j] += a[j] * a[j];
    const smooth = new Float64Array(NOISE_BINS);
    const low = 256 - (NOISE_BINS - 1) / 2;
    for (let i = 0; i < NOISE_BINS; i++)
        for (let j = -3; j <= 3; j++)
            smooth[i] += average[low + i + j];
    const noise = Float64Array.from(smooth).sort()[NOISE_AT];
    if (!(noise > 0))
        return []; // silence
    const snr = smooth.map((v) => {
        const s = v / noise - 1;
        return s < MIN_SNR ? 0.1 * MIN_SNR : s;
    });
    const out = [];
    for (let i = 1; i < NOISE_BINS - 1; i++) {
        const freq = (i - (NOISE_BINS - 1) / 2) * HALF_BIN;
        if (snr[i] > snr[i - 1] && snr[i] > snr[i + 1] && Math.abs(freq) <= SEARCH_HZ) {
            out.push({ freq, snr: 10 * Math.log10(snr[i]) - SNR_SCALE, shift: 0, drift: 0, sync: 0 });
        }
    }
    return out.sort((a, b) => b.snr - a.snr);
}
// The rough place of a candidate: the time, frequency and drift where the sync
// bits fit the spectra best.
function placeRoughly(c, amps, maxDrift) {
    const bin = Math.round(c.freq / HALF_BIN) + 256;
    c.sync = -Infinity;
    const offsets = new Int32Array(SYMBOLS);
    for (let drift = -maxDrift; drift <= maxDrift; drift++) {
        for (let k = 0; k < SYMBOLS; k++)
            offsets[k] = Math.trunc((((k - 81) / 81) * drift) / (2 * HALF_BIN) + 1000) - 1000;
        for (let b = bin - 2; b <= bin + 2; b++) {
            for (let t0 = -10; t0 < 22; t0++) {
                let fit = 0;
                let power = 0;
                for (let k = 0; k < SYMBOLS; k++) {
                    const amp = amps[t0 + 2 * k];
                    if (amp === undefined)
                        continue;
                    const at = b + offsets[k];
                    const even = amp[at - 3] + amp[at + 1]; // tones 0 and 2: sync 0
                    const odd = amp[at - 1] + amp[at + 3];
                    fit += SYNC[k] === 1 ? odd - even : even - odd;
                    power += even + odd;
                }
                if (fit / power > c.sync) {
                    c.sync = fit / power;
                    c.shift = STEP * (t0 + 1);
                    c.drift = drift;
                    c.freq = (b - 256) * HALF_BIN;
                }
            }
        }
    }
}
// Every symbol correlated with each of the 4 tones: [4 * symbol + tone].
class Correlator {
    constructor(x) {
        this.x = x;
        this.re = new Float64Array(4 * SYMBOLS);
        this.im = new Float64Array(4 * SYMBOLS);
        // How far a tone turns in one symbol, for blocks of symbols.
        this.turnRe = new Float64Array(4 * SYMBOLS);
        this.turnIm = new Float64Array(4 * SYMBOLS);
        this.cos = new Float64Array(SPS);
        this.sin = new Float64Array(SPS);
    }
    run(freq, shift, drift) {
        const { re, im } = this.x;
        const { cos, sin } = this;
        for (let tone = 0; tone < 4; tone++) {
            let last = NaN;
            let turnRe = 1;
            let turnIm = 0;
            for (let i = 0; i < SYMBOLS; i++) {
                const f = freq + ((drift / 2) * (i - 81)) / 81 + (tone - 1.5) * TONE;
                if (f !== last) {
                    const step = (2 * Math.PI * f) / RATE;
                    const cs = Math.cos(step);
                    const sn = Math.sin(step);
                    let c = 1;
                    let s = 0;
                    for (let j = 0; j < SPS; j++) {
                        cos[j] = c;
                        sin[j] = s;
                        const next = c * cs - s * sn;
                        s = c * sn + s * cs;
                        c = next;
                    }
                    turnRe = c;
                    turnIm = s;
                    last = f;
                }
                const at = shift + i * SPS;
                const to = Math.min(SPS, re.length - at);
                let a = 0;
                let b = 0;
                for (let j = Math.max(0, -at); j < to; j++) {
                    a += re[at + j] * cos[j] + im[at + j] * sin[j];
                    b += im[at + j] * cos[j] - re[at + j] * sin[j];
                }
                const k = 4 * i + tone;
                this.re[k] = a;
                this.im[k] = b;
                this.turnRe[k] = turnRe;
                this.turnIm[k] = turnIm;
            }
        }
    }
    // How well the sync bits fit: 0 to 1.
    sync(freq, shift, drift) {
        this.run(freq, shift, drift);
        let fit = 0;
        let power = 0;
        for (let i = 0; i < SYMBOLS; i++) {
            const amp = (tone) => Math.sqrt(this.re[4 * i + tone] ** 2 + this.im[4 * i + tone] ** 2);
            const even = amp(0) + amp(2);
            const odd = amp(1) + amp(3);
            fit += SYNC[i] === 1 ? odd - even : even - odd;
            power += even + odd;
        }
        return power > 0 ? fit / power : 0;
    }
}
const RMS = 50; // of the soft symbols
// The soft symbols (0-255, 128 unknown) in the code's order. `block` symbols
// are taken together, the phase going on between them; `relative`: each by its
// own strength, for a signal that fades. null when there is nothing in them.
function softSymbols(c, block, relative) {
    const soft = new Float64Array(SYMBOLS);
    const count = 1 << block;
    const amp = new Float64Array(count);
    for (let i = 0; i < SYMBOLS; i += block) {
        for (let word = 0; word < count; word++) {
            let re = 0;
            let im = 0;
            let cs = 1;
            let sn = 0;
            for (let b = 0; b < block; b++) {
                const k = 4 * (i + b) + SYNC[i + b] + 2 * ((word >> (block - 1 - b)) & 1);
                re += c.re[k] * cs + c.im[k] * sn;
                im += c.im[k] * cs - c.re[k] * sn;
                const next = c.turnRe[k] * cs - c.turnIm[k] * sn;
                sn = c.turnIm[k] * cs + c.turnRe[k] * sn;
                cs = next;
            }
            amp[word] = Math.sqrt(re * re + im * im);
        }
        for (let b = 0; b < block; b++) {
            const mask = 1 << (block - 1 - b);
            let one = 0;
            let zero = 0;
            for (let word = 0; word < count; word++) {
                if (word & mask)
                    one = Math.max(one, amp[word]);
                else
                    zero = Math.max(zero, amp[word]);
            }
            const most = Math.max(one, zero);
            soft[i + b] = relative ? (most > 0 ? (one - zero) / most : 0) : one - zero;
        }
    }
    let mean = 0;
    let square = 0;
    for (const v of soft) {
        mean += v / SYMBOLS;
        square += (v * v) / SYMBOLS;
    }
    const spread = Math.sqrt(square - mean * mean);
    if (!(spread > 0))
        return null;
    return Uint8Array.from({ length: SYMBOLS }, (_, i) => Math.trunc(Math.max(-128, Math.min(127, (RMS * soft[PLACE[i]]) / spread)) + 128));
}
// How well a soft symbol fits a 0 and a 1, in tenths of a bit, less the bias
// of a sequential decoder. A formula in place of wsprd's simulated tables: the
// symbols taken as Gaussian around +-m with the spread s, m/s = METRIC_RATIO,
// scaled to the RMS above.
const METRIC_RATIO = 1.3;
const METRIC_BIAS = 0.45;
const METRICS = (() => {
    const slope = (2 * METRIC_RATIO * Math.sqrt(1 + METRIC_RATIO ** 2)) / RMS;
    const fit = (x) => Math.round(10 * (1 - Math.log2(1 + Math.exp(-slope * x)) - METRIC_BIAS));
    return [Int32Array.from({ length: 256 }, (_, v) => fit(127.5 - v)), Int32Array.from({ length: 256 }, (_, v) => fit(v - 127.5))];
})();
const FANO_DELTA = 60;
const FANO_CYCLES = 10000; // a bit
// Takes a decoded signal out of the samples: its amplitude and phase, smoothed
// over about a symbol and a half, times its known tones.
const SMOOTH = 360;
function subtract(x, tones, c) {
    const n = SYMBOLS * SPS;
    const refRe = new Float32Array(n);
    const refIm = new Float32Array(n);
    // The products, with room for the filter on both sides.
    const re = new Float64Array(n + 2 * SMOOTH);
    const im = new Float64Array(n + 2 * SMOOTH);
    const known = new Float64Array(n + 2 * SMOOTH); // 1 where there is a sample
    let phase = 0;
    for (let i = 0; i < n; i++) {
        const symbol = i >> 8;
        refRe[i] = Math.cos(phase);
        refIm[i] = Math.sin(phase);
        phase += (2 * Math.PI * (c.freq + ((c.drift / 2) * (symbol - 81)) / 81 + (tones[symbol] - 1.5) * TONE)) / RATE;
        const k = c.shift + i;
        if (k < 0 || k >= x.re.length)
            continue;
        re[i + SMOOTH] = x.re[k] * refRe[i] + x.im[k] * refIm[i];
        im[i + SMOOTH] = x.im[k] * refRe[i] - x.re[k] * refIm[i];
        known[i + SMOOTH] = 1;
    }
    const w = Float64Array.from({ length: SMOOTH + 1 }, (_, j) => Math.sin((Math.PI * (j + 0.5)) / (SMOOTH + 1)));
    for (let i = 0; i < n; i++) {
        const k = c.shift + i;
        if (k < 0 || k >= x.re.length)
            continue;
        let a = 0;
        let b = 0;
        let weight = 0;
        for (let j = 0, at = i + SMOOTH / 2; j <= SMOOTH; j++, at++) {
            a += w[j] * re[at];
            b += w[j] * im[at];
            weight += w[j] * known[at];
        }
        a /= weight;
        b /= weight;
        x.re[k] -= a * refRe[i] - b * refIm[i];
        x.im[k] -= a * refIm[i] + b * refRe[i];
    }
}
// One candidate made exact; its sync says how good it is.
function refine(c, correlator, withDrift) {
    const bestShift = (reach, step) => {
        const middle = c.shift;
        c.sync = -Infinity;
        for (let shift = middle - reach; shift <= middle + reach; shift += step) {
            const sync = correlator.sync(c.freq, shift, c.drift);
            if (sync > c.sync)
                [c.sync, c.shift] = [sync, shift];
        }
    };
    const bestFreq = (step) => {
        const middle = c.freq;
        for (const k of [-2, -1, 1, 2]) {
            const sync = correlator.sync(middle + k * step, c.shift, c.drift);
            if (sync > c.sync)
                [c.sync, c.freq] = [sync, middle + k * step];
        }
    };
    bestShift(128, 64);
    bestFreq(0.25);
    if (withDrift) {
        const middle = c.drift;
        for (const drift of [middle + 0.5, middle - 0.5]) {
            const sync = correlator.sync(c.freq, c.shift, drift);
            if (sync > c.sync)
                [c.sync, c.drift] = [sync, drift];
        }
    }
    if (c.sync <= 0.1)
        return;
    bestShift(32, 16);
    bestFreq(0.05);
}
// The third, deep pass takes most of the time and finds the weakest stations; it
// ends after this long, so that a slow device is done before the next slot.
const DEEP_LIMIT_MS = 60000;
const JITTER = 8; // samples; the start is tried up to 64 either way
function bitsOf(c, correlator, deep) {
    const ways = deep ? [[1, false], [2, false], [3, false], [1, true]] : [[1, false]];
    for (const [block, relative] of ways) {
        for (let i = 0; i <= 128 / JITTER; i++) {
            const shift = c.shift + JITTER * (i % 2 === 1 ? -(i + 1) / 2 : i / 2);
            correlator.run(c.freq, shift, c.drift);
            const soft = softSymbols(correlator, block, relative);
            const bits = soft === null ? null : fanoDecode(soft, METRICS, FANO_DELTA, FANO_CYCLES);
            if (bits !== null)
                return bits;
        }
    }
    return null;
}
// The stations in one slot of 12 kHz audio (from the even minute on).
// `hashes` is kept between slots, for the callsigns sent as a hash.
export function decodeSlot(audio, hashes, limitMs = DEEP_LIMIT_MS) {
    const started = performance.now();
    const x = toBaseband(audio);
    const correlator = new Correlator(x);
    const found = [];
    let before = -1; // stations found before this pass
    for (const deep of [false, false, true]) {
        if (!deep && before === found.length)
            continue; // nothing was taken out
        before = found.length;
        const amps = spectra(x);
        const kept = [];
        for (const c of candidatesIn(amps)) {
            placeRoughly(c, amps, deep ? 0 : 4);
            refine(c, correlator, !deep);
            const same = kept.find((k) => Math.abs(k.freq - c.freq) < 0.05 && Math.abs(k.shift - c.shift) < 16);
            if (same !== undefined) {
                if (c.sync > same.sync)
                    Object.assign(same, c);
            }
            else if (c.sync > (deep ? 0.1 : 0.12))
                kept.push(c);
        }
        for (const c of kept) {
            if (deep && performance.now() - started > limitMs)
                break;
            const bits = bitsOf(c, correlator, deep);
            if (bits === null)
                continue;
            const message = readMessage(bits, hashes);
            if (message === null)
                continue;
            subtract(x, tonesOf(bits), c);
            const freq = CENTER + c.freq;
            if (found.some((d) => d.call === message.call && Math.abs(d.freq - freq) < 4))
                continue;
            found.push({ ...message, snr: Math.round(c.snr), dt: c.shift / RATE - 1, freq, drift: c.drift + 0 }); // no -0
        }
    }
    return found.sort((a, b) => a.freq - b.freq);
}
