// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { carriesJs8, js8Clash, js8Message, js8Seconds, lastMessage, lastNumbered, notReady, preamble, pskClash, pskMessage, pskSeconds, readReceived, rttyClash, rttyMessage, rttySeconds, toPlain, wrongAddressee } from "../../src/remoteg90ctl/server/static/emcomm-text.js";
import { carriesPsk, pskSendable } from "../../src/remoteg90ctl/server/static/psk.js";
import { countWords } from "../../src/remoteg90ctl/server/static/emcomm.js";
import { carriesRtty, sendable } from "../../src/remoteg90ctl/server/static/rtty.js";

const C = {
  form: "full", template: "polish", exercise: false, number: 4, precedence: "R", origin: "SP1ABC", check: 7,
  place: "Łódź", time: "1916", date: "2026-12-14", address: "Urząd Miasta w Łodzi",
  text: "Stacja gotowa zasilanie akumulatorowe na dwanaście godzin", signature: "Ewa Malinowska OSP",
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
    "\nDL1ABC DE SP1ABC\nNR 4 R SP1ABC 7 LODZ 1916 2026-12-14\nBT\nURZAD MIASTA W LODZI\nBT\n" +
      "STACJA GOTOWA ZASILANIE AKUMULATOROWE NA DWANASCIE GODZIN\nBT\nEWA MALINOWSKA OSP\nAR\nDL1ABC DE SP1ABC K\n",
  );
  assert.equal(sendable(p.text), p.text); // the RTTY window drops nothing of it
  assert.equal(countWords("STACJA GOTOWA ZASILANIE AKUMULATOROWE NA DWANASCIE GODZIN"), C.check);
  // Measured with the server's encoder: 35.5 s.
  assert.ok(Math.abs(rttySeconds(p.text) - 35.5) < 0.1, String(rttySeconds(p.text)));
});

test("an exercise says so before and after the message", () => {
  for (const [template, word] of [["polish", "CWICZENIA"], ["international", "EXERCISE"]]) {
    const lines = rttyMessage({ ...C, template, exercise: true }, "SP1ABC", "DL1ABC").trim().split("\n");
    assert.equal(lines[1], `${word} ${word} ${word}`);
    assert.equal(lines.at(-2), `${word} ${word} ${word}`);
  }
});

// ---- JS8, through the real packer and back
const STATIC = "../../src/remoteg90ctl/server/static/";
const { buildFrames, JscEncoder } = await import(`${STATIC}js8-pack.js`);
const { Jsc, unpackFrame } = await import(`${STATIC}js8-message.js`);
const words = JSON.parse(readFileSync(new URL(`${STATIC}js8-words.json`, import.meta.url), "utf8"));
const encoder = new JscEncoder(words);
const reader = new Jsc(words);
function overJs8(c, fast = false, to = "DL1ABC") {
  const frames = buildFrames({ mycall: "SP1ABC", mygrid: "JO82", to, text: toPlain(js8Message(c), carriesJs8).text, fast }, encoder);
  return { count: frames.length, text: frames.map((f) => unpackFrame(f.frame, f.flags, reader).text).join("").trim() };
}

test("the JS8 message: one line, an exercise marked once before and once after", () => {
  const body = "NR 4 R SP1ABC 7 LODZ 1916 2026-12-14 = URZAD MIASTA W LODZI = STACJA GOTOWA ZASILANIE AKUMULATOROWE NA DWANASCIE GODZIN = EWA MALINOWSKA OSP +";
  const plain = (c) => toPlain(js8Message(c), carriesJs8).text;
  assert.equal(plain(C), `MSG ${body}`);
  assert.equal(plain({ ...C, exercise: true }), `MSG CWICZENIA ${body} CWICZENIA`);
  assert.equal(plain({ ...C, exercise: true, template: "international" }), `MSG EXERCISE ${body} EXERCISE`);
  assert.equal(plain({ ...C, form: "free", address: "", signature: "", text: "two\n lines" }), "MSG TWO LINES");
  assert.deepEqual(toPlain("a=b + x@y 🙂", carriesJs8).unknown, ["🙂"]);
});

test("a JS8 message is read back into the same fields, its checksum checked", () => {
  for (const fast of [false, true]) {
    for (const change of [{}, { exercise: true }, { exercise: true, template: "international" }, { signature: "" }, { text: "EXERCISE IN THE TEXT ONLY" }]) {
      const c = { ...C, ...change };
      const { text } = overJs8(c, fast);
      assert.ok(text.startsWith("SP1ABC: DL1ABC MSG "), text);
      const { content, station, checksum } = readReceived(text);
      assert.deepEqual([station, checksum], ["SP1ABC", true]);
      for (const name of ["number", "precedence", "origin", "check", "time", "date", "exercise"]) assert.equal(content[name], c[name], name);
      for (const name of ["place", "address", "text", "signature"]) assert.equal(content[name], toPlain(c[name], carriesJs8).text, name);
    }
    const free = readReceived(overJs8({ ...C, form: "free", address: "", signature: "", exercise: true, text: "All well" }, fast).text);
    assert.deepEqual([free.content.form, free.content.text, free.content.exercise, free.content.template], ["free", "ALL WELL", true, "polish"]);
  }
  const spoilt = readReceived(overJs8(C).text.replace("AKUMULATOROWE", "AKUMULATOROWA"));
  assert.equal(spoilt.checksum, false);
  assert.match(spoilt.content.text, /AKUMULATOROWA/);
  assert.equal(readReceived("NR 4 R SP1ABC").checksum, null);
});

test("a message to a group: in JS8 only, and one whose stations keep it", () => {
  for (const to of ["DL1ABC", "DL/SP1ABC"]) for (const js8 of [true, false]) assert.equal(wrongAddressee(to, js8), "");
  for (const to of ["@R1EMCOR", "@EMCOMM", "@SPEMCOMM"]) {
    assert.equal(wrongAddressee(to, true), "");
    assert.notEqual(wrongAddressee(to, false), "");
    const { text } = overJs8(C, false, to);
    assert.ok(text.startsWith(`SP1ABC: ${to} MSG NR 4 `), text);
    const { content, station, checksum } = readReceived(text);
    assert.deepEqual([station, checksum, content.number], ["SP1ABC", true, 4]);
  }
  for (const to of ["", "@", "@ALLCALL", "@HB", "A B"]) assert.notEqual(wrongAddressee(to, true), "", to);
});

test("free text takes its address and signature along", () => {
  const free = { ...C, form: "free", address: "Wszystkie stacje", text: "Koniec ćwiczeń", signature: "SP1ABC" };
  const plain = (c) => toPlain(js8Message(c), carriesJs8).text;
  assert.equal(plain(free), "MSG WSZYSTKIE STACJE = KONIEC CWICZEN = SP1ABC +");
  assert.equal(plain({ ...free, address: "" }), "MSG KONIEC CWICZEN = SP1ABC +");
  assert.equal(plain({ ...free, address: "", signature: "" }), "MSG KONIEC CWICZEN");
  assert.match(toPlain(rttyMessage(free, "SP1ABC", "DL1ABC"), carriesRtty).text, /\nWSZYSTKIE STACJE\nBT\nKONIEC CWICZEN\nBT\nSP1ABC\nAR\n/);
  for (const exercise of [false, true]) {
    const c = { ...free, exercise };
    for (const text of [overJs8(c).text, toPlain(rttyMessage(c, "SP1ABC", "DL1ABC"), carriesRtty).text]) {
      const { content, station } = readReceived(text);
      assert.deepEqual(
        [station, content.form, content.address, content.text, content.signature, content.exercise],
        ["SP1ABC", "free", "WSZYSTKIE STACJE", "KONIEC CWICZEN", "SP1ABC", exercise],
      );
    }
  }
  assert.notEqual(js8Clash({ ...free, text: "two + two" }), "");
  assert.notEqual(js8Clash({ ...free, address: "To: all" }), "");
});

test("what JS8 would take for something else is refused", () => {
  assert.equal(js8Clash(C), "");
  assert.equal(js8Clash({ ...C, text: "phone +48 123, a=b" }), "");
  assert.notEqual(js8Clash({ ...C, text: "two + two" }), "");
  assert.notEqual(js8Clash({ ...C, form: "free", address: "", text: "To:SP2XYZ come" }), "");
  assert.equal(js8Clash({ ...C, form: "free", address: "", signature: "", text: "two + two" }), "");
});

test("BT and AR as words of the text: refused by RTTY, and AR read back whole from others", () => {
  for (const text of ["wyslijcie zespol AR na miejsce", "nadajnik bt", "AR"]) assert.notEqual(rttyClash({ ...C, text }), "", text);
  for (const text of ["bar, Artur, ART", "BTR"]) assert.equal(rttyClash({ ...C, text }), "", text);
  assert.equal(rttyClash({ ...C, form: "free", address: "", signature: "", text: "AR" }), "");
  for (const exercise of [false, true]) {
    const sent = toPlain(rttyMessage({ ...C, exercise, text: "wyslijcie zespol AR na miejsce" }, "SP1ABC", "DL1ABC"), carriesRtty).text;
    const { content } = readReceived(sent);
    assert.deepEqual([content.text, content.signature, content.exercise], ["WYSLIJCIE ZESPOL AR NA MIEJSCE", "EWA MALINOWSKA OSP", exercise]);
  }
  // Two messages in what was selected: the first, whole.
  const one = toPlain(rttyMessage(C, "SP1ABC", "DL1ABC"), carriesRtty).text;
  assert.equal(readReceived(one + one).content.signature, "EWA MALINOWSKA OSP");
});

test("the last message heard is found by its preamble, not by the number of a house", () => {
  const long = "potrzebne dwie karetki dla rannych z wypadku autobusu na skrzyzowaniu glownych ulic obok szkoly podstawowej i kosciola stop dojazd tylko od polnocy bo most jest zamkniety stop czekamy przy ulicy Portowej nr 5";
  for (const c of [{ ...C, text: long }, { ...C, form: "quick", text: long }, { ...C, text: `${long} a takze nr 7` }]) {
    const sent = toPlain(rttyMessage(c, "SP1ABC", "DL1ABC"), carriesRtty).text;
    const found = lastMessage(`QRM NR 3\n${sent}`);
    assert.ok(found.startsWith("DL1ABC DE SP1ABC"), found.slice(0, 40));
    assert.equal(readReceived(found).content.number, 4);
    assert.equal(readReceived(found).content.text, toPlain(c.text, carriesRtty).text);
  }
  assert.equal(lastMessage("ONLY NOISE"), "");
  assert.ok(lastMessage("XX NR 4 R SP?ABC 7").startsWith("NR 4")); // spoilt
  const lines = ["SP1ABC: DL1ABC MSG NR 4 R SP1ABC 7 X 1820 2026-12-13 = A = B +", "SP1ABC: DL1ABC I AM AT HARBOUR STREET NR 5"];
  assert.equal(lastNumbered(lines), lines[0]);
  assert.equal(lastNumbered([lines[1]]), lines[1]);
  assert.equal(lastNumbered(["HELLO"]), "");
});

test("the time a JS8 message keys the transmitter", () => {
  // Normal: 12.64 s of signal, half a second into its period.
  assert.ok(Math.abs(js8Seconds(12, 12.64, 0.5) - 12 * 13.94) < 1e-6);
});

test("preambles", () => {
  assert.equal(preamble({ ...C, precedence: "E", template: "international" }).split(" ")[2], "EMERGENCY");
  assert.equal(preamble({ ...C, precedence: "E" }).split(" ")[2], "E");
  assert.equal(preamble({ ...C, form: "quick" }), "NR 4 SP1ABC 1916");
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
  assert.deepEqual([quick.form, quick.number, quick.origin, quick.time, quick.check], ["quick", 4, "SP1ABC", "1916", null]);
  // As JS8 will send it: one line, the procedure's own separators.
  const line = readReceived("NR 12 P SP1ABC 4 LAKETOWN 0940 2026-01-14 = WATER BOARD = GENERATOR NEEDED URGENTLY STOP = OSP +").content;
  assert.deepEqual([line.place, line.address, line.text, line.signature], ["LAKETOWN", "WATER BOARD", "GENERATOR NEEDED URGENTLY STOP", "OSP"]);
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

// ---- PSK (D75): as RTTY, with the procedure's own "=" and "+"
test("the PSK transmission: as RTTY, with = and +", () => {
  const p = toPlain(pskMessage(C, "SP1ABC", "DL1ABC"), carriesPsk);
  assert.equal(
    p.text,
    "\nDL1ABC DE SP1ABC\nNR 4 R SP1ABC 7 LODZ 1916 2026-12-14\n=\nURZAD MIASTA W LODZI\n=\n" +
      "STACJA GOTOWA ZASILANIE AKUMULATOROWE NA DWANASCIE GODZIN\n=\nEWA MALINOWSKA OSP\n+\nDL1ABC DE SP1ABC K\n",
  );
  assert.deepEqual(p.unknown, []);
  assert.equal(pskSendable(p.text), p.text); // the PSK window drops nothing of it
  const lines = pskMessage({ ...C, template: "international", exercise: true }, "SP1ABC", "DL1ABC").trim().split("\n");
  assert.equal(lines[1], "EXERCISE EXERCISE EXERCISE");
  assert.equal(lines.at(-2), "EXERCISE EXERCISE EXERCISE");
  // As read back: the separators are understood.
  const back = readReceived(p.text);
  assert.equal(back.content.text, "STACJA GOTOWA ZASILANIE AKUMULATOROWE NA DWANASCIE GODZIN");
  assert.equal(back.content.signature, "EWA MALINOWSKA OSP");
});

test("PSK: = or + standing alone is refused, = inside a word is not", () => {
  assert.notEqual(pskClash({ ...C, text: "dwa = trzy" }), "");
  assert.notEqual(pskClash({ ...C, signature: "+" }), "");
  assert.equal(pskClash({ ...C, text: "a=b, 1+1" }), "");
  assert.equal(pskClash({ ...C, form: "free", address: "", signature: "", text: "+" }), "");
});

test("PSK: the time on the air as the server keys it", () => {
  // Measured with the server's encoder (psk_tx.py): 26.58 s and 13.78 s.
  const text = "\nDL1ABC DE SP1ABC\nNR 4 R SP1ABC 7 LODZ 1916 2026-12-14\n=\nURZAD\n+\nDL1ABC DE SP1ABC K\n";
  assert.ok(Math.abs(pskSeconds(text, 31) - 26.58) < 0.05, String(pskSeconds(text, 31)));
  assert.ok(Math.abs(pskSeconds(text, 63) - 13.78) < 0.05, String(pskSeconds(text, 63)));
});
