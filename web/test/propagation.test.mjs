// SPDX-License-Identifier: GPL-3.0-or-later
//
// The Propagation window's arithmetic (web/src/propagation.ts): the Sun's
// place and height for the day, night and grey line map.

import assert from "node:assert/strict";
import { test } from "node:test";

import { darkness, locatorCentre, subsolarPoint, sunElevation } from "../../src/remoteg90ctl/server/static/propagation.js";

const near = (a, b, tolerance, what) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a} vs ${b}`);

test("the Sun is overhead where the almanac says", () => {
  // June solstice: over the Tropic of Cancer; at 12:00 UTC near Greenwich
  // (the equation of time moves it under 1 degree).
  let sun = subsolarPoint(Date.UTC(2026, 5, 21, 12, 0));
  near(sun.lat, 23.44, 0.1, "June declination");
  near(sun.lon, 0, 1, "June noon longitude");
  // December solstice, 00:00 UTC: Tropic of Capricorn, near the date line.
  sun = subsolarPoint(Date.UTC(2026, 11, 21, 0, 0));
  near(sun.lat, -23.44, 0.1, "December declination");
  near(Math.abs(sun.lon), 180, 1.5, "December midnight longitude");
  // Early November: the equation of time is about +16 min (solar noon at
  // Greenwich 11:44 UTC), so at 12:00 UTC the Sun is about 4 degrees west.
  sun = subsolarPoint(Date.UTC(2026, 10, 3, 12, 0));
  near(sun.lon, -4.1, 0.3, "November noon longitude");
  near(sun.lat, -15.2, 0.3, "November declination");
});

test("day, grey line and night", () => {
  const sun = { lat: 0, lon: 0 };
  near(sunElevation(0, 0, sun), 90, 1e-9, "overhead");
  near(sunElevation(0, 90, sun), 0, 1e-9, "on the horizon");
  near(sunElevation(0, 180, sun), -90, 1e-9, "opposite");
  assert.equal(darkness(10), 0);
  assert.equal(darkness(-3), 0.5);
  assert.equal(darkness(-20), 1);
});

test("the middle of a locator", () => {
  const jo93 = locatorCentre("JO93");
  near(jo93.lon, 19, 1e-9, "JO93 lon");
  near(jo93.lat, 53.5, 1e-9, "JO93 lat");
  const jo93aa = locatorCentre("jo93aa");
  near(jo93aa.lon, 18 + 2.5 / 60, 1e-9, "JO93aa lon");
  near(jo93aa.lat, 53 + 1.25 / 60, 1e-9, "JO93aa lat");
  assert.equal(locatorCentre("ZZ99"), null);
});

test("the FT8 band scan: who was heard, with a locator when sent", async () => {
  const { heardFrom, addHeard, keptScan, SCAN_KEPT_MS } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  assert.deepEqual(heardFrom("CQ SP2EMW JO93", "SP2EMW"), { call: "SP2EMW", grid: "JO93" });
  assert.deepEqual(heardFrom("CQ POTA EI6IF IO63", "EI6IF"), { call: "EI6IF", grid: "IO63" });
  assert.deepEqual(heardFrom("DL1XYZ SP2EMW -12", "SP2EMW"), { call: "SP2EMW", grid: null });
  assert.deepEqual(heardFrom("DL1XYZ SP2EMW RR73", "SP2EMW"), { call: "SP2EMW", grid: null });
  assert.equal(heardFrom("TNX 73", null), null);
  const stations = new Map();
  addHeard(stations, { call: "SP2EMW", band: "20m", snr: -12, grid: null, at: 1 });
  addHeard(stations, { call: "SP2EMW", band: "20m", snr: -5, grid: "JO93", at: 2 });
  addHeard(stations, { call: "SP2EMW", band: "40m", snr: -20, grid: null, at: 3 });
  assert.equal(stations.size, 2);
  assert.deepEqual(stations.get("SP2EMW 20m"), { call: "SP2EMW", band: "20m", snr: -5, grid: "JO93", at: 2 });
  const saved = JSON.stringify({ at: 1000, stations: [...stations.values()] });
  assert.equal(keptScan(saved, 1000 + SCAN_KEPT_MS).stations.length, 2);
  assert.equal(keptScan(saved, 1001 + SCAN_KEPT_MS), null); // older than three hours
  assert.equal(keptScan("broken", 0), null);
});

test("solar figures graded good, fair or poor", async () => {
  const { solarGrade } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  assert.deepEqual([150, 120, 119, 87, 80, 79, 65].map((v) => solarGrade("SFI", v)), ["good", "good", "fair", "fair", "fair", "poor", "poor"]);
  assert.deepEqual([0, 9, 10, 29, 30].map((v) => solarGrade("A", v)), ["good", "good", "fair", "fair", "poor"]);
  assert.deepEqual([0, 2, 3, 4, 5, 9].map((v) => solarGrade("K", v)), ["good", "good", "fair", "fair", "poor", "poor"]);
});

test("band conditions: counts and the rough estimate", async () => {
  const { countGrade, estimateGrade } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  assert.deepEqual([0, 2, 3, 9, 10].map(countGrade), ["poor", "poor", "fair", "fair", "good"]);
  // light: path/station 0 night .. 1 day; winter -1 summer .. 1 winter.
  const night = { path: 0, station: 0, sunUp: false, winter: 0 };
  const day = { path: 1, station: 1, sunUp: true, winter: 0 };
  // Low sun activity at night: 10 m closed, 30 m too high, 40 m and 80 m good.
  assert.equal(estimateGrade(28.5, 75, 1, night), "poor");
  assert.equal(estimateGrade(10.12, 75, 1, night), "poor");
  assert.equal(estimateGrade(7.1, 75, 1, night), "good");
  assert.equal(estimateGrade(3.6, 75, 1, night), "good");
  // A winter night at low activity: 40 m goes over the MUF for a 3000 km hop.
  assert.equal(estimateGrade(7.1, 75, 1, { ...night, winter: 1 }), "poor");
  // High activity by day: 10 m good, 80 m poor (absorption).
  assert.equal(estimateGrade(28.5, 200, 1, day), "good");
  assert.equal(estimateGrade(3.6, 200, 1, day), "poor");
  // A storm lowers it: 20 m by day at SFI 85 goes from good to fair.
  assert.equal(estimateGrade(14.15, 85, 1, day), "good");
  assert.equal(estimateGrade(14.15, 85, 6, day), "fair");
  // The MUF grows more slowly than SFI, and is higher by day in winter.
  const { estimateMuf, f2Daylight, destination, daylight } = await import(
    "../../src/remoteg90ctl/server/static/propagation.js"
  );
  const low = estimateMuf(70, null, day);
  const mid = estimateMuf(135, null, day);
  const high = estimateMuf(200, null, day);
  assert.ok(Math.abs(low - 17) < 0.01 && Math.abs(high - 37) < 0.01);
  assert.ok(mid - low > high - mid); // concave in SFI
  assert.ok(estimateMuf(120, null, { ...day, winter: 1 }) > estimateMuf(120, null, { ...day, winter: -1 }));
  assert.ok(estimateMuf(120, null, { ...night, winter: 1 }) < estimateMuf(120, null, { ...night, winter: -1 }));
  // The F2 layer lags: at JO93 on 21 December (sunset about 14:25 UTC) there
  // is still some day ionisation an hour after sunset, none at midnight.
  const at = (h, m) => Date.UTC(2026, 11, 21, h, m);
  const jo93 = { lat: 53.5, lon: 17 };
  assert.ok(f2Daylight(jo93.lat, jo93.lon, at(15, 30)) > 0.2);
  assert.equal(f2Daylight(jo93.lat, jo93.lon, at(0, 0)), 0);
  assert.equal(f2Daylight(jo93.lat, jo93.lon, at(11, 0)), 1);
  // 1500 km starting due east of 53.5 N 17 E: a great circle, so it ends a
  // little south of the parallel, near 51.4 N 39.0 E.
  const east = destination(53.5, 17, 90, 1500);
  assert.ok(Math.abs(east.lon - 38.96) < 0.05 && Math.abs(east.lat - 51.41) < 0.05);
  // In December the northern hemisphere has winter.
  const dec = daylight(jo93, at(15, 30));
  assert.equal(dec.winter > 0.9, true);
  // The path is the average of the directions: half an hour after sunset it
  // is no longer a full day, though the points west of the station still are.
  assert.ok(dec.path > 0.2 && dec.path < 0.8);
  // An hour after sunset at JO93 (28 November, 15:30 UTC) the F2 layer still
  // has day ionisation, but the D layer is gone: 80 m is not absorbed.
  const dusk = daylight({ lat: 53.5, lon: 19 }, Date.UTC(2026, 10, 28, 15, 30));
  assert.equal(dusk.sunUp, false);
  assert.ok(dusk.station > 0.3);
  assert.equal(estimateGrade(3.6, 87, 1, dusk), "good");
  assert.equal(estimateGrade(3.6, 87, 1, daylight({ lat: 53.5, lon: 19 }, Date.UTC(2026, 10, 28, 11, 0))), "poor");
});

test("WCY extras: trend, warnings and the K for the estimate", async () => {
  const { trend, solarWarnings, estimateK } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  assert.deepEqual([trend(90, 87), trend(87, 90), trend(87, 87), trend(87, null)], ["↑", "↓", "→", ""]);
  assert.deepEqual(solarWarnings({ sfi: 87, k: 1, exp_k: 2, sa: "qui", au: false }), []);
  assert.deepEqual(solarWarnings({ sfi: 87, k: 2, exp_k: 5, sa: "eru", au: true }), [
    "Geomagnetic storm likely: expected K 5 (now 2)",
    "Solar activity: eru — sudden fade-outs possible on the daylit side",
    "Aurora: paths near the poles (e.g. to North America, Japan) may be weak",
  ]);
  assert.equal(estimateK({ sfi: 87, k: 2, exp_k: 5 }), 5);
  assert.equal(estimateK({ sfi: 87, k: 2, exp_k: 3 }), 2); // below the storm level
  assert.equal(estimateK({ sfi: 87, k: 2 }), 2);
});

test("the estimate with A, SA and the long path", async () => {
  const { estimateDetail, estimateMuf, longPathDetail } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  const day = { path: 1, station: 1, sunUp: true, winter: 0 };
  const night = { path: 0, station: 0, sunUp: false, winter: 0 };
  // A day of storm lowers the MUF even when K has calmed down.
  assert.ok(estimateMuf(120, 1, day, 35) < estimateMuf(120, 1, day, 5));
  assert.equal(estimateMuf(120, 5, day, 5), estimateMuf(120, 1, day, 35));
  // 20 m by day at SFI 85: good; an eruptive Sun lowers it (below 15 MHz), not 17 m.
  assert.equal(estimateDetail(14.15, 85, day, { k: 1 }).grade, "good");
  const eru = estimateDetail(14.15, 85, day, { k: 1, sa: "eru" });
  assert.equal(eru.grade, "fair");
  assert.match(eru.reasons.join(), /solar activity \(eru\)/);
  assert.equal(estimateDetail(18.1, 85, day, { k: 1, sa: "eru" }).grade, estimateDetail(18.1, 85, day, { k: 1 }).grade);
  // A major flare: below 10 MHz poor.
  assert.equal(estimateDetail(7.1, 120, day, { k: 1, sa: "maj" }).grade, "poor");
  // Flares count only while the Sun is up at the station, even if the path
  // is still light.
  const dusk = { path: 1, station: 0.7, sunUp: false, winter: 0 };
  assert.equal(estimateDetail(14.15, 85, dusk, { k: 1, sa: "eru" }).grade, estimateDetail(14.15, 85, dusk, { k: 1 }).grade);
  assert.equal(estimateDetail(3.6, 85, dusk, { k: 1, sa: "maj" }).reasons.length, 0);
  // At night flares do nothing.
  assert.equal(estimateDetail(7.1, 75, night, { k: 1, sa: "maj" }).grade, estimateDetail(7.1, 75, night, { k: 1 }).grade);
  // The long path: a step below; with aurora the low bands poor.
  const sp = estimateDetail(14.15, 120, day, { k: 1 });
  assert.equal(sp.grade, "good");
  assert.equal(longPathDetail(sp, 14.15, false).grade, "fair");
  assert.equal(longPathDetail(sp, 14.15, true).grade, "poor");
  const sp40 = estimateDetail(7.1, 75, night, { k: 1 });
  assert.equal(longPathDetail(sp40, 7.1, true).grade, "poor");
  assert.match(longPathDetail(sp40, 7.1, true).reasons.join(), /aurora/);
});

test("after sunset in winter the high bands close (JO93, 29 November 15 UTC)", async () => {
  const { daylight, estimateDetail } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  // An FT8 scan at 14:58 UTC heard 72 stations on 20 m, 15 on 17 m, 6 on 15 m,
  // 7 on 12 m and 3 on 10 m (SFI 101, K 0, SA eru).
  const light = daylight({ lat: 53.5, lon: 19 }, Date.UTC(2026, 10, 29, 15, 0));
  const grade = (mhz) => estimateDetail(mhz, 101, light, { k: 0, a: 0, sa: "eru" }).grade;
  assert.equal(grade(14.07), "good");
  assert.equal(grade(18.1), "fair");
  assert.equal(grade(21.07), "poor");
  assert.equal(grade(24.9), "poor");
  assert.equal(grade(28.07), "poor");
});

test("distance for the map's bubble", async () => {
  const { distanceKm } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  // Warsaw - Berlin, about 517 km; a quarter of the equator, about 10008 km.
  assert.ok(Math.abs(distanceKm({ lat: 52.23, lon: 21.01 }, { lat: 52.52, lon: 13.40 }) - 517) < 5);
  assert.ok(Math.abs(distanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 90 }) - 10008) < 5);
  assert.equal(distanceKm({ lat: 10, lon: 10 }, { lat: 10, lon: 10 }), 0);
});

test("a great circle: both ends, steps, no jump in longitude", async () => {
  const { bearingDeg, distanceKm, greatCircle } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  const home = { lat: 53.5, lon: 17 };
  assert.ok(Math.abs(bearingDeg(home, { lat: 40, lon: 17 }) - 180) < 0.01);
  assert.ok(Math.abs(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 10 }) - 90) < 0.01);
  const tokyo = { lat: 35.7, lon: 139.7 };
  const path = greatCircle(home, tokyo);
  assert.deepEqual(path[0], home);
  assert.ok(Math.abs(path[path.length - 1].lat - tokyo.lat) < 1e-9 && Math.abs(path[path.length - 1].lon - tokyo.lon) < 1e-9);
  assert.equal(path.length, Math.ceil(distanceKm(home, tokyo) / 250) + 1);
  // Over the north: higher than both ends on the way.
  assert.ok(Math.max(...path.map((p) => p.lat)) > 60);
  for (let i = 1; i < path.length; i++) {
    assert.ok(Math.abs(distanceKm(path[i - 1], path[i]) - 250) < 1 || i === path.length - 1);
    assert.ok(Math.abs(path[i].lon - path[i - 1].lon) <= 180);
  }
  // Across the date line the longitudes run on.
  const pacific = greatCircle({ lat: 0, lon: 175 }, { lat: 0, lon: -170 });
  assert.ok(pacific[pacific.length - 1].lon > 180);
  assert.equal(greatCircle(home, home).length, 1);
});

test("the SNR field, like a hypsometric map: dense where many stations were heard, faint around a lone one", async () => {
  const { destination, FIELD_SIGMA_KM, FIELD_STEP_DB, snrBand, snrColour, snrField } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  assert.equal(FIELD_SIGMA_KM, 500);
  const at = (field, lat, lon) => {
    const i = Math.floor(90 - lat) * field.cols + Math.floor(lon + 180);
    return { snr: field.snr[i], alpha: field.alpha[i] };
  };
  // A lone station: a faint glow, gone three widths out.
  const one = snrField([{ lat: 62.5, lon: -149.5, snr: -18 }]);
  const here = at(one, 62.5, -149.5);
  assert.ok(Math.abs(here.snr + 18) < 1e-6 && here.alpha > 0.45 && here.alpha <= 0.5, JSON.stringify(here));
  const near = destination(62.5, -149.5, 180, 500);
  assert.ok(at(one, near.lat, near.lon).alpha < 0.35);
  const far = destination(62.5, -149.5, 90, 1600);
  assert.ok(Number.isNaN(at(one, far.lat, far.lon).snr) && at(one, far.lat, far.lon).alpha === 0);
  // Many stations: opaque, the SNR their weighted mean.
  const many = snrField(Array.from({ length: 10 }, (_, k) => ({ lat: 50.5 + (k % 3) * 0.5, lon: 10.5 + k * 0.3, snr: k % 2 ? -4 : -6 })));
  const centre = at(many, 51.5, 11.5);
  assert.equal(centre.alpha, 1);
  assert.ok(centre.snr > -6 && centre.snr < -4, `${centre.snr}`);
  // Two stations: between them a value between theirs.
  const two = snrField([
    { lat: 50.5, lon: 10.5, snr: -20 },
    { lat: 50.5, lon: 16.5, snr: 0 },
  ]);
  const left = at(two, 50.5, 11.5).snr;
  const right = at(two, 50.5, 15.5).snr;
  assert.ok(left < -10 && right > -10, `${left} ${right}`);
  // A place guessed from the callsign weighs half.
  const half = snrField([{ lat: 62.5, lon: -149.5, snr: -18, weight: 0.5 }]);
  assert.ok(Math.abs(at(half, 62.5, -149.5).alpha - here.alpha / 2) < 1e-6);
  // Across the date line and near a pole nothing breaks.
  const edge = snrField([{ lat: 0.5, lon: 179.5, snr: 3 }, { lat: 88.5, lon: 0.5, snr: 5 }]);
  assert.ok(Math.abs(at(edge, 0.5, -179.5).snr - 3) < 1e-6);
  assert.ok(Math.abs(at(edge, 89.5, 120.5).snr - 5) < 1e-6);
  // 5 dB bands, and their colours: blue at -20 and below, green -10, yellow 0, red +10 and above.
  assert.equal(FIELD_STEP_DB, 5);
  assert.deepEqual([-21, -17.6, -12, -2.4, 2.6, 12].map(snrBand), [-20, -20, -10, 0, 5, 10]);
  assert.deepEqual(snrColour(-30), [59, 108, 255]);
  assert.deepEqual(snrColour(-10), [63, 191, 111]);
  assert.deepEqual(snrColour(0), [255, 209, 102]);
  assert.deepEqual(snrColour(25), [255, 90, 79]);
});

test("the band scan's time counts the period lost to tuning on each band", async () => {
  const { scanSeconds } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  assert.equal(scanSeconds(1, 1), 30);
  assert.equal(scanSeconds(10, 4), 750);
  assert.equal(scanSeconds(9, 4, 5), 750); // just started on the first of ten
  assert.equal(scanSeconds(0, 4, 1), 15); // the last period of the last band
});

test("the WSPR band scan's slots: none lost between bands, the time to the end", async () => {
  const { nextSlot, wsprSeconds } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  const s = (n) => n * 1000;
  assert.equal(nextSlot(s(60), Infinity), s(120)); // tuning in the middle of a slot
  assert.equal(nextSlot(s(60), s(60)), s(120)); // tuned there: the next one
  assert.equal(nextSlot(s(117), s(118)), s(120)); // retuned at a slot's end
  assert.equal(nextSlot(s(123), s(124)), s(120)); // a little late: still this one
  assert.equal(nextSlot(s(127), s(127)), s(240)); // too late
  assert.equal(nextSlot(s(300), s(118)), s(240)); // the second slot on the band
  assert.equal(nextSlot(s(355), s(118)), s(360)); // its signals are over
  assert.equal(wsprSeconds(10, 3), 3600);
  assert.equal(wsprSeconds(2, 3, 1), 840);
});

test("WSPR stations: the unknown ones left out, the power in watts", async () => {
  const { addHeard, dbmText, heardWspr } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  const d = { dt: 0, freq: 1500, drift: 0 };
  const heard = heardWspr([
    { ...d, call: "K1ABC", grid: "FN42", dbm: 37, snr: -20 },
    { ...d, call: "<...>", grid: "FN42AX", dbm: 23, snr: -10 },
    { ...d, call: "PJ4/K1ABC", grid: null, dbm: 30, snr: -25 },
  ]);
  assert.deepEqual(heard.map((h) => h.call), ["K1ABC", "PJ4/K1ABC"]);
  // A compound callsign sends its locator in another slot.
  const stations = new Map();
  addHeard(stations, { ...heard[1], band: "20m", at: 1 });
  addHeard(stations, { call: "PJ4/K1ABC", grid: "FK52UD", dbm: 30, snr: -27, band: "20m", at: 2 });
  assert.deepEqual([...stations.values()], [{ call: "PJ4/K1ABC", grid: "FK52UD", dbm: 30, snr: -25, band: "20m", at: 2 }]);
  const watts = [[0, "1 mW"], [7, "5 mW"], [23, "200 mW"], [27, "500 mW"], [30, "1 W"], [37, "5 W"], [43, "20 W"], [50, "100 W"], [60, "1000 W"]];
  for (const [dbm, text] of watts) assert.equal(dbmText(dbm), text);
});

test("one field from several scans: each SNR brought to a 20 W station, better and newer sources believed more", async () => {
  const { BEACON_DBM, beaconSnr, FT8_DBM, fieldPoint, snrField } = await import("../../src/remoteg90ctl/server/static/propagation.js");
  const place = { lat: 50.5, lon: 10.5 };
  const close = (a, b) => assert.ok(Math.abs(a - b) < 0.05, `${a} ${b}`);
  close(fieldPoint(place, -20, 23, 1, 1, 0).snr, 0); // WSPR with 0.2 W
  close(fieldPoint(place, -20, 37, 1, 1, 0).snr, -14); // with 5 W
  close(fieldPoint(place, -10, FT8_DBM, 1, 0.5, 0).snr, -14);
  // A beacon's 100 W dash 24.3 dB over the noise in 47 Hz: +7 in 2500 Hz, 0 with 20 W.
  close(fieldPoint(place, beaconSnr(24.25), BEACON_DBM, 1, 1, 0).snr, 0);
  // An hour halves the trust, not the weight; a clock set back does not raise it.
  const old = fieldPoint(place, 0, 43, 0.5, 1, 3_600_000);
  assert.deepEqual([old.weight, old.trust], [0.5, 0.5]);
  assert.equal(fieldPoint(place, 0, 43, 1, 1, -5000).trust, 1);
  // The mean goes by the trust, the opacity does not.
  const field = snrField([{ ...place, snr: 0, trust: 1 }, { ...place, snr: -12, trust: 0.5 }]);
  const i = Math.floor(90 - 50.5) * field.cols + Math.floor(190.5);
  close(field.snr[i], -4);
  close(field.alpha[i], 1);
});
