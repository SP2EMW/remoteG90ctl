// SPDX-License-Identifier: GPL-3.0-or-later
//
// "Heard by" (web/src/heard-by.ts) and the part of MQTT it uses (web/src/mqtt.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { clientId, CREDIT, FEED_URL, HEARD_KEPT_MS, HeardBy, HeardByConsent, HeardStations, hiddenModes, parseReport, stationMode, topics, waitBefore } from "../../src/remoteg90ctl/server/static/heard-by.js";
import { connectPacket, DISCONNECT, MqttReader, PINGREQ, subscribePacket } from "../../src/remoteg90ctl/server/static/mqtt.js";

const NOW = 1_797_200_000_000;
const bytes = (...parts) => Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p)] : [p])));
const publish = (topic, payload) => {
  const body = [topic.length >> 8, topic.length & 255, ...Buffer.from(topic), ...Buffer.from(payload)];
  return Uint8Array.from([0x30, (body.length % 128) | 0x80, Math.floor(body.length / 128), ...body]);
};
// The example of the feed's page, with another sender.
const SPOT = { sq: 75156832672, f: 14075528, md: "FT8", rp: 4, t: 1797199990, t_tx: 1797199980, sc: "SP1ABC", sl: "JO82", rc: "N9EAT", rl: "EN41WT", sa: 269, ra: 291, b: "20m" };
const report = (change = {}) => parseReport(JSON.stringify({ ...SPOT, ...change }), "SP1ABC", NOW);

test("the packets, as the MQTT 3.1.1 standard has them", () => {
  assert.deepEqual(connectPacket("ab", 60), bytes(0x10, 14, 0, 4, "MQTT", 4, 2, 0, 60, 0, 2, "ab"));
  assert.deepEqual(subscribePacket(1, ["a/#", "b"]), bytes(0x82, 12, 0, 1, 0, 3, "a/#", 0, 0, 1, "b", 0));
  const long = subscribePacket(1, ["x".repeat(200)]);
  assert.deepEqual([...long.slice(0, 3)], [0x82, 0xcd, 0x01]); // 205 in two bytes
  assert.equal(long.length, 208);
  assert.deepEqual([[...PINGREQ], [...DISCONNECT]], [[0xc0, 0], [0xe0, 0]]);
});

test("what comes is read however it is cut", () => {
  const all = [Uint8Array.of(0x20, 2, 0, 0), Uint8Array.of(0x90, 4, 0, 1, 0, 0), publish("a/b", "ż".repeat(100)), Uint8Array.of(0xd0, 0)];
  const stream = Uint8Array.from(all.flatMap((p) => [...p]));
  const whole = new MqttReader().push(stream);
  assert.deepEqual(whole.map((e) => e.kind), ["connected", "subscribed", "message", "other"]);
  assert.deepEqual([whole[0].code, whole[1].ok, whole[2].topic, whole[2].payload], [0, true, "a/b", "ż".repeat(100)]);
  const reader = new MqttReader();
  assert.deepEqual([...stream].flatMap((b) => reader.push(Uint8Array.of(b))), whole);
  assert.equal(new MqttReader().push(Uint8Array.of(0x90, 4, 0, 1, 0, 0x80))[0].ok, false);
  assert.throws(() => new MqttReader().push(Uint8Array.of(0x30, 255, 255, 255, 255, 1)), /not MQTT/);
  assert.throws(() => new MqttReader().push(Uint8Array.of(0x30, 255, 255, 127)), /too large/);
  assert.throws(() => new MqttReader().push(Uint8Array.of(0x30, 1, 0)), /short/);
});

test("only the operator's own callsign is asked for, and the program says who it is", () => {
  assert.deepEqual(topics("sp1abc/p"), ["FT8", "FT4", "JS8", "RTTY", "PSK31", "PSK63", "OLIVIA", "SSTV", "OLIVIA 8.250", "OLIVIA 8/250"].map((mode) => `pskr/filter/v2/+/${mode}/SP1ABC.P/#`));
  assert.equal(clientId("SP1ABC", () => 0.5), "remoteG90ctl-SP1ABC-80000000");
  assert.doesNotMatch(clientId("F/SP1ABC/P"), /[+#/]/);
  assert.notEqual(clientId("SP1ABC"), clientId("SP1ABC"));
  assert.match(FEED_URL, /^wss:\/\/mqtt\.pskreporter\.info:1886/);
  assert.match(CREDIT, /Philip Gladstone.*Tom Fanning M0LTE/);
});

test("the waits grow to two minutes", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 20].map((n) => waitBefore(n, () => 0) / 1000), [5, 10, 20, 40, 80, 120, 120]);
  assert.equal(waitBefore(20, () => 1), 150_000);
});

test("a report of the feed, with the place only as exact as its square", () => {
  assert.deepEqual(report(), { call: "N9EAT", band: "20m", mode: "FT8", snr: 4, grid: "EN41", at: 1797199980_000 });
  assert.equal(report({ t_tx: undefined }).at, 1797199990_000);
  assert.equal(report({ t_tx: "x" }).at, 1797199990_000);
  assert.equal(report({ t_tx: undefined, t: -1 }).at, NOW);
  assert.equal(report({ rc: "k9trv-5", md: "FT4" }).call, "K9TRV-5");
});

test("what is not a report about us is left out", () => {
  for (const change of [
    { sc: "SP2XYZ" }, { sc: 5 }, { rc: "<img src=x>" }, { rc: "" }, { rc: null }, { rl: "UNKNOWN" }, { rl: 7 }, { b: "2m" }, { b: null },
    { md: "WSPR" }, { rp: "4" }, { rp: 1e9 }, { rp: null },
  ]) assert.equal(report(change), null, JSON.stringify(change));
  for (const payload of ["", "{", "null", "5", "[]", JSON.stringify({ ...SPOT, x: "y".repeat(2000) })]) assert.equal(parseReport(payload, "SP1ABC", NOW), null, payload.slice(0, 20));
});

test("every digital mode sent here is shown, and by the modes chosen", () => {
  const heard = new HeardStations();
  for (const [i, md] of ["FT8", "FT4", "JS8", "RTTY", "PSK31", "PSK63", "OLIVIA", "SSTV"].entries()) {
    assert.equal(report({ md }).mode, md);
    heard.add(report({ md, rp: i }), NOW + i);
  }
  // One receiver on one band: its newest report, of the modes chosen.
  assert.deepEqual(heard.list(NOW + 10).map((r) => r.mode), ["SSTV"]);
  assert.deepEqual(heard.list(NOW + 10, (mode) => mode !== "SSTV").map((r) => r.mode), ["OLIVIA"]);
  assert.deepEqual(heard.list(NOW + 10, (mode) => mode === "FT8").map((r) => [r.mode, r.snr]), [["FT8", 0]]);
  assert.deepEqual(heard.list(NOW + 10, () => false), []);
  heard.add(report({ md: "FT8", rp: 9 }), NOW + 11); // the newest again, though first kept
  assert.deepEqual(heard.list(NOW + 12).map((r) => [r.mode, r.snr]), [["FT8", 9]]);
});

test("Olivia 8/250 is shown as Olivia, its other variants are not ours", () => {
  assert.equal(report({ md: "OLIVIA 8/250" }).mode, "OLIVIA");
  assert.equal(report({ md: "OLIVIA" }).mode, "OLIVIA");
  for (const md of ["OLIVIA 16/500", "constructor", "", 5, null]) assert.equal(report({ md }), null, String(md));
});

test("the mode of a station on the map", () => {
  assert.equal(stationMode(report({ md: "PSK31" })), "PSK31");
  const scanned = { call: "DL1ABC", band: "20m", snr: -3, grid: "JO50", at: NOW };
  assert.equal(stationMode(scanned), "FT8");
  assert.equal(stationMode({ ...scanned, dbm: 0 }), "WSPR");
});

test("the modes unticked stay so, and a mode added later starts ticked", () => {
  assert.deepEqual([...hiddenModes(null)], []);
  assert.deepEqual([...hiddenModes("{")], []);
  assert.deepEqual([...hiddenModes('["FT8","JS8","RTTY","PSK31","PSK63"]')], ["FT4", "SSTV"]); // kept before Olivia
  assert.deepEqual([...hiddenModes('{"hidden":["OLIVIA","X"]}')], ["OLIVIA"]);
  assert.deepEqual([...hiddenModes('{"hidden":5}')], []);
});

test("the newest report of each receiver on a band, for 12 minutes", () => {
  const heard = new HeardStations();
  heard.add(report(), NOW);
  heard.add(report({ rp: -12 }), NOW + 60_000);
  heard.add(report({ b: "40m" }), NOW + 120_000);
  assert.deepEqual(heard.list(NOW + 120_000).map((h) => [h.band, h.snr]), [["20m", -12], ["40m", 4]]);
  assert.deepEqual(heard.list(NOW + 60_001 + HEARD_KEPT_MS).map((h) => h.band), ["40m"]);
  for (let i = 0; i < 4000; i++) heard.add(report({ rc: `K${i}A` }), NOW);
  assert.equal(heard.list(NOW).length, 3000);
});

// A WebSocket that only notes what is done with it.
class FakeSocket {
  readyState = 1;
  sent = [];
  closed = false;
  send(b) { this.sent.push(b); }
  close() { this.closed = true; }
  gives(b) { this.onmessage?.({ data: b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }); }
}

test("a full list lets old reports go for new ones, also when nothing lists it", () => {
  const heard = new HeardStations();
  const report = (call) => ({ call, band: "40m", mode: "FT8", snr: 0, grid: "JO62", at: 0 });
  for (let i = 0; i < 3000; i++) heard.add(report(`A${i}`), 0);
  heard.add(report("DL1ABC"), HEARD_KEPT_MS); // none is old yet
  heard.add(report("DL2ABC"), HEARD_KEPT_MS + 1);
  assert.deepEqual(heard.list(HEARD_KEPT_MS + 1).map((r) => r.call), ["DL2ABC"]);
});

test("connected only between start and stop, and back after a break", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const timers = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
  globalThis.WebSocket = { OPEN: 1 };
  t.after(() => Object.assign(globalThis, timers));
  const sockets = [];
  const by = new HeardBy("SP1ABC", (url) => {
    assert.equal(url, FEED_URL);
    sockets.push(new FakeSocket());
    return sockets.at(-1);
  });
  assert.equal(sockets.length, 0); // nothing before it is switched on
  by.start();
  by.start();
  assert.equal(sockets.length, 1);
  const [first] = sockets;
  first.onopen();
  assert.equal(first.sent[0][0], 0x10);
  first.gives(Uint8Array.of(0x20, 2, 0, 0));
  assert.equal(first.sent[1][0], 0x82);
  first.gives(Uint8Array.of(0x90, 4, 0, 1, 0, 0));
  assert.equal(by.state, "connected");
  first.gives(publish("pskr", JSON.stringify(SPOT)));
  assert.equal(by.stations.list(Date.now()).length, 1);
  t.mock.timers.tick(30_000);
  assert.equal(first.sent.at(-1)[0], 0xc0);
  first.onclose();
  assert.match(by.state, /no connection; again in \d+ s/);
  assert.equal(by.stations.list(Date.now()).length, 1); // what was reported stays
  t.mock.timers.tick(4_900);
  assert.equal(sockets.length, 1);
  t.mock.timers.tick(1_500);
  assert.equal(sockets.length, 2);
  by.stop();
  assert.ok(sockets[1].closed);
  assert.deepEqual([by.on, by.state, by.stations.list(Date.now()).length], [false, "", 0]);
  t.mock.timers.tick(600_000);
  assert.equal(sockets.length, 2); // and stays away
});

test("a service that takes connections and drops them is asked less and less often", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const before = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
  globalThis.WebSocket = { OPEN: 1 };
  t.after(() => Object.assign(globalThis, before));
  let last;
  const by = new HeardBy("SP1ABC", () => (last = new FakeSocket()));
  const up = () => {
    last.onopen();
    last.gives(Uint8Array.of(0x20, 2, 0, 0));
    last.gives(Uint8Array.of(0x90, 4, 0, 1, 0, 0));
    assert.equal(by.state, "connected");
  };
  const drop = () => {
    last.onclose();
    return Number(/again in (\d+) s/.exec(by.state)[1]);
  };
  by.start();
  const waits = [];
  for (let i = 0; i < 6; i++) {
    up();
    t.mock.timers.tick(1_000);
    waits.push(drop());
    t.mock.timers.tick(150_000);
  }
  [5, 10, 20, 40, 80, 120].forEach((s, i) => assert.ok(waits[i] >= s && waits[i] <= s * 1.25 + 1, `${waits}`));
  // After two good minutes the next break is a new one.
  up();
  t.mock.timers.tick(121_000);
  assert.ok(drop() <= 7);
  by.stop();
});

test("a repeated answer to the subscription leaves no timer behind", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const before = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  let waiting = new Set();
  globalThis.window = {
    setTimeout: (run, ms) => {
      const id = setTimeout(() => (waiting.delete(id), run()), ms);
      waiting.add(id);
      return id;
    },
    clearTimeout: (id) => (waiting.delete(id), clearTimeout(id)),
    setInterval,
    clearInterval,
  };
  globalThis.WebSocket = { OPEN: 1 };
  t.after(() => Object.assign(globalThis, before));
  let last;
  const by = new HeardBy("SP1ABC", () => (last = new FakeSocket()));
  by.start();
  last.onopen();
  last.gives(Uint8Array.of(0x20, 2, 0, 0));
  for (let i = 0; i < 100; i++) last.gives(Uint8Array.of(0x90, 4, 0, 1, 0, 0));
  assert.equal(waiting.size, 1);
  last.onclose();
  assert.equal(waiting.size, 1); // only the next attempt
  by.stop();
  assert.equal(waiting.size, 0);
});

test("a refusal is said and not hammered", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const before = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
  globalThis.WebSocket = { OPEN: 1 };
  t.after(() => Object.assign(globalThis, before));
  let opened = 0;
  let last;
  const by = new HeardBy("SP1ABC", () => (opened++, (last = new FakeSocket())));
  by.start();
  for (let i = 0; i < 4; i++) {
    last.onopen();
    last.gives(Uint8Array.of(0x20, 2, 0, 5));
    assert.match(by.state, /refused the connection \(5\)/);
    t.mock.timers.tick(150_000);
  }
  assert.equal(opened, 5);
  by.stop();
});

// What a page does with the consent: kept, switched on, asked.
const consentPage = (kept = null) => {
  const page = { kept, on: false, asked: 0 };
  page.consent = new HeardByConsent(
    { load: () => page.kept, save: (value) => (page.kept = value) },
    { get on() { return page.on; } },
    { set: (on) => (page.on = on), ask: () => page.asked++ },
  );
  return page;
};

test("without the consent nothing is connected, whatever is pressed or started", () => {
  for (const kept of [null, "", "0", "true"]) {
    const page = consentPage(kept);
    page.consent.press();
    assert.deepEqual([page.on, page.asked], [false, 1], kept);
    page.consent.follow("FT8/FT4", true);
    page.consent.follow("FT8/FT4", false);
    page.consent.follow("FT8/FT4", true); // asked once a page load
    assert.deepEqual([page.on, page.asked, page.consent.given], [false, 2, false], kept);
  }
});

test("with the consent it follows FT8/FT4, unless switched on by hand", () => {
  const page = consentPage("1");
  page.consent.follow("FT8/FT4", true);
  assert.equal(page.on, true);
  page.consent.follow("FT8/FT4", false);
  assert.equal(page.on, false);
  page.consent.press();
  page.consent.follow("FT8/FT4", true);
  page.consent.follow("FT8/FT4", false);
  assert.equal(page.on, true);
  assert.equal(page.asked, 0);
  // Agreed to when a Start asked: its Stop switches it off.
  const asked = consentPage();
  asked.consent.follow("FT8/FT4", true);
  asked.consent.agree();
  assert.deepEqual([asked.on, asked.kept], [true, "1"]);
  asked.consent.follow("FT8/FT4", false);
  assert.equal(asked.on, false);
});

test("it follows JS8 as FT8/FT4: only the Stop of what switched it on ends it", () => {
  const page = consentPage("1");
  page.consent.follow("JS8", true);
  assert.equal(page.on, true);
  page.consent.follow("FT8/FT4", false);
  assert.equal(page.on, true);
  page.consent.follow("JS8", false);
  assert.equal(page.on, false);
  // One decoding takes over from the other before it ends.
  page.consent.follow("FT8/FT4", true);
  page.consent.follow("JS8", true);
  page.consent.follow("FT8/FT4", false);
  assert.equal(page.on, true);
  page.consent.follow("JS8", false);
  assert.equal(page.on, false);
  // Asked by JS8, stopped before the answer: agreeing then is by hand.
  const asked = consentPage();
  asked.consent.follow("JS8", true);
  assert.equal(asked.asked, 1);
  asked.consent.follow("JS8", false);
  asked.consent.agree();
  asked.consent.follow("JS8", false);
  assert.equal(asked.on, true);
});

test("a withdrawn consent disconnects, and the next Start asks again", () => {
  const page = consentPage("1");
  page.consent.follow("FT8/FT4", true);
  page.consent.withdraw();
  assert.deepEqual([page.on, page.consent.given, page.asked], [false, false, 0]);
  page.consent.follow("FT8/FT4", false);
  page.consent.follow("FT8/FT4", true);
  assert.deepEqual([page.on, page.asked], [false, 1]);
  page.consent.withdraw(); // also after a reload, with nothing connected
  page.consent.press();
  assert.deepEqual([page.on, page.asked], [false, 2]);
});

const mocked = (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const before = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
  globalThis.WebSocket = { OPEN: 1 };
  t.after(() => Object.assign(globalThis, before));
};

test("switched off while waiting to connect again, it stays off", (t) => {
  mocked(t);
  const sockets = [];
  const by = new HeardBy("SP1ABC", () => (sockets.push(new FakeSocket()), sockets.at(-1)));
  by.start();
  sockets[0].onclose();
  by.stop();
  t.mock.timers.tick(600_000);
  assert.equal(sockets.length, 1);
});

test("switching off says goodbye, and a silent connection is dropped", (t) => {
  mocked(t);
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const sockets = [];
  const by = new HeardBy("SP1ABC", () => (sockets.push(new FakeSocket()), sockets.at(-1)));
  by.start();
  sockets[0].onopen();
  for (let i = 0; i < 5; i++) {
    time += 30_000;
    t.mock.timers.tick(30_000);
  }
  assert.ok(sockets[0].closed);
  assert.match(by.state, /no answer; again in/);
  t.mock.timers.tick(10_000);
  assert.equal(sockets.length, 2);
  sockets[1].onopen();
  by.stop();
  assert.deepEqual([...sockets[1].sent.at(-1)], [...DISCONNECT]);
});
