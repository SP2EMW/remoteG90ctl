// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  clockNote,
  clockOffset,
  emergencyAt,
  emergencyMarks,
  MAX_REQUEST_BYTES,
  chunks,
  countWords,
  isNear,
  missing,
  onAirMode,
  parseKhz,
  parseUtc,
  printable,
  readingParts,
  requestBytes,
  shownMode,
  spell,
  tuneTarget,
} from "../../src/remoteg90ctl/server/static/emcomm.js";
import { HELP, helpFor } from "../../src/remoteg90ctl/server/static/emcomm-help.js";

const FULL = {
  form: "full",
  template: "international",
  exercise: false,
  number: 32,
  precedence: "P",
  origin: "SP1ABC",
  check: 4,
  place: "pool-town",
  time: "2215",
  date: "2026-01-14",
  address: "hospital lake city",
  text: "two ambulances needed stop",
  signature: "red cross",
};

test("the check counts words as the server does", () => {
  assert.equal(countWords("rain-way 28 stop X"), 4);
  assert.equal(countWords("  a\n b\t"), 2);
  assert.equal(countWords(""), 0);
});

test("callsigns and numbers are spelled in the template's alphabet", () => {
  assert.equal(spell("SP1A/P", "international"), "Sierra Papa one Alfa stroke Papa");
  assert.equal(spell("SP1A", "polish"), "Stanisław Paweł jeden Adam");
  assert.equal(spell("Łódź-2,", "polish"), "Ludwik Olga Dorota Zygmunt łącznik dwa");
  for (const t of ["international", "polish"]) {
    assert.equal(spell("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", t).split(" ").length, 36);
  }
});

test("a message is read in the order of the procedure", () => {
  const parts = readingParts(FULL);
  assert.deepEqual(
    parts.map((p) => p.say),
    ["message begins", "number", "precedence", "station of origin", "check", "place", "time, UTC", "date", "address", "text", "signature", "message ends, over"],
  );
  assert.equal(parts[1].spelled, "three two");
  assert.equal(parts[2].words, "priority");
  const polish = readingParts({ ...FULL, template: "polish", form: "quick", exercise: true });
  assert.deepEqual(
    polish.map((p) => p.say),
    ["ćwiczenia, ćwiczenia, ćwiczenia", "nadaję wiadomość", "numer", "stacja nadania", "czas UTC", "adresat", "tekst", "podpis", "ćwiczenia, ćwiczenia, ćwiczenia", "koniec wiadomości, odbiór"],
  );
  // What was not received is left out, never guessed.
  assert.equal(readingParts({ ...FULL, number: null, place: "" }).some((p) => ["number", "place"].includes(p.say)), false);
});

test("the text is read in pieces, and no word is lost", () => {
  assert.deepEqual(chunks("one two stop three X four"), ["one two stop", "three X", "four"]);
  assert.deepEqual(chunks("a b c d e f g h i j"), ["a b c d e f g h", "i j"]);
  const text = "please  send us information about following persons stop\nwalter smith 4 stop adam";
  assert.equal(chunks(text).join(" "), text.split(/\s+/).join(" "));
  assert.deepEqual(chunks(" "), []);
});

test("what a message of ours still needs", () => {
  assert.deepEqual(missing(FULL), []);
  assert.deepEqual(missing({ ...FULL, precedence: "", signature: "" }), ["precedence", "signature"]);
  assert.deepEqual(missing({ ...FULL, form: "free", address: "" }), []);
});

test("frequencies and times as typed", () => {
  assert.equal(parseKhz("3760"), 3_760_000);
  assert.equal(parseKhz("7110,5"), 7_110_500);
  assert.equal(parseKhz(" "), null);
  for (const bad of ["abc", "-5", "0", "7,110.5"]) assert.equal(parseKhz(bad), undefined, bad);
  assert.equal(parseUtc("2026-12-13 10:05"), Date.UTC(2026, 11, 13, 10, 5) / 1000);
  for (const bad of ["", "10:05", "2026-02-30 10:00", "2026-12-13 25:00"]) assert.equal(parseUtc(bad), undefined, bad);
});

test("a printed message says that it is an exercise and how it went", () => {
  const event = { state: "sent", at: 0, account: "SP1ABC", station: "DL1ABC", freq_hz: 3_760_000, mode: "L-D", note: "" };
  const text = printable({
    id: 1, direction: "sent", account: "SP1ABC", created: 0, state: "sent", versions: 2,
    content: { ...FULL, exercise: true, check: 5 }, words: 4, check_ok: false, last_event: event, events: [event],
  });
  assert.ok(text.startsWith("*** EXERCISE ***"));
  assert.ok(text.includes("NR 32  P  SP1ABC  5  pool-town  2215  2026-01-14"));
  assert.ok(text.includes("CHECK DOES NOT AGREE: 4 words, check 5"));
  assert.ok(text.includes("1970-01-01 00:00 UTC  sent: DL1ABC, 3760 kHz, L-D, by SP1ABC"));
});

test("a request too long for the server is seen before it is sent", () => {
  assert.ok(requestBytes({ content: { text: "ż".repeat(1000) } }) < MAX_REQUEST_BYTES);
  assert.ok(requestBytes({ content: { text: "€".repeat(1400) } }) > MAX_REQUEST_BYTES);
});

// AGENTS.md section 10: the message log and the reading view have no path to
// transmitting or to the radio's settings.
test("the view asks the server only for the message log", () => {
  const source = readFileSync(new URL("../src/emcomm-view.ts", import.meta.url), "utf8");
  const asked = new Set([...source.matchAll(/(?:request|change)\("([a-z0-9_]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...asked].sort(), ["emcomm_add", "emcomm_delete", "emcomm_frequencies", "emcomm_frequency_add", "emcomm_frequency_delete", "emcomm_get", "emcomm_list", "emcomm_mark", "emcomm_update", "status"]);
  assert.equal(/innerHTML|insertAdjacentHTML|outerHTML/.test(source), false); // received text is never HTML
});

test("the log has the mode as it is on the air", () => {
  assert.deepEqual(["U-D", "L-D", "CW", "USB", null].map(onAirMode), ["USB", "LSB", "CW", "USB", ""]);
});

test("Set radio sets the mode in which the page can send voice", () => {
  const at = (freq_hz, mode) => tuneTarget({ freq_hz, mode }, 2125, 1200);
  assert.deepEqual(at(3_760_000, "SSB"), { hz: 3_760_000, mode: "L-D" });
  assert.deepEqual(at(14_300_000, "SSB"), { hz: 14_300_000, mode: "U-D" });
  assert.deepEqual(at(5_357_000, "SSB"), { hz: 5_357_000, mode: "U-D" }); // 60 m: USB
  assert.deepEqual(at(7_078_000, "JS8"), { hz: 7_078_000, mode: "U-D" });
  assert.deepEqual(at(3_590_000, "RTTY"), { hz: 3_592_125, mode: "L-D" });
  assert.deepEqual(at(3_580_000, "PSK"), { hz: 3_578_800, mode: "U-D" }); // on the tone set in its window
  assert.equal(at(7_032_000, "CW").mode, "L-D");
  assert.deepEqual([3_760_000, 14_300_000].map((freq_hz) => shownMode({ freq_hz, mode: "SSB" })), ["LSB", "USB"]);
  assert.equal(shownMode({ freq_hz: 7_078_000, mode: "JS8" }), "JS8");
});

test("the emergency frequencies marked over the waterfall", () => {
  const own = { id: 1, freq_hz: 3_740_000, mode: "SSB", name: "SP net", source: "net rules 2026" };
  const marks = emergencyMarks({ iaru: [3_760_000, 7_110_000], span_hz: 20_000, station: [own] });
  assert.deepEqual(marks.map((m) => [m.hz, m.spanHz, m.text]), [[3_740_000, 0, "SP net"], [3_760_000, 20_000, "EmComm"], [7_110_000, 20_000, "EmComm"]]);
  assert.equal(emergencyAt(marks, 3_755_000, 100), "IARU emergency centre of activity 3760 kHz, ±20 kHz");
  assert.equal(emergencyAt(marks, 3_740_050, 100), "SP net: 3740 kHz LSB (net rules 2026); IARU emergency centre of activity 3760 kHz, ±20 kHz");
  assert.equal(emergencyAt(marks, 3_739_000, 100), "");
  assert.deepEqual(emergencyMarks({ iaru: [], span_hz: 20_000, station: [] }), []); // no locator, no region
});

test("the server's clock and this device's", () => {
  assert.equal(clockOffset(1000, 999_000, 1_001_000), 0); // asked at 999 s, heard at 1001 s
  assert.equal(clockOffset(1000, 172_999_000, 173_001_000), -172_000);
  assert.equal(clockNote(0.4, true), "");
  assert.equal(clockNote(-5, true), "");
  assert.equal(clockNote(-172_800, true), "this device's clock is 48 h ahead; the server's is used");
  assert.equal(clockNote(90, true), "this device's clock is 90 s behind; the server's is used");
  assert.match(clockNote(0, false), /server's clock is not synchronised/);
  assert.match(clockNote(0, null), /not synchronised/);
  assert.match(clockNote(600, false), /not synchronised.*; this device's clock is 10 min behind/);
  assert.match(clockNote(null, null), /this device's clock/);
});

test("a centre of activity is a span, not a frequency", () => {
  assert.ok(isNear(3_745_000, 3_760_000, 20_000));
  assert.ok(!isNear(3_739_000, 3_760_000, 20_000));
  assert.ok(!isNear(null, 3_760_000, 20_000));
});

test("every field of the EmComm forms has a help text, and no text is left over", () => {
  const page = readFileSync(new URL("../../src/remoteg90ctl/server/static/index.html", import.meta.url), "utf8");
  const view = page.slice(page.indexOf('<section id="emcomm"'), page.indexOf('id="emcomm-bubble"'));
  const fields = [...view.matchAll(/<(?:input|select|textarea) [^>]*id="([^"]+)"/g)].map((m) => m[1]);
  const without = ["emcomm-exercise", "emcomm-search"]; // a switch and a search, with tooltips of their own
  assert.deepEqual(fields.filter((id) => !without.includes(id)).sort(), Object.keys(HELP).sort());
  for (const id of Object.keys(HELP)) {
    for (const received of [true, false]) {
      const [english, polish] = ["international", "polish"].map((t) => helpFor(id, received, t));
      assert.ok(english.length > 30 && polish.length > 30, id);
      // Both languages have a text of their own wherever one of them has.
      assert.equal(HELP[id].received === undefined, HELP[id].polish.received === undefined, id);
      if (id !== "emcomm-template") assert.notEqual(english, polish, id);
      else assert.ok(english === polish && english.includes("Alfa") && english.includes("polski"));
    }
  }
  // What is heard is written down as it is: the check is never the operator's own count.
  assert.match(helpFor("emcomm-check", true, "international"), /not what you counted/);
  assert.match(helpFor("emcomm-check", true, "polish"), /a nie to, co sam policzyłeś/);
});
