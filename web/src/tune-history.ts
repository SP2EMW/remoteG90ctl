// SPDX-License-Identifier: GPL-3.0-or-later
//
// The places the radio stood on, for Ctrl + Z (owner's request 2027-01-01):
// each press goes one further back, with the mode used there. Pure code; app.ts
// feeds it what the page shows of the radio, whoever tuned it.

// Changes that follow one another sooner than this are one: turning the knob
// or holding an arrow goes back to where the radio stood before it.
export const STAND_MS = 2000;
export const PLACES_KEPT = 20;

export interface Place {
  hz: number;
  mode: string | null;
}

// Who tunes now: "digital" is FT8/FT4, JS8 or a band scan, whose frequencies
// are not the operator's; an object is one run of Seek, whose stops on the way
// do not count, but the station it ends on does; null is anyone else.
export type Tuner = "digital" | object | null;

export class TuneHistory {
  private readonly lists = new Map<string, Place[]>(); // by VFO
  private vfo: string | null = null;
  private places: Place[] = [];
  private now: Place | null = null;
  private tuner: Tuner = null; // who tuned to `now`
  private returned = false; // put back there by FT8 or a scan, just now
  private changedAt = -Infinity;
  private kept = false; // the changes going on put a place on the list

  // What the page shows of the radio, after every change or reading.
  note(hz: number, mode: string | null, atMs: number, tuner: Tuner = null): void {
    const before = this.now;
    if (before !== null && before.hz === hz && before.mode === mode) return;
    this.now = { hz, mode };
    if (before === null || before.mode === null) {
      // The first readings after the page opened.
      this.tuner = tuner;
      this.changedAt = atMs;
      return;
    }
    // A scan or FT8 started right after tuning: that place counts too.
    const stands = atMs - this.changedAt >= STAND_MS;
    // FT8 and the scans put the radio back where it was: the operator's place
    // again, also while its mode follows.
    const top = this.places[this.places.length - 1];
    if (tuner !== "digital") this.returned = false;
    else if (before.hz !== hz) this.returned = top !== undefined && top.hz === hz;
    else if (stands) this.returned = false;
    const by = this.returned ? null : tuner;
    const begins = by !== null && this.tuner !== by;
    if (begins || stands) {
      const onTheWay = this.tuner === "digital" || (this.tuner !== null && this.tuner === by);
      this.kept = !onTheWay;
      if (!onTheWay) this.keep(before);
    }
    this.changedAt = atMs;
    this.tuner = by;
  }

  // The selected VFO, as read. Each has its own places. Its frequency may be
  // read just before its letter: that was no tuning of the other VFO.
  select(vfo: string, atMs: number): void {
    if (vfo === this.vfo) return;
    if (this.vfo !== null) {
      if (atMs - this.changedAt < STAND_MS && this.kept) this.places.pop();
      this.places = this.lists.get(vfo) ?? [];
      this.changedAt = atMs;
      this.kept = false;
    }
    this.vfo = vfo;
    this.lists.set(vfo, this.places);
  }

  // The last place on another frequency than now, taken off the list.
  back(atMs: number): Place | null {
    let place = this.places.pop();
    while (place !== undefined && place.hz === this.now?.hz) place = this.places.pop();
    if (place === undefined) return null;
    // Going there is no new place to come back to.
    this.changedAt = atMs;
    this.kept = false;
    this.tuner = null;
    return place;
  }

  private keep(place: Place): void {
    const top = this.places[this.places.length - 1];
    if (top !== undefined && top.hz === place.hz) this.places.pop(); // only its mode changed
    this.places.push(place);
    if (this.places.length > PLACES_KEPT) this.places.shift();
  }
}
