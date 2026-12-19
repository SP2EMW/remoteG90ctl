// SPDX-License-Identifier: GPL-3.0-or-later
//
// The country of a callsign from cty.dat (web/src/countries.ts).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { COUNTRIES, CTY_VERSION, PREFIXES } from "../../src/remoteg90ctl/server/static/countries-data.js";
import { countryAt, countryOf, knownPrefix, otherPlaces } from "../../src/remoteg90ctl/server/static/countries.js";

test("calls get the country of their prefix", () => {
  for (const [call, country] of [
    ["SP2EMW", "Poland"],
    ["3Z0X", "Poland"],
    ["HF100PZK", "Poland"],
    ["DL1XYZ", "Fed. Rep. of Germany"],
    ["9A1A", "Croatia"],
    ["2E0ABC", "England"],
    ["G4ABC", "England"],
    ["GM4ABC", "Scotland"],
    ["JA1ABC", "Japan"],
    ["K1ABC", "United States"],
    ["AA9XX", "United States"],
    ["KH6ABC", "Hawaii"],
    ["KL7XYZ", "Alaska"],
    ["EA3ABC", "Spain"],
    ["EA8ABC", "Canary Islands"],
    ["UA3ABC", "European Russia"],
    ["ua9abc", "Asiatic Russia"],
    ["UA2FAA", "Kaliningrad"],
    ["VP8ABC", "Falkland Islands"],
    ["3D2ABC", "Fiji"],
    ["1A0KM", "Sov Mil Order of Malta"],
    ["PJ4A", "Bonaire"],
    ["IT9ABC", "Sicily"],
  ]) {
    assert.equal(countryOf(call), country, call);
  }
});

test("a whole call in the file goes before its prefix", () => {
  assert.equal(countryOf("3D2RI"), "Rotuma Island");
  assert.equal(countryOf("3D2RI/P"), "Rotuma Island");
  assert.equal(countryOf("3D2CCC"), "Conway Reef");
  // In two entries: the more exact one.
  assert.equal(countryOf("GB4LER"), "Shetland Islands");
});

test("KG4 is Guantanamo Bay only with two letters after it", () => {
  assert.equal(countryOf("KG4AB"), "Guantanamo Bay");
  assert.equal(countryOf("KG4AB/P"), "Guantanamo Bay");
  assert.equal(countryOf("KG4/SP2EMW"), "Guantanamo Bay");
  assert.equal(countryOf("KG4ABC"), "United States");
  assert.equal(countryOf("KG4A"), "United States");
  assert.equal(countryOf("KG5AB"), "United States");
});

test("portable and other parts after a slash", () => {
  assert.equal(countryOf("SP2EMW/P"), "Poland");
  assert.equal(countryOf("SP2EMW/R"), "Poland"); // a rover, not Russia
  assert.equal(countryOf("K1ABC/R"), countryOf("K1ABC"));
  assert.equal(countryOf("R/SP2EMW"), countryOf("SP2EMW"));
  assert.equal(countryOf("DL/SP2EMW"), "Fed. Rep. of Germany");
  assert.equal(countryOf("SP2EMW/DL"), "Fed. Rep. of Germany");
  assert.equal(countryOf("F/SP2EMW/P"), "France");
  assert.equal(countryOf("KH6/W1ABC"), "Hawaii");
  assert.equal(countryOf("W1ABC/4"), "United States");
});

test("at sea or in the air a station is in no country, and its call is still one", () => {
  for (const call of ["SP2EMW/MM", "SP2EMW/AM", "DL/SP2EMW/mm"]) {
    assert.equal(countryOf(call), null, call);
    assert.ok(knownPrefix(call), call);
    assert.deepEqual(otherPlaces(call), []);
  }
});

test("unknown calls and words give nothing", () => {
  for (const text of ["<...>", "", "Q0QQQ", "CQ DX", "/P", "DE1ABC"]) {
    assert.equal(countryOf(text), null, text);
    assert.ok(!knownPrefix(text), text);
  }
});

test("where else a prefix is used", () => {
  assert.deepEqual(otherPlaces("3D2ABC"), ["Conway Reef", "Rotuma Island"]);
  assert.deepEqual(otherPlaces("3D2RI"), []); // known by the whole call
  assert.deepEqual(otherPlaces("SP2EMW"), []);
  assert.ok(otherPlaces("VP8ABC").length >= 3);
});

test("the continent and a point", () => {
  const at = countryAt("EA8ABC");
  assert.equal(at.continent, "AF");
  assert.ok(Math.abs(at.lat - 28) < 2 && Math.abs(at.lon + 16) < 2, `${at.lat} ${at.lon}`); // west is negative here
  assert.equal(countryAt("JA1ABC").continent, "AS");
  assert.ok(countryAt("JA1ABC").lon > 130);
});

test("the table is made from the file in the repository, with its licence", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.ok(read("../data/cty.dat").includes(`=VER${CTY_VERSION}`));
  assert.equal(COUNTRIES.length, PREFIXES.length);
  const licence = read("../data/cty-LICENSE.txt").split("\n").filter((l) => l !== "");
  const served = read("../../src/remoteg90ctl/server/static/countries-data.js");
  for (const line of licence) assert.ok(served.includes(`// ${line}`), line);
});
