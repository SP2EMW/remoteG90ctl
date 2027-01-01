// SPDX-License-Identifier: GPL-3.0-or-later
// The frequency lists of the RTTY and PSK windows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { USUAL_FREQUENCIES, UsualList, usualDial } from "../../src/remoteg90ctl/server/static/usual-frequencies.js";

globalThis.Option = class {
  constructor(text, value) {
    Object.assign(this, { text, value });
  }
};

function list(window) {
  const x = { dial: 14_200_000, mark: 2125, tx: false, tuned: [], refused: 0, options: [] };
  x.select = {
    value: "",
    append: (option) => x.options.push(option),
    addEventListener: (_kind, f) => (x.change = f),
  };
  x.list = new UsualList(x.select, window, {
    dialHz: () => x.dial,
    markHz: () => x.mark,
    transmitting: () => x.tx,
    tune: (hz, mode) => {
      x.tuned.push([hz, mode]);
      x.dial = hz;
    },
    refused: () => x.refused++,
  });
  x.choose = (value) => {
    x.select.value = value;
    x.change();
  };
  return x;
}

test("RTTY puts the listed frequency on the mark tone set, in L-D on every band", () => {
  assert.deepEqual(usualDial("RTTY", 14_084_000, 2125), { hz: 14_086_125, mode: "L-D" });
  assert.deepEqual(usualDial("RTTY", 14_084_000, 800), { hz: 14_084_800, mode: "L-D" });
  assert.deepEqual(usualDial("RTTY", 3_590_000, 2125), { hz: 3_592_125, mode: "L-D" });
});

test("PSK is tuned by its dial frequency, in U-D on every band", () => {
  assert.deepEqual(usualDial("PSK", 14_070_000, 2125), { hz: 14_070_000, mode: "U-D" });
  assert.deepEqual(usualDial("PSK", 3_580_000, 2125), { hz: 3_580_000, mode: "U-D" });
});

test("Olivia puts the listed middle on the tone set, in U-D on every band", () => {
  assert.deepEqual(usualDial("OLIVIA", 14_072_900, 1500), { hz: 14_071_400, mode: "U-D" });
  assert.deepEqual(usualDial("OLIVIA", 3_583_000, 1000), { hz: 3_582_000, mode: "U-D" });
});

test("every listed frequency tunes to whole Hz and is shown when the radio is on it", () => {
  for (const window of ["RTTY", "PSK", "OLIVIA"]) {
    const x = list(window);
    assert.equal(x.options.length, USUAL_FREQUENCIES[window].length);
    for (const [hz, shown] of USUAL_FREQUENCIES[window]) {
      assert.ok(shown.startsWith(`${hz / 1000} kHz `), shown);
      x.choose(String(hz));
      assert.ok(Number.isInteger(x.dial));
      assert.equal(x.select.value, String(hz));
    }
    x.dial += 10;
    x.list.show();
    assert.equal(x.select.value, ""); // "other"
  }
});

test("another mark tone moves the RTTY signal off the listed frequency", () => {
  const x = list("RTTY");
  x.choose("14084000");
  x.mark = 1000;
  x.list.show();
  assert.equal(x.select.value, "");
});

test("a choice during a transmission tunes nothing and the list goes back", () => {
  for (const window of ["RTTY", "PSK", "OLIVIA"]) {
    const x = list(window);
    x.tx = true;
    x.choose(String(USUAL_FREQUENCIES[window][0][0]));
    assert.deepEqual(x.tuned, []);
    assert.equal(x.refused, 1);
    assert.equal(x.select.value, "");
  }
});

test("other tunes nothing", () => {
  const x = list("PSK");
  x.choose("");
  assert.deepEqual(x.tuned, []);
});
