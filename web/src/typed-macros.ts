// SPDX-License-Identifier: GPL-3.0-or-later
//
// The macros of the typed modes: one list, name, QTH and contest number for the
// RTTY, PSK and Olivia windows (owner's request 2027-01-01). Before, each
// window kept its own; those are put together once. Pure code.

import { DEFAULT_MACROS, MACRO_SET, type Macro, savedMacros } from "./rtty.js";

export interface TypedMacros {
  name: string;
  qth: string;
  nr: number;
  macros: Macro[];
}

export const TYPED_MACROS_KEY = "typed-macros"; // the account's setting
// The windows' own settings, which held all this before; RTTY's list comes first.
const WINDOWS = [
  ["rtty", "RTTY"],
  ["psk", "PSK"],
  ["olivia", "Olivia"],
] as const;
const MOVED = ["name", "qth", "nr", "macros", "macroSet"];
const MAX_LENGTH = 8 * 1024; // of one setting, as the server (MAX_SETTING_VALUE)

function read(saved: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(saved ?? "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function fields(saved: Record<string, unknown>): TypedMacros {
  return {
    name: typeof saved.name === "string" ? saved.name : "",
    qth: typeof saved.qth === "string" ? saved.qth : "",
    nr: typeof saved.nr === "number" && saved.nr >= 1 ? Math.floor(saved.nr) : 1,
    macros: savedMacros(saved.macros, saved.macroSet) ?? defaultMacros(),
  };
}

export function defaultMacros(): Macro[] {
  return DEFAULT_MACROS.map((m) => ({ ...m }));
}

export function written(shared: TypedMacros): string {
  return JSON.stringify({ ...shared, macroSet: MACRO_SET });
}

// The shared macros from the account's settings. `changes`: the settings to
// save when they were put together now from the windows' own (the new one, and
// the windows' without what has moved); empty otherwise.
export function typedMacros(get: (key: string) => string | null): { shared: TypedMacros; changes: Record<string, string> } {
  const kept = get(TYPED_MACROS_KEY);
  if (kept !== null) return { shared: fields(read(kept)), changes: {} };
  const olds = WINDOWS.map(([key, mode]) => ({ key, mode, saved: read(get(key)) })).filter(({ saved }) => MOVED.some((field) => field in saved));
  if (olds.length === 0) return { shared: fields({}), changes: {} }; // nothing saved yet
  const all = olds.map(({ mode, saved }) => ({ mode, ...fields(saved) }));
  const shared: TypedMacros = {
    name: all.find((w) => w.name !== "")?.name ?? "",
    qth: all.find((w) => w.qth !== "")?.qth ?? "",
    nr: Math.max(...all.map((w) => w.nr)),
    macros: all[0].macros,
  };
  const changes: Record<string, string> = {};
  for (const [i, { key, saved }] of olds.entries()) {
    // A window whose own macros do not fit keeps them in its setting.
    if (i > 0 && !join(shared, all[i].macros, all[i].mode)) continue;
    changes[key] = JSON.stringify(Object.fromEntries(Object.entries(saved).filter(([field]) => !MOVED.includes(field))));
  }
  changes[TYPED_MACROS_KEY] = written(shared);
  return { shared, changes };
}

// Adds what the operator changed or wrote in another window; its untouched
// macros are left out. False when something did not fit.
function join(shared: TypedMacros, macros: readonly Macro[], mode: string): boolean {
  let all = true;
  for (const macro of macros) {
    const text = macro.text.trim();
    const standard = DEFAULT_MACROS.find((m) => m.text.trim() === text);
    const same = shared.macros.find((m) => m.text.trim() === text);
    if (same !== undefined) {
      // Only its name was changed there.
      if (standard !== undefined && same.name === standard.name) same.name = macro.name;
      continue;
    }
    if (text === "" || standard !== undefined) continue;
    const taken = (name: string): boolean => shared.macros.some((m) => m.name === name);
    let name = macro.name;
    if (taken(name)) name = `${macro.name} (${mode})`;
    for (let n = 2; taken(name); n++) name = `${macro.name} (${mode} ${n})`;
    shared.macros.push({ name, text: macro.text });
    if (written(shared).length > MAX_LENGTH) {
      shared.macros.pop();
      all = false;
    }
  }
  return all;
}
