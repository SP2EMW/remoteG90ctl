// SPDX-License-Identifier: GPL-3.0-or-later
//
// JS8 automatic replies (decisions.md D68): which decoded messages are queries
// to this station, and what JS8Call would answer. Pure functions; the JS8
// window puts the answer in its text field, or sends it with the AUTO
// checkbox ticked and the server's [js8] auto_reply key on.
//
// Our own code after JS8Call-improved's answers to queries
// (https://github.com/JS8Call-improved/JS8Call-improved, files
// JS8_Mainwindow/processCommandActivity.cpp and JS8_UI/mainwindow.h since();
// GPL-3.0-or-later; (C) 2018 Jordan Sherer KN4CRD and the JS8Call-improved
// developers): only to this station or one of its groups, never to @ALLCALL.

export type Js8QueryKind = "SNR?" | "GRID?" | "INFO?" | "STATUS?" | "HEARING?" | "QUERY CALL" | "AGN?";

export interface Js8Query {
  from: string;
  kind: Js8QueryKind;
  call: string | null; // the station asked about (QUERY CALL)
}

export interface Js8ReplyContext {
  snr: number; // of the query
  grid: string; // this station's locator
  info: string;
  status: string;
  heard: readonly { call: string; at: number; lastSnr: number }[]; // senders heard, never this station
  now: number; // UTC ms
}

const QUERY = /^(\S+): (\S+) (SNR\?|GRID\?|INFO\?|STATUS\?|HEARING\?|QUERY CALL|AGN\?)(?: (.*))?$/;

function base(call: string): string {
  // As Radio::base_callsign: the longest part of a call with a prefix or suffix.
  return call
    .split("/")
    .reduce((a, b) => (b.length > a.length ? b : a), "");
}

// A complete decoded message ("DL1ABC: SP2EMW SNR? "), if it asks this station
// or one of its groups something JS8Call answers.
export function parseQuery(text: string, mycall: string, groups: readonly string[]): Js8Query | null {
  const match = QUERY.exec(text.trim());
  if (match === null) return null;
  const [, from, to, kind, rest] = match;
  if (from === "<....>" || from.startsWith("@") || base(from) === base(mycall)) return null;
  const toMe = to === mycall || to === base(mycall);
  if (!toMe && !groups.includes(to)) return null;
  // AGN? only to this station, never to a group (as JS8Call-improved).
  if (kind === "AGN?" && !toMe) return null;
  // QUERY CALL carries the call, then a checksum: the first word is the call.
  const call = kind === "QUERY CALL" ? (rest ?? "").trim().split(/\s+/)[0] ?? "" : null;
  if (call === "") return null;
  return { from, kind: kind as Js8QueryKind, call };
}

export function formatJs8Snr(snr: number): string {
  const db = Math.max(-60, Math.min(60, Math.round(snr)));
  return `${db >= 0 ? "+" : "-"}${String(Math.abs(db)).padStart(2, "0")}`;
}

// How long ago, as JS8Call's since(): "3d", "2h", "5m", "45s" (by 15 s), "now".
export function since(at: number, now: number): string {
  const delta = Math.floor((now - at) / 1000);
  if (delta >= 86400) return `${Math.floor(delta / 86400)}d`;
  if (delta >= 3600) return `${Math.floor(delta / 3600)}h`;
  if (delta >= 60) return `${Math.floor(delta / 60)}m`;
  if (delta >= 15) return `${delta - (delta % 15)}s`;
  return "now";
}

// The text of the answer (to the asker), or null where JS8Call answers nothing.
export function replyText(query: Js8Query, context: Js8ReplyContext): string | null {
  switch (query.kind) {
    case "SNR?":
      return `SNR ${formatJs8Snr(context.snr)}`;
    case "GRID?":
      return context.grid.trim() === "" ? null : `GRID ${context.grid.trim().toUpperCase()}`;
    case "INFO?":
      return context.info.trim() === "" ? null : `INFO ${context.info.trim()}`;
    case "STATUS?":
      return context.status.trim() === "" ? null : `STATUS ${context.status.trim()}`;
    case "HEARING?": {
      const calls = [...context.heard]
        .sort((a, b) => b.at - a.at)
        .filter((h) => h.call !== query.from)
        .slice(0, 4)
        .map((h) => h.call);
      return ["HEARING", ...calls].join(" ");
    }
    case "AGN?":
      return null; // the window puts its last message back (app.ts)
    case "QUERY CALL": {
      const asked = query.call ?? "";
      const heard = context.heard.find((h) => h.call === asked || base(h.call) === asked);
      return heard === undefined ? null : `YES ${formatJs8Snr(heard.lastSnr)} (${since(heard.at, context.now)})`;
    }
  }
}
