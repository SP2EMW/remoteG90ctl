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

// The sound: 0.15 s of 880 Hz at -16 dBFS, faded in and out so that it does not click.
export const ALERT_RATE = 24000;
export function alertSamples(): Int16Array {
  const samples = new Int16Array(0.15 * ALERT_RATE);
  for (let i = 0; i < samples.length; i++) {
    const envelope = Math.sin((Math.PI * i) / (samples.length - 1));
    samples[i] = Math.round(32767 * 0.16 * envelope * Math.sin((2 * Math.PI * 880 * i) / ALERT_RATE));
  }
  return samples;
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
