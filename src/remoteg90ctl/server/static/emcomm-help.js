// SPDX-License-Identifier: GPL-3.0-or-later
//
// What to type in each field of the EmComm view, for somebody who has never
// sent such a message (owner's request 2026-12-13): shown in a bubble by the
// "?" beside the field. Keyed by the element's id. The rules are those of the
// IARU HF International Emergency Operating Procedure (decisions.md D69), in
// our own words.
export const HELP = {
    "emcomm-kind": {
        text: "How much goes before the text. Full preamble: the normal choice; take it when in doubt. " +
            "Quick preamble: only number, station and time, for local VHF FM nets. Free text: just the text, for short notes.",
        received: "How the message came: with the full heading, with number, station and time only (quick), or as plain text (free text).",
    },
    "emcomm-template": {
        text: "The language of the words you will say when reading it by voice, and of the spelling. " +
            "International: English (Alfa, Bravo). Polish: for nets in Poland (Adam, Barbara). It does not translate what you type.",
    },
    "emcomm-number": {
        text: "Leave it empty: the log gives your message the next number.",
        received: "The number the other station gave, for example 32. Do not change it, even if you have another message with the same number.",
    },
    "emcomm-precedence": {
        text: "How urgent it is. E emergency: somebody's life or health is in danger now. P priority: important, and must arrive soon. " +
            "R routine: everything else. In doubt take R; too many urgent messages hold up the real ones.",
        received: "How urgent it is, as the other station said: E (emergency), P (priority) or R (routine).",
    },
    "emcomm-origin": {
        text: "The callsign of the station that first puts this message on the air: yours, if you wrote it or took it from a person beside you.",
        received: "The callsign of the station that first sent this message. It need not be the one you hear now: the message may have been passed on.",
    },
    "emcomm-check": {
        text: "The number of words in the text. It is counted for you; the other station compares it with what it wrote down.",
        received: "The number of words the other station gave. Type what you heard, not what you counted: if the two differ, a word was lost, and you ask for a repeat.",
    },
    "emcomm-place": {
        text: "The town or village of the person the message is from, for example Bydgoszcz. Not necessarily where your radio is.",
        received: "The town or village the message comes from, as the other station said it.",
    },
    "emcomm-time": {
        text: "When the message was written, in UTC, four digits: 0944 is 9:44. UTC is the large clock above (in Poland local time is 1 hour ahead of it in winter, 2 in summer). " +
            "It stays the same however late the message is sent.",
        received: "The time given in the message, four digits in UTC, for example 0944. Not the time you received it: that goes below.",
    },
    "emcomm-date": {
        text: "The day the message was written, in UTC: year-month-day, for example 2026-12-13.",
        received: "The date given in the message: year-month-day, for example 2026-12-13.",
    },
    "emcomm-address": {
        text: "Who the message is for, so that the last station can find them without asking you: name or office, town, and a phone number if there is one. " +
            "Example: City Hospital, Bydgoszcz. Remember that everyone can hear it.",
        received: "Who the message is for, exactly as received.",
    },
    "emcomm-text": {
        text: "What has to be said, short, as in a telegram: what happened, where, what is needed, how much, by when. " +
            "Write “stop” between sentences instead of a full stop (in Polish messages X is also used). " +
            "Example: two more ambulances needed at harbour street stop road from the north closed. Best up to 25 words; split a longer one.",
        received: "The text word for word, also “stop” or X, and also what looks like a mistake. Ask for a repeat of what you missed; do not guess.",
    },
    "emcomm-signature": {
        text: "Who the message is from: the name and the office of the person who answers for it, for example Jan Nowak, fire brigade. Not your callsign, unless the message is yours.",
        received: "Who the message is from, exactly as received.",
    },
    "emcomm-station": {
        text: "The callsign of the station you sent it to, or that confirmed it.",
        received: "The callsign of the station you hear it from; for “Passed on”, the station you gave it to.",
    },
    "emcomm-freq": {
        text: "The frequency it went over, in kHz: 3760 is 3.760 MHz. Taken from the radio; change it only if you used another one, or empty it if it did not go by radio.",
        received: "The frequency you received it on, in kHz: 3760 is 3.760 MHz. Taken from the radio; empty it if the message did not come by radio.",
    },
    "emcomm-mode": {
        text: "How it went: LSB or USB for voice, CW, RTTY, JS8, FM. Taken from the radio. For another way write it in the note, for example “by phone”.",
    },
    "emcomm-at": {
        text: "When it happened, in UTC, for example 2026-12-13 10:05. Leave it empty for now; fill it in when you write it down later.",
    },
    "emcomm-note": {
        text: "Anything worth remembering that is not part of the message: “second try”, “weak signal”, “given to the officer on duty by phone”.",
    },
    "emcomm-read-station": {
        text: "The callsign of the station you are reading to. It is written in the log when you press the button.",
    },
    "emcomm-own-khz": {
        text: "The frequency in kHz: 3740 is 3.740 MHz. CW and RTTY: where the signal is (RTTY: the mark). JS8: the dial.",
    },
    "emcomm-own-mode": {
        text: "SSB is voice: the radio is set to LSB below 10 MHz (on 60 m to USB) and to USB above. CW, RTTY or JS8 only if the net uses it.",
    },
    "emcomm-own-name": {
        text: "Whose frequency it is, for example the name of the net or of the group.",
    },
    "emcomm-own-source": {
        text: "Where you have it from, with the year, for example “net rules 2026”: so that it can be checked later whether it is still true.",
    },
};
export function helpFor(id, received) {
    const help = HELP[id];
    if (help === undefined)
        return "";
    return received && help.received !== undefined ? help.received : help.text;
}
// A "?" beside every field that has a text; the bubble opens under the mouse
// and on a tap; it closes on leaving, on a tap elsewhere and on Escape. Tab
// passes over it: a message is typed from field to field. `received`: which of the two texts applies now.
export function installHelp(root, bubble, received) {
    let shown = null;
    let pinned = false; // opened by a click: it stays when the mouse leaves
    const hide = () => {
        shown?.setAttribute("aria-expanded", "false");
        shown = null;
        pinned = false;
        bubble.hidden = true;
    };
    const show = (button, id) => {
        if (shown !== button)
            hide();
        shown = button;
        button.setAttribute("aria-expanded", "true");
        bubble.textContent = helpFor(id, received());
        bubble.hidden = false;
        // Under the "?", inside the window; above it when there is no room below.
        const at = button.getBoundingClientRect();
        const box = bubble.getBoundingClientRect();
        const left = Math.max(8, Math.min(at.left - 20, window.innerWidth - box.width - 8));
        const below = at.bottom + 6;
        const top = below + box.height > window.innerHeight - 8 ? Math.max(8, at.top - box.height - 6) : below;
        bubble.style.left = `${left}px`;
        bubble.style.top = `${top}px`;
    };
    for (const id of Object.keys(HELP)) {
        const field = document.getElementById(id);
        const label = field?.closest("label");
        if (field === null || label === null || label === undefined || !root.contains(field))
            continue;
        const name = (label.firstChild?.textContent ?? "").trim();
        const button = document.createElement("button");
        button.type = "button";
        button.className = "emcomm-help";
        button.tabIndex = -1;
        button.textContent = "?";
        button.setAttribute("aria-label", `Help: ${name}`);
        button.setAttribute("aria-expanded", "false");
        button.setAttribute("aria-describedby", bubble.id);
        button.addEventListener("pointerenter", (e) => {
            if (e.pointerType === "mouse" && !pinned)
                show(button, id);
        });
        button.addEventListener("pointerleave", (e) => {
            if (e.pointerType === "mouse" && !pinned)
                hide();
        });
        button.addEventListener("click", (e) => {
            e.preventDefault(); // not a click on the label: the field keeps as it is
            if (shown === button && pinned)
                hide();
            else {
                show(button, id);
                pinned = true;
            }
        });
        // After the name, before the field; a field of several lines has it after its name too.
        label.insertBefore(button, label.firstChild?.nextSibling ?? null);
    }
    document.addEventListener("pointerdown", (e) => {
        if (shown !== null && e.target !== shown && e.target !== bubble)
            hide();
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape")
            hide();
    });
    root.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
}
