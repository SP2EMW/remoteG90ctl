// SPDX-License-Identifier: GPL-3.0-or-later
//
// The mode of each band (owner's requests 2026-11-15 and 2026-12-05): the page
// remembers the last voice mode used on every band and brings it back when the
// operator moves to the band from the page, however the radio is tuned there
// (the band list, a typed frequency, a click or a drag on the waterfall, the
// arrow keys). A band never used gets the mode usual on it: L-D below 10 MHz,
// U-D above. Pure functions; the Radio class in app.ts wires them.
// Amateur bands the G90 transmits on, IARU Region 1 edges in Hz (Poland's 60 m
// allocation). Picking a band tunes to the last frequency used there in this
// browser, or to the middle of the band (owner's request).
export const BANDS = [
    ["160m", 1810000, 2000000],
    ["80m", 3500000, 3800000],
    ["60m", 5351500, 5366500],
    ["40m", 7000000, 7200000],
    ["30m", 10100000, 10150000],
    ["20m", 14000000, 14350000],
    ["17m", 18068000, 18168000],
    ["15m", 21000000, 21450000],
    ["12m", 24890000, 24990000],
    ["10m", 28000000, 29700000],
];
const LOWER_SIDEBAND_BELOW_HZ = 10000000;
export function bandOf(hz) {
    return BANDS.find(([, low, high]) => hz >= low && hz <= high)?.[0];
}
// The voice mode for `hz`: the one remembered for its band, or the usual one.
export function voiceMode(hz, kept) {
    const band = bandOf(hz);
    const mode = band === undefined ? undefined : kept[band];
    return mode ?? (hz < LOWER_SIDEBAND_BELOW_HZ ? "L-D" : "U-D");
}
// The mode to send for a retune from the page, or null for none.
export function modeForRetune(r) {
    if (r.ownMode || r.windowOpen || r.digital)
        return null;
    const band = bandOf(r.hz);
    if (band === undefined)
        return null;
    if (!r.always && r.beforeHz !== null && bandOf(r.beforeHz) === band)
        return null;
    const mode = voiceMode(r.hz, r.kept);
    return mode === r.intended ? null : mode;
}
export function stillUnkept(unkept, hz, mode) {
    return unkept !== null && unkept.mode === mode && unkept.band === bandOf(hz);
}
