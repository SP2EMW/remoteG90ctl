// SPDX-License-Identifier: GPL-3.0-or-later
//
// The page's acknowledgements of waterfall lines (web/src/line-ack.ts).

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { FRAME_LINE_ACK, LineAcks } from "../../src/remoteg90ctl/server/static/line-ack.js";

function setup(t) {
  let now = 1000;
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  const sent = [];
  const acks = new LineAcks(
    (frame) => {
      const view = new DataView(frame);
      assert.equal(view.byteLength, 8);
      assert.equal(view.getUint8(0), FRAME_LINE_ACK);
      sent.push([view.getUint32(4, true), view.getUint16(2, true)]);
    },
    () => now,
  );
  const pass = (ms) => {
    now += ms;
    mock.timers.tick(ms);
  };
  return { acks, sent, pass };
}

test("a line is acknowledged at once, the next ones at most ten times a second", (t) => {
  const { acks, sent, pass } = setup(t);
  acks.got(7);
  assert.deepEqual(sent, [[7, 0]]);
  pass(30);
  acks.got(8);
  pass(30);
  acks.got(9);
  assert.equal(sent.length, 1);
  pass(40); // 100 ms after the first: the newest, and how long it has been here
  assert.deepEqual(sent, [[7, 0], [9, 40]]);
  pass(500);
  assert.equal(sent.length, 2); // nothing new, nothing sent
  acks.got(0xffffffff);
  assert.deepEqual(sent[2], [0xffffffff, 0]);
});

test("after the connection closes nothing is sent for its lines", (t) => {
  const { acks, sent, pass } = setup(t);
  acks.got(1);
  acks.got(2);
  acks.reset();
  pass(1000);
  assert.equal(sent.length, 1);
  acks.got(3); // the new connection's first line, at once
  assert.deepEqual(sent[1], [3, 0]);
});
