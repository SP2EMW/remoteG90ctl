// SPDX-License-Identifier: GPL-3.0-or-later
//
// The JS8 decoder in a Web Worker (decisions.md D67), so that a busy band does
// not stall the page's audio and waterfall. One period of one submode in, its
// frames out, read into text with JSC's word list (loaded once, when the
// first period comes).

import { bandPower } from "./free-tone.js";
import { decodePeriod, SUBMODES, to12k, type Js8Decode } from "./js8.js";
import { Jsc, unpackFrame, type Js8Frame } from "./js8-message.js";

export interface Js8Request {
  submode: Js8Decode["submode"];
  startMs: number; // UTC of the period's start
  samples: Float32Array;
  sampleRate: number;
}

export interface Js8Answer {
  submode: Js8Decode["submode"];
  startMs: number;
  ms: number;
  decodes?: (Js8Decode & Js8Frame)[];
  power?: Float32Array; // of the audio, for "free TX"
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Js8Request>) => void) | null;
  postMessage(message: Js8Answer): void;
};

let words: Promise<Jsc> | null = null;
function jsc(): Promise<Jsc> {
  words ??= fetch(new URL("js8-words.json", import.meta.url))
    .then((r) => {
      if (!r.ok) throw new Error(`the JS8 word list: HTTP ${r.status}`);
      return r.json() as Promise<string[]>;
    })
    .then((list) => new Jsc(list));
  return words;
}

scope.onmessage = async (e) => {
  const { submode, startMs, samples, sampleRate } = e.data;
  const started = performance.now();
  try {
    const mode = SUBMODES.find((m) => m.name === submode);
    if (mode === undefined) throw new Error(`unknown submode ${submode}`);
    const list = await jsc();
    const audio = to12k(samples, sampleRate);
    const found = decodePeriod(audio, mode);
    scope.postMessage({
      submode,
      startMs,
      ms: performance.now() - started,
      power: bandPower(audio),
      decodes: found.map((d) => ({ ...d, ...unpackFrame(d.frame, d.flags, list) })),
    });
  } catch (err) {
    words = null; // try the word list again next time
    scope.postMessage({ submode, startMs, ms: performance.now() - started, error: String(err) });
  }
};
