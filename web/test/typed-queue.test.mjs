// SPDX-License-Identifier: GPL-3.0-or-later
// Enter in the RTTY and PSK windows (owner's request 2026-12-24).
import assert from "node:assert/strict";
import { test } from "node:test";
import { onNewLine, TypedQueue } from "../../src/remoteg90ctl/server/static/typed-queue.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A window as app.ts drives the queue: `start` answers the server's start.
function window_() {
  const w = {
    area: { value: "" }, tx: "idle", begun: [], given: [], takes: true, room: 1000, message: false, confirm: true,
    queue: null, answer: null,
  };
  w.queue = new TypedQueue({
    area: w.area,
    clean: (text) => text.toUpperCase(),
    busy: () => w.tx !== "idle",
    open: () => w.tx === "sending" && !w.message,
    fits: (text) => text.length <= w.room,
    give: async (text) => {
      w.given.push(text);
      return w.takes;
    },
    transmit: async (text, chained) => {
      if (!w.confirm) return;
      w.begun.push([text, chained]);
      w.tx = "starting";
      await new Promise((resolve) => (w.answer = resolve));
      if (w.tx !== "starting") return; // stopped
      w.tx = "sending";
      w.queue.taken(text);
      w.queue.pump();
    },
  });
  w.enter = (text) => {
    w.area.value = text;
    return w.queue.enter();
  };
  w.started = async () => {
    w.answer();
    await settle();
  };
  w.stop = () => {
    w.tx = "idle";
    w.queue.giveUp();
  };
  w.done = async () => {
    void w.queue.finished(async () => w.stop());
    await settle();
  };
  return w;
}

test("Enter sends the text with a new line at its end and empties the field", async () => {
  const w = window_();
  assert.equal(w.enter("hello  \n"), true);
  assert.deepEqual(w.begun, [["HELLO\n", false]]);
  assert.equal(w.area.value, "");
  await w.started();
  await w.done();
  assert.equal(w.begun.length, 1);
  assert.equal(w.queue.pending, false);
});

test("Enter with nothing typed sends nothing", () => {
  const w = window_();
  assert.equal(w.enter(" \n"), false);
  assert.equal(w.begun.length, 0);
});

test("Enter during a transmission adds to it, also while it starts", async () => {
  const w = window_();
  w.enter("one");
  w.enter("two");
  assert.equal(w.begun.length, 1);
  await w.started();
  assert.deepEqual(w.given, ["TWO\n"]);
  w.enter("three");
  await settle();
  assert.deepEqual(w.given, ["TWO\n", "THREE\n"]);
  await w.done();
  assert.equal(w.begun.length, 1); // all went in one
});

test("text refused at the very end, or too long for the rest, goes in the next transmission once", async () => {
  for (const late of [(w) => (w.takes = false), (w) => (w.room = 0)]) {
    const w = window_();
    w.enter("one");
    await w.started();
    late(w);
    w.enter("two");
    await settle();
    w.enter("three"); // stays behind the one that waits
    await settle();
    assert.ok(w.given.length <= 1);
    await w.done();
    assert.deepEqual(w.begun[1], ["TWO\nTHREE\n", true]);
    await w.started();
    await w.done();
    assert.equal(w.begun.length, 2);
  }
});

test("an EmComm message goes alone; the typed text follows it", async () => {
  const w = window_();
  w.tx = "sending";
  w.message = true;
  w.enter("mine");
  w.queue.pump();
  assert.equal(w.given.length, 0);
  w.message = false;
  await w.done();
  assert.deepEqual(w.begun, [["MINE\n", true]]);
});

test("Stop puts what waits back in the field and nothing goes later", async () => {
  const w = window_();
  w.enter("one");
  w.area.value = "more";
  w.stop();
  assert.equal(w.area.value, "ONE\nmore");
  await w.started();
  assert.equal(w.begun.length, 1);
  assert.equal(w.tx, "idle");
  assert.equal(w.queue.pending, false);

  // Between two transmissions, while the lease is given back.
  const x = window_();
  x.enter("one");
  await x.started();
  x.room = 0;
  x.enter("two");
  let released;
  void x.queue.finished(() => {
    x.stop();
    return new Promise((resolve) => (released = resolve));
  });
  assert.equal(x.queue.pending, true);
  x.stop();
  released();
  await settle();
  assert.equal(x.begun.length, 1);
  assert.equal(x.area.value, "TWO\n");
});

test("a transmission the operator did not confirm leaves the text in the field", async () => {
  const w = window_();
  w.confirm = false;
  w.enter("one");
  await settle();
  assert.equal(w.area.value, "ONE\n");
  assert.equal(w.queue.pending, false);
});

test("a transmission of typed text begins on a new line, once, and not when it follows another", () => {
  assert.equal(onNewLine("CQ\n", false), "\nCQ\n");
  assert.equal(onNewLine("\nCQ\n", false), "\nCQ\n");
  assert.equal(onNewLine("CQ\n", true), "CQ\n");
});

test("text lent to a macro returns to the field until the server has it", () => {
  const w = window_();
  w.area.value = "wx cold";
  w.queue.lend();
  assert.equal(w.area.value, "");
  assert.equal(w.queue.enter(), false); // Enter does not send it again
  w.area.value = "more";
  w.stop();
  assert.equal(w.area.value, "wx cold\nmore");
  w.queue.giveBack(); // once
  assert.equal(w.area.value, "wx cold\nmore");

  w.queue.lend();
  w.queue.macroTaken();
  w.stop();
  assert.equal(w.area.value, "");
});
