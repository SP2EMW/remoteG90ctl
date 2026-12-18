// SPDX-License-Identifier: GPL-3.0-or-later
//
// The settings file (web/src/settings-file.ts; owner's decision 2026-12-15).

import { test } from "node:test";
import assert from "node:assert/strict";
import { describeImport, makeSettingsFile, parseSettingsFile } from "../../src/remoteg90ctl/server/static/settings-file.js";

const page = new Map([["remoteg90ctl.txGain", "-3"], ["remoteg90ctl.tuneStep", "500"]]);

test("a file exported reads back the same", () => {
  const text = makeSettingsFile("0.13.0rc3", "SP1ABC", "JO82lj", page, { "window.ft8": "10,20" }, new Date("2026-12-15T10:00:00Z"));
  const file = parseSettingsFile(text);
  assert.equal(file.callsign, "SP1ABC");
  assert.equal(file.locator, "JO82lj");
  assert.deepEqual(file.page, Object.fromEntries(page));
  assert.deepEqual(file.layout, { "window.ft8": "10,20" });
  assert.equal(file.exported, "2026-12-15T10:00:00.000Z");
});

test("anything else is refused with a reason", () => {
  assert.throws(() => parseSettingsFile("not json"), /not JSON/);
  assert.throws(() => parseSettingsFile("{}"), /not a remoteG90ctl settings file/);
  assert.throws(() => parseSettingsFile(JSON.stringify({ format: "remoteg90ctl-settings", version: 2, page: {} })), /version 2/);
  assert.throws(() => parseSettingsFile(JSON.stringify({ format: "remoteg90ctl-settings", version: 1, page: { a: 1 } })), /page: a/);
  assert.throws(() => parseSettingsFile(JSON.stringify({ format: "remoteg90ctl-settings", version: 1, page: [] })), /page: not an object/);
  const many = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, "v"]));
  assert.throws(() => parseSettingsFile(JSON.stringify({ format: "remoteg90ctl-settings", version: 1, page: many })), /more than 200/);
  assert.throws(() => parseSettingsFile("x".repeat(300 * 1024)), /too large/);
});

test("the question names a change of locator and another account", () => {
  const file = parseSettingsFile(makeSettingsFile("1", "SP2XYZ", "FN31pr", page, {}));
  const question = describeImport(file, "SP1ABC", "JO82lj", true);
  assert.match(question, /another account's \(SP2XYZ\)/);
  assert.match(question, /JO82lj → FN31pr/);
  // Only the administrator changes a locator (D54; data review Z10).
  const notAdmin = describeImport(file, "SP1ABC", "JO82lj", false);
  assert.match(notAdmin, /FN31pr\) is not imported: only the administrator/);
  assert.doesNotMatch(notAdmin, /→/);
  assert.match(question, /radio's settings are not changed/);
  const same = describeImport(parseSettingsFile(makeSettingsFile("1", "SP1ABC", "JO82LJ", page, {})), "SP1ABC", "JO82lj");
  assert.doesNotMatch(same, /locator|another account/);
});

test("a locator the server would refuse is refused before anything changes", () => {
  const file = (locator) => JSON.stringify({ format: "remoteg90ctl-settings", version: 1, locator, page: {} });
  assert.throws(() => parseSettingsFile(file("JO8")), /QTH locator JO8/);
  assert.throws(() => parseSettingsFile(file("ZZ82")), /QTH locator/);
  assert.equal(parseSettingsFile(file("jo82LJ")).locator, "jo82LJ");
  assert.equal(parseSettingsFile(file("")).locator, "");
});

test("the consent to connect to PSK Reporter is neither exported nor imported (D70)", () => {
  const page = new Map([
    ["remoteg90ctl.heardby", "1"],
    ["ft8.tone", "1500"],
  ]);
  const text = makeSettingsFile("0.13.0", "SP1ABC", "JO82lj", page, {});
  assert.equal(JSON.parse(text).page["remoteg90ctl.heardby"], undefined);
  const forged = JSON.parse(text);
  forged.page["remoteg90ctl.heardby"] = "1";
  const file = parseSettingsFile(JSON.stringify(forged));
  assert.equal(file.page["remoteg90ctl.heardby"], undefined);
  assert.equal(file.page["ft8.tone"], "1500");
});
