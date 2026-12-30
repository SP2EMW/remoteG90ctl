// SPDX-License-Identifier: GPL-3.0-or-later
//
// Reading one CW station closely (decisions.md D62): instead of a threshold
// that says "key down" or "key up", the most likely series of Morse characters
// is looked for in the envelope (Viterbi over the tree of the code, with the
// lengths of dots, dashes and gaps spread around their nominal values). Weak
// and fading signals, a hand key and a stronger station beside are read much
// better than by the skimmer (cw.ts), which finds the stations and reads eight
// at once. Our own code. Pure functions of the samples: no Web Audio.
import { charGapFrom, MORSE, WORK_RATE } from "./cw.js";
import { fft } from "./rxdsp.js";
const STEP = 40; // samples at WORK_RATE between steps: 5 ms
const STEPS_PER_S = WORK_RATE / STEP;
const LOOKAHEAD = Math.round(0.4 * STEPS_PER_S); // the signal's level is taken from both sides of a step
const LEVEL_STEPS = Math.round(0.8 * STEPS_PER_S); // and as long back
const COMMIT_LAG = Math.round(0.8 * STEPS_PER_S); // a character is final this long after its end
const KEPT_S = 12; // of samples, for reading again at another speed
const TICK = Math.round(0.25 * STEPS_PER_S);
const SPEED_EVERY = STEPS_PER_S; // the speed is looked for once a second ...
const SPEED_WINDOW = 7 * STEPS_PER_S; // ... in this much of the signal
const WPM_MIN = 8;
const WPM_MAX = 50;
const SPEED_RATIO = 1.1;
const SPEED_DOT_STEPS = 6;
const SPEED_EVIDENCE = 15; // a score below this may be noise: the speed stays
const REREAD_RATIO = 1.06; // a speed this much off: read again since the last final character
const SPREAD = 0.2; // of the logarithm of a mark's length
const MARK_COST = 3; // against marks made of noise
const CHAR_COST = 0.7;
const WORD_COST = 1.8;
const RARE_COST = 2.5; // signs other than letters, digits, ? / = and +
const LONE_COST = 1; // E and T: a single mark is what noise makes most often
const LLR_MAX = 14;
const FILTER_DOTS = 0.6; // the filter averages this part of a dot
const SIDE_HZ = [-170, -120, 120, 170]; // the noise is measured there
const NONE = -1e9;
const GAPS_KEPT = 24;
const FAR = -1e8;
const TEXT_KEPT = 3000; // characters
const HEARD_S = 8; // of audio before the choice of a station, read as well
const BLOCK = WORK_RATE / 10;
const NEAR_HZ = 50; // a click on the waterfall means a tone this close
const NEAR_FFT = 2048; // samples at WORK_RATE: about 4 Hz a bin
const NEAR_RATIO = 4; // of a tone's power to the median around it
// The tree of the code: node 0 is the start of a character.
const CODES = [""];
const NODE = new Map([["", 0]]);
for (const code of Object.keys(MORSE)) {
    for (let i = 1; i <= code.length; i++) {
        const part = code.slice(0, i);
        if (NODE.has(part))
            continue;
        NODE.set(part, CODES.length);
        CODES.push(part);
    }
}
const NODES = CODES.length;
const IDLE = NODES; // the state between words
const STATES = NODES + 1;
const DOT = CODES.map((code) => NODE.get(`${code}.`) ?? -1);
const DASH = CODES.map((code) => NODE.get(`${code}-`) ?? -1);
const SIGN = CODES.map((code) => (code === "" ? null : (MORSE[code] ?? null)));
const SIGN_COST = SIGN.map((sign, node) => {
    if (sign === null)
        return 0;
    if (CODES[node].length === 1)
        return LONE_COST;
    return /^[A-Z0-9?/=+]$/.test(sign) ? 0 : RARE_COST;
});
function lengths(steps, spread) {
    const from = Math.max(1, Math.ceil(steps * Math.exp(-3 * spread)));
    const to = Math.max(from, Math.floor(steps * Math.exp(3 * spread)));
    const cost = new Float64Array(to - from + 1);
    for (let i = 0; i < cost.length; i++)
        cost[i] = -(Math.log((from + i) / steps) ** 2) / 2 / spread ** 2;
    return { from, cost };
}
// `charGap`: the sender's gap between characters, in dots (3, or more when the
// characters are spaced out for learners).
function timing(dotMs, charGap) {
    const steps = (dotMs * STEPS_PER_S) / 1000;
    return {
        dot: lengths(steps, SPREAD),
        dash: lengths(3 * steps, SPREAD * 0.8),
        element: lengths(steps, SPREAD * 1.3),
        character: lengths(charGap * 1.05 * steps, SPREAD),
        word: lengths((charGap * 7 * steps) / 3, SPREAD * 1.3),
    };
}
// The logarithm of the Bessel function I0 (Abramowitz and Stegun 9.8.1, and the
// asymptotic form above).
function logI0(z) {
    if (z >= 3.75)
        return z - 0.5 * Math.log(2 * Math.PI * z);
    const t = (z / 3.75) ** 2;
    return Math.log(1 + t * (3.5156229 + t * (3.0899424 + t * (1.2067492 + t * (0.2659732 + t * (0.0360768 + t * 0.0045813))))));
}
// A tone mixed to zero and averaged over `length` samples, once a STEP.
class Mixer {
    constructor(toneHz, length) {
        this.toneHz = toneHz;
        this.length = length;
        this.phase = 0;
        this.at = 0;
        this.sumRe = 0;
        this.sumIm = 0;
        this.re = new Float64Array(length);
        this.im = new Float64Array(length);
    }
    // The mean level after STEP samples from `from` on.
    step(samples, from) {
        const turn = (2 * Math.PI * this.toneHz) / WORK_RATE;
        for (let i = from; i < from + STEP; i++) {
            this.phase += turn;
            const re = samples[i] * Math.cos(this.phase);
            const im = -samples[i] * Math.sin(this.phase);
            this.sumRe += re - this.re[this.at];
            this.sumIm += im - this.im[this.at];
            this.re[this.at] = re;
            this.im[this.at] = im;
            this.at = (this.at + 1) % this.length;
        }
        this.phase %= 2 * Math.PI;
        return Math.hypot(this.sumRe, this.sumIm) / this.length;
    }
}
// From samples to the running sum of the logarithm of "key down against key up"
// (its difference between two steps says how much the time between looks like a mark).
class Evidence {
    constructor(toneHz, dotMs) {
        this.sum = [0]; // after each step
        this.level = [];
        this.noiseThen = []; // the noise at each step
        this.signal = 0;
        const length = Math.round((Math.min(40, Math.max(10, dotMs * FILTER_DOTS)) * WORK_RATE) / 1000);
        this.mixer = new Mixer(toneHz, length);
        this.sides = SIDE_HZ.map((hz) => new Mixer(toneHz + hz, length));
        this.noise = SIDE_HZ.map(() => 0);
        this.weight = Math.min(1, STEP / (length * 0.8));
    }
    set toneHz(hz) {
        this.mixer.toneHz = hz;
        this.sides.forEach((side, i) => (side.toneHz = hz + SIDE_HZ[i]));
    }
    // One step of samples; the evidence follows LOOKAHEAD steps later.
    step(samples, from) {
        this.level.push(this.mixer.step(samples, from));
        const seen = this.level.length;
        const follow = Math.max(1 / seen, 1 / (1.5 * STEPS_PER_S));
        this.sides.forEach((side, i) => {
            this.noise[i] += (side.step(samples, from) ** 2 - this.noise[i]) * follow;
        });
        this.noiseThen.push(Math.min(...this.noise));
        if (seen <= LOOKAHEAD)
            return;
        const at = seen - 1 - LOOKAHEAD;
        // Of each of the two parts; noise that has just stopped was there at this step.
        const noise = Math.max(1e-12, this.noiseThen[at], this.noiseThen[seen - 1]) / 2;
        if (at % 10 === 0) {
            const near = this.level.slice(Math.max(0, at - LEVEL_STEPS), seen).sort((a, b) => a - b);
            const high = near[Math.floor(near.length * 0.88)];
            this.signal = Math.sqrt(Math.max(9 * noise, high * high - noise));
        }
        const a = this.signal;
        const llr = logI0((a * this.level[at]) / noise) - (a * a) / 2 / noise;
        this.sum.push(this.sum[at] + this.weight * Math.max(-LLR_MAX, Math.min(LLR_MAX, llr)));
    }
}
// How well a speed explains the evidence: marks and gaps without the code. Slow
// speeds are tried in longer steps (at least SPEED_DOT_STEPS in a dot).
function speedScore(evidence, from, to, dotMs, charGap) {
    const every = Math.max(1, Math.floor((dotMs * STEPS_PER_S) / 1000 / SPEED_DOT_STEPS));
    const times = timing(dotMs / every, charGap);
    const n = Math.floor((to - from) / every);
    const sum = new Float64Array(n + 1);
    for (let t = 0; t <= n; t++)
        sum[t] = evidence[from + t * every];
    const gap = new Float64Array(n + 1).fill(NONE);
    const mark = new Float64Array(n + 1).fill(NONE);
    gap[0] = 0;
    const marks = [times.dot, times.dash];
    const gaps = [
        [times.element, 0],
        [times.character, CHAR_COST],
        [times.word, WORD_COST],
    ];
    for (let t = 1; t <= n; t++) {
        for (const { from: first, cost } of marks) {
            for (let i = 0, d = first; i < cost.length && d <= t; i++, d++) {
                const v = gap[t - d] + cost[i] + sum[t] - sum[t - d] - MARK_COST;
                if (v > mark[t])
                    mark[t] = v;
            }
        }
        let best = gap[t - 1];
        for (const [{ from: first, cost }, price] of gaps) {
            for (let i = 0, d = first; i < cost.length && d <= t; i++, d++) {
                const v = mark[t - d] + cost[i] - price;
                if (v > best)
                    best = v;
            }
        }
        gap[t] = best;
    }
    return gap[n];
}
// The search itself, a step at a time. Step 0 is a pause between words.
class Search {
    constructor(times) {
        this.times = times;
        this.gap = [new Float64Array(STATES).fill(NONE)]; // best path in a gap after the node
        this.mark = [new Float64Array(STATES).fill(NONE)]; // ... ending with a mark
        this.gapFrom = [new Int32Array(STATES).fill(-1)];
        this.markFrom = [new Int32Array(STATES).fill(-1)];
        // The best character that a mark ending at each step would complete.
        this.ended = [NONE];
        this.endedAs = [0];
        this.gap[0][IDLE] = 0;
    }
    get steps() {
        return this.gap.length - 1;
    }
    // `sum[offset + t]` is the evidence up to step t.
    advance(sum, offset) {
        const t = this.gap.length;
        const gap = new Float64Array(STATES).fill(NONE);
        const mark = new Float64Array(STATES).fill(NONE);
        const gapFrom = new Int32Array(STATES).fill(-1);
        const markFrom = new Int32Array(STATES).fill(-1);
        const { dot, dash, element, character, word } = this.times;
        const now = sum[offset + t];
        for (const [{ from, cost }, next, kind] of [
            [dot, DOT, 0],
            [dash, DASH, 1],
        ]) {
            for (let i = 0, d = from; i < cost.length && d <= t; i++, d++) {
                const before = this.gap[t - d];
                const gain = cost[i] + now - sum[offset + t - d] - MARK_COST;
                for (let s = 0; s < STATES; s++) {
                    const v = before[s] + gain;
                    if (v < FAR)
                        continue;
                    const to = next[s === IDLE ? 0 : s];
                    if (to < 0 || v <= mark[to])
                        continue;
                    mark[to] = v;
                    markFrom[to] = (d * STATES + s) * 2 + kind;
                }
            }
        }
        for (let i = 0, d = element.from; i < element.cost.length && d <= t; i++, d++) {
            const before = this.mark[t - d];
            for (let s = 1; s < NODES; s++) {
                const v = before[s] + element.cost[i];
                if (v > gap[s]) {
                    gap[s] = v;
                    gapFrom[s] = d * STATES + s;
                }
            }
        }
        const ends = (lengths, price, to) => {
            for (let i = 0, d = lengths.from; i < lengths.cost.length && d <= t; i++, d++) {
                const v = this.ended[t - d] + lengths.cost[i] - price;
                if (v <= gap[to])
                    continue;
                gap[to] = v;
                gapFrom[to] = d * STATES + this.endedAs[t - d];
            }
        };
        ends(character, CHAR_COST, 0);
        gap[IDLE] = this.gap[t - 1][IDLE];
        gapFrom[IDLE] = -2; // one more step of the pause
        ends(word, WORD_COST, IDLE);
        let ended = NONE;
        let endedAs = 0;
        for (let s = 1; s < NODES; s++) {
            if (SIGN[s] === null || mark[s] - SIGN_COST[s] <= ended)
                continue;
            ended = mark[s] - SIGN_COST[s];
            endedAs = s;
        }
        this.ended.push(ended);
        this.endedAs.push(endedAs);
        this.gap.push(gap);
        this.mark.push(mark);
        this.gapFrom.push(gapFrom);
        this.markFrom.push(markFrom);
    }
    // The characters of the best path up to now.
    signs() {
        let t = this.steps;
        let state = 0;
        let inMark = false;
        let best = NONE;
        for (let s = 0; s < STATES; s++) {
            if (this.gap[t][s] > best)
                [best, state, inMark] = [this.gap[t][s], s, false];
            if (this.mark[t][s] > best)
                [best, state, inMark] = [this.mark[t][s], s, true];
        }
        const out = [];
        let pause = t; // where the pause that follows ends
        while (t > 0) {
            if (!inMark) {
                const from = this.gapFrom[t][state];
                if (from === -1)
                    break;
                if (from === -2) {
                    t--;
                    continue;
                }
                const before = from % STATES;
                const d = Math.floor(from / STATES);
                if (state === 0 || state === IDLE) {
                    out.unshift({ start: 0, end: t - d, text: SIGN[before] ?? "", gap: pause - (t - d), word: state === IDLE });
                }
                t -= d;
                state = before;
                inMark = true;
            }
            else {
                const from = Math.floor(this.markFrom[t][state] / 2);
                t -= Math.floor(from / STATES);
                state = from % STATES;
                inMark = false;
                pause = t;
                if ((state === 0 || state === IDLE) && out.length > 0)
                    out[0].start = t;
            }
        }
        return out;
    }
}
export class CwReader {
    constructor(tone, wpm = 20) {
        this.tone = tone;
        this.text = "";
        // The last KEPT_S and a little more, from step `first` on; `filled` of them in use.
        this.samples = new Float32Array((KEPT_S + 4) * WORK_RATE);
        this.filled = 0;
        this.first = 0;
        this.evidenceAt = 0; // the step its sum starts at
        this.searchAt = 0; // the step its step 0 is
        this.done = 0; // the text is final up to this step
        this.sinceTick = 0;
        this.sinceSpeed = 0;
        this.charGap = 3; // in dots
        this.gaps = []; // the last gaps between characters and words, in dots
        this.evidenceSteps = 0; // steps given to the evidence
        this.dotMs = 1200 / wpm;
        this.evidence = new Evidence(tone, this.dotMs);
        this.search = new Search(timing(this.dotMs, this.charGap));
    }
    get wpm() {
        return 1200 / this.dotMs;
    }
    get toneHz() {
        return this.tone;
    }
    set toneHz(hz) {
        this.tone = hz;
        this.evidence.toneHz = hz;
    }
    // Samples at WORK_RATE; the characters that became final.
    push(input) {
        const before = this.text.length;
        for (let i = 0; i < input.length; i += WORK_RATE)
            this.take(input.subarray(i, i + WORK_RATE));
        const added = this.text.slice(before);
        this.text = this.text.slice(-TEXT_KEPT);
        return added;
    }
    // At most a second of samples.
    take(input) {
        let step = this.evidenceAt + this.evidenceSteps;
        if (this.filled + input.length > this.samples.length) {
            const spare = step - KEPT_S * STEPS_PER_S - this.first;
            this.samples.copyWithin(0, spare * STEP, this.filled);
            this.filled -= spare * STEP;
            this.first += spare;
        }
        this.samples.set(input, this.filled);
        this.filled += input.length;
        while ((step - this.first + 1) * STEP <= this.filled) {
            this.evidence.step(this.samples, (step - this.first) * STEP);
            this.evidenceSteps++;
            step++;
            this.follow();
            if (++this.sinceTick >= TICK) {
                this.sinceTick = 0;
                this.commit(COMMIT_LAG);
                this.sinceSpeed += TICK;
                if (this.sinceSpeed >= SPEED_EVERY) {
                    this.sinceSpeed = 0;
                    this.findSpeed();
                }
            }
        }
    }
    follow() {
        const { sum } = this.evidence;
        const offset = this.searchAt - this.evidenceAt;
        while (offset + this.search.steps + 1 < sum.length)
            this.search.advance(sum, offset);
    }
    commit(lag) {
        const now = this.search.steps;
        for (const sign of this.search.signs()) {
            const end = this.searchAt + sign.end;
            if (this.searchAt + sign.start < this.done || sign.end > now - lag)
                continue;
            this.text += sign.text + (sign.word ? " " : "");
            this.done = end;
            this.gaps.push(((sign.gap / STEPS_PER_S) * 1000) / this.dotMs);
            if (this.gaps.length > GAPS_KEPT)
                this.gaps.shift();
        }
        // Nothing to read for long: start again, or the search would grow.
        if (now > 6 * STEPS_PER_S)
            this.restart(Math.max(this.done, this.searchAt + now - 3 * STEPS_PER_S));
    }
    findSpeed() {
        const { sum } = this.evidence;
        const to = sum.length - 1;
        const from = Math.max(0, to - SPEED_WINDOW);
        if (to - from < STEPS_PER_S)
            return;
        let best = SPEED_EVIDENCE;
        let found = this.dotMs;
        for (let wpm = WPM_MIN; wpm <= WPM_MAX; wpm *= SPEED_RATIO) {
            const score = speedScore(sum, from, to, 1200 / wpm, this.charGap);
            if (score > best)
                [best, found] = [score, 1200 / wpm];
        }
        const charGap = Math.min(9, Math.max(3, charGapFrom(this.gaps.filter((g) => g > 2 && g < 40), 1, this.charGap)));
        const ratio = Math.max(found / this.dotMs, this.dotMs / found);
        if (ratio < REREAD_RATIO && Math.abs(charGap - this.charGap) < 0.4)
            return;
        this.dotMs = found;
        this.charGap = charGap;
        this.restart(this.done);
    }
    // Reads again from a step on, at the speed known now.
    restart(at) {
        const until = this.evidenceAt + this.evidenceSteps;
        // The evidence starts earlier, to know the levels.
        const lead = Math.max(this.first, Math.min(at, until) - 2 * STEPS_PER_S);
        this.evidence = new Evidence(this.tone, this.dotMs);
        this.evidenceAt = lead;
        this.evidenceSteps = 0;
        while (this.evidenceAt + this.evidenceSteps < until) {
            this.evidence.step(this.samples, (lead + this.evidenceSteps - this.first) * STEP);
            this.evidenceSteps++;
        }
        // A dot after the last final character: the tail of its last mark, longer or
        // shorter through another filter, would be read as one more dot.
        const tail = at === this.done && at > 0 ? Math.round((this.dotMs * STEPS_PER_S) / 1000) : 0;
        this.searchAt = Math.max(lead, Math.min(at + tail, until));
        this.search = new Search(timing(this.dotMs, this.charGap));
        this.follow();
    }
}
// The receive audio, and the reader of the station chosen in it, if any.
export class CwListener {
    constructor(sampleRate = 48000) {
        this.reader = null;
        this.onText = () => { };
        this.gathered = 0;
        this.gatheredCount = 0;
        this.block = new Float32Array(BLOCK);
        this.blockAt = 0;
        this.heard = []; // the last HEARD_S
        this.decimation = Math.max(1, Math.round(sampleRate / WORK_RATE));
    }
    // From now on (and what was heard just before) the station at this tone.
    choose(toneHz, wpm) {
        this.reader = new CwReader(toneHz, wpm);
        for (const block of this.heard)
            this.reader.push(block);
        this.onText();
    }
    // The strongest tone near this one in what was heard, or the same when there
    // is none.
    toneNear(toneHz) {
        const heard = new Float32Array(this.heard.length * BLOCK);
        this.heard.forEach((block, i) => heard.set(block, i * BLOCK));
        const power = new Float64Array(NEAR_FFT / 2);
        for (let at = 0; at + NEAR_FFT <= heard.length; at += NEAR_FFT / 2) {
            const re = new Float32Array(NEAR_FFT);
            const im = new Float32Array(NEAR_FFT);
            for (let i = 0; i < NEAR_FFT; i++)
                re[i] = heard[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NEAR_FFT));
            fft(re, im);
            for (let k = 0; k < power.length; k++)
                power[k] += re[k] ** 2 + im[k] ** 2;
        }
        const bin = WORK_RATE / NEAR_FFT;
        const around = (hz) => [
            Math.max(1, Math.ceil((toneHz - hz) / bin)),
            Math.min(power.length - 1, Math.floor((toneHz + hz) / bin)),
        ];
        const [low, high] = around(NEAR_HZ);
        let best = low;
        for (let k = low; k <= high; k++)
            if (power[k] > power[best])
                best = k;
        const [first, last] = around(6 * NEAR_HZ);
        const sorted = power.slice(first, last + 1).sort();
        return power[best] > NEAR_RATIO * sorted[sorted.length >> 1] ? best * bin : toneHz;
    }
    // No station is read; the audio heard before belongs to another frequency
    // when `forget`.
    leave(forget) {
        this.reader = null;
        if (forget)
            this.heard = [];
        this.onText();
    }
    push(samples) {
        for (const x of samples) {
            this.gathered += x;
            if (++this.gatheredCount < this.decimation)
                continue;
            this.block[this.blockAt++] = this.gathered / this.decimation;
            this.gathered = 0;
            this.gatheredCount = 0;
            if (this.blockAt < BLOCK)
                continue;
            const block = this.block;
            this.block = new Float32Array(BLOCK);
            this.blockAt = 0;
            this.heard.push(block);
            if (this.heard.length > (HEARD_S * WORK_RATE) / BLOCK)
                this.heard.shift();
            if (this.reader !== null && this.reader.push(block) !== "")
                this.onText();
        }
    }
}
