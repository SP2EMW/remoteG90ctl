// SPDX-License-Identifier: GPL-3.0-or-later
//
// A list drawn anew while the mouse button or a finger is down on it loses the
// click: the row pressed is gone when it is let go (interface review
// 2026-12-19, D9: every fourth click on the CW list). So the drawing waits.
const CLICK_COMES_MS = 50; // the click follows the release, on a phone a little later
const LONGEST_PRESS_MS = 3000; // a release outside the browser may never be told
export function drawUnlessPressed(list, page, draw, now = () => performance.now()) {
    let pressedAt = null;
    let waiting = false;
    list.addEventListener("pointerdown", () => (pressedAt = now()));
    const released = () => {
        if (pressedAt === null)
            return;
        const press = pressedAt;
        setTimeout(() => {
            if (pressedAt !== press)
                return; // pressed again meanwhile
            pressedAt = null;
            if (waiting) {
                waiting = false;
                draw();
            }
        }, CLICK_COMES_MS);
    };
    page.addEventListener("pointerup", released);
    page.addEventListener("pointercancel", released);
    return () => {
        if (pressedAt !== null && now() - pressedAt < LONGEST_PRESS_MS) {
            waiting = true;
            return;
        }
        pressedAt = null;
        waiting = false;
        draw();
    };
}
