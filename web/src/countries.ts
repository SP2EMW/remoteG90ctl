// SPDX-License-Identifier: GPL-3.0-or-later
//
// The country of a callsign, its continent and a point in it, from cty.dat
// (Amateur Radio Country Files by Jim Reisert AD1C; countries-data.ts;
// owner's decision 2026-12-14). Shown as "Country" next to spots and decodes,
// whatever the station log holds: an island or a territory far from its
// state by its own name (KH6 Hawaii, EA8 Canary Islands). No network: the
// table comes with the program.

import { CALLS, COUNTRIES, PREFIXES } from "./countries-data.js";

export interface Country {
  name: string;
  continent: string; // EU, AS, AF, NA, SA, OC, AN
  lat: number;
  lon: number;
}

const BY_PREFIX = new Map<string, number>();
const BY_CALL = new Map<string, number>();
PREFIXES.forEach((list, index) => list.split(" ").forEach((prefix) => void (prefix !== "" && BY_PREFIX.set(prefix, index))));
CALLS.forEach((list, index) => list.split(" ").forEach((call) => void (call !== "" && BY_CALL.set(call, index))));
const LONGEST = Math.max(...Array.from(BY_PREFIX.keys(), (p) => p.length));
// Places told from a neighbour only by whole calls: "3D2/c" beside "3D2".
const BESIDE = COUNTRIES.flatMap(([, , , , primary], index) => (primary.includes("/") ? [{ base: primary.split("/")[0], index }] : []));

// Parts after "/" that say how, not where: /P, /M, /MM, /AM, /R (rover, usual
// in FT8; not R for Russia), /QRP, /A, /B (beacon), /LH, and a call area digit (W1ABC/4).
const NOT_A_PLACE = /^(P|M|MM|AM|R|QRP|QRPP|A|B|LH|\d)$/;

// What a call says about the place: the whole call without /P and the like,
// and its part that carries the prefix: DL/SP2EMW -> DL, SP2EMW/P -> SP2EMW.
export function placeParts(call: string): { whole: string; part: string } | null {
  const text = call.trim().toUpperCase();
  if (!/^[A-Z0-9/]+$/.test(text)) return null; // hashed FT8 calls, free text
  const parts = text.split("/").filter((p) => p !== "" && !NOT_A_PLACE.test(p));
  if (parts.length === 0) return null;
  return { whole: parts.join("/"), part: parts.reduce((a, b) => (b.length < a.length ? b : a)) };
}

function find(call: string): { index: number; exact: boolean } | null {
  const said = placeParts(call);
  if (said === null) return null;
  const exact = BY_CALL.get(call.trim().toUpperCase()) ?? BY_CALL.get(said.whole);
  if (exact !== undefined) return { index: exact, exact: true };
  // KG4 and two letters is Guantanamo Bay, any other KG4 call the United
  // States; the file gives only the prefix.
  const part = /^KG4./.test(said.part) && !/^KG4[A-Z]{2}$/.test(said.part) ? "K" : said.part;
  for (let n = Math.min(part.length, LONGEST); n > 0; n--) {
    const index = BY_PREFIX.get(part.slice(0, n));
    if (index !== undefined) return { index, exact: false };
  }
  return null;
}

// Whether the call's prefix is one in use, wherever the station is (also at sea).
export function knownPrefix(call: string): boolean {
  return find(call) !== null;
}

// A station at sea or in the air is in no country.
export function countryAt(call: string): Country | null {
  if (/\/(?:MM|AM)(?:\/|$)/.test(call.trim().toUpperCase())) return null;
  const found = find(call);
  if (found === null) return null;
  const [name, continent, lat, lon] = COUNTRIES[found.index];
  return { name, continent, lat, lon };
}

export function countryOf(call: string): string | null {
  return countryAt(call)?.name ?? null;
}

// Other places the call may be in, as far as its prefix tells: 3D2ABC is taken
// for Fiji, and may be Conway Reef or Rotuma.
export function otherPlaces(call: string): string[] {
  const found = find(call);
  const said = placeParts(call);
  if (found === null || found.exact || said === null || countryAt(call) === null) return [];
  return BESIDE.filter((b) => b.index !== found.index && said.part.startsWith(b.base)).map((b) => COUNTRIES[b.index][0]);
}
