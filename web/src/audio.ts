// SPDX-License-Identifier: GPL-3.0-or-later
//
// Receive audio in the browser (stage 3): binary frames from the server
// (type 0x02: raw PCM or Opus, 20 ms, 48 kHz mono), Opus decoded with the
// browser's WebCodecs (owner's choice: no WebAssembly decoder), played by the
// "rx-player" AudioWorklet with a 150 ms buffer.

import { BUTTERWORTH_Q_DB, SHARP_DELAY, SHARP_TAPS, sharpBand } from "./band-filter.js";
import { GapLog, type GapReport } from "./audio-gaps.js";
import { type ClockFrame, FRAME_CLOCK, parseClock } from "./ft8.js";
import { type RxDspSettings, rxDspLatency } from "./rxdsp.js";
import { EQ_BANDS, EQ_Q, TX_DSP_DEFAULTS, type TxDspSettings, txDspLatencyMs } from "./txdsp.js";

// A fresh copy of the worklet each time an audio context opens: a copy kept
// by the browser from before an update ran the old receive buffer for hours
// (owner's report 2026-11-18). About 10 kB once per start of listening.
const WORKLET_URL = (): string => `/static/audio-worklet.js?t=${Date.now()}`;

export const FRAME_AUDIO = 0x02;
// Several frames in one message ("fewer packets", owner's decision 2026-12-21):
// u8 type, u8 count, u16 0, then per frame a u16 length (little-endian) and
// the frame. A malformed one yields the frames before the fault.
export const FRAME_BUNDLE = 0x05;
const BUNDLE_HEADER_BYTES = 4;
export function unbundle(buffer: ArrayBuffer): ArrayBuffer[] {
  const view = new DataView(buffer);
  if (buffer.byteLength < BUNDLE_HEADER_BYTES || view.getUint8(0) !== FRAME_BUNDLE) return [];
  const frames: ArrayBuffer[] = [];
  let at = BUNDLE_HEADER_BYTES;
  for (let i = view.getUint8(1); i > 0 && at + 2 <= buffer.byteLength; i--) {
    const length = view.getUint16(at, true);
    if (at + 2 + length > buffer.byteLength) break;
    frames.push(buffer.slice(at + 2, at + 2 + length));
    at += 2 + length;
  }
  return frames;
}
const HEADER_BYTES = 8;
const CODEC_RAW = 0;
const SAMPLE_RATE = 48000;

// Receive chain (stage 8, D49): player -> band-pass (in the sideband modes the
// sharp one, else two 2nd-order high-pass and two low-pass sections,
// 24 dB/octave, Butterworth: band-filter.ts) -> manual notch -> "rx-dsp"
// (automatic notch, noise reduction) -> analyser (the page's audio spectrum) ->
// volume. The band follows the passband sliders under the waterfall.
// A new sharp filter takes over once it is filled, and fades in; the next change
// waits for that (a slider being dragged).
const FILTER_FILL_S = SHARP_TAPS / SAMPLE_RATE;
const FILTER_FADE_S = 0.01;
const FILTER_EVERY_MS = 100;
const CHUNK_SAMPLES = 960; // 20 ms, as posted by the "tx-capture" worklet
// A recorded call is at most this long (owner's decision 2026-11-09).
export const MAX_RECORDING_S = 15;
const NOTCH_Q = 12;
// The page reads the spectra 15 times a second (it was 60): 0.6 ** 4 keeps the
// trace's former reaction time.
const SPECTRUM_SMOOTHING = 0.13;

// The server's numbers of the Opus frames given to the decoder, in order, so
// that each decoded frame keeps its own. The decoder's own timestamps cannot
// be used: Chrome takes only the first chunk's and counts on by 20 ms, so a
// new subscription (numbered from 0 again) or a frame lost on the way moved
// the audio against the server's clock frames for good, and FT8/FT4 decoding
// stopped (the receiver drops audio far from the clock).
export class FrameNumbers {
  private readonly queue: number[] = [];
  static readonly MAX_PENDING = 50; // 1 s of frames: more means the decoder lost some

  given(seq: number): void {
    this.queue.push(seq);
    if (this.queue.length > FrameNumbers.MAX_PENDING) this.queue.shift();
  }

  // The number of the frame the decoder put out now; null if none is known.
  decoded(): number | null {
    return this.queue.shift() ?? null;
  }

  clear(): void {
    this.queue.length = 0;
  }
}

// Receive: the whole delay from the radio to the speaker kept within this
// (owner's decision 2026-11-21: 250 ms; 2026-11-23: 350 ms, with the playback
// buffer allowed up to 250 ms); the link's usual delay is its smallest in the
// last AGE_WINDOW_MS.
// With the page's "buffer" (owner's decision 2026-12-21) the budget is its most
// plus BUDGET_ABOVE_BUFFER_MS (350 for the default 250).
const BUDGET_ABOVE_BUFFER_MS = 100;
const AGE_WINDOW_MS = 5000;

export interface RxStats {
  bufferedMs: number;
  targetMs: number;
  underruns: number;
  latencyMs: number | null;
}

// Samples that are no sound (not a number, infinite or absurdly large) become
// silence. The filters of RTTY, CW and the listening keep their last results:
// one such sample would stay in them and silence them for good (interface
// review 2026-12-19, N1). Only a fault in the browser's Opus decoder could
// give one. Decoded sound may go a little over 1.
const LOUDEST_SAMPLE = 100;
export function silenceBad(samples: Float32Array): void {
  for (let i = 0; i < samples.length; i++) if (!(Math.abs(samples[i]) < LOUDEST_SAMPLE)) samples[i] = 0;
}

export class RxAudio {
  private readonly numbers = new FrameNumbers();
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  private decoder: AudioDecoder | null = null;
  private volume = 0.8;
  private highPass: BiquadFilterNode[] = [];
  private lowPass: BiquadFilterNode[] = [];
  // Both band-passes run into `filtered`, each through its gate: one is open.
  private softGate: GainNode | null = null;
  private filtered: GainNode | null = null;
  private filter: { key: string; gate: GainNode; sharp: ConvolverNode | null } | null = null; // the open one
  private filterTimer: number | null = null; // runs while a change is under way
  private sharp = false;
  private notchFilter: BiquadFilterNode | null = null;
  private dspNode: AudioWorkletNode | null = null;
  // Graphic equaliser of what is heard, dB per band of EQ_BANDS (no delay).
  private eqNodes: BiquadFilterNode[] = [];
  private eqGains: number[] = EQ_BANDS.map(() => 0);
  analyser: AnalyserNode | null = null;
  // The Record button's tap (after the processing, before the volume).
  private recordTap: AudioWorkletNode | null = null;
  private band: [number, number] | null = null;
  private notchHz: number | null = null;
  private dsp: RxDspSettings = { anf: false, nr: "off", level: 0.5 };
  // FT8/FT4 on: the automatic notch would take out the signals (AGENTS.md stage 8).
  private digital = false;
  // The FT8/FT4 receiver's tap on the audio: whatever it does, playback goes on
  // (a fault there once silenced the listening for good).
  private tap(seq: number, samples: Float32Array): void {
    for (const listener of [this.onPcm, this.onRttyPcm, this.onCwPcm, this.onSstvPcm, this.onPskPcm, this.onOliviaPcm]) {
      if (listener === null) continue;
      try {
        listener(seq, samples.slice());
      } catch (err) {
        console.warn("audio tap:", err);
      }
    }
  }
  // Called with the playback buffer, its target and the underrun count, and
  // the whole delay from the radio to the speaker (null until the server's
  // clock frames date the audio).
  onStats: (stats: RxStats) => void = () => {};
  // The gaps in the audio, at most every GAP_REPORT_EVERY_MS, for the server's log.
  onGaps: (report: GapReport) => void = () => {};
  private readonly gapLog = new GapLog();
  // The playback buffer's start and most, ms (the page's "buffer").
  private buffer = { startMs: 100, maxMs: 250 };
  // Latency budget (2026-11-21): the age of each frame on arrival, from the
  // server's clock frames (both clocks set by NTP: tens of ms of error).
  private clock: ClockFrame | null = null;
  private ages: { at: number; ms: number }[] = [];
  private lastAgeMs: number | null = null;
  // Decoded audio as it arrived, before any processing (FT8/FT4, stage 6), and
  // the server's clock frames that date it.
  onPcm: ((seq: number, samples: Float32Array) => void) | null = null;
  // The same for RTTY reception (D61), which may run beside FT8/FT4.
  onRttyPcm: ((seq: number, samples: Float32Array) => void) | null = null;
  // And for reading CW (D62).
  onCwPcm: ((seq: number, samples: Float32Array) => void) | null = null;
  // And for SSTV pictures (D60).
  onSstvPcm: ((seq: number, samples: Float32Array) => void) | null = null;
  // And for PSK (D75).
  onPskPcm: ((seq: number, samples: Float32Array) => void) | null = null;
  // And for Olivia (D78).
  onOliviaPcm: ((seq: number, samples: Float32Array) => void) | null = null;
  onClock: (clock: ClockFrame) => void = () => {};

  static supported(): boolean {
    return typeof AudioDecoder !== "undefined" && typeof AudioWorkletNode !== "undefined";
  }

  // From a click: browsers let the sound out only after a user gesture (`waiting`).
  async start(): Promise<void> {
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
    await context.audioWorklet.addModule(WORKLET_URL());
    const node = new AudioWorkletNode(context, "rx-player", { outputChannelCount: [1] });
    node.port.onmessage = (e: MessageEvent) => {
      const data = e.data as { bufferedMs: number; underruns: number; targetMs: number; gaps: number[] };
      this.report(data.bufferedMs, data.underruns, data.targetMs, data.gaps);
    };
    const gain = context.createGain();
    gain.gain.value = this.volume;
    this.highPass = BUTTERWORTH_Q_DB.map((q) => new BiquadFilterNode(context, { type: "highpass", Q: q }));
    this.lowPass = BUTTERWORTH_Q_DB.map((q) => new BiquadFilterNode(context, { type: "lowpass", Q: q }));
    this.notchFilter = new BiquadFilterNode(context, { type: "allpass" });
    this.dspNode = new AudioWorkletNode(context, "rx-dsp", { outputChannelCount: [1] });
    this.eqNodes = EQ_BANDS.map((hz) => new BiquadFilterNode(context, { type: "peaking", frequency: hz, Q: EQ_Q }));
    this.analyser = new AnalyserNode(context, { fftSize: 4096, smoothingTimeConstant: SPECTRUM_SMOOTHING });
    this.softGate = new GainNode(context, { gain: 0 });
    this.filtered = new GainNode(context);
    let last: AudioNode = node;
    for (const stage of [
      ...this.highPass,
      ...this.lowPass,
      this.softGate,
      this.filtered,
      this.notchFilter,
      this.dspNode,
      ...this.eqNodes,
      this.analyser,
    ]) {
      last = last.connect(stage);
    }
    last.connect(gain).connect(context.destination);
    const decoder = new AudioDecoder({
      output: (data: AudioData) => {
        const samples = new Float32Array(data.numberOfFrames);
        data.copyTo(samples, { planeIndex: 0, format: "f32-planar" });
        silenceBad(samples);
        const seq = this.numbers.decoded() ?? Math.round(data.timestamp / 20000);
        data.close();
        this.dated(seq);
        this.tap(seq, samples);
        // Silent until a click (see `waiting`): nothing is stored up meanwhile.
        if (context.state !== "suspended") node.port.postMessage({ type: "push", samples }, [samples.buffer]);
      },
      error: (e: DOMException) => console.warn("audio decoder:", e.message),
    });
    decoder.configure({ codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1 });
    this.context = context;
    this.node = node;
    this.sendBuffer();
    this.gain = gain;
    this.decoder = decoder;
    this.apply();
  }

  // Audio band in Hz (null: no filter), from the passband sliders; `sharp`: with
  // steep edges (the sideband modes).
  setBand(band: [number, number] | null, sharp: boolean): void {
    this.band = band;
    this.sharp = sharp && band !== null;
    this.apply();
  }

  // Manual notch frequency in Hz, or null.
  setNotch(hz: number | null): void {
    this.notchHz = hz;
    this.apply();
  }

  setDsp(settings: RxDspSettings): void {
    this.dsp = settings;
    this.apply();
  }

  // dB per band of EQ_BANDS.
  setEq(gains: number[]): void {
    this.eqGains = [...gains];
    this.apply();
  }

  get digitalOn(): boolean {
    return this.digital;
  }

  setDigital(on: boolean): void {
    this.digital = on;
    this.apply();
  }

  // RTTY, PSK, Olivia, SSTV and CW decoding hold the automatic notch off as FT8/FT4 does (AGENTS.md
  // stage 8: it would take out the signals); each window by its own name.
  private anfHeld = new Set<string>();

  holdAnfOff(who: string, on: boolean): void {
    if (on) this.anfHeld.add(who);
    else this.anfHeld.delete(who);
    this.apply();
  }

  // Added by the processing (not the playback buffer), in ms.
  get dspLatencyMs(): number {
    return ((rxDspLatency(this.dsp) + (this.sharp ? SHARP_DELAY : 0)) / SAMPLE_RATE) * 1000;
  }

  // Opens the band-pass wanted now and closes the one before.
  private changeFilter(): void {
    const { context, node, softGate, filtered, filter: before } = this;
    if (context === null || node === null || softGate === null || filtered === null) return;
    const band = this.sharp ? this.band : null;
    const key = band === null ? "" : band.join(" ");
    if (key === before?.key || this.filterTimer !== null) return;
    let gate = softGate;
    let sharp: ConvolverNode | null = null;
    if (band !== null) {
      const buffer = new AudioBuffer({ length: SHARP_TAPS, sampleRate: SAMPLE_RATE });
      buffer.copyToChannel(sharpBand(band[0], band[1], SAMPLE_RATE), 0);
      sharp = new ConvolverNode(context, { buffer, disableNormalization: true });
      gate = new GainNode(context, { gain: 0 });
      node.connect(sharp).connect(gate).connect(filtered);
    }
    this.filter = { key, gate, sharp };
    if (before === null) {
      gate.gain.value = 1;
      return;
    }
    const from = context.currentTime + FILTER_FILL_S;
    for (const [param, start, end] of [[gate.gain, 0, 1], [before.gate.gain, 1, 0]] as const) {
      param.setValueAtTime(start, from);
      param.linearRampToValueAtTime(end, from + FILTER_FADE_S);
    }
    this.filterTimer = window.setTimeout(() => {
      this.filterTimer = null;
      if (before.sharp !== null) {
        node.disconnect(before.sharp);
        before.gate.disconnect();
      }
      this.changeFilter(); // the band may have moved on meanwhile
    }, FILTER_EVERY_MS);
  }

  private apply(): void {
    this.changeFilter();
    const time = this.context?.currentTime ?? 0;
    const [low, high] = this.band ?? [0, SAMPLE_RATE / 2];
    for (const f of this.highPass) f.frequency.setValueAtTime(Math.max(10, low), time);
    for (const f of this.lowPass) f.frequency.setValueAtTime(Math.min(SAMPLE_RATE / 2 - 100, high), time);
    if (this.notchFilter !== null) {
      this.notchFilter.type = this.notchHz === null ? "allpass" : "notch";
      this.notchFilter.frequency.setValueAtTime(this.notchHz ?? 1000, time);
      this.notchFilter.Q.setValueAtTime(NOTCH_Q, time);
    }
    this.eqNodes.forEach((f, i) => f.gain.setValueAtTime(this.eqGains[i] ?? 0, time));
    this.dspNode?.port.postMessage({ ...this.dsp, anf: this.dsp.anf && !this.digital && this.anfHeld.size === 0 });
  }

  // Calls back with each block of what is heard (48 kHz), after the
  // processing and before the volume, until stopRecording() or stop().
  startRecording(onSamples: (samples: Float32Array) => void): void {
    if (this.context === null || this.analyser === null) return;
    this.stopRecording();
    const tap = new AudioWorkletNode(this.context, "rx-tap", { numberOfInputs: 1, numberOfOutputs: 0 });
    tap.port.onmessage = (e: MessageEvent) => onSamples(e.data as Float32Array);
    this.analyser.connect(tap);
    this.recordTap = tap;
  }

  stopRecording(): void {
    if (this.recordTap === null) return;
    this.recordTap.port.onmessage = null;
    this.analyser?.disconnect(this.recordTap);
    this.recordTap = null;
  }

  stop(): void {
    this.stopRecording();
    if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
    this.filterTimer = null;
    this.softGate = this.filtered = this.filter = null;
    if (this.decoder !== null && this.decoder.state !== "closed") this.decoder.close();
    void this.context?.close();
    this.context = this.node = this.gain = this.decoder = null;
    this.notchFilter = this.dspNode = this.analyser = null;
    this.highPass = this.lowPass = this.eqNodes = [];
  }

  get running(): boolean {
    return this.context !== null;
  }

  // Started without a user gesture: the browser keeps the sound back until one.
  // The decoders are fed all the same (`tap`).
  get waiting(): boolean {
    return this.context?.state === "suspended" && navigator.userActivation?.hasBeenActive !== true;
  }

  // From a user gesture: lets the sound out.
  async wake(): Promise<void> {
    if (this.context?.state === "suspended") await this.context.resume();
  }

  setVolume(volume: number): void {
    this.volume = volume;
    if (this.gain !== null) this.gain.gain.value = volume;
  }

  // A new subscription: the server numbers its frames from 0 again, and frames
  // of the old one still in the decoder must not come out with new numbers.
  newStream(): void {
    this.numbers.clear();
    const decoder = this.decoder;
    if (decoder !== null && decoder.state === "configured") {
      decoder.reset();
      decoder.configure({ codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1 });
    }
  }

  // The age of frame `seq` now: the end of its audio on the server's clock.
  private dated(seq: number): void {
    const clock = this.clock;
    if (clock === null || clock.synchronized === false) return;
    const ms = Date.now() - (clock.utcMs + (seq - clock.seq + 1) * 20);
    if (!Number.isFinite(ms) || Math.abs(ms) > 60_000) return;
    const now = performance.now();
    this.lastAgeMs = ms;
    this.ages.push({ at: now, ms });
    while (this.ages.length > 0 && now - this.ages[0].at > AGE_WINDOW_MS) this.ages.shift();
  }

  // The stats for the page, and the worklet's limit: the buffer may hold what
  // is left of the 250 ms after the link's usual delay and the output's.
  private report(bufferedMs: number, underruns: number, targetMs: number, gaps: number[]): void {
    const outMs = this.outputLatencyMs();
    let latencyMs: number | null = null;
    if (this.lastAgeMs !== null && this.ages.length > 0) {
      latencyMs = this.lastAgeMs + bufferedMs + outMs;
      const usual = Math.min(...this.ages.map((a) => a.ms));
      const limitMs = this.buffer.maxMs + BUDGET_ABOVE_BUFFER_MS - Math.max(0, usual) - outMs;
      this.node?.port.postMessage({ type: "limit", limit: (Math.max(0, limitMs) / 1000) * SAMPLE_RATE });
    }
    this.onStats({ bufferedMs, targetMs, underruns, latencyMs });
    this.gapLog.add(gaps, targetMs, latencyMs);
    const gapReport = this.gapLog.take(performance.now());
    if (gapReport !== null) this.onGaps(gapReport);
  }

  private outputLatencyMs(): number {
    const context = this.context;
    if (context === null) return 0;
    const out = (context as AudioContext & { outputLatency?: number }).outputLatency ?? 0;
    return (context.baseLatency + out) * 1000;
  }

  // The playback buffer's start and most, ms; at once while listening.
  setBuffer(startMs: number, maxMs: number): void {
    this.buffer = { startMs, maxMs };
    this.sendBuffer();
  }

  private sendBuffer(): void {
    const samples = (ms: number): number => (ms / 1000) * SAMPLE_RATE;
    this.node?.port.postMessage({ type: "buffer", min: samples(this.buffer.startMs), max: samples(this.buffer.maxMs) });
  }

  // Forget buffered audio (after retuning, so the old frequency is not heard).
  flush(): void {
    this.node?.port.postMessage({ type: "flush" });
  }

  handle(buffer: ArrayBuffer): void {
    if (this.node === null || buffer.byteLength < HEADER_BYTES) return;
    const view = new DataView(buffer);
    if (view.getUint8(0) === FRAME_CLOCK) {
      const clock = parseClock(buffer);
      if (clock !== null) {
        this.clock = clock;
        this.onClock(clock);
      }
      return;
    }
    if (view.getUint8(0) !== FRAME_AUDIO) return;
    const codec = view.getUint8(1);
    const seq = view.getUint32(4, true);
    const payload = new Uint8Array(buffer, HEADER_BYTES);
    if (codec === CODEC_RAW) {
      const pcm = new Int16Array(buffer.slice(HEADER_BYTES));
      const samples = Float32Array.from(pcm, (v) => v / 32768);
      this.dated(seq);
      this.tap(seq, samples);
      this.node.port.postMessage({ type: "push", samples }, [samples.buffer]);
    } else if (this.decoder !== null && this.decoder.state === "configured") {
      this.numbers.given(seq);
      this.decoder.decode(
        new EncodedAudioChunk({ type: "key", timestamp: seq * 20000, data: payload }),
      );
    }
  }
}

export const FRAME_TX_AUDIO = 0x03;
const TX_BACKLOG_SLACK = 512; // the page's small requests on the same connection
// Voice may wait in the browser up to the transmit buffer's most, never less
// than 100 ms (owner's decision 2026-12-21; was always 100 ms): the server
// waits that long for late voice, and trims a burst after a stall itself.
export const TX_BACKLOG_MIN_MS = 100;

// Whether a new frame is skipped: over `limitMs` of voice waiting to be sent.
export function overBacklog(backlogBytes: number, frameBytes: number, limitMs: number): boolean {
  const frames = Math.ceil(Math.max(TX_BACKLOG_MIN_MS, limitMs) / 20);
  return backlogBytes > frames * frameBytes + TX_BACKLOG_SLACK;
}
const CODEC_OPUS = 1;
const TX_HEADER_BYTES = 8;

// Voice to the radio (stage 4). The microphone is open once prepared, but a
// frame leaves the browser only while `sending` is true, i.e. while the page
// holds a transmit lease; the server plays it only during that lease anyway,
// through its own limiter. The browser's own speech processing is off (D39).
export class TxAudio {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private encoder: AudioEncoder | null = null;
  private codec: "opus" | "raw" = "opus";
  private seq = 0;
  sending = false;
  // Processing chain (stage 8, D49): microphone -> gain -> low cut -> high cut
  // -> 6-band equaliser -> noise gate -> compressor and make-up gain (when on)
  // -> analyser -> capture (meter, encoder). The monitor plays the end of the
  // chain in this browser. Clipped at full scale before encoding; the server's
  // limiter still applies.
  private micGain = 1;
  private inGain: GainNode | null = null;
  private lowCuts: BiquadFilterNode[] = [];
  private highCuts: BiquadFilterNode[] = [];
  private eq: BiquadFilterNode[] = [];
  private gateNode: AudioWorkletNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private makeup: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  analyser: AnalyserNode | null = null;
  private dsp: TxDspSettings = TX_DSP_DEFAULTS;
  // Recorder (owner's request 2026-11-09): the processed microphone, kept in
  // this page only, played locally to judge the settings, or sent instead of
  // the microphone while a lease is held (automatic calling).
  private recording: Float32Array[] | null = null;
  private replay: { samples: Float32Array; position: number } | null = null;
  onRecordEnd: () => void = () => {};
  // A silent copy of the recording being sent, for the spectrum (the replayed
  // chunks go to the encoder, not through the Web Audio graph).
  private replayAnalyser: AnalyserNode | null = null;
  private localAnalyser: AnalyserNode | null = null;
  private localPlay: AudioBufferSourceNode | null = null;
  private shadow: AudioBufferSourceNode | null = null;
  onReplayEnd: () => void = () => {};

  // Microphone gain set on the page (linear), at the start of the chain.
  set gain(value: number) {
    this.micGain = value;
    this.inGain?.gain.setValueAtTime(value, this.context?.currentTime ?? 0);
  }

  get gain(): number {
    return this.micGain;
  }

  setDsp(settings: TxDspSettings): void {
    this.dsp = settings;
    this.applyDsp();
  }

  get dspLatencyMs(): number {
    return txDspLatencyMs(this.dsp);
  }

  // Set by the page: sends a binary frame to the server.
  send: (frame: ArrayBuffer) => void = () => {};
  // Bytes the browser has not sent yet on the connection (WebSocket
  // bufferedAmount): over backlogLimitMs of voice waiting, new frames are
  // skipped rather than sent late in a burst (latency budget, 2026-11-21).
  backlog: () => number = () => 0;
  // The transmit buffer's most, ms (the page's "buffer").
  backlogLimitMs = TX_BACKLOG_MIN_MS;
  skipped = 0;
  private frameBytes = 0;

  // The voice waiting in the browser to be sent, in ms (from the bytes).
  get backlogMs(): number {
    return this.frameBytes > 0 ? (this.backlog() / this.frameBytes) * 20 : 0;
  }
  // Peak level of the microphone in dBFS, for the meter.
  onLevel: (dbfs: number) => void = () => {};
  // The microphone went away (a Bluetooth headset, unplugged): everything is
  // closed, so the next prepare() opens it again (front-end review D3).
  onMicLost: () => void = () => {};

  static supported(): boolean {
    return typeof AudioEncoder !== "undefined" && navigator.mediaDevices !== undefined;
  }

  get ready(): boolean {
    return this.context !== null;
  }

  async prepare(codec: "opus" | "raw", bitrateKbps: number): Promise<void> {
    if (this.ready) {
      this.configure(codec, bitrateKbps);
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
    await context.audioWorklet.addModule(WORKLET_URL());
    const node = new AudioWorkletNode(context, "tx-capture", { numberOfInputs: 1, numberOfOutputs: 0 });
    this.inGain = new GainNode(context, { gain: this.micGain });
    this.lowCuts = BUTTERWORTH_Q_DB.map((q) => new BiquadFilterNode(context, { type: "highpass", Q: q }));
    this.highCuts = BUTTERWORTH_Q_DB.map((q) => new BiquadFilterNode(context, { type: "lowpass", Q: q }));
    this.eq = EQ_BANDS.map((hz) => new BiquadFilterNode(context, { type: "peaking", frequency: hz, Q: EQ_Q }));
    this.gateNode = new AudioWorkletNode(context, "tx-gate", { outputChannelCount: [1] });
    this.compressor = new DynamicsCompressorNode(context, { knee: 6, attack: 0.005, release: 0.15 });
    this.makeup = new GainNode(context);
    this.analyser = new AnalyserNode(context, { fftSize: 4096, smoothingTimeConstant: SPECTRUM_SMOOTHING });
    this.monitorGain = new GainNode(context, { gain: 0 });
    let last: AudioNode = context.createMediaStreamSource(stream);
    for (const stage of [this.inGain, ...this.lowCuts, ...this.highCuts, ...this.eq, this.gateNode]) {
      last = last.connect(stage);
    }
    this.makeup.connect(this.analyser).connect(node);
    this.analyser.connect(this.monitorGain).connect(context.destination);
    node.port.onmessage = (e: MessageEvent) => {
      const data = e.data as { samples: Float32Array; peak: number };
      const mic = clip(data.samples);
      if (this.recording !== null) {
        this.recording.push(mic);
        if (this.recording.length * CHUNK_SAMPLES >= MAX_RECORDING_S * SAMPLE_RATE) {
          this.onRecordEnd();
        }
      }
      // The microphone's 20 ms chunks are the clock: during a replay each one
      // is replaced by the next 20 ms of the recording.
      const replayed = this.sending ? this.nextReplayChunk() : null;
      const chunk = replayed ?? mic;
      let peak = data.peak;
      if (replayed !== null) peak = replayed.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      this.onLevel(20 * Math.log10(Math.max(Math.min(1, peak), 1e-6)));
      if (this.sending) this.sendChunk(chunk);
    };
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", () => {
        if (this.stream !== stream) return; // closed already
        this.close();
        this.onMicLost();
      });
    }
    this.context = context;
    this.stream = stream;
    this.applyDsp();
    this.configure(codec, bitrateKbps);
  }

  startRecording(): void {
    this.recording = [];
  }

  // The recording so far (null if none was running).
  stopRecording(): Float32Array | null {
    const chunks = this.recording;
    this.recording = null;
    if (chunks === null || chunks.length === 0) return null;
    const samples = new Float32Array(chunks.length * CHUNK_SAMPLES);
    chunks.forEach((chunk, i) => samples.set(chunk, i * CHUNK_SAMPLES));
    return samples;
  }

  get recordingActive(): boolean {
    return this.recording !== null;
  }

  // Played in this browser only (headphones), never to the radio.
  playLocally(samples: Float32Array): AudioBufferSourceNode | null {
    const context = this.context;
    if (context === null) return null;
    const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const source = new AudioBufferSourceNode(context, { buffer });
    this.localAnalyser ??= new AnalyserNode(context, { fftSize: 4096, smoothingTimeConstant: SPECTRUM_SMOOTHING });
    source.connect(this.localAnalyser).connect(context.destination);
    source.onended = () => {
      if (this.localPlay === source) this.localPlay = null;
    };
    source.start();
    this.localPlay = source;
    return source;
  }

  // The local playback, shown in the transmit spectrum in another colour and
  // marked "not sent" (owner's exception to the stage 8 rule, D51).
  get localSpectrumAnalyser(): AnalyserNode | null {
    return this.localPlay !== null && !this.sending ? this.localAnalyser : null;
  }

  // While sending, the recording goes out instead of the microphone.
  startReplay(samples: Float32Array): void {
    this.replay = { samples, position: 0 };
  }

  stopReplay(): void {
    this.replay = null;
    this.stopShadow();
  }

  // What the transmit spectrum shows: only what goes to the radio, so nothing
  // outside a lease (AGENTS.md, stage 8) — the microphone chain, or the
  // recording during an automatic call.
  get spectrumAnalyser(): AnalyserNode | null {
    if (!this.sending) return null;
    return this.shadow !== null ? this.replayAnalyser : this.analyser;
  }

  private startShadow(samples: Float32Array): void {
    const context = this.context;
    if (context === null) return;
    this.stopShadow();
    if (this.replayAnalyser === null) {
      // Pulled through a muted gain: some browsers only run nodes that reach the output.
      this.replayAnalyser = new AnalyserNode(context, { fftSize: 4096, smoothingTimeConstant: SPECTRUM_SMOOTHING });
      this.replayAnalyser.connect(new GainNode(context, { gain: 0 })).connect(context.destination);
    }
    const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const shadow = new AudioBufferSourceNode(context, { buffer });
    shadow.connect(this.replayAnalyser); // silent: the analyser's output is muted
    shadow.onended = () => {
      if (this.shadow === shadow) this.shadow = null;
    };
    shadow.start();
    this.shadow = shadow;
  }

  private stopShadow(): void {
    try {
      this.shadow?.stop();
    } catch {
      // already ended
    }
    this.shadow = null;
  }

  private nextReplayChunk(): Float32Array | null {
    const replay = this.replay;
    if (replay === null) return null;
    if (replay.position === 0) this.startShadow(replay.samples);
    const chunk = new Float32Array(CHUNK_SAMPLES);
    chunk.set(replay.samples.subarray(replay.position, replay.position + CHUNK_SAMPLES));
    replay.position += CHUNK_SAMPLES;
    if (replay.position >= replay.samples.length) {
      this.replay = null;
      window.setTimeout(() => this.onReplayEnd(), 0);
    }
    return chunk;
  }

  private applyDsp(): void {
    const context = this.context;
    if (context === null || this.gateNode === null || this.compressor === null || this.makeup === null) return;
    const time = context.currentTime;
    const d = this.dsp;
    for (const f of this.lowCuts) f.frequency.setValueAtTime(d.lowCut > 0 ? d.lowCut : 10, time);
    for (const f of this.highCuts) {
      f.frequency.setValueAtTime(d.highCut > 0 ? d.highCut : SAMPLE_RATE / 2 - 100, time);
    }
    this.eq.forEach((f, i) => f.gain.setValueAtTime(d.eq[i] ?? 0, time));
    this.gateNode.port.postMessage({ enabled: d.gate, thresholdDb: d.gateDb });
    // The compressor delays by its look-ahead even at ratio 1: off = not in the chain.
    this.gateNode.disconnect();
    this.compressor.disconnect();
    if (d.compressor) {
      this.compressor.threshold.setValueAtTime(d.thresholdDb, time);
      this.compressor.ratio.setValueAtTime(d.ratio, time);
      this.gateNode.connect(this.compressor).connect(this.makeup);
      this.makeup.gain.setValueAtTime(10 ** (d.makeupDb / 20), time);
    } else {
      this.gateNode.connect(this.makeup);
      this.makeup.gain.setValueAtTime(1, time);
    }
    this.monitorGain?.gain.setValueAtTime(d.monitor ? 1 : 0, time);
  }

  private configure(codec: "opus" | "raw", bitrateKbps: number): void {
    this.codec = codec;
    if (this.encoder !== null && this.encoder.state !== "closed") this.encoder.close();
    this.encoder = null;
    if (codec !== "opus") return;
    const encoder = new AudioEncoder({
      output: (chunk: EncodedAudioChunk) => {
        const frame = new Uint8Array(TX_HEADER_BYTES + chunk.byteLength);
        chunk.copyTo(frame.subarray(TX_HEADER_BYTES));
        this.frame(frame, CODEC_OPUS);
      },
      error: (e: DOMException) => console.warn("audio encoder:", e.message),
    });
    encoder.configure({ codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: bitrateKbps * 1000 });
    this.encoder = encoder;
  }

  private sendChunk(samples: Float32Array): void {
    if (this.codec === "raw") {
      const frame = new Uint8Array(TX_HEADER_BYTES + samples.length * 2);
      const pcm = new DataView(frame.buffer, TX_HEADER_BYTES);
      samples.forEach((v, i) => pcm.setInt16(i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
      this.frame(frame, CODEC_RAW);
    } else if (this.encoder !== null && this.encoder.state === "configured") {
      const timestamp = this.seq * 20000;
      this.encoder.encode(
        new AudioData({
          format: "f32-planar",
          sampleRate: SAMPLE_RATE,
          numberOfFrames: samples.length,
          numberOfChannels: 1,
          timestamp,
          data: samples,
        }),
      );
    }
  }

  private frame(frame: Uint8Array, codec: number): void {
    const view = new DataView(frame.buffer);
    view.setUint8(0, FRAME_TX_AUDIO);
    view.setUint8(1, codec);
    view.setUint16(2, 960, true);
    view.setUint32(4, this.seq++, true);
    this.frameBytes = frame.byteLength;
    if (!this.sending) return;
    if (overBacklog(this.backlog(), frame.byteLength, this.backlogLimitMs)) {
      this.skipped++;
      return;
    }
    this.send(frame.buffer);
  }

  close(): void {
    this.sending = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.context?.close();
    if (this.encoder !== null && this.encoder.state !== "closed") this.encoder.close();
    this.context = this.stream = this.encoder = null;
    this.inGain = this.gateNode = this.compressor = this.makeup = this.monitorGain = this.analyser = null;
    this.lowCuts = this.highCuts = this.eq = [];
  }
}

function clip(samples: Float32Array): Float32Array {
  return samples.map((v) => Math.max(-1, Math.min(1, v)));
}

// Background test (owner's decision 2026-12-02, way A): a looping recording,
// practically silent, played by an ordinary <audio> element. Android keeps a
// page that plays media (with a player notification) going in the background;
// the radio's audio itself still goes the usual way, without extra delay. A
// faint noise (about -80 dBFS), not digital zero, so that it counts as sound.
export function quietLoopUrl(seconds = 10, rate = 8000): string {
  const samples = new Int16Array(seconds * rate);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round((Math.random() - 0.5) * 6);
  return URL.createObjectURL(new Blob([wavFile(samples, rate)], { type: "audio/wav" }));
}

// A 16-bit mono PCM WAV file.
export function wavFile(samples: Int16Array, rate: number): ArrayBuffer {
  const bytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + bytes);
  const view = new DataView(buffer);
  const text = (at: number, value: string): void => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, bytes, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i], true);
  return buffer;
}

// Recording of what is heard (Record in Receive audio, owner's order
// 2026-12-03): 48 kHz in, 24 kHz 16-bit mono out (each pair of samples
// averaged: the radio's audio has nothing near 12 kHz), at most MAX_HEARD_S.
export const MAX_HEARD_S = 300;
export const HEARD_RATE = 24000;

export class HeardRecorder {
  private readonly samples = new Int16Array(MAX_HEARD_S * HEARD_RATE);
  private length = 0;
  private odd: number | null = null;

  get seconds(): number {
    return this.length / HEARD_RATE;
  }

  get full(): boolean {
    return this.length === this.samples.length;
  }

  // 48 kHz samples, -1..1; past the limit the rest is dropped.
  push(input: Float32Array): void {
    for (const value of input) {
      if (this.odd === null) {
        this.odd = value;
        continue;
      }
      if (this.full) return;
      const mean = Math.max(-1, Math.min(1, (this.odd + value) / 2));
      this.samples[this.length++] = Math.round(mean * 32767);
      this.odd = null;
    }
  }

  wav(): ArrayBuffer {
    return wavFile(this.samples.subarray(0, this.length), HEARD_RATE);
  }
}

// remoteG90ctl-20261203-161200Z-14230000Hz-USB.wav (owner's choice 2026-12-03):
// the start in UTC, the frequency and the mode when recording started.
export function heardFileName(at: Date, hz: number | null, mode: string | null): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  const stamp =
    `${at.getUTCFullYear()}${two(at.getUTCMonth() + 1)}${two(at.getUTCDate())}-` +
    `${two(at.getUTCHours())}${two(at.getUTCMinutes())}${two(at.getUTCSeconds())}Z`;
  const parts = ["remoteG90ctl", stamp];
  if (hz !== null) parts.push(`${Math.round(hz)}Hz`);
  if (mode !== null && mode !== "") parts.push(mode.replace(/[^A-Za-z0-9-]/g, ""));
  return `${parts.join("-")}.wav`;
}
