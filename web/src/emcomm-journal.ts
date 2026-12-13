// SPDX-License-Identifier: GPL-3.0-or-later
//
// What was sent by RTTY or JS8 and is not in the EmComm log yet (decisions.md
// D69), kept in this browser: a page closed in the middle of a transmission,
// or one whose connection broke, must not lose the entry. Each entry is
// written down before the transmission begins and removed once the log has it.
//
// A tab that is sending, or still has entries to write, holds a lock, so that
// another tab does not take its entries for abandoned ones. The browser gives
// the lock back when the tab goes, however it goes.

export interface Pending {
  id: number; // of the message
  state: string;
  content: object; // what was sent, whatever happened to the message meanwhile
  began: number; // ms, this device's clock
  event: Record<string, unknown>;
}

export interface Kept extends Pending {
  key: string; // in the storage
}

function valid(value: unknown): value is Pending {
  const p = value as Partial<Pending> | null;
  return (
    typeof p === "object" && p !== null && typeof p.id === "number" && typeof p.state === "string" && typeof p.began === "number" &&
    typeof p.content === "object" && p.content !== null && typeof p.event === "object" && p.event !== null
  );
}

export class Journal {
  private letGo: (() => void) | null = null;
  private readonly own = new Set<string>(); // keys of this tab's entries: never abandoned

  constructor(
    private readonly prefix: string, // the account's
    private readonly storage: Storage = window.localStorage,
    private readonly locks: LockManager | undefined = navigator.locks,
  ) {}

  // Keeps an entry, or changes one kept. A full or forbidden storage is no
  // reason not to send: the entry is then only in this page.
  keep(entry: Pending, key = `${this.prefix}${Date.now()}.${Math.random().toString(36).slice(2)}`): Kept {
    this.hold();
    this.own.add(key);
    try {
      this.storage.setItem(key, JSON.stringify(entry));
    } catch {
      // kept in the page only
    }
    return { ...entry, key };
  }

  drop(entry: Kept): void {
    try {
      this.storage.removeItem(entry.key);
    } catch {
      // nothing was kept
    }
  }

  // No entry of this tab is left.
  release(): void {
    this.letGo?.();
    this.letGo = null;
  }

  // Entries left by a page that is gone, once no other tab is busy with its own.
  recover(take: (left: Kept[]) => void): void {
    const look = (): Promise<void> | undefined => {
      const left = this.left();
      if (left.length === 0) return undefined;
      const before = this.letGo;
      const done = new Promise<void>((resolve) => {
        this.letGo = () => {
          resolve();
          before?.();
        };
      });
      for (const entry of left) this.own.add(entry.key);
      take(left);
      return done;
    };
    if (this.locks === undefined) void look();
    else void this.locks.request(this.prefix, look);
  }

  private hold(): void {
    if (this.letGo !== null || this.locks === undefined) return;
    const done = new Promise<void>((resolve) => (this.letGo = resolve));
    void this.locks.request(this.prefix, () => done);
  }

  private left(): Kept[] {
    const found: Kept[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (key === null || !key.startsWith(this.prefix) || this.own.has(key)) continue;
      try {
        const entry = JSON.parse(this.storage.getItem(key) ?? "") as unknown;
        if (valid(entry)) found.push({ ...entry, key });
      } catch {
        // not one of ours
      }
    }
    return found.sort((a, b) => a.began - b.began);
  }
}
