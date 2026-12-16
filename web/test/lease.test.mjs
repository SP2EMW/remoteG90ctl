// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";

import { RENEW_MS, startRenewing } from "../../src/remoteg90ctl/server/static/lease.js";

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
