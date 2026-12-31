// SPDX-License-Identifier: GPL-3.0-or-later
//
// Which windows are open, kept to open them again with the page (owner's
// request 2026-12-31). Each browser has its own list. A tab keeps its own over
// a reload, as each tab may show other windows; a new tab starts from the list
// changed last in this browser.

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// A value of this tab, else the one last kept in this browser.
export function loadKept(key: string, stores: readonly (() => Store)[]): string | null {
  for (const store of stores) {
    try {
      const value = store().getItem(key);
      if (value !== null) return value;
    } catch {
      // storage blocked: nothing kept
    }
  }
  return null;
}

export function saveKept(key: string, value: string, stores: readonly (() => Store)[]): void {
  for (const store of stores) {
    try {
      store().setItem(key, value);
    } catch {
      // storage blocked: only until the reload
    }
  }
}

// The windows of a kept list that the page has, each once, in the order kept.
export function parseOpen(text: string | null, known: readonly string[]): string[] {
  if (text === null) return [];
  try {
    const list = JSON.parse(text) as unknown;
    if (!Array.isArray(list)) return [];
    return [...new Set(list)].filter((id): id is string => typeof id === "string" && known.includes(id));
  } catch {
    return [];
  }
}

// The list after a window opened (it goes last, as it lies on top) or closed.
export function withWindow(list: readonly string[], id: string, open: boolean): string[] {
  const others = list.filter((other) => other !== id);
  return open ? [...others, id] : others;
}
