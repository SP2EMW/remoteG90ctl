// SPDX-License-Identifier: GPL-3.0-or-later
// "alert" in the DX cluster window (owner's request 2026-12-25): a short sound
// in the browser when a new spot passes the band and mode filters. Not for a
// station already on the list on that band in that mode, at most one sound in
// ALERT_EVERY_MS, and none while the station transmits or the page records a
// call: the microphone would pick it up. A sound left out is not made later.
import { wavFile } from "./audio.js";
import { type Spot, spotBand, type SpotModeGuess } from "./cluster.js";

export const ALERT_EVERY_MS = 3000;

// Whether the spot's station is on none of the others on the same band in the
// same mode. `spots` are those kept, the spot itself among them or not.
export function newOnList(spot: Spot, spots: readonly Spot[], modeOf: (spot: Spot) => SpotModeGuess): boolean {
  const band = spotBand(spot.freq_khz);
  const mode = modeOf(spot);
  return !spots.some((s) => s !== spot && s.dx === spot.dx && spotBand(s.freq_khz) === band && modeOf(s) === mode);
}

export class SpotAlert {
  private last = -Infinity;

  constructor(
    private readonly play: () => void,
    private readonly silent: () => boolean,
    private readonly now: () => number = () => performance.now(),
  ) {}

  ring(): void {
    if (this.silent() || this.now() - this.last < ALERT_EVERY_MS) return;
    this.last = this.now();
    this.play();
  }
}

// The sound: three rising tones (G5, B5, E6), 0.475 s, peak about -8 dBFS
// (owner's choice 2026-12-25), each with some second harmonic, faded in and out
// so that it does not click.
export const ALERT_RATE = 24000;
const ALERT_LEVEL = 0.45;
const ALERT_GAP_S = 0.0125;
const ALERT_TONES: readonly { hz: number; s: number; decay: number }[] = [
  { hz: 784, s: 0.1, decay: 2.4 },
  { hz: 988, s: 0.1, decay: 2.4 },
  { hz: 1319, s: 0.25, decay: 7.2 },
];
export function alertSamples(): Int16Array {
  const samples: number[] = [];
  for (const { hz, s, decay } of ALERT_TONES) {
    if (samples.length > 0) for (let i = 0; i < ALERT_GAP_S * ALERT_RATE; i++) samples.push(0);
    const n = Math.round(s * ALERT_RATE);
    for (let i = 0; i < n; i++) {
      const t = i / ALERT_RATE;
      const envelope = Math.min(1, t / 0.005, (n - 1 - i) / ALERT_RATE / 0.01) * Math.exp(-decay * t);
      const wave = (Math.sin(2 * Math.PI * hz * t) + 0.3 * Math.sin(4 * Math.PI * hz * t)) / 1.3;
      samples.push(Math.round(32767 * ALERT_LEVEL * envelope * wave));
    }
  }
  return Int16Array.from(samples);
}

// Plays it in the browser only. Before the first click on a freshly loaded
// page the browser may refuse: then there is no sound, also not later.
export function alertPlayer(): () => void {
  let player: HTMLAudioElement | null = null;
  return () => {
    player ??= new Audio(URL.createObjectURL(new Blob([wavFile(alertSamples(), ALERT_RATE)], { type: "audio/wav" })));
    player.currentTime = 0;
    player.play().catch(() => {});
  };
}
