// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";

import { RENEW_MS, startRenewing, tooLong, TxLease } from "../../src/remoteg90ctl/server/static/lease.js";

test("the first renewal goes out at once, the next every 0.5 s, none after the end", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let renewals = 0;
  let timer;
  startRenewing(() => renewals++, (t) => (timer = t));
  assert.equal(RENEW_MS, 500);
  assert.equal(renewals, 1);
  t.mock.timers.tick(499);
  assert.equal(renewals, 1);
  t.mock.timers.tick(1);
  assert.equal(renewals, 2);
  t.mock.timers.tick(1000);
  assert.equal(renewals, 4);
  clearInterval(timer);
  t.mock.timers.tick(5000);
  assert.equal(renewals, 4);
});

test("a first renewal that ends the transmission clears this timer", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let timer;
  let renewals = 0;
  startRenewing(
    () => {
      renewals++;
      clearInterval(timer); // as the operator watchdog's stop does
    },
    (kept) => (timer = kept),
  );
  t.mock.timers.tick(5000);
  assert.equal(renewals, 1);
});

// ---- The lease of one transmission (RTTY, PSK, SSTV), with a window and a server made here

const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup(t) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const x = { hidden: false, now: 0, log: [], waiting: [], stops: [] };
  x.tx = new TxLease({
    name: "PSK",
    watchdogMs: 360_000,
    request: (type, fields = {}) => {
      x.log.push(fields.lease === undefined ? type : `${type} ${fields.lease}`);
      if (type !== "tx_request") return Promise.resolve({ ok: true });
      return new Promise((resolve) => x.waiting.push(resolve));
    },
    stop: (why) => {
      x.stops.push(why);
      x.tx.giveBack();
      x.tx.forget();
    },
    hidden: () => x.hidden,
    now: () => x.now,
  });
  x.answer = async (answer) => {
    x.waiting.shift()(answer);
    await settle();
  };
  x.pass = (ms) => {
    for (let i = 0; i < ms; i += 500) {
      x.now += 500;
      t.mock.timers.tick(500);
    }
  };
  x.renewals = () => x.log.filter((l) => l.startsWith("tx_renew")).length;
  return x;
}

test("a granted lease is renewed until it is given back", async (t) => {
  const x = setup(t);
  const run = x.tx.begin();
  const got = x.tx.obtain(run);
  await settle();
  assert.equal(x.tx.starting, true);
  await x.answer({ ok: true, lease: "A" });
  assert.equal(await got, "A");
  assert.equal(x.tx.started(run), true);
  assert.equal(x.tx.starting, false);
  x.pass(2000);
  assert.equal(x.renewals(), 5);
  x.tx.giveBack();
  x.tx.forget();
  x.pass(2000);
  assert.equal(x.renewals(), 5);
  assert.equal(x.log.at(-1), "tx_release A");
  assert.equal(x.tx.id, null);
});

test("a page hidden before the lease comes transmits nothing and gives it back", async (t) => {
  const x = setup(t);
  const run = x.tx.begin();
  const got = x.tx.obtain(run);
  await settle();
  x.hidden = true;
  x.tx.pageHidden();
  assert.deepEqual(x.stops, ["PSK transmission stopped: the page was hidden"]);
  x.hidden = false; // shown again at once: the attempt is over all the same
  await x.answer({ ok: true, lease: "A" });
  assert.equal(await got, null);
  assert.deepEqual(x.log, ["tx_request", "tx_release A"]);
  assert.equal(x.tx.started(run), false);
  x.pass(2000);
  assert.equal(x.renewals(), 0);
});

test("a page already hidden asks for no lease; one hidden without the event keys nothing", async (t) => {
  const x = setup(t);
  x.hidden = true;
  assert.equal(await x.tx.obtain(x.tx.begin()), null);
  assert.deepEqual(x.log, []);
  x.hidden = false;
  const got = x.tx.obtain(x.tx.begin());
  await settle();
  x.hidden = true;
  await x.answer({ ok: true, lease: "A" });
  assert.equal(await got, null);
  assert.deepEqual(x.log, ["tx_request", "tx_release A"]);
});

test("a page hidden while transmitting gives the lease back at once", async (t) => {
  const x = setup(t);
  const run = x.tx.begin();
  const got = x.tx.obtain(run);
  await settle();
  await x.answer({ ok: true, lease: "A" });
  await got;
  x.hidden = true;
  x.tx.pageHidden(); // the start of the signal not answered yet
  assert.equal(x.log.at(-1), "tx_release A");
  assert.equal(x.tx.started(run), false);
});

test("Stop and TX again before the first lease: the late one goes back, the second transmits", async (t) => {
  const x = setup(t);
  const first = x.tx.obtain(x.tx.begin());
  await settle();
  x.tx.giveBack(); // Stop
  x.tx.forget();
  const run = x.tx.begin();
  const second = x.tx.obtain(run);
  await settle();
  assert.deepEqual(x.log, ["tx_request"]); // the second waits for the first to be over
  await x.answer({ ok: true, lease: "A" });
  assert.equal(await first, null);
  assert.deepEqual(x.log, ["tx_request", "tx_release A", "tx_request"]);
  await x.answer({ ok: true, lease: "B" });
  assert.equal(await second, "B");
  assert.equal(x.tx.id, "B");
  assert.equal(x.tx.started(run), true);
  assert.deepEqual(x.stops, []);
});

test("a refusal stops the window with the server's reason, and the next attempt works", async (t) => {
  const x = setup(t);
  const got = x.tx.obtain(x.tx.begin());
  await settle();
  await x.answer({ ok: false, error: "out_of_band", message: "outside the band" });
  assert.equal(await got, null);
  assert.deepEqual(x.stops, ["PSK transmission refused: outside the band"]);
  assert.equal(x.tx.starting, false);
  const again = x.tx.obtain(x.tx.begin());
  await settle();
  await x.answer({ ok: true, lease: "B" });
  assert.equal(await again, "B");
});

test("6 minutes without the operator end it; a click starts them anew", async (t) => {
  const x = setup(t);
  const run = x.tx.begin();
  const got = x.tx.obtain(run);
  await settle();
  await x.answer({ ok: true, lease: "A" });
  await got;
  x.tx.started(run);
  x.pass(300_000);
  x.tx.operatorActive();
  x.pass(360_000);
  assert.deepEqual(x.stops, []);
  x.pass(500);
  assert.deepEqual(x.stops, ["PSK transmission stopped: 6 minutes without operator activity"]);
  assert.equal(x.log.at(-1), "tx_release A");
  const renewals = x.renewals();
  x.pass(5000);
  assert.equal(x.renewals(), renewals);
});

test("a text too long for one transmission is refused before it, also at a shorter limit", () => {
  const status = (hard_limit_s) => ({ ok: true, guard: { limits: { hard_limit_s } } });
  assert.equal(tooLong(175, status(180)), "");
  assert.match(tooLong(175.1, status(180)), /takes 176 s and at most 175 s/);
  assert.notEqual(tooLong(100, status(60)), "");
  assert.notEqual(tooLong(200, { ok: false }), ""); // the limit not known: AGENTS.md rule 4
  assert.equal(tooLong(100, { ok: false }), "");
});

test("a transmission that follows by itself is no sign of the operator", async (t) => {
  const x = setup(t);
  x.now = 200_000; // the last click was at 0
  const run = x.tx.begin(false);
  const got = x.tx.obtain(run);
  await settle();
  await x.answer({ ok: true, lease: "A" });
  await got;
  x.tx.started(run);
  x.pass(160_000);
  assert.deepEqual(x.stops, []);
  x.pass(500);
  assert.equal(x.stops.length, 1);
});
