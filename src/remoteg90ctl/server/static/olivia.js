// SPDX-License-Identifier: GPL-3.0-or-later
//
// Olivia 8/250 reception (decisions.md D78; transmission: olivia_tx.py): 8 tones 31.25 Hz apart, 31.25
// symbols a second, a block of 64 symbols (2.048 s) for 3 characters. Pure
// code, no browser APIs: the page feeds it the received audio before any
// processing (as FT8, D52).
//
// Our own code, written from the description of the mode by its author, Pawel
// Jalocha SP9VRC, as the ARRL publishes it (https://www.arrl.org/olivia): a
// symbol's tone in the Gray code; each character of a block one Walsh function
// of 64 points, one bit taken from every symbol in turn; the functions
// scrambled with one sequence, turned by 13 bits from character to character.
// No code of other programs is used. See docs/third-party.md.
export const OLIVIA_TONES = 8;
export const OLIVIA_SPACING_HZ = 31.25;
export const OLIVIA_HALF_WIDTH_HZ = (OLIVIA_TONES * OLIVIA_SPACING_HZ) / 2;
// Where its power lies, for the signal to noise ratio (snr.ts).
export function oliviaSnrBands(toneHz) {
    return [[toneHz - OLIVIA_HALF_WIDTH_HZ - OLIVIA_SPACING_HZ / 2, toneHz + OLIVIA_HALF_WIDTH_HZ + OLIVIA_SPACING_HZ / 2]];
}
export const OLIVIA_TONE_HZ = 1500; // the middle of the signal
export const OLIVIA_TONE_MIN_HZ = 200;
export const OLIVIA_TONE_MAX_HZ = 2850;
const BITS = 3; // of a symbol, and characters of a block
const BLOCK = 64; // symbols
const SCRAMBLE = 0xe257e6d0291574ecn;
const SCRAMBLE_TURN = 13;
// The signal is mixed down and brought to this rate; a symbol is looked at
// through a window of two, 4 times in each.
const WORK_RATE = 8000;
const BASE_RATE = 1000;
const DOWN = WORK_RATE / BASE_RATE;
const SYMBOL = BASE_RATE / OLIVIA_SPACING_HZ; // samples: 32
const WINDOW = 2 * SYMBOL;
const STEPS = 4; // in a symbol
const STEP = SYMBOL / STEPS;
const BLOCK_STEPS = BLOCK * STEPS;
// The low-pass filter before that: flat over the tones and the places looked at.
const LOWPASS_TAPS = 12 * DOWN;
const LOWPASS_HZ = 330;
// The places looked at around the set tone: this many to each side, 1/8 of the
// tones' spacing apart. The outer ones only tell a station too far off (it
// reads as rubbish one tone beside) from one that is in range.
const SIDE = 12;
const SIDE_READ = 9; // 35 Hz
const SIDE_FIXED = 2; // 8 Hz, with the AFC off
const PLACE_HZ = OLIVIA_SPACING_HZ / 8;
const PLACES = 2 * SIDE + 1;
// Quality of a block: how much of each character's power is in one Walsh
// function; 1 for a clean signal, about 0.33 for noise, whose best place in a
// block reaches about 0.45 now and then.
const QUALITY_FIND = 0.56; // a station begins
const QUALITY_KEEP = 0.46; // the next block where the one before says it is
const KEEP_STEPS = 2; // this near in time
const KEEP_PLACES = 2; // and in frequency
// A block is taken when nothing better came within this many steps of it.
const SETTLE = STEPS;
const BETTER = 0.1; // one that overlaps the last block must be this much better
const NOISE = 0.4; // shown as no signal
// A click with the AFC off: the station is looked for once, for at most this long.
const SEEK_STEPS = 15 * OLIVIA_SPACING_HZ * STEPS;
// Bit b of the symbol that a tone stands for, as +1 (0) or -1 (1).
const TONE_BITS = Array.from({ length: OLIVIA_TONES }, (_, tone) => {
    const symbol = tone ^ (tone >> 1) ^ (tone >> 2); // from the Gray code
    return Array.from({ length: BITS }, (_, b) => ((symbol >> b) & 1 ? -1 : 1));
});
// The scrambling of each character's function, as signs.
const SIGNS = Array.from({ length: BITS }, (_, char) => Float64Array.from({ length: BLOCK }, (_, i) => ((SCRAMBLE >> BigInt((char * SCRAMBLE_TURN + i) % BLOCK)) & 1n ? -1 : 1)));
// The fast Walsh-Hadamard transform, in place.
function walsh(a) {
    for (let half = 1; half < a.length; half *= 2) {
        for (let from = 0; from < a.length; from += 2 * half) {
            for (let i = from; i < from + half; i++) {
                const u = a[i];
                const v = a[i + half];
                a[i] = u + v;
                a[i + half] = u - v;
            }
        }
    }
}
// The character of a Walsh function: its number gives 6 bits, its sign the
// seventh, turned over when the number has an odd count of ones.
function charCode(index, negative) {
    let ones = 0;
    for (let rest = index; rest > 0; rest >>= 1)
        ones += rest & 1;
    return index | (negative !== (ones % 2 === 1) ? 64 : 0);
}
export class OliviaDecoder {
    constructor(sampleRate = 48000) {
        this.sampleRate = sampleRate;
        this.onText = () => { };
        // The station looked for (seek) was found: the tone is on it now.
        this.onFound = () => { };
        this.gathered = 0;
        this.gatheredCount = 0;
        this.toneValue = OLIVIA_TONE_HZ;
        this.mixHz = OLIVIA_TONE_HZ; // the middle of the places looked at
        this.afcOn = true;
        this.seekLeft = 0; // steps left to look for the station; 0: not looking
        this.reversedValue = false;
        this.loPhase = 0;
        this.taps = new Float64Array(LOWPASS_TAPS);
        // Written twice, a length apart, so that the last samples lie in one piece.
        this.histRe = new Float64Array(2 * LOWPASS_TAPS);
        this.histIm = new Float64Array(2 * LOWPASS_TAPS);
        this.histAt = 0;
        this.sinceBase = 0;
        // At BASE_RATE: the last two symbols, in the same way.
        this.baseRe = new Float64Array(2 * WINDOW);
        this.baseIm = new Float64Array(2 * WINDOW);
        this.baseAt = 0;
        this.sinceStep = 0;
        // For every frequency looked at, the window times its wave.
        this.waveRe = [];
        this.waveIm = [];
        this.power = new Float64Array(PLACES + (OLIVIA_TONES - 1) * 8);
        // The soft bits of the last block's time, by step, place and bit.
        this.soft = new Float64Array(BLOCK_STEPS * PLACES * BITS);
        this.step = 0;
        this.work = new Float64Array(BLOCK);
        // The best block of each of the last steps, until it is decided.
        this.recent = [];
        this.last = null;
        // A station's first block waits for its successor, or for the time of one:
        // where a signal begins, a block partly before it can look good too, until
        // the real one comes.
        this.first = null;
        this.qualityValue = 0;
        this.afterCr = false;
        this.decimation = Math.max(1, Math.round(sampleRate / WORK_RATE));
        const cut = (2 * LOWPASS_HZ) / this.workRate;
        let sum = 0;
        for (let i = 0; i < LOWPASS_TAPS; i++) {
            const t = i - (LOWPASS_TAPS - 1) / 2;
            this.taps[i] = (Math.sin(Math.PI * cut * t) / (Math.PI * t)) * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / LOWPASS_TAPS));
            sum += this.taps[i];
        }
        for (let i = 0; i < LOWPASS_TAPS; i++)
            this.taps[i] /= sum;
        for (let f = 0; f < this.power.length; f++) {
            const hz = (f - (this.power.length - 1) / 2) * PLACE_HZ;
            const re = new Float64Array(WINDOW);
            const im = new Float64Array(WINDOW);
            for (let i = 0; i < WINDOW; i++) {
                const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / WINDOW);
                const phase = (2 * Math.PI * hz * i) / BASE_RATE;
                re[i] = w * Math.cos(phase);
                im[i] = w * Math.sin(phase);
            }
            this.waveRe.push(re);
            this.waveIm.push(im);
        }
    }
    get workRate() {
        return this.sampleRate / this.decimation;
    }
    // The middle of the signal (audio Hz) as set.
    get tone() {
        return this.toneValue;
    }
    set tone(hz) {
        if (hz === this.toneValue)
            return;
        this.toneValue = this.mixHz = hz;
        this.reset();
    }
    // The middle of the station read now: the set tone, moved by the AFC.
    get toneNow() {
        return this.following && this.last !== null ? this.placeHz(this.last.place) : this.toneValue;
    }
    placeHz(place) {
        return this.mixHz + (place - SIDE) * PLACE_HZ;
    }
    get afc() {
        return this.afcOn;
    }
    // Turned off on a station, the tone stays on it, as PSK's.
    set afc(on) {
        if (on === this.afcOn)
            return;
        if (!on && this.locked)
            this.settle();
        this.afcOn = on;
        this.seekLeft = 0;
    }
    // With the AFC off: looks once for a station near the set tone and then stays
    // on it. Nothing found: the set tone.
    seek() {
        if (!this.afcOn)
            this.seekLeft = SEEK_STEPS;
    }
    stopSeeking() {
        this.seekLeft = 0;
    }
    get following() {
        return this.afcOn || this.seekLeft > 0;
    }
    // The tone read now becomes the set one; what is being read goes on.
    settle() {
        if (this.last !== null)
            this.toneValue = Math.round(this.placeHz(this.last.place));
    }
    // The sideband is turned over (L-D or LSB): so are the tones.
    get reversed() {
        return this.reversedValue;
    }
    set reversed(on) {
        if (on === this.reversedValue)
            return;
        this.reversedValue = on;
        this.reset();
    }
    // 0..1: how clean the last block was, 0 when a block's time brought none.
    get quality() {
        return Math.max(0, (this.qualityValue - NOISE) / (1 - NOISE));
    }
    get locked() {
        return this.qualityValue > 0;
    }
    reset() {
        this.stopSeeking();
        this.histRe.fill(0);
        this.histIm.fill(0);
        this.baseRe.fill(0);
        this.baseIm.fill(0);
        this.soft.fill(0);
        this.sinceBase = 0;
        this.sinceStep = 0;
        this.step = 0;
        this.recent = [];
        this.last = null;
        this.first = null;
        this.qualityValue = 0;
    }
    push(samples) {
        let text = "";
        for (const x of samples) {
            this.gathered += x;
            if (++this.gatheredCount < this.decimation)
                continue;
            text += this.mix(this.gathered / this.decimation);
            this.gathered = 0;
            this.gatheredCount = 0;
        }
        // A new line comes as CR, LF or both: one is shown.
        let lines = "";
        for (const c of text) {
            if (c === "\r" || (c === "\n" && !this.afterCr))
                lines += "\n";
            else if (c !== "\n")
                lines += c;
            this.afterCr = c === "\r";
        }
        if (lines !== "")
            this.onText(lines);
    }
    // One sample at WORK_RATE: mixed down, filtered, brought to BASE_RATE.
    mix(x) {
        this.loPhase = (this.loPhase + (2 * Math.PI * this.mixHz) / this.workRate) % (2 * Math.PI);
        this.histRe[this.histAt] = this.histRe[this.histAt + LOWPASS_TAPS] = x * Math.cos(this.loPhase);
        this.histIm[this.histAt] = this.histIm[this.histAt + LOWPASS_TAPS] = -x * Math.sin(this.loPhase);
        this.histAt = (this.histAt + 1) % LOWPASS_TAPS;
        if (++this.sinceBase < DOWN)
            return "";
        this.sinceBase = 0;
        let re = 0;
        let im = 0;
        for (let i = 0; i < LOWPASS_TAPS; i++) {
            re += this.histRe[this.histAt + i] * this.taps[i];
            im += this.histIm[this.histAt + i] * this.taps[i];
        }
        this.baseRe[this.baseAt] = this.baseRe[this.baseAt + WINDOW] = re;
        this.baseIm[this.baseAt] = this.baseIm[this.baseAt + WINDOW] = im;
        this.baseAt = (this.baseAt + 1) % WINDOW;
        if (++this.sinceStep < STEP)
            return "";
        this.sinceStep = 0;
        return this.look();
    }
    // One step: the tones' power at every place, their bits, and the block that
    // would end here.
    look() {
        const { baseRe, baseIm, baseAt } = this;
        for (let f = 0; f < this.power.length; f++) {
            const waveRe = this.waveRe[f];
            const waveIm = this.waveIm[f];
            let re = 0;
            let im = 0;
            for (let i = 0; i < WINDOW; i++) {
                const x = baseRe[baseAt + i];
                const y = baseIm[baseAt + i];
                re += x * waveRe[i] + y * waveIm[i];
                im += y * waveRe[i] - x * waveIm[i];
            }
            this.power[f] = re * re + im * im;
        }
        const row = (this.step % BLOCK_STEPS) * PLACES * BITS;
        for (let place = 0; place < PLACES; place++) {
            let sum = 0;
            for (let tone = 0; tone < OLIVIA_TONES; tone++)
                sum += this.power[place + 8 * tone];
            for (let b = 0; b < BITS; b++) {
                let bit = 0;
                for (let tone = 0; tone < OLIVIA_TONES; tone++) {
                    bit += this.power[place + 8 * tone] * TONE_BITS[this.reversedValue ? OLIVIA_TONES - 1 - tone : tone][b];
                }
                this.soft[row + place * BITS + b] = sum > 0 ? bit / sum : 0;
            }
        }
        this.step++;
        if (this.seekLeft > 0)
            this.seekLeft--;
        if (this.step < BLOCK_STEPS)
            return "";
        this.recent.push(this.bestBlock());
        if (this.recent.length > 2 * SETTLE + 1)
            this.recent.shift();
        return this.decide();
    }
    bestBlock() {
        const best = { step: this.step, place: SIDE, quality: -1, codes: [] };
        for (let place = 0; place < PLACES; place++) {
            let quality = 0;
            const codes = [];
            for (let char = 0; char < BITS; char++) {
                let all = 0;
                for (let i = 0; i < BLOCK; i++) {
                    // The block's first symbol is the step after this one, a block ago.
                    const row = (this.step - 1 + (i + 1) * STEPS) % BLOCK_STEPS;
                    const value = this.soft[(row * PLACES + place) * BITS + ((char + i) % BITS)] * SIGNS[char][i];
                    this.work[i] = value;
                    all += value * value;
                }
                walsh(this.work);
                let index = 0;
                for (let i = 1; i < BLOCK; i++)
                    if (Math.abs(this.work[i]) > Math.abs(this.work[index]))
                        index = i;
                if (all > 0)
                    quality += Math.abs(this.work[index]) / Math.sqrt(BLOCK * all) / BITS;
                codes.push(charCode(index, this.work[index] < 0));
            }
            if (quality > best.quality)
                Object.assign(best, { place, quality, codes });
        }
        return best;
    }
    // The block SETTLE steps ago is taken when it is the best around, good
    // enough, and does not overlap the one before (or is much better).
    decide() {
        if (this.recent.length <= 2 * SETTLE)
            return "";
        const block = this.recent[SETTLE];
        const { last } = this;
        const since = last === null ? Infinity : block.step - last.step;
        const out = since > BLOCK_STEPS - SETTLE ? this.firstOut() : "";
        // Nothing where the next block was due: the station is over, or faded.
        if (since > BLOCK_STEPS + 2 * SETTLE)
            this.qualityValue = 0;
        if (!this.good(block, last, since))
            return out;
        this.last = block;
        this.qualityValue = block.quality;
        if (last !== null && near(block, last, since)) {
            if (this.seekLeft > 0) {
                this.settle();
                this.seekLeft = 0;
                this.onFound(this.toneValue);
            }
            return out + this.firstOut() + shown(block);
        }
        this.first = block; // one it overlaps, and is better than, is dropped
        return out;
    }
    good(block, last, since) {
        if (Math.abs(block.place - SIDE) > SIDE_READ)
            return false;
        if (!this.following && Math.abs(this.placeHz(block.place) - this.toneValue) > (SIDE_FIXED + 0.5) * PLACE_HZ)
            return false;
        if (block.quality < (last !== null && near(block, last, since) ? QUALITY_KEEP : QUALITY_FIND))
            return false;
        if (last !== null && since <= BLOCK_STEPS - SETTLE && block.quality < last.quality + BETTER)
            return false;
        return this.recent.every((other, i) => other.quality < block.quality || (other.quality === block.quality && i >= SETTLE));
    }
    firstOut() {
        const { first } = this;
        this.first = null;
        return first === null ? "" : shown(first);
    }
}
// The block is where the one before says: whole blocks later, and as high.
function near(block, last, since) {
    const beside = ((since + BLOCK_STEPS / 2) % BLOCK_STEPS) - BLOCK_STEPS / 2;
    return since > BLOCK_STEPS / 2 && since < 3 * BLOCK_STEPS && Math.abs(beside) <= KEEP_STEPS && Math.abs(block.place - last.place) <= KEEP_PLACES;
}
function shown(block) {
    return block.codes.map(shownChar).join("");
}
// What the server sends of a typed text: printable ASCII and new lines.
export function oliviaSendable(text) {
    return text.replace(/\r\n?/g, "\n").replace(/[^\n -~]/g, "");
}
// The tones the server takes for transmission: the whole signal, 150 Hz to each
// side, within 200-2800 Hz.
export const OLIVIA_TX_MIN_HZ = 350;
export const OLIVIA_TX_MAX_HZ = 2650;
// Seconds on the air of plain text, as the server keys it (olivia_tx.py): blocks
// of 3 characters (a new line is CR LF) and the fall of the last tone.
export function oliviaSeconds(text) {
    const codes = text.length + (text.match(/\n/g)?.length ?? 0);
    return (Math.ceil(codes / BITS) * BLOCK + 1) / OLIVIA_SPACING_HZ;
}
// Printable ASCII and the line ends; the rest (idle is 0) is not shown.
function shownChar(code) {
    return code === 10 || code === 13 || (code >= 32 && code < 127) ? String.fromCharCode(code) : "";
}
