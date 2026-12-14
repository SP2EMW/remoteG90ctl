// SPDX-License-Identifier: GPL-3.0-or-later
//
// Where a station roughly is, from its callsign alone (web/src/approx-place.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { approxPlace, locatorOf } from "../../src/remoteg90ctl/server/static/approx-place.js";
import { locatorCentre, distanceKm } from "../../src/remoteg90ctl/server/static/propagation.js";

const near = (call, lat, lon, km = 600) => {
  const p = approxPlace(call);
  assert.ok(p !== null, call);
  const d = distanceKm(p, { lat, lon });
  assert.ok(d < km, `${call}: ${p.area} ${p.lat},${p.lon} is ${Math.round(d)} km off`);
  return p.area;
};

test("a state's point for most calls", () => {
  assert.equal(near("SP2EMW", 52.2, 19.1), "Poland");
  assert.equal(near("F5XYZ", 46.6, 2.5), "France");
  assert.equal(near("DL1ABC", 51.0, 10.0), "Fed. Rep. of Germany");
  near("ZL2ABC", -41, 174, 1000);
  assert.equal(approxPlace("Q0QQQ"), null);
  assert.equal(approxPlace("<...>"), null);
});

test("the call district in the largest states", () => {
  assert.equal(near("W6ABC", 36.8, -119.4), "W6: California");
  assert.equal(near("K1ABC", 42.4, -71.4), "K1: New England");
  assert.equal(near("AA9XX", 41.9, -87.6), "AA9: Illinois, Indiana, Wisconsin");
  assert.equal(near("KH6ABC", 21.3, -157.8), "Hawaii");
  assert.equal(near("KL7XYZ", 61.2, -149.9, 800), "Alaska");
  assert.equal(near("KP4AA", 18.4, -66.1), "Puerto Rico");
  assert.equal(near("VE3XYZ", 43.7, -79.4), "VE3: Ontario");
  assert.equal(near("VO1AA", 47.6, -52.7), "Newfoundland");
  assert.equal(near("RA3ABC", 55.75, 37.6), "RA3: Central Russia");
  assert.equal(near("UA9AA", 56.8, 60.6, 800), "UA9: the Urals and Western Siberia");
  assert.equal(near("RA0FF", 48.5, 135.1, 1500), "RA0: Eastern Siberia and the Far East");
  assert.equal(near("JA1XYZ", 35.7, 139.7), "JA1: Kanto");
  assert.equal(near("JA8ABC", 43.06, 141.35), "JA8: Hokkaido");
  // The digit after the prefix's letter (code review 2026-12-11, E2, E3).
  assert.equal(near("7K1ABC", 35.7, 139.7), "7K1: Kanto");
  assert.equal(near("7N4XYZ", 34.4, 132.5, 800), "7N4: Chugoku");
  assert.equal(near("KL4AB", 61.2, -149.9, 800), "Alaska");
  assert.equal(near("AL0X", 61.2, -149.9, 800), "Alaska");
  assert.equal(near("KH4AA", 28.2, -177.4), "Midway Island");
  assert.equal(near("KH9XX", 19.3, 166.6), "Wake Island");
  assert.equal(near("VK6ABC", -31.95, 115.86, 1000), "VK6: Western Australia");
  assert.equal(near("PY2ABC", -23.55, -46.6), "PY2: São Paulo");
  assert.equal(near("BY1PK", 39.9, 116.4), "BY1: Beijing");
  assert.equal(near("UA2FAA", 54.7, 20.5), "Kaliningrad");
  assert.equal(near("EA8ABC", 28.1, -15.4), "Canary Islands");
  assert.equal(near("KG4AB", 19.9, -75.2), "Guantanamo Bay");
  assert.equal(near("KG4ABC", 33.5, -83.5), "KG4: the Southeast");
  assert.equal(approxPlace("SP2EMW/MM"), null); // at sea
  // A portable call: the shortest part is the place.
  assert.equal(near("W6/SP2EMW", 36.8, -119.4), "W6: California");
  assert.equal(near("SP2EMW/P", 52.2, 19.1), "Poland");
});

test("a point's 4-character locator", () => {
  assert.equal(locatorOf(53.5, 19.0), "JO93");
  const c = locatorCentre("FN31");
  assert.equal(locatorOf(c.lat, c.lon), "FN31");
  assert.equal(locatorOf(-90, -180), "AA00");
  assert.equal(locatorOf(90, 180), "RR99");
});
