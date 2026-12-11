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
// station itself, never to a group or @ALLCALL; a message whose checksum
// does not match is not kept.

import { isCallsign } from "./callsign.js";
import { checksum16 } from "./js8-pack.js";

export type Js8Mail =
  | { kind: "msg"; from: string; to: string; text: string } // for this station's inbox
  | { kind: "msg_to"; from: string; target: string; text: string } // to keep for another station
  | { kind: "query_msgs"; from: string } // "do you have messages for me?"
  | { kind: "query_msg"; from: string; id: number }; // "hand me message n"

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

// A complete decoded message ("DL1ABC: SP2EMW MSG HELLO 5GA") for this station.
export function parseMail(text: string, mycall: string): Js8Mail | null {
  const match = LINE.exec(text.trim());
  if (match === null) return null;
  const [, from, to, command, rest] = match;
  if (from === "<....>" || from.startsWith("@") || baseCall(from) === baseCall(mycall)) return null;
  if (to !== mycall && to !== baseCall(mycall)) return null;
  if (command.startsWith("QUERY MSGS")) return { kind: "query_msgs", from };
  const body = withoutChecksum(rest);
  if (body === null || body === "") return null;
  if (command === "QUERY") {
    const asked = /^MSG (\d{1,9})$/.exec(body);
    return asked === null ? null : { kind: "query_msg", from, id: Number(asked[1]) };
  }
  if (command === "MSG") return { kind: "msg", from, to, text: body };
  // MSG TO:X text: kept for a station, never for a group.
  const words = body.replace(/^TO:/, "").trim().split(/\s+/);
  const target = (words.shift() ?? "").toUpperCase();
  const message = words.join(" ");
  if (message === "" || !isCallsign(baseCall(target))) return null;
  return { kind: "msg_to", from, target, text: message };
}

// The stored messages not handed out yet for a station, oldest first.
export function waitingFor(messages: readonly Js8Kept[], call: string): Js8Kept[] {
  const who = baseCall(call);
  return messages.filter((m) => m.kind === "store" && m.delivered === null && baseCall(m.to_call) === who).sort((a, b) => a.id - b.id);
}

// "MSG ID 3", or "MSG ID 3 +2" with two more waiting (as JS8Call, without its stray ")").
export function messageIds(waiting: readonly Js8Kept[]): string {
  if (waiting.length === 0) return "";
  return `MSG ID ${waiting[0].id}${waiting.length > 1 ? ` +${waiting.length - 1}` : ""}`;
}

// A stored message handed out: "MSG <text> FROM <its sender>", as JS8Call.
export function deliveryText(message: Js8Kept): string {
  return `MSG ${message.text} FROM ${message.from_call}`;
}
