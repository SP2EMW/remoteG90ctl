// SPDX-License-Identifier: GPL-3.0-or-later
//
// Sending an SSTV picture (decisions.md D66): what the page puts on it before
// the server makes the signal. Pure functions; app.ts draws and sends. The
// server checks the size and the mode again, and the power and the pause.

export interface SendMode {
  name: string; // as the server knows it
  width: number;
  height: number;
}

// The modes the server sends (D66), at their sizes.
export const SEND_MODES: readonly SendMode[] = [
  { name: "Martin 1", width: 320, height: 256 },
  { name: "Martin 2", width: 320, height: 256 },
  { name: "Scottie 1", width: 320, height: 256 },
  { name: "Scottie 2", width: 320, height: 256 },
  { name: "Robot 36", width: 320, height: 240 },
];

// Power (owner's decisions 2026-12-05 and 2026-12-06): from WARN_W a warning,
// above the installation's limit (safety.max_rf_power_w, else the G90's
// FULL_W) no sending; the reason is shown with both.
export const WARN_W = 10;
export const FULL_W = 20;
export const POWER_REASON = "up to 2 minutes of a continuous carrier heats the G90";
// The next picture at the earliest this long plus the last one's length after
// its end (the server keeps the same pause).
export const PAUSE_S = 120;

export type PowerState = "ok" | "warn" | "refuse" | "unknown";

// `limit`: the installation's (null: none set, the G90's full power).
export function powerState(watts: number | null, limit: number | null): PowerState {
  if (watts === null) return "unknown";
  if (watts > (limit ?? FULL_W)) return "refuse";
  return watts >= WARN_W ? "warn" : "ok";
}

// What the operator reads by the Send button about the power.
export function powerText(watts: number | null, limit: number | null): string {
  switch (powerState(watts, limit)) {
    case "refuse":
      return `${watts} W: SSTV is sent with at most ${limit ?? FULL_W} W, the limit of this installation (${WARN_W} W recommended: ${POWER_REASON})`;
    case "warn":
      return `${watts} W: ${WARN_W} W recommended for SSTV (${POWER_REASON})`;
    case "unknown":
      return "power not known yet";
    default:
      return "";
  }
}

// The part of a source picture that fills the mode's frame (owner's choice
// 2026-12-06: cut to fill, no bars): [x, y, width, height] in the source.
export function coverCrop(srcW: number, srcH: number, dstW: number, dstH: number): [number, number, number, number] {
  const scale = Math.max(dstW / srcW, dstH / srcH);
  const w = dstW / scale;
  const h = dstH / scale;
  return [(srcW - w) / 2, (srcH - h) / 2, w, h];
}

// The texts on the picture (owner's decisions 2026-12-06): at the top the CQ
// text or the reply, one of them; at the bottom the callsign, always: "de
// SP2EMW" with a CQ, "de SP2EMW 73" with a reply.
export function pictureTexts(kind: "cq" | "reply", text: string, mycall: string): { top: string; bottom: string } {
  return {
    top: text.trim().toUpperCase(),
    bottom: kind === "cq" ? `de ${mycall}` : `de ${mycall} 73`,
  };
}

// The largest font size (px, from `max` down) at which `measure` fits `width`.
export function fitFont(measure: (size: number) => number, width: number, max: number, min = 12): number {
  let size = max;
  while (size > min && measure(size) > width) size -= 1;
  return size;
}

// The call in a reply ("SP1ABC 595" -> "SP1ABC"), for the station log; "" when
// the first word does not look like a callsign.
export function replyCall(text: string): string {
  const first = text.trim().toUpperCase().split(/\s+/)[0] ?? "";
  return /^[A-Z0-9]{1,15}(\/[A-Z0-9]{1,15}){0,2}$/.test(first) && /\d/.test(first) && /[A-Z]/.test(first) ? first : "";
}

// "m:ss" for the time left before the next picture.
export function waitText(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// The picture as the server takes it: RGB, 3 bytes a pixel, row by row.
export function rgbOf(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    out[j] = rgba[i];
    out[j + 1] = rgba[i + 1];
    out[j + 2] = rgba[i + 2];
  }
  return out;
}
