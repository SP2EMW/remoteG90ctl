// SPDX-License-Identifier: GPL-3.0-or-later
//
// JS8 relay (decisions.md D68; owner's decisions 2026-12-11): which decoded
// messages ask this station to pass a message on ("DL1ABC: SP2EMW> SP9ZZZ
// HELLO"), and which arrived here through others ("SP9ZZZ: SP2EMW> HELLO
// *DE* DL1ABC"). Pure functions; the JS8 window shows the requests, and the
// server sends what is passed on by itself only with relay "auto".
//
// Our own code after JS8Call-improved's relay
// (https://github.com/JS8Call-improved/JS8Call-improved, files
// JS8_Mainwindow/processCommandActivity.cpp and JS8_UI/mainwindow.cpp
// parseRelayPathCallsigns; GPL-3.0-or-later; (C) 2018 Jordan Sherer KN4CRD
// and the JS8Call-improved developers): only to this station itself, never
// through a group or @ALLCALL; a message whose checksum does not match is
// not passed on.

import { isCallsign } from "./callsign.js";
import { baseCall, withoutChecksum } from "./js8-mailbox.js";

export type Js8Relay =
  // This station is a hop: `text` goes on to `next`, as "NEXT>TEXT *DE* FROM".
  | { kind: "forward"; from: string; next: string; text: string }
  // For this station: `path` back to the sender, nearest first ([from, …,
  // the one who wrote it]); `text` without the "*DE*" calls.
  | { kind: "arrived"; from: string; path: string[]; text: string };

const LINE = /^(\S+): (\S+)> ?(.*)$/;
const DE = /\s(?:\*DE\*|VIA)\s([A-Z0-9/]+)\b/g;

export function parseRelay(text: string, mycall: string): Js8Relay | null {
  const match = LINE.exec(text.trim());
  if (match === null) return null;
  const [, from, to, rest] = match;
  if (from === "<....>" || from.startsWith("@") || baseCall(from) === baseCall(mycall)) return null;
  if (to !== mycall && to !== baseCall(mycall)) return null;
  const body = withoutChecksum(rest);
  if (body === null || body === "") return null;
  // Starting with a callsign: pass it on (as JS8Call's callToPattern).
  const hop = /^([A-Z0-9/]+)[> ](.+)$/.exec(body);
  if (hop !== null && isCallsign(baseCall(hop[1]))) return { kind: "forward", from, next: hop[1], text: hop[2].trim() };
  // An acknowledgement coming back along a path: nothing to do.
  if (body.startsWith("ACK")) return null;
  const path = [from, ...[...body.matchAll(DE)].map((m) => m[1]).reverse()];
  const inner = body.replace(DE, "").trim();
  return inner === "" ? null : { kind: "arrived", from, path, text: inner };
}

// What we send on for a "forward": to `next`, ">TEXT *DE* FROM".
export function forwardText(relay: { from: string; text: string }): string {
  return `>${relay.text} *DE* ${relay.from}`;
}

// An answer back along a path: "A ACK" alone, or to A with ">B ACK" (A passes it on).
export function alongPath(path: readonly string[], answer: string): { to: string; text: string } {
  return path.length <= 1 ? { to: path[0] ?? "", text: answer } : { to: path[0], text: `>${path.slice(1).join(">")} ${answer}` };
}
