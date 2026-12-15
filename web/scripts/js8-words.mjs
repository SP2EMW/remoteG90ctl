// SPDX-License-Identifier: GPL-3.0-or-later
//
// Builds src/remoteg90ctl/server/static/js8-words.json, the word list of JS8's
// JSC compression (decisions.md D67), from JS8Call-improved's JSC_map.cpp
// (GPL-3.0-or-later, (C) 2018 Jordan Sherer KN4CRD and the JS8Call-improved
// developers, https://github.com/JS8Call-improved/JS8Call-improved). The list
// is data: entry i is the text of codeword i, as JSC::decompress writes it
// (its first `size` characters, Latin-1). Run by hand:
//
//   git clone --depth 1 https://github.com/JS8Call-improved/JS8Call-improved.git
//   node web/scripts/js8-words.mjs JS8Call-improved/JS8_JSC/JSC_map.cpp

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [file] = process.argv.slice(2);
if (!file) {
  console.error("usage: node js8-words.mjs JSC_map.cpp");
  process.exit(2);
}
const source = readFileSync(file, "latin1");
const body = source.slice(source.indexOf("JSC::map["));

// The C string literal at `at` (after its opening quote): its characters and
// the index after the closing quote.
function literal(at) {
  let out = "";
  let i = at;
  for (;;) {
    const c = body[i];
    if (c === '"') return [out, i + 1];
    if (c !== "\\") {
      out += c;
      i += 1;
      continue;
    }
    const e = body[i + 1];
    if (e === "x") {
      const hex = /^[0-9a-fA-F]+/.exec(body.slice(i + 2, i + 4))[0];
      out += String.fromCharCode(parseInt(hex, 16));
      i += 2 + hex.length;
    } else {
      out += { n: "\n", t: "\t", "\\": "\\", '"': '"', "'": "'" }[e] ?? e;
      i += 2;
    }
  }
}

// Entries: {"text" /* comment */, size,  index}, with comments and line
// breaks anywhere between the parts.
const words = [];
const entry = /\{\s*"/g;
for (let m = entry.exec(body); m !== null; m = entry.exec(body)) {
  const [text, after] = literal(m.index + m[0].length);
  const rest = body.slice(after, after + 200).replace(/\/\*[\s\S]*?\*\//g, "");
  const numbers = /^\s*,\s*(\d+)\s*,\s*(\d+)\s*\}/.exec(rest);
  if (numbers === null) throw new Error(`entry ${words.length}: no size and index after ${JSON.stringify(text)}`);
  const [size, index] = [Number(numbers[1]), Number(numbers[2])];
  if (index !== words.length) throw new Error(`entry ${words.length} has index ${index}`);
  words.push(text.slice(0, size));
  entry.lastIndex = after;
  if (words.length === 262144) break;
}
if (words.length !== 262144) throw new Error(`${words.length} entries, 262144 expected`);
const LICENSE_NOTE =
  "SPDX-License-Identifier: GPL-3.0-or-later\n" +
  "\n" +
  "js8-words.json: the word list of JS8's JSC compression, 262144 entries, extracted by\n" +
  "web/scripts/js8-words.mjs from JS8_JSC/JSC_map.cpp of JS8Call-improved\n" +
  "(https://github.com/JS8Call-improved/JS8Call-improved, commit a455f08).\n" +
  "Copyright (C) Jordan Sherer KN4CRD and the JS8Call-improved developers.\n" +
  "Licence: GPL-3.0-or-later. See docs/third-party.md.\n";
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "remoteg90ctl", "server", "static", "js8-words.json");
writeFileSync(out, `${JSON.stringify(words)}\n`);
// JSON has no comments: the source and the licence go next to it (AGENTS.md section 6).
writeFileSync(`${out}.license`, LICENSE_NOTE);
console.log(`${out}: ${words.length} words`);
