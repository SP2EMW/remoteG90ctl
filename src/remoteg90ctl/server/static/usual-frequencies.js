// SPDX-License-Identifier: GPL-3.0-or-later
// The "frequency" lists of the RTTY, PSK and Olivia windows (owner's lists,
// 2026-12-24 and 2027-01-01): where these modes are usually heard, a custom and not an
// allocation. Only facts are taken from the sources, the texts are ours:
// PSK from the RSGB's page on PSK31 (15 m at 21070, where the traffic is;
// 7070 for Region 2 from NZART's "HF Band Usage 2021"), RTTY from
// qsl.net/ew2ww, kept clear of FT8 and of the CW part of 40 m in the IARU
// Region 1 band plan. Olivia 8/250: the calling frequencies (g7vrd.co.uk/olivia)
// and, in Region 1, where the mode is used by qsl.net/ew2ww: 160, 80 and 40 m.
import { tuneFor, windowModeFor } from "./cluster.js";
// [Hz, shown]. PSK: the dial, U-D. RTTY: the mark tone on the air. Olivia: the
// middle of the signal on the air.
export const USUAL_FREQUENCIES = {
    PSK: [
        [1838000, "1838 kHz 160m"],
        [3580000, "3580 kHz 80m"],
        [7040000, "7040 kHz 40m EU"],
        [7070000, "7070 kHz 40m NA"],
        [10142000, "10142 kHz 30m"],
        [14070000, "14070 kHz 20m"],
        [18100000, "18100 kHz 17m (FT8 too)"],
        [21070000, "21070 kHz 15m"],
        [24920000, "24920 kHz 12m"],
        [28120000, "28120 kHz 10m"],
    ],
    RTTY: [
        [3590000, "3590 kHz 80m (3590–3600)"],
        [7043000, "7043 kHz 40m EU (7043–7050)"],
        [10142000, "10142 kHz 30m (10142–10145)"],
        [14084000, "14084 kHz 20m (14080–14090)"],
        [18105000, "18105 kHz 17m (18105–18109)"],
        [21080000, "21080 kHz 15m (21080–21090)"],
        [24925000, "24925 kHz 12m (24925–24929)"],
        [28080000, "28080 kHz 10m (28080–28090)"],
    ],
    OLIVIA: [
        [1826900, "1826.9 kHz 160m NA"],
        [1838500, "1838.5 kHz 160m EU (1838–1843)"],
        [3572900, "3572.9 kHz 80m"],
        [3583000, "3583 kHz 80m EU (3582–3586)"],
        [7043000, "7043 kHz 40m EU (7039–7047)"],
        [7072900, "7072.9 kHz 40m"],
        [10142900, "10142.9 kHz 30m"],
        [14072900, "14072.9 kHz 20m"],
        [18102900, "18102.9 kHz 17m"],
        [21072900, "21072.9 kHz 15m"],
        [24922900, "24922.9 kHz 12m"],
        [28122900, "28122.9 kHz 10m"],
    ],
};
// The dial and mode for a listed frequency. RTTY is in L-D on every band: the
// dial lies above the signal by the mark tone set in the window. Olivia is in
// U-D: the dial lies below by its tone.
export function usualDial(window, hz, markHz) {
    if (window === "RTTY")
        return tuneFor({ freq_khz: hz / 1000 }, "RTTY", { FT8: [], FT4: [] }, markHz);
    if (window === "OLIVIA")
        return { hz: hz - markHz, mode: windowModeFor("OLIVIA", hz) };
    return { hz, mode: windowModeFor("PSK", hz) };
}
// The list in a window: a choice tunes the radio, and the list shows the
// radio's frequency when it is one of them, else "other".
export class UsualList {
    constructor(select, window, deps) {
        this.select = select;
        this.window = window;
        this.deps = deps;
        for (const [hz, shown] of USUAL_FREQUENCIES[window])
            select.append(new Option(shown, String(hz)));
        select.addEventListener("change", () => this.choose());
        this.show();
    }
    show() {
        const dial = this.deps.dialHz();
        const found = USUAL_FREQUENCIES[this.window].find(([hz]) => usualDial(this.window, hz, this.deps.markHz()).hz === dial);
        this.select.value = found === undefined ? "" : String(found[0]);
    }
    choose() {
        const hz = Number(this.select.value);
        if (hz > 0 && this.deps.transmitting())
            this.deps.refused();
        else if (hz > 0) {
            const target = usualDial(this.window, hz, this.deps.markHz());
            this.deps.tune(target.hz, target.mode);
        }
        this.show();
    }
}
