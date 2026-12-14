// SPDX-License-Identifier: GPL-3.0-or-later
//
// One test of what a callsign looks like, for every place that looks for one
// (owner's decision 2026-12-11): CW and RTTY text, JS8 messages and the JS8
// automations. A base call is a prefix (K, SP, 3DA, 4U, E7), one to four
// digits (special event calls: HF100PZK, DR2026XMAS) and one to seven letters
// (DM4RLENE); it may have a prefix before "/" (DL/SP2EMW) and a part after it
// (/P, /M, /MM, /QRP, /4, /VK9). Its prefix must be one in use, from cty.dat
// (countries.ts; owner's decision 2026-12-14). Decoding errors such as 5MURAVO5F are not
// callsigns. The server checks the same shape (server/callsign.py), without
// the table.

import { knownPrefix } from "./countries.js";

const PREFIX = "(?:[A-Z]{1,2}|\\d[A-Z]{1,2}|[A-Z]\\d)";
const BASE = `${PREFIX}\\d{1,4}[A-Z]{1,7}`;
const BEFORE = "[A-Z0-9]{1,4}\\/";
const AFTER = "\\/[A-Z0-9]{1,4}";

const WHOLE = new RegExp(`^(?:${BEFORE})?${BASE}(?:${AFTER})?$`);
// Callsigns inside text (whole words); each is checked with isCallsign.
const IN_TEXT = new RegExp(`(?<![A-Z0-9/])(?:${BEFORE})?${BASE}(?:${AFTER})?(?![A-Z0-9/])`, "g");

export function isCallsign(call: string): boolean {
  const text = call.trim().toUpperCase();
  return WHOLE.test(text) && knownPrefix(text);
}

// The callsigns in a text, where they are.
export function findCallsigns(text: string): { call: string; index: number }[] {
  const found: { call: string; index: number }[] = [];
  for (const match of text.matchAll(IN_TEXT)) {
    if (isCallsign(match[0])) found.push({ call: match[0], index: match.index });
  }
  return found;
}
