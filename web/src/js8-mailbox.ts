// SPDX-License-Identifier: GPL-3.0-or-later
//
// The JS8 mailbox (decisions.md D68; owner's decisions 2026-12-11): which
// decoded messages are a MSG, a MSG TO:, a QUERY MSGS or a QUERY MSG n for
// this station, and the texts JS8Call answers them with. Pure functions; the
// JS8 window keeps the messages on the server and sends the answers.
//
// Our own code after JS8Call-improved's message storage
// (https://github.com/JS8Call-improved/JS8Call-improved, file
// JS8_Mainwindow/processCommandActivity.cpp; GPL-3.0-or-later; (C) 2018
// Jordan Sherer KN4CRD and the JS8Call-improved developers): only to this
// station itself or a group chosen in the mailbox (owner's decisions
// 2026-12-11), never to @ALLCALL; a message whose checksum does not match
// is not kept.

import { isCallsign } from "./callsign.js";
import { checksum16 } from "./js8-pack.js";

export type Js8Mail =
  | { kind: "msg"; from: string; to: string; text: string } // for this station's inbox
  | { kind: "msg_to"; from: string; target: string; text: string } // to keep for another station or a chosen group
  | { kind: "query_msgs"; from: string; to: string } // "do you have messages for me?" (to: this station or a group)
  | { kind: "query_msg"; from: string; to: string; id: number }; // "hand me message n"

// A message as the server keeps it (js8_mailbox_list).
export interface Js8Kept {
  id: number;
  kind: "inbox" | "store";
  from_call: string;
  to_call: string;
  text: string;
  received: number; // UTC seconds
  read: number | null;
  delivered: number | null;
  delivered_to: string[]; // a group's message: the stations it went to
}

// A group the mailbox may keep messages for: "@" and a name, not one the
// whole band uses (@ALLCALL, @HB) or JS8Call's spotting ones.
export function isMailGroup(group: string): boolean {
  return /^@[A-Z0-9/]{1,12}$/.test(group) && !["@ALLCALL", "@HB", "@APRSIS", "@JS8NET"].includes(group);
}

const LINE = /^(\S+): (\S+) (MSG TO:|MSG(?= |$)|QUERY MSGS\??(?= |$)|QUERY(?= |$))\s*(.*)$/;

export function baseCall(call: string): string {
  // As Radio::base_callsign: the longest part of a call with a prefix or suffix.
  return call
    .toUpperCase()
    .split("/")
    .reduce((a, b) => (b.length > a.length ? b : a), "");
}

// The text before its checksum, if the checksum (JS8Call's 16-bit one, three
// characters at the end) matches; else null.
export function withoutChecksum(rest: string): string | null {
  const trimmed = rest.trim();
  const space = trimmed.lastIndexOf(" ");
  if (space <= 0) return null;
  const body = trimmed.slice(0, space).trim();
  return checksum16(body) === trimmed.slice(space + 1) ? body : null;
}

// A complete decoded message ("DL1ABC: SP2EMW MSG HELLO 5GA") for this
// station or one of the groups chosen in the mailbox.
export function parseMail(text: string, mycall: string, groups: readonly string[] = []): Js8Mail | null {
  const match = LINE.exec(text.trim());
  if (match === null) return null;
  const [, from, to, command, rest] = match;
  if (from === "<....>" || from.startsWith("@") || baseCall(from) === baseCall(mycall)) return null;
  if (to !== mycall && to !== baseCall(mycall) && !(isMailGroup(to) && groups.includes(to))) return null;
  if (command.startsWith("QUERY MSGS")) return { kind: "query_msgs", from, to };
  const body = withoutChecksum(rest);
  return body === null ? null : mailOf(from, to, command, body, groups);
}

const COMMAND = /^(MSG TO:|MSG(?= |$)|QUERY MSGS\??(?= |$)|QUERY(?= |$))\s*(.*)$/;

// A mailbox command in a relayed message's text ("MSG HELLO", "QUERY MSGS"),
// as if it had come straight from `from` (as JS8Call-improved), or null.
export function relayedMail(from: string, mycall: string, text: string, groups: readonly string[] = []): Js8Mail | null {
  const match = COMMAND.exec(text.trim());
  return match === null ? null : mailOf(from, baseCall(mycall), match[1], match[2].trim(), groups);
}

function mailOf(from: string, to: string, command: string, body: string, groups: readonly string[]): Js8Mail | null {
  if (command.startsWith("QUERY MSGS")) return { kind: "query_msgs", from, to };
  if (body === "") return null;
  if (command === "QUERY") {
    const asked = /^MSG (\d{1,9})$/.exec(body);
    return asked === null ? null : { kind: "query_msg", from, to, id: Number(asked[1]) };
  }
  if (command === "MSG") return { kind: "msg", from, to, text: body };
  // MSG TO:X text: kept for a station, or for a chosen group.
  const words = body.replace(/^TO:/, "").trim().split(/\s+/);
  const target = (words.shift() ?? "").toUpperCase();
  const message = words.join(" ");
  if (message === "") return null;
  if (target.startsWith("@") ? !(isMailGroup(target) && groups.includes(target)) : !isCallsign(baseCall(target))) return null;
  return { kind: "msg_to", from, target, text: message };
}

// The stored messages not handed out yet to a station: those for it, oldest
// first, then those for a group it has not had yet (any station may take a
// group's message, as in JS8Call). groups: true any group (QUERY MSG n),
// a group's name only that group (QUERY MSGS to the group), false none
// (QUERY MSGS to this station, a heartbeat's acknowledgement), as JS8Call.
export function waitingFor(messages: readonly Js8Kept[], call: string, groups: boolean | string = true): Js8Kept[] {
  const who = baseCall(call);
  const waiting = messages.filter((m) => m.kind === "store" && m.delivered === null);
  const own = waiting.filter((m) => !m.to_call.startsWith("@") && baseCall(m.to_call) === who);
  const group = waiting.filter(
    (m) => m.to_call.startsWith("@") && (groups === true || m.to_call === groups) && !m.delivered_to.includes(who),
  );
  return [...own.sort((a, b) => a.id - b.id), ...group.sort((a, b) => a.id - b.id)];
}

// "MSG ID 3", or "MSG ID 3 +2" with two more waiting (as JS8Call, without its stray ")").
export function messageIds(waiting: readonly Js8Kept[]): string {
  if (waiting.length === 0) return "";
  return `MSG ID ${waiting[0].id}${waiting.length > 1 ? ` +${waiting.length - 1}` : ""}`;
}

// A stored message handed out: "MSG <text> FROM <its sender>", and with more
// waiting "NEXT MSG ID n" (+k), as JS8Call.
export function deliveryText(message: Js8Kept, more: readonly Js8Kept[] = []): string {
  const next = messageIds(more.filter((m) => m.id !== message.id));
  return `MSG ${message.text} FROM ${message.from_call}${next === "" ? "" : ` NEXT ${next}`}`;
}
