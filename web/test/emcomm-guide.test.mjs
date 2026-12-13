// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { guide } from "../../src/remoteg90ctl/server/static/emcomm-guide.js";
import { PHRASES, spell, spellingTable } from "../../src/remoteg90ctl/server/static/emcomm.js";

const shape = (sections) =>
  sections.map((s) => s.blocks.map((b) => [b.kind, (b.items ?? b.lines ?? b.rows ?? [0]).length]));

test("the guide says the same in both languages", () => {
  const [english, polish] = [guide("international"), guide("polish")];
  assert.deepEqual(shape(english), shape(polish));
  english.forEach((s, i) => assert.notEqual(s.title, polish[i].title));
  const codes = (sections) => sections.at(-1).blocks[0].rows.map((r) => r[0]);
  assert.deepEqual(codes(english), codes(polish));
});

test("the guide uses the words of Read", () => {
  for (const language of ["international", "polish"]) {
    const said = guide(language).flatMap((s) => s.blocks).find((b) => b.kind === "talk").lines[2][1];
    for (const name of ["begin", "number", "origin", "time", "address", "text", "signature", "end"]) assert.ok(said.includes(PHRASES[language][name]), name);
    assert.ok(said.includes(spell("SP1ABC", language)));
  }
});

test("both spelling alphabets are complete", () => {
  const table = spellingTable();
  assert.equal(table.length, 26 + 10 + 1);
  for (const [sign, english, polish] of table.slice(0, 26)) {
    assert.equal(english[0].toUpperCase(), sign);
    assert.equal(polish[0].toUpperCase(), sign);
  }
  for (const [sign, english, polish] of table) assert.deepEqual([english, polish], [spell(sign, "international"), spell(sign, "polish")]);
});
