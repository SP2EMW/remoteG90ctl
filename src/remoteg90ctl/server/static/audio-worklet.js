// SPDX-License-Identifier: GPL-3.0-or-later
//
// Plays received audio from a ring buffer (stage 3). Playback starts once
// the target is in (100-200 ms, adaptive); the buffer is held near
// that level by dropping or repeating a sample now and then, which follows the
// small difference between the radio's and the browser's clocks and takes
// what is left over after jitter out of the buffer. Idea from
// no-sdr (MIT, ideas only), see docs/third-party.md.
import { RxDsp } from "./rxdsp.js";
import { NoiseGate } from "./txdsp.js";
const CAPACITY = 2 * 48000;
// The buffer's target adapts (latency budget, 2026-11-21): it starts at
// TARGET_MIN, grows after each underrun up to TARGET_MAX, and after
// CALM_QUANTA without one shrinks by SHRINK_STEP every SHRINK_QUANTA (audio
// review 2026-12-23, owner's decision 2026-12-27; it was once a minute, a
// quarter of an hour from 250 to 100 ms). Up to TARGET_SLOW it grows by
// TARGET_STEP, above it by TARGET_STEP_SLOW (owner's choice 2026-11-23: in the
// evenings the buffer sat at 190-215/200 ms and the audio kept running out).
// The page's "buffer" sets both (owner's decision 2026-12-21); these until then.
const TARGET_MIN = 4800; // 100 ms at 48 kHz (owner's choice 2026-11-21, was 80)
const TARGET_MAX = 12000; // 250 ms (owner's choice 2026-11-23, was 200)
const TARGET_SLOW = 9600; // 200 ms
const TARGET_STEP = 960; // 20 ms
const TARGET_STEP_SLOW = 240; // 5 ms
const CALM_QUANTA = Math.round((60 * 48000) / 128); // a minute
const SHRINK_QUANTA = Math.round((5 * 48000) / 128); // 5 s
const SHRINK_STEP = 480; // 10 ms
// After a stall of the link (LTE, a relay) the audio arrives in a burst (note
// #189, 2026-11-18). Above the limit it goes back to the target at once, the
// old and the new place crossfaded over one quantum (no click). The page sets
// the limit so that the whole delay stays within its budget (audio.ts);
// until then 200 ms.
const LIMIT_DEFAULT = 9600;
const LIMIT_ABOVE_TARGET = 1920; // never closer to the target than 40 ms
// The audio fades out as the buffer runs empty and in when it goes on: cut
// within a wave it clicked (audio review 2026-12-23).
const FADE_OUT = 720; // 15 ms at 48 kHz
const FADE_IN = 240; // 5 ms
const SKIP_ABOVE_TARGET = 960; // 20 ms: one audio frame, as they arrive
const REPORT_EVERY = 64; // quanta of 128 samples: about 0.17 s
// The target after an underrun: TARGET_STEP up to TARGET_SLOW, then
// TARGET_STEP_SLOW, never above the most (TARGET_MAX unless the page set one).
export function nextTarget(target, most = TARGET_MAX) {
    const step = target < TARGET_SLOW ? TARGET_STEP : TARGET_STEP_SLOW;
    return Math.max(target, Math.min(most, target + step));
}
class RxPlayer extends AudioWorkletProcessor {
    constructor() {
        super();
        this.ring = new Float32Array(CAPACITY);
        this.read = 0;
        this.write = 0;
        this.buffered = 0;
        this.playing = false;
        this.gain = 0;
        this.quanta = 0;
        this.underruns = 0;
        this.catchUps = 0;
        this.target = TARGET_MIN;
        this.targetMin = TARGET_MIN;
        this.targetMax = TARGET_MAX;
        this.limit = LIMIT_DEFAULT;
        this.calm = 0;
        // Samples played since the start, and where the last underrun began: the
        // gaps ended since the last report, in ms, go to the page (rx_audio_gap).
        this.played = 0;
        this.gapFrom = null;
        this.gaps = [];
        this.port.onmessage = (e) => {
            const data = e.data;
            if (data.type === "buffer" && typeof data.min === "number" && typeof data.max === "number") {
                // A new buffer starts anew at its start.
                this.targetMin = Math.max(0, Math.min(CAPACITY / 2, Math.round(data.min)));
                this.targetMax = Math.max(this.targetMin, Math.min(CAPACITY / 2, Math.round(data.max)));
                this.target = this.targetMin;
            }
            else if (data.type === "limit" && typeof data.limit === "number") {
                this.limit = Math.max(0, Math.min(CAPACITY, Math.round(data.limit)));
            }
            else if (data.type === "flush") {
                this.read = this.write = this.buffered = 0;
                this.playing = false;
                this.gain = 0;
                this.gapFrom = null; // a retune is no gap
            }
            else if (data.type === "push" && data.samples !== undefined) {
                this.push(data.samples);
            }
        };
    }
    push(samples) {
        for (let i = 0; i < samples.length; i++) {
            if (this.buffered === CAPACITY) {
                this.read = (this.read + 1) % CAPACITY; // full: drop the oldest
                this.buffered--;
            }
            this.ring[this.write] = samples[i];
            this.write = (this.write + 1) % CAPACITY;
            this.buffered++;
        }
    }
    // The next sample's gain, with `left` samples in the buffer.
    fade(left) {
        this.gain = Math.min(1, left / FADE_OUT, this.gain + 1 / FADE_IN);
        return this.gain;
    }
    // Drop the oldest audio down to the target: this quantum fades from where
    // playback was to the new place.
    catchUp(out) {
        const n = out.length;
        const jump = this.buffered - this.target;
        const from = this.read;
        const to = (this.read + jump) % CAPACITY;
        for (let i = 0; i < n; i++) {
            const k = (i + 1) / n;
            const sample = this.ring[(from + i) % CAPACITY] * (1 - k) + this.ring[(to + i) % CAPACITY] * k;
            out[i] = sample * this.fade(this.buffered - i);
        }
        this.read = (to + n) % CAPACITY;
        this.buffered -= jump + n;
        this.catchUps++;
    }
    process(_inputs, outputs) {
        const out = outputs[0][0];
        if (!this.playing && this.buffered >= this.target) {
            this.playing = true;
            if (this.gapFrom !== null)
                this.gaps.push(((this.played - this.gapFrom) / sampleRate) * 1000);
            this.gapFrom = null;
        }
        if (++this.calm > CALM_QUANTA && this.target > this.targetMin) {
            this.target = Math.max(this.targetMin, this.target - SHRINK_STEP);
            this.calm = CALM_QUANTA - SHRINK_QUANTA; // the next step in 5 s
        }
        const catchUp = Math.max(this.limit, this.target + LIMIT_ABOVE_TARGET);
        if (this.playing && this.buffered > catchUp + out.length) {
            this.catchUp(out);
        }
        else if (this.playing) {
            // More than SKIP_ABOVE_TARGET over the target: skip one sample (0.8%
            // faster, not heard), so that audio left over after jitter leaves the
            // buffer in seconds: 100 ms in about 13 s (owner's choice 2026-12-07;
            // before, only above twice the target). Below half of it: repeat one.
            const skip = this.buffered > this.target + SKIP_ABOVE_TARGET ? 1 : 0;
            const hold = this.buffered < this.target / 2 ? 1 : 0;
            this.read = (this.read + skip) % CAPACITY;
            this.buffered -= skip;
            for (let i = 0; i < out.length; i++) {
                if (this.buffered === 0) {
                    this.gain = 0;
                    this.playing = false; // underrun: wait for the buffer to fill again
                    this.underruns++;
                    this.gapFrom = this.played + i;
                    this.target = nextTarget(this.target, this.targetMax);
                    this.calm = 0;
                    out.fill(0, i);
                    break;
                }
                out[i] = this.ring[this.read] * this.fade(this.buffered);
                if (!(hold && i === 0)) {
                    this.read = (this.read + 1) % CAPACITY;
                    this.buffered--;
                }
            }
        }
        else {
            out.fill(0);
        }
        for (let ch = 1; ch < outputs[0].length; ch++)
            outputs[0][ch].set(out);
        this.played += out.length;
        if (++this.quanta % REPORT_EVERY === 0) {
            this.port.postMessage({
                bufferedMs: (this.buffered / sampleRate) * 1000,
                underruns: this.underruns,
                targetMs: (this.target / sampleRate) * 1000,
                gaps: this.gaps,
            });
            this.gaps = [];
        }
        return true;
    }
}
registerProcessor("rx-player", RxPlayer);
// Microphone capture for transmitting (stage 4): 20 ms chunks (960 samples at
// 48 kHz) with their peak level, posted to the page, which encodes and sends
// them only while it holds a transmit lease.
const CHUNK = 960;
class TxCapture extends AudioWorkletProcessor {
    constructor() {
        super(...arguments);
        this.chunk = new Float32Array(CHUNK);
        this.filled = 0;
    }
    process(inputs) {
        const input = inputs[0]?.[0];
        if (input === undefined)
            return true;
        for (let i = 0; i < input.length; i++) {
            this.chunk[this.filled++] = input[i];
            if (this.filled === CHUNK) {
                let peak = 0;
                for (const v of this.chunk)
                    peak = Math.max(peak, Math.abs(v));
                const samples = this.chunk;
                this.port.postMessage({ samples, peak }, [samples.buffer]);
                this.chunk = new Float32Array(CHUNK);
                this.filled = 0;
            }
        }
        return true;
    }
}
registerProcessor("tx-capture", TxCapture);
// Receive audio processing (stage 8): automatic notch and noise reduction
// (rxdsp.ts), configured by the page; the filters around it are Web Audio nodes.
class RxDspProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.dsp = new RxDsp();
        this.port.onmessage = (e) => this.dsp.configure(e.data);
    }
    process(inputs, outputs) {
        const input = inputs[0]?.[0];
        const out = outputs[0][0];
        if (input === undefined) {
            out.fill(0);
            return true;
        }
        out.set(input);
        this.dsp.process(out);
        return true;
    }
}
registerProcessor("rx-dsp", RxDspProcessor);
// Tap of what is heard, after the processing and before the volume, for the
// Record button of Receive audio (owner's order 2026-12-03): posts each block
// to the page. No output: nothing goes on from here.
class RxTap extends AudioWorkletProcessor {
    process(inputs) {
        const input = inputs[0]?.[0];
        if (input !== undefined)
            this.port.postMessage(input.slice());
        return true;
    }
}
registerProcessor("rx-tap", RxTap);
// Noise gate of the transmit chain (stage 8), before the compressor.
class TxGate extends AudioWorkletProcessor {
    constructor() {
        super();
        this.gate = new NoiseGate(sampleRate);
        this.port.onmessage = (e) => {
            const data = e.data;
            this.gate.enabled = data.enabled;
            this.gate.setThresholdDb(data.thresholdDb);
        };
    }
    process(inputs, outputs) {
        const input = inputs[0]?.[0];
        const out = outputs[0][0];
        if (input === undefined) {
            out.fill(0);
            return true;
        }
        out.set(input);
        this.gate.process(out);
        return true;
    }
}
registerProcessor("tx-gate", TxGate);
