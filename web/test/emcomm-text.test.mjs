// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { notReady, preamble, readReceived, rttyMessage, rttySeconds, toPlain } from "../../src/remoteg90ctl/server/static/emcomm-text.js";
import { countWords } from "../../src/remoteg90ctl/server/static/emcomm.js";
import { carriesRtty, sendable } from "../../src/remoteg90ctl/server/static/rtty.js";

const C = {
  form: "full", template: "polish", exercise: false, number: 4, precedence: "R", origin: "SP1ABC", check: 7,
  place: "Bydgoszcz", time: "1820", date: "2026-12-13", address: "Szpital Miejski w Bydgoszczy",
  text: "Potrzebne jeszcze dwa ambulanse na ulicę Pilicką", signature: "Karol Iksiński OSP",
};

test("letters a mode has no code for are replaced, and it is said", () => {
  const p = toPlain("Łódź „ulicę” – 5 ß", carriesRtty);
  assert.equal(p.text, 'LODZ "ULICE" - 5 SS');
  assert.deepEqual(p.unknown, []);
  assert.ok(p.changed.includes("Ł → L") && p.changed.includes("ę → E"));
  // Nothing is dropped in silence.
  assert.deepEqual(toPlain("a=b + x@y 🙂", carriesRtty).unknown, ["=", "+", "@", "🙂"]);
  for (const letter of "ąćęłńóśźżĄĆĘŁŃÓŚŹŻ") assert.match(toPlain(letter, carriesRtty).text, /^[A-Z]$/, letter);
});

test("the RTTY transmission, as approved by the owner", () => {
  const p = toPlain(rttyMessage(C, "SP1ABC", "DL1ABC"), carriesRtty);
  assert.equal(
    p.text,
    "\nDL1ABC DE SP1ABC\nNR 4 R SP1ABC 7 BYDGOSZCZ 1820 2026-12-13\nBT\nSZPITAL MIEJSKI W BYDGOSZCZY\nBT\n" +
      "POTRZEBNE JESZCZE DWA AMBULANSE NA ULICE PILICKA\nBT\nKAROL IKSINSKI OSP\nAR\nDL1ABC DE SP1ABC K\n",
  );
  assert.equal(sendable(p.text), p.text); // the RTTY window drops nothing of it
  assert.equal(countWords("POTRZEBNE JESZCZE DWA AMBULANSE NA ULICE PILICKA"), C.check);
  // Measured with the server's encoder: 36.2 s.
  assert.ok(Math.abs(rttySeconds(p.text) - 36.2) < 0.1, String(rttySeconds(p.text)));
});

test("an exercise says so before and after the message", () => {
  for (const [template, word] of [["polish", "CWICZENIA"], ["international", "EXERCISE"]]) {
    const lines = rttyMessage({ ...C, template, exercise: true }, "SP1ABC", "DL1ABC").trim().split("\n");
    assert.equal(lines[1], `${word} ${word} ${word}`);
    assert.equal(lines.at(-2), `${word} ${word} ${word}`);
  }
});

test("preambles", () => {
  assert.equal(preamble({ ...C, precedence: "E", template: "international" }).split(" ")[2], "EMERGENCY");
  assert.equal(preamble({ ...C, precedence: "E" }).split(" ")[2], "E");
  assert.equal(preamble({ ...C, form: "quick" }), "NR 4 SP1ABC 1820");
  assert.equal(preamble({ ...C, form: "free" }), "");
});

test("long lines are broken between words only", () => {
  const text = Array.from({ length: 60 }, (_, i) => `WORD${i}`).join(" ");
  const sent = rttyMessage({ ...C, text }, "SP1ABC", "DL1ABC");
  assert.ok(sent.split("\n").every((l) => l.length <= 68));
  assert.equal(readReceived(sent).content.text, text);
});

test("what was sent is read back into the same fields", () => {
  for (const change of [{}, { exercise: true }, { precedence: "E", template: "international" }, { place: "Nowy Targ 2" }, { signature: "" }]) {
    const c = { ...C, ...change };
    const { content, station } = readReceived(toPlain(rttyMessage(c, "SP1ABC", "DL1ABC"), carriesRtty).text);
    const plain = (s) => toPlain(s, carriesRtty).text;
    assert.equal(station, "SP1ABC");
    for (const name of ["number", "precedence", "origin", "check", "time", "date", "exercise"]) assert.equal(content[name], c[name], name);
    for (const name of ["place", "address", "text", "signature"]) assert.equal(content[name], plain(c[name]), name);
  }
  const quick = readReceived(rttyMessage({ ...C, form: "quick" }, "SP1ABC", "DL1ABC")).content;
  assert.deepEqual([quick.form, quick.number, quick.origin, quick.time, quick.check], ["quick", 4, "SP1ABC", "1820", null]);
  // As JS8 will send it: one line, the procedure's own separators.
  const line = readReceived("NR 32 P SP1ABC 4 POOL-TOWN 2215 2026-01-14 = RED CROSS = TWO AMBULANCES NEEDED STOP = OSP +").content;
  assert.deepEqual([line.place, line.address, line.text, line.signature], ["POOL-TOWN", "RED CROSS", "TWO AMBULANCES NEEDED STOP", "OSP"]);
});

test("a text that is no message, or is spoilt, is kept whole", () => {
  for (const raw of ["QRM QRM TWO AMBULANCES", "NR 4 R SP1ABC", "", "BT BT BT"]) {
    const { content } = readReceived(raw);
    assert.deepEqual([content.form, content.text], ["free", raw.trim()]);
  }
  // A spoilt preamble: the odd words are seen in the place of origin.
  const spoilt = readReceived("NR 4 R SP1ABC 7 BYDG?SZCZ XX20 2026-12-13\nBT\nA\nBT\nB\nBT\nC\nAR").content;
  assert.equal(spoilt.place, "BYDG?SZCZ XX20");
  assert.equal(spoilt.time, "");
});

test("only a complete message of ours goes", () => {
  assert.equal(notReady(C, true), "");
  assert.match(notReady({ ...C, place: "" }, true), /place/);
  assert.equal(notReady({ ...C, place: "" }, false), ""); // passed on as it was received
  assert.notEqual(notReady({ ...C, text: "" }, false), "");
});
