// SPDX-License-Identifier: GPL-3.0-or-later
//
// PTT from the keyboard and the operator watchdog's activity, without the DOM,
// so that both can be tested (front-end review 2026-12-18, W1 and D2).
//
// PTT is left Ctrl + left Alt held together (owner's choice 2026-11-13).
// While the operator types in a field or an open dialog the keys belong to it:
// on Windows left Ctrl + left Alt is AltGr (Polish letters), on Linux the
// start of desktop shortcuts. Any other key pressed while the two are down
// ends the transmission: that is a shortcut, not PTT.

export const PTT_CODES: readonly string[] = ["ControlLeft", "AltLeft"];

export type PttAction = "press" | "release" | null;

export class PttKeys {
  private readonly down = new Set<string>();
  // Another key came while the PTT keys were down: no PTT until both are up.
  private spoiled = false;

  // `typing`: the key goes to a text field or an open dialog.
  keydown(code: string, repeat: boolean, typing: boolean): PttAction {
    if (!PTT_CODES.includes(code)) {
      if (this.down.size === 0) return null;
      this.spoiled = true;
      return "release";
    }
    this.down.add(code);
    if (typing) {
      this.spoiled = true;
      return null;
    }
    if (repeat || this.spoiled || !PTT_CODES.every((k) => this.down.has(k))) return null;
    return "press";
  }

  keyup(code: string): PttAction {
    if (!PTT_CODES.includes(code)) return null;
    this.down.delete(code);
    if (this.down.size === 0) this.spoiled = false;
    return "release";
  }

  // The window lost the focus: keys let go elsewhere are never reported.
  clear(): void {
    this.down.clear();
    this.spoiled = false;
  }

  // Whether the page should keep the browser from acting on this key.
  claims(code: string, typing: boolean): boolean {
    return PTT_CODES.includes(code) && !typing;
  }
}

// What resets the operator watchdog (6 minutes; 2 for the automatic call): a
// real click or key press of the operator. Not a key held down and repeating
// (something lying on the keyboard), and not an event made by code.
export function isOperatorActivity(event: { isTrusted: boolean; repeat?: boolean }): boolean {
  return event.isTrusted && event.repeat !== true;
}
