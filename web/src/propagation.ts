// SPDX-License-Identifier: GPL-3.0-or-later
//
// The Propagation window's arithmetic (owner's request 2026-11-27): where the
// Sun is overhead, and how high it stands anywhere, for the map of day, night
// and the grey line. Pure functions; app.ts draws them. Low-precision solar
// position (the usual almanac approximation, good to about a hundredth of a
// degree), more than the map needs.

import { WSPR_DECODE_AT_MS, WSPR_LATE_MS, WSPR_SLOT_MS, type WsprDecode } from "./wspr.js";

const DEG = Math.PI / 180;

// The point on the Earth where the Sun is overhead at `ms` (Unix time).
export function subsolarPoint(ms: number): { lat: number; lon: number } {
  const n = ms / 86_400_000 - 10_957.5; // days since 2000-01-01 12:00 UTC
  const meanLongitude = 280.46 + 0.9856474 * n;
  const anomaly = (357.528 + 0.9856003 * n) * DEG;
  const lambda = (meanLongitude + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * DEG;
  const epsilon = (23.439 - 0.0000004 * n) * DEG;
  const declination = Math.asin(Math.sin(epsilon) * Math.sin(lambda));
  const rightAscension = Math.atan2(Math.cos(epsilon) * Math.sin(lambda), Math.cos(lambda)) / DEG; // degrees
  const gmst = 280.46061837 + 360.98564736629 * n; // degrees
  return { lat: declination / DEG, lon: normalizeLon(rightAscension - gmst) };
}

export function normalizeLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

// The Sun's elevation above the horizon at (lat, lon), degrees.
export function sunElevation(lat: number, lon: number, sun: { lat: number; lon: number }): number {
  const cosZenith =
    Math.sin(lat * DEG) * Math.sin(sun.lat * DEG) + Math.cos(lat * DEG) * Math.cos(sun.lat * DEG) * Math.cos((lon - sun.lon) * DEG);
  return Math.asin(Math.max(-1, Math.min(1, cosZenith))) / DEG;
}

// How dark the map is at an elevation: 0 by day, 1 by night, the grey line
// (civil twilight, the Sun from 0 to 6 degrees below the horizon) between.
export function darkness(elevation: number): number {
  if (elevation >= 0) return 0;
  if (elevation <= -6) return 1;
  return -elevation / 6;
}

// The middle of a Maidenhead locator (4 or 6 characters), or null.
export function locatorCentre(locator: string): { lat: number; lon: number } | null {
  const l = locator.trim().toUpperCase();
  if (!/^[A-R]{2}\d{2}([A-X]{2})?$/.test(l)) return null;
  let lon = (l.charCodeAt(0) - 65) * 20 - 180 + Number(l[2]) * 2;
  let lat = (l.charCodeAt(1) - 65) * 10 - 90 + Number(l[3]);
  if (l.length === 6) {
    lon += ((l.charCodeAt(4) - 65) * 5) / 60 + 2.5 / 60;
    lat += ((l.charCodeAt(5) - 65) * 2.5) / 60 + 1.25 / 60;
  } else {
    lon += 1;
    lat += 0.5;
  }
  return { lat, lon };
}

// ---- The FT8 band scan (D64 point 9): stations heard, by band.

// The great-circle distance in km between two points (the map's station
// bubble, owner's request 2026-11-30).
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface ScanStation {
  call: string;
  band: string;
  snr: number; // the best heard
  grid: string | null; // a locator the station sent, if any
  at: number; // Unix ms, heard last
  dbm?: number; // the power it sends, as it says (WSPR)
}

// Results stay until the next scan, at most three hours (owner's decision
// 2026-11-27).
// How long the FT8 band scan still takes, in seconds: `bands` more bands of
// `periods` 15 s periods, each after the rest of the period in which the radio
// was tuned, which is not decoded (nearly a whole one after the first band);
// `now`: periods still to come on the band under way, that one included.
export function scanSeconds(bands: number, periods: number, now = 0): number {
  return (bands * (periods + 1) + now) * 15;
}

// ---- One field from several scans (owner's decisions 2026-12-27)

export interface FieldPoint {
  lat: number;
  lon: number;
  snr: number;
  weight: number;
  trust?: number;
}

const FIELD_DBM = 43; // 20 W, what the G90 sends
export const FT8_DBM = 47; // 50 W, assumed: FT8 stations do not say their power
export const BEACON_DBM = 50; // the first dash, 100 W
const FIELD_HALF_LIFE_MS = 60 * 60 * 1000; // the ionosphere changes: a result an hour old counts half

// A beacon's level, measured in the tone's 47 Hz, as the SNR in 2500 Hz.
export function beaconSnr(snrDb: number): number {
  return snrDb - 10 * Math.log10(2500 / 47);
}

// A station heard with `snr` and sending `dbm`, as the SNR a 20 W one there
// would have. `trust` is how far the source is believed in the mean.
export function fieldPoint(at: { lat: number; lon: number }, snr: number, dbm: number, weight: number, trust: number, ageMs: number): FieldPoint {
  return { lat: at.lat, lon: at.lon, snr: snr + FIELD_DBM - dbm, weight, trust: trust * 0.5 ** (Math.max(0, ageMs) / FIELD_HALF_LIFE_MS) };
}

// ---- The WSPR band scan (D64 point 13, D77)

// The start of the 2-minute slot that is or will be the first to count, UTC
// ms: the one under way at `now`, unless its signals are over (from 114 s in),
// and none that began over 5 s before `countFrom` (the radio on the band;
// Infinity: not yet).
export function nextSlot(now: number, countFrom: number): number {
  const reached = countFrom === Infinity ? now : countFrom;
  const first = Math.ceil((reached - WSPR_LATE_MS) / WSPR_SLOT_MS) * WSPR_SLOT_MS;
  const current = Math.floor((now + WSPR_SLOT_MS - WSPR_DECODE_AT_MS) / WSPR_SLOT_MS) * WSPR_SLOT_MS;
  return Math.max(first, current);
}

// How long the scan takes from the start of a slot, in seconds: `bands` more
// bands of `slots`, and `now` slots on the band under way. The radio is
// retuned at the end of a slot, so none is lost between the bands.
export function wsprSeconds(bands: number, slots: number, now = 0): number {
  return ((bands * slots + now) * WSPR_SLOT_MS) / 1000;
}

// The stations of a decoded slot, without those known only by the hash of a
// callsign not heard yet (they cannot be told apart).
export function heardWspr(decodes: readonly WsprDecode[]): { call: string; grid: string | null; snr: number; dbm: number }[] {
  return decodes.filter((d) => d.call !== "<...>").map(({ call, grid, snr, dbm }) => ({ call, grid, snr, dbm }));
}

// The power a WSPR station says it sends, in watts: 37 dBm is 5 W, 23 is 200 mW.
export function dbmText(dbm: number): string {
  const mw = 10 ** (dbm / 10);
  const round = (v: number): string => String(Number(v.toPrecision(v < 10 ? 1 : 2)));
  return mw >= 999 ? `${round(mw / 1000)} W` : mw >= 0.99 ? `${round(mw)} mW` : `${round(mw * 1000)} µW`;
}

export const SCAN_KEPT_MS = 3 * 60 * 60 * 1000;

const GRID = /^[A-R]{2}\d{2}$/;

// The sender of an FT8 message and the locator it carries, if any: "CQ DX
// SP2EMW JO93" and "DL1XYZ SP2EMW JO93" give SP2EMW in JO93; reports and
// RR73 give no locator.
export function heardFrom(msg: string, from: string | null): { call: string; grid: string | null } | null {
  if (from === null) return null;
  const words = msg.trim().toUpperCase().split(/\s+/);
  const last = words[words.length - 1];
  const grid = words.length >= 3 && GRID.test(last) && last !== "RR73" ? last : null;
  return { call: from, grid };
}

// One station per call and band: the best SNR, the newest time, a locator once sent.
export function addHeard(stations: Map<string, ScanStation>, station: ScanStation): void {
  const key = `${station.call} ${station.band}`;
  const old = stations.get(key);
  if (old === undefined) {
    stations.set(key, station);
    return;
  }
  old.snr = Math.max(old.snr, station.snr);
  old.at = Math.max(old.at, station.at);
  old.grid = station.grid ?? old.grid;
  if (station.dbm !== undefined) old.dbm = station.dbm;
}

// Saved results that are still to be shown: not older than SCAN_KEPT_MS.
export function keptScan(
  text: string | null,
  now: number,
): { at: number; bands: string[]; stations: ScanStation[] } | null {
  if (text === null) return null;
  try {
    const saved = JSON.parse(text) as { at?: unknown; bands?: unknown; stations?: unknown };
    if (typeof saved.at !== "number" || !Array.isArray(saved.stations) || now - saved.at > SCAN_KEPT_MS) return null;
    const stations = saved.stations as ScanStation[];
    // Results saved before the bands were: the bands that had a station.
    const bands = Array.isArray(saved.bands)
      ? saved.bands.filter((b): b is string => typeof b === "string")
      : [...new Set(stations.map((st) => st.band))];
    return { at: saved.at, bands, stations };
  } catch {
    return null;
  }
}

// How good a solar figure is for HF (owner's choice 2026-11-27): SFI 120 and
// more good, 80-119 fair, below 80 poor; A below 10 good, 10-29 fair, 30 and
// more poor; K 0-2 good, 3-4 fair, 5 and more poor.
export function solarGrade(name: "SFI" | "A" | "K", value: number): "good" | "fair" | "poor" {
  if (name === "SFI") return value >= 120 ? "good" : value >= 80 ? "fair" : "poor";
  if (name === "A") return value < 10 ? "good" : value < 30 ? "fair" : "poor";
  return value <= 2 ? "good" : value <= 4 ? "fair" : "poor";
}

// ---- Band conditions (owner's request 2026-11-27): what the DX cluster's
// spotters on this station's continent hear now (continents.ts), what the last FT8 band scan heard, and a grey,
// rough estimate from the solar figures.

export type Grade = "good" | "fair" | "poor";

// Spots or stations on a band (owner's thresholds 2026-11-27): 10 and more
// good, 3-9 fair, 0-2 poor.
export function countGrade(count: number): Grade {
  return count >= 10 ? "good" : count >= 3 ? "fair" : "poor";
}

// The middle of each band, MHz, for the estimate.
export const BAND_MHZ: Record<string, number> = {
  "160m": 1.85, "80m": 3.6, "60m": 5.36, "40m": 7.1, "30m": 10.12,
  "20m": 14.15, "17m": 18.1, "15m": 21.2, "12m": 24.9, "10m": 28.5,
};

// A rough estimate of our own, not a propagation prediction (shown dimmer).
// Improved 2026-11-27 (owner's request): the F2 layer follows the Sun with a
// lag, the hop reflects about 1500 km away, the season matters, and the MUF
// grows more slowly than SFI.
//
// The highest usable frequency over a 3000 km hop: 17 MHz by day and 9 MHz by
// night at SFI 70, 37 and 16 MHz at SFI 200, between them along the square
// root of SFI; in local winter the day value is up to 15 % higher and the night
// value up to 25 % lower, in summer the other way round. Day or night is taken
// at the reflection point (the best of eight directions, the band may be open
// one way). Lowered 8 % at K 4 and 15 % at K 5 and more. Below 80 % of it a
// band is good, up to it fair, above it poor; while the Sun is up at the
// station 160 and 80 m are poor and 60-40 m at most fair (absorption in the D
// layer, which follows the Sun without the F2 layer's lag).
export interface Daylight {
  path: number; // 0 night .. 1 day, the average of the reflection points around
  station: number; // 0 night .. 1 day, at the station (the F2 layer, lagging)
  sunUp: boolean; // the Sun above the horizon at the station now (D-layer absorption)
  winter: number; // -1 local summer .. 1 local winter
}

const F2_LAG_MS = 60 * 60 * 1000;
const HOP_MIDPOINT_KM = 1500;

// How much of the day's F2 ionisation there is at a point: it follows the Sun
// with about an hour's lag and changes over the Sun's climb from 12 degrees
// below the horizon to 10 above (a winter noon at 50-55 N counts as full day),
// so it decays over hours after sunset instead of at once.
export function f2Daylight(lat: number, lon: number, ms: number): number {
  const elevation = sunElevation(lat, lon, subsolarPoint(ms - F2_LAG_MS));
  const x = Math.min(1, Math.max(0, (elevation + 12) / 22));
  return x * x * (3 - 2 * x); // smooth at both ends
}

// The point `km` away from (lat, lon) along `bearing` degrees (great circle).
export function destination(lat: number, lon: number, bearing: number, km: number): { lat: number; lon: number } {
  const d = km / 6371;
  const p1 = lat * DEG;
  const b = bearing * DEG;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = lon * DEG + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: p2 / DEG, lon: normalizeLon(l2 / DEG) };
}

// ---- What was heard, on the map (owner's requests 2026-12-07 and 2026-12-08)

// The bearing in degrees (0 north, 90 east) from `a` to `b` along the great circle.
export function bearingDeg(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const p1 = a.lat * DEG;
  const p2 = b.lat * DEG;
  const dl = (b.lon - a.lon) * DEG;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / DEG + 360) % 360;
}

// The great circle from `a` to `b` as points every `stepKm`, both ends
// included. Longitudes run on without a jump at 180 degrees (they may leave
// -180..180), for an unbroken drawing.
export function greatCircle(a: { lat: number; lon: number }, b: { lat: number; lon: number }, stepKm = 250): { lat: number; lon: number }[] {
  const km = distanceKm(a, b);
  const bearing = bearingDeg(a, b);
  const points = [{ lat: a.lat, lon: a.lon }];
  const add = (point: { lat: number; lon: number }): void => {
    const last = points[points.length - 1];
    let lon = point.lon;
    while (lon - last.lon > 180) lon -= 360;
    while (lon - last.lon < -180) lon += 360;
    points.push({ lat: point.lat, lon });
  };
  for (let d = stepKm; d < km; d += stepKm) add(destination(a.lat, a.lon, bearing, d));
  if (km > 0) add(b);
  return points;
}

// The field of the SNR heard around the stations of the band scans, drawn
// like a hypsometric map (owner's choice 2026-12-09): on a grid of the whole
// world (`cols` x `rows`, equirectangular, the first row in the north) each
// station adds a soft bell of FIELD_SIGMA_KM around it. Where many stations
// were heard the bells add up and the field is opaque; around a lone station
// it is only a faint glow; three widths out it is nothing. `snr` is the SNR
// of the stations around, weighted by their bells; `alpha` grows with how
// many there are, up to 1 (at FIELD_FULL bells' worth).
export const FIELD_SIGMA_KM = 500;
const FIELD_FULL = 2;

export interface SnrField {
  cols: number;
  rows: number;
  snr: Float32Array; // dB; NaN where nothing was heard near
  alpha: Float32Array; // 0..1
}

// A station's `weight` (1 by default) scales its bell: less for a place only
// guessed from the callsign. Its `trust` (1 by default) counts only in the mean
// of the SNR, not in how opaque the field is.
export function snrField(stations: Iterable<{ lat: number; lon: number; snr: number; weight?: number; trust?: number }>, cols = 360, rows = 180): SnrField {
  const weight = new Float32Array(cols * rows);
  const sum = new Float32Array(cols * rows);
  const trusted = new Float32Array(cols * rows);
  const cellLat = 180 / rows;
  const cellLon = 360 / cols;
  const reachKm = 3 * FIELD_SIGMA_KM;
  for (const st of stations) {
    const reachLat = reachKm / 111.2; // degrees of latitude
    const top = Math.max(0, Math.floor((90 - (st.lat + reachLat)) / cellLat));
    const bottom = Math.min(rows - 1, Math.floor((90 - (st.lat - reachLat)) / cellLat));
    for (let row = top; row <= bottom; row++) {
      const lat = 90 - (row + 0.5) * cellLat;
      // Degrees of longitude the reach spans at this latitude (all of them near a pole).
      const shrink = Math.cos(Math.min(89, Math.abs(lat) + reachLat) * DEG);
      const reachLon = Math.min(180, reachLat / Math.max(shrink, 1e-3));
      const span = Math.ceil(reachLon / cellLon);
      const centre = Math.floor((st.lon + 180) / cellLon);
      for (let dc = -span; dc <= span && dc < cols - span; dc++) {
        const col = (((centre + dc) % cols) + cols) % cols;
        const km = distanceKm(st, { lat, lon: (col + 0.5) * cellLon - 180 });
        if (km >= reachKm) continue;
        const w = (st.weight ?? 1) * Math.exp(-0.5 * (km / FIELD_SIGMA_KM) ** 2);
        const i = row * cols + col;
        weight[i] += w;
        const t = w * (st.trust ?? 1);
        trusted[i] += t;
        sum[i] += t * st.snr;
      }
    }
  }
  const snr = new Float32Array(cols * rows);
  const alpha = new Float32Array(cols * rows);
  for (let i = 0; i < snr.length; i++) {
    snr[i] = trusted[i] > 0 ? sum[i] / trusted[i] : NaN;
    alpha[i] = Math.min(1, weight[i] / FIELD_FULL);
  }
  return { cols, rows, snr, alpha };
}

// The SNR in the field's steps: 5 dB, as the height bands of a map.
export const FIELD_STEP_DB = 5;

export function snrBand(db: number): number {
  return Math.round(db / FIELD_STEP_DB) * FIELD_STEP_DB || 0; // not -0
}

// The field's colours (owner's choice 2026-12-08): blue at -20 dB and below,
// green at -10, yellow at 0, red at +10 dB and above.
export const SNR_COLOURS: readonly (readonly [number, number, number, number])[] = [
  [-20, 59, 108, 255],
  [-10, 63, 191, 111],
  [0, 255, 209, 102],
  [10, 255, 90, 79],
];

export function snrColour(db: number): [number, number, number] {
  const stops = SNR_COLOURS;
  if (db <= stops[0][0]) return [stops[0][1], stops[0][2], stops[0][3]];
  for (let k = 1; k < stops.length; k++) {
    if (db > stops[k][0]) continue;
    const f = (db - stops[k - 1][0]) / (stops[k][0] - stops[k - 1][0]);
    return [1, 2, 3].map((c) => Math.round(stops[k - 1][c] + (stops[k][c] - stops[k - 1][c]) * f)) as [number, number, number];
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3]];
}

export function daylight(home: { lat: number; lon: number }, ms: number): Daylight {
  // The average over eight directions, not the lightest one (owner's choice
  // 2026-11-29): with the lightest, a point 1500 km west kept a full day's MUF
  // for two hours after sunset, while an FT8 scan heard 15-12 m closing.
  let sum = 0;
  for (let bearing = 0; bearing < 360; bearing += 45) {
    const p = destination(home.lat, home.lon, bearing, HOP_MIDPOINT_KM);
    sum += f2Daylight(p.lat, p.lon, ms);
  }
  const path = sum / 8;
  const sunLat = subsolarPoint(ms).lat;
  const winter = Math.max(-1, Math.min(1, (-sunLat / 23.44) * (home.lat < 0 ? -1 : 1)));
  // The D layer, which absorbs the low bands by day, goes within minutes after
  // sunset: no lag, unlike the F2 layer.
  const sunUp = sunElevation(home.lat, home.lon, subsolarPoint(ms)) > 0;
  return { path, station: f2Daylight(home.lat, home.lon, ms), sunUp, winter };
}

// How much a disturbed field lowers the MUF: K is the last three hours, A the
// day; the ionosphere recovers more slowly than K after a storm (owner's
// request 2026-11-28: use the new figures, as close to reality as we can).
function stormFactor(k: number | null, a: number | null): number {
  const byK = k !== null && k >= 5 ? 0.85 : k === 4 ? 0.92 : 1;
  const byA = a !== null && a >= 30 ? 0.85 : a !== null && a >= 20 ? 0.92 : 1;
  return Math.min(byK, byA);
}

export function estimateMuf(sfi: number, k: number | null, light: Daylight, a: number | null = null): number {
  const s = Math.min(250, Math.max(60, sfi));
  const g = (Math.sqrt(s) - Math.sqrt(70)) / (Math.sqrt(200) - Math.sqrt(70));
  const day = (17 + 20 * g) * (1 + 0.15 * light.winter);
  const night = (9 + 7 * g) * (1 - 0.25 * light.winter);
  return (night + (day - night) * light.path) * stormFactor(k, a);
}

const LOWER: Record<Grade, Grade> = { good: "fair", fair: "poor", poor: "poor" };

export interface Estimate {
  grade: Grade;
  reasons: string[]; // what lowered it, for the tooltip
}

export interface EstimateFigures {
  k: number | null; // the K to use (estimateK: the expected one when a storm is likely)
  a?: number | null;
  sa?: string | null;
  au?: boolean | null;
}

// The short path. Over the MUF poor, within its top fifth fair, below good.
// By day at the station 160 and 80 m are poor and 60-40 m at most fair (D-layer
// absorption). A flare (SA act or eru) lowers the bands below 15 MHz a step, a
// major one (maj) the bands below 21 MHz, and below 10 MHz to poor: sudden
// fade-outs hit the lower frequencies hardest. Only while the Sun is up at the
// station (owner's choice 2026-11-29): a fade-out lasts minutes to an hour on
// the sunlit side, and after sunset the report's SA no longer applies here.
export function estimateDetail(mhz: number, sfi: number, light: Daylight, f: EstimateFigures): Estimate {
  const reasons: string[] = [];
  const muf = estimateMuf(sfi, f.k, light, f.a ?? null);
  if (stormFactor(f.k, f.a ?? null) < 1) reasons.push(`disturbed field (K ${f.k ?? "?"}, A ${f.a ?? "?"})`);
  let grade: Grade = mhz > muf ? "poor" : mhz > 0.8 * muf ? "fair" : "good";
  if (light.sunUp && mhz < 4) grade = "poor";
  else if (light.sunUp && mhz < 8 && grade === "good") grade = "fair";
  const daylit = light.sunUp;
  if (daylit && f.sa === "maj" && mhz < 21) {
    grade = mhz < 10 ? "poor" : LOWER[grade];
    reasons.push("major solar flare: fade-outs on the daylit side");
  } else if (daylit && (f.sa === "act" || f.sa === "eru") && mhz < 15) {
    grade = LOWER[grade];
    reasons.push(`solar activity (${f.sa}): fade-outs on the daylit side`);
  }
  return { grade, reasons };
}

export function estimateGrade(mhz: number, sfi: number, k: number | null, light: Daylight): Grade {
  return estimateDetail(mhz, sfi, light, { k }).grade;
}

// The long path (owner's choice 2026-11-28): a longer way with more hops, so a
// step below the short path; with aurora (Au=yes) the polar part absorbs, the
// lower frequencies most: below 14 MHz poor, above another step down.
export function longPathDetail(shortPath: Estimate, mhz: number, au: boolean | null | undefined): Estimate {
  const reasons = [...shortPath.reasons, "longer path, more hops"];
  let grade = LOWER[shortPath.grade];
  if (au === true) {
    grade = mhz < 14 ? "poor" : LOWER[grade];
    reasons.push("aurora: absorption on the polar part");
  }
  return { grade, reasons };
}

// ---- More from the WCY and WWV reports (owner's request 2026-11-28; texts
// approved the same day).

export interface SolarFigures {
  sfi: number | null;
  k: number | null;
  exp_k?: number | null;
  sa?: string | null;
  au?: boolean | null;
}

// Up, down or level against the report before.
export function trend(now: number | null, before: number | null): "↑" | "↓" | "→" | "" {
  if (now === null || before === null) return "";
  return now > before ? "↑" : now < before ? "↓" : "→";
}

// An expected K this high, and above the K now, warns of a storm.
export const STORM_EXP_K = 4;
const ACTIVE_SUN = new Set(["act", "eru", "maj"]);

export function solarWarnings(r: SolarFigures): string[] {
  const out: string[] = [];
  if (r.exp_k != null && r.k !== null && r.exp_k > r.k && r.exp_k >= STORM_EXP_K) {
    out.push(`Geomagnetic storm likely: expected K ${r.exp_k} (now ${r.k})`);
  }
  if (r.sa != null && ACTIVE_SUN.has(r.sa)) {
    out.push(`Solar activity: ${r.sa} — sudden fade-outs possible on the daylit side`);
  }
  if (r.au === true) out.push("Aurora: paths near the poles (e.g. to North America, Japan) may be weak");
  return out;
}

// The K the band estimate uses: the expected one when a storm is likely.
export function estimateK(r: SolarFigures): number | null {
  if (r.exp_k != null && r.k !== null && r.exp_k > r.k && r.exp_k >= STORM_EXP_K) return r.exp_k;
  return r.k;
}
