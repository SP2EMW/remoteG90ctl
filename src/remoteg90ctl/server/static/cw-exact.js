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
const TICK = Math.round(0.1 * STEPS_PER_S);
const WPM_MIN = 8;
const WPM_MAX = 50;
const SPEED_RATIO = 1.17; // between the speeds tried, all at the same time
const SPEED_COST = 5; // of another speed after a pause: another station answers
const SPREAD = 0.2; // of the logarithm of a mark's length
const MARK_COST = 3; // against marks made of noise
const CHAR_COST = 0.7;
const WORD_COST = 1.8;
const RARE_COST = 2.5; // signs other than letters, digits, ? / = and +
const LONE_COST = 1; // E and T: a single mark is what noise makes most often
const LLR_MAX = 3.5; // a step
// The filter: FILTER_TIMES means over FILTER_MS, one after another. Short enough
// for the gaps of fast sending, steep enough against a stronger station beside;
// the same for every speed, or they could not be compared.
const FILTER_MS = 12;
const FILTER_TIMES = 3;
const FILTER_LENGTH = Math.round((FILTER_MS * WORK_RATE) / 1000);
const BEAM = 30; // paths this much worse than the best are not followed
const HISTORY = 2048; // steps kept (10 s), a power of two
const SIDE_HZ = [-170, -120, 120, 170]; // the noise is measured there
// What passes the filter from a station beside is measured there too, and taken
// off: when the chosen station pauses, it would be read instead of it.
const LEAK_HZ = [...SIDE_HZ, -50, 50];
const LEAK_MARGIN = 10; // in power: the clicks of its keying, a tone between those places
const LEAK_STEPS = 3; // the clicks last this much longer on both sides
const NONE = -1e9;
const GAPS_KEPT = 24;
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
// From a state, by a mark, to a node: pairs one after another.
const after = (mark) => Int32Array.from([...CODES.keys(), IDLE].flatMap((s) => {
    const to = NODE.get((CODES[s] ?? "") + mark);
    return to === undefined ? [] : [s, to];
}));
const DOT = after(".");
const DASH = after("-");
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
// A tone mixed to zero and filtered, once a STEP.
class Mixer {
    constructor(toneHz) {
        this.toneHz = toneHz;
        this.phase = 0;
        this.at = 0;
        this.means = Array.from({ length: FILTER_TIMES }, () => ({
            re: new Float64Array(FILTER_LENGTH),
            im: new Float64Array(FILTER_LENGTH),
            sumRe: 0,
            sumIm: 0,
        }));
    }
    // The power after these samples.
    step(samples) {
        const turn = (2 * Math.PI * this.toneHz) / WORK_RATE;
        let re = 0;
        let im = 0;
        for (let i = 0; i < samples.length; i++) {
            this.phase += turn;
            re = samples[i] * Math.cos(this.phase);
            im = -samples[i] * Math.sin(this.phase);
            for (const mean of this.means) {
                mean.sumRe += re - mean.re[this.at];
                mean.sumIm += im - mean.im[this.at];
                mean.re[this.at] = re;
                mean.im[this.at] = im;
                re = mean.sumRe / FILTER_LENGTH;
                im = mean.sumIm / FILTER_LENGTH;
            }
            this.at = (this.at + 1) % FILTER_LENGTH;
        }
        this.phase %= 2 * Math.PI;
        return re * re + im * im;
    }
}
// Samples that share the noise of one reading: 1 / the sum of the squares of
// the filter's impulse response.
const FILTER_SPAN = (() => {
    let response = [1];
    for (let n = 0; n < FILTER_TIMES; n++) {
        const next = new Array(response.length + FILTER_LENGTH - 1).fill(0);
        response.forEach((v, i) => {
            for (let k = 0; k < FILTER_LENGTH; k++)
                next[i + k] += v / FILTER_LENGTH;
        });
        response = next;
    }
    return 1 / response.reduce((sum, v) => sum + v * v, 0);
})();
// How much power of a tone `hz` beside passes, at most (the ripples' envelope).
const passes = (hz) => (1 / ((Math.PI * Math.abs(hz) * FILTER_LENGTH) / WORK_RATE)) ** (2 * FILTER_TIMES);
// From samples to the running sum of the logarithm of "key down against key up"
// (its difference between two steps says how much the time between looks like a
// mark). Everything is kept for the last HISTORY steps.
class Evidence {
    constructor(toneHz) {
        this.sum = new Float64Array(HISTORY); // after each step
        this.power = new Float64Array(HISTORY); // at the tone
        this.leak = new Float64Array(HISTORY); // of it, from stations beside
        this.level = new Float64Array(HISTORY); // without that, LEAK_STEPS later
        this.noiseAt = new Float64Array(HISTORY); // the noise at each step
        this.seen = 0; // steps
        this.weight = Math.min(1, STEP / (FILTER_SPAN * 0.8)); // neighbouring steps share the filter
        this.signal = 0;
        this.mixer = new Mixer(toneHz);
        this.beside = LEAK_HZ.map((hz) => ({ hz, mixer: new Mixer(toneHz + hz), passes: LEAK_MARGIN * passes(hz) }));
        this.noise = SIDE_HZ.map(() => 0);
    }
    set toneHz(hz) {
        this.mixer.toneHz = hz;
        for (const side of this.beside)
            side.mixer.toneHz = hz + side.hz;
    }
    // One step of samples; the evidence follows LOOKAHEAD steps later.
    step(samples) {
        const last = this.seen++;
        this.power[last % HISTORY] = this.mixer.step(samples);
        const follow = Math.max(1 / this.seen, 1 / (1.5 * STEPS_PER_S));
        let leak = 0;
        this.beside.forEach((side, i) => {
            const power = side.mixer.step(samples);
            leak = Math.max(leak, power * side.passes);
            if (i < this.noise.length)
                this.noise[i] += (power - this.noise[i]) * follow;
        });
        this.leak[last % HISTORY] = leak;
        this.noiseAt[last % HISTORY] = Math.min(...this.noise);
        const known = last - LEAK_STEPS;
        if (known >= 0) {
            for (let t = Math.max(0, known - LEAK_STEPS); t < last; t++)
                leak = Math.max(leak, this.leak[t % HISTORY]);
            this.level[known % HISTORY] = Math.sqrt(Math.max(0, this.power[known % HISTORY] - leak));
        }
        const at = last - LOOKAHEAD;
        if (at < 0)
            return;
        // Of each of the two parts; noise that has just stopped was there at this step.
        const noise = Math.max(1e-12, this.noiseAt[at % HISTORY], this.noiseAt[last % HISTORY]) / 2;
        if (at % 10 === 0) {
            const from = Math.max(0, at - LEVEL_STEPS);
            const near = Float64Array.from({ length: known + 1 - from }, (_, i) => this.level[(from + i) % HISTORY]).sort();
            const high = near[Math.floor(near.length * 0.88)];
            this.signal = Math.sqrt(Math.max(9 * noise, high * high - noise));
        }
        const a = this.signal;
        const llr = logI0((a * this.level[at % HISTORY]) / noise) - (a * a) / 2 / noise;
        this.sum[(at + 1) % HISTORY] = this.sum[at % HISTORY] + Math.max(-LLR_MAX, Math.min(LLR_MAX, this.weight * llr));
    }
}
// The paths at one speed: the best that is, at each of the last HISTORY steps,
// in a gap after each node, and the best that ends there with a mark.
class Speed {
    constructor(dotMs, times) {
        this.dotMs = dotMs;
        this.times = times;
        this.gap = new Float64Array(HISTORY * STATES).fill(NONE);
        this.mark = new Float64Array(HISTORY * STATES).fill(NONE);
        this.gapFrom = new Int32Array(HISTORY * STATES);
        this.markFrom = new Int32Array(HISTORY * STATES);
        // The best character that a mark ending at each step would complete.
        this.ended = new Float64Array(HISTORY).fill(NONE);
        this.endedAs = new Int32Array(HISTORY);
        // The best of each step's gaps and marks.
        this.bestGap = new Float64Array(HISTORY).fill(NONE);
        this.bestMark = new Float64Array(HISTORY).fill(NONE);
        this.gap[IDLE] = 0;
        this.bestGap[0] = 0;
    }
}
const START = -1; // in gapFrom: the path begins here
const PAUSE = -2; // one more step of the pause; PAUSE - 1 - i: from speed i's pause
// The search itself, a step at a time, at every speed; the speed may change in
// a pause between words. Step 0 is such a pause.
class Search {
    constructor(speeds, sum) {
        this.speeds = speeds;
        this.sum = sum;
        this.steps = 0;
        for (const speed of speeds)
            speed.gapFrom[IDLE] = START;
    }
    advance() {
        const t = ++this.steps;
        const before = ((t - 1) % HISTORY) * STATES + IDLE;
        let pause = 0;
        let best = NONE;
        this.speeds.forEach((speed, i) => {
            if (speed.gap[before] > this.speeds[pause].gap[before])
                pause = i;
            best = Math.max(best, speed.bestGap[(t - 1) % HISTORY], speed.bestMark[(t - 1) % HISTORY]);
        });
        const changed = this.speeds[pause].gap[before] - SPEED_COST;
        for (const speed of this.speeds)
            this.advanceAt(speed, t, changed, PAUSE - 1 - pause, best - BEAM);
    }
    advanceAt(speed, t, changed, changedFrom, least) {
        const { gap, mark, gapFrom, markFrom, ended, endedAs, bestGap, bestMark } = speed;
        const { sum } = this;
        const { dot, dash, element, character, word } = speed.times;
        const row = (t % HISTORY) * STATES;
        gap.fill(NONE, row, row + STATES);
        mark.fill(NONE, row, row + STATES);
        const now = sum[t % HISTORY];
        const marks = (lengths, pairs, kind) => {
            const { from, cost } = lengths;
            for (let i = 0, d = from; i < cost.length && d <= t; i++, d++) {
                const at = (t - d) % HISTORY;
                const gain = cost[i] + now - sum[at] - MARK_COST;
                if (bestGap[at] + gain < least)
                    continue;
                for (let j = 0; j < pairs.length; j += 2) {
                    const s = pairs[j];
                    const to = pairs[j + 1];
                    const v = gap[at * STATES + s] + gain;
                    if (v <= mark[row + to])
                        continue;
                    mark[row + to] = v;
                    markFrom[row + to] = (d * STATES + s) * 2 + kind;
                }
            }
        };
        marks(dot, DOT, 0);
        marks(dash, DASH, 1);
        for (let i = 0, d = element.from; i < element.cost.length && d <= t; i++, d++) {
            if (bestMark[(t - d) % HISTORY] + element.cost[i] < least)
                continue;
            const at = ((t - d) % HISTORY) * STATES;
            for (let s = 1; s < NODES; s++) {
                const v = mark[at + s] + element.cost[i];
                if (v <= gap[row + s])
                    continue;
                gap[row + s] = v;
                gapFrom[row + s] = d * STATES + s;
            }
        }
        const ends = (lengths, price, to) => {
            for (let i = 0, d = lengths.from; i < lengths.cost.length && d <= t; i++, d++) {
                const at = (t - d) % HISTORY;
                const v = ended[at] + lengths.cost[i] - price;
                if (v <= gap[row + to])
                    continue;
                gap[row + to] = v;
                gapFrom[row + to] = d * STATES + endedAs[at];
            }
        };
        ends(character, CHAR_COST, 0);
        const same = gap[((t - 1) % HISTORY) * STATES + IDLE];
        gap[row + IDLE] = Math.max(same, changed);
        gapFrom[row + IDLE] = same >= changed ? PAUSE : changedFrom;
        ends(word, WORD_COST, IDLE);
        let best = NONE;
        let as = 0;
        for (let s = 1; s < NODES; s++) {
            if (SIGN[s] === null || mark[row + s] - SIGN_COST[s] <= best)
                continue;
            best = mark[row + s] - SIGN_COST[s];
            as = s;
        }
        ended[t % HISTORY] = best;
        bestGap[t % HISTORY] = NONE;
        bestMark[t % HISTORY] = NONE;
        for (let s = 0; s < STATES; s++) {
            if (gap[row + s] > bestGap[t % HISTORY])
                bestGap[t % HISTORY] = gap[row + s];
            if (mark[row + s] > bestMark[t % HISTORY])
                bestMark[t % HISTORY] = mark[row + s];
        }
        endedAs[t % HISTORY] = as;
    }
    // The characters of the best path up to now that begin after step `from`.
    signs(from) {
        let t = this.steps;
        const oldest = Math.max(from, t - HISTORY + 1);
        let row = (t % HISTORY) * STATES;
        let speed = this.speeds[0];
        let state = 0;
        let inMark = false;
        let best = NONE;
        for (const one of this.speeds) {
            for (let s = 0; s < STATES; s++) {
                if (one.gap[row + s] > best)
                    [best, speed, state, inMark] = [one.gap[row + s], one, s, false];
                if (one.mark[row + s] > best)
                    [best, speed, state, inMark] = [one.mark[row + s], one, s, true];
            }
        }
        const out = [];
        let pause = t; // where the pause that follows ends
        while (t > oldest) {
            row = (t % HISTORY) * STATES;
            if (inMark) {
                const came = speed.markFrom[row + state] >> 1;
                t -= Math.floor(came / STATES);
                state = came % STATES;
                inMark = false;
                pause = t;
                if ((state === 0 || state === IDLE) && out.length > 0)
                    out[0].start = t;
                continue;
            }
            const came = speed.gapFrom[row + state];
            if (came === START)
                break;
            if (came < 0) {
                if (came < PAUSE)
                    speed = this.speeds[PAUSE - 1 - came];
                t--;
                continue;
            }
            const node = came % STATES;
            t -= Math.floor(came / STATES);
            if (state === 0 || state === IDLE)
                out.unshift({ start: 0, end: t, node, gap: pause - t, word: state === IDLE });
            state = node;
            inMark = true;
        }
        return out;
    }
}
export class CwReader {
    constructor(tone) {
        this.tone = tone;
        this.text = "";
        this.left = new Float32Array(STEP); // samples short of a step
        this.leftCount = 0;
        this.speeds = [];
        this.seen = 0; // steps
        this.done = 0; // the text is final up to this step
        this.dotMs = 60; // of the last characters
        this.charGap = 3; // in dots
        this.gaps = []; // the last gaps between characters and words, in dots
        this.evidence = new Evidence(tone);
        for (let wpm = WPM_MIN; wpm <= WPM_MAX; wpm *= SPEED_RATIO) {
            this.speeds.push(new Speed(1200 / wpm, timing(1200 / wpm, this.charGap)));
        }
        this.search = new Search(this.speeds, this.evidence.sum);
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
        for (const x of input) {
            this.left[this.leftCount++] = x;
            if (this.leftCount < STEP)
                continue;
            this.leftCount = 0;
            this.evidence.step(this.left);
            if (++this.seen > LOOKAHEAD)
                this.search.advance();
            if (this.seen % TICK === 0)
                this.commit();
        }
        const added = this.text.slice(before);
        this.text = this.text.slice(-TEXT_KEPT);
        return added;
    }
    commit() {
        for (const sign of this.search.signs(this.done)) {
            if (sign.start < this.done || sign.end > this.search.steps - COMMIT_LAG)
                continue;
            this.text += (SIGN[sign.node] ?? "") + (sign.word ? " " : "");
            this.done = sign.end;
            const code = CODES[sign.node];
            const dots = [...code].reduce((n, element) => n + (element === "-" ? 4 : 2), -1);
            const dotMs = ((sign.end - sign.start) * 1000) / STEPS_PER_S / dots;
            const off = Math.abs(Math.log(dotMs / this.dotMs));
            if (code.length > 1)
                this.dotMs += (dotMs - this.dotMs) * (off > 0.2 ? 0.6 : 0.2);
            this.gaps.push(((sign.gap / STEPS_PER_S) * 1000) / this.dotMs);
            if (this.gaps.length > GAPS_KEPT)
                this.gaps.shift();
            this.learnGap();
        }
    }
    learnGap() {
        const gaps = this.gaps.filter((g) => g > 2 && g < 40);
        const charGap = Math.min(9, Math.max(3, charGapFrom(gaps, 1, this.charGap)));
        if (Math.abs(charGap - this.charGap) < 0.4)
            return;
        this.charGap = charGap;
        for (const speed of this.speeds)
            speed.times = timing(speed.dotMs, charGap);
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
    choose(toneHz) {
        this.reader = new CwReader(toneHz);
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
