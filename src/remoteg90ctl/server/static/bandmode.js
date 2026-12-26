// SPDX-License-Identifier: GPL-3.0-or-later
//
// The mode of each band (owner's requests 2026-11-15 and 2026-12-05): the page
// remembers the last voice mode used on every band and brings it back when the
// operator moves to the band from the page, however the radio is tuned there
// (the band list, a typed frequency, a click or a drag on the waterfall, the
// arrow keys). A band never used gets the mode usual on it: L-D below 10 MHz,
// U-D above. Pure functions; the Radio class in app.ts wires them.
const REGION_1 = [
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
// Where the other regions' bands are wider (as BANDS in bandplan.py).
const WIDER = {
    2: [["160m", 1800000, 2000000], ["80m", 3500000, 4000000], ["40m", 7000000, 7300000]],
    3: [["160m", 1800000, 2000000], ["80m", 3500000, 3900000]],
};
export function bandsOf(region) {
    const wider = WIDER[region ?? 1] ?? [];
    return REGION_1.map((band) => wider.find(([name]) => name === band[0]) ?? band);
}
// The bands of the account's ITU region; Region 1 until it is known. They only
// name the band and remember its frequency and mode: where the page may
// transmit the server decides (AGENTS.md rule 17).
export let BANDS = bandsOf(1);
export function useRegion(region) {
    BANDS = bandsOf(region);
}
// A frequency remembered for a band: checked before the region is known.
export function inBandOfAnyRegion(name, hz) {
    return [1, 2, 3].some((region) => bandsOf(region).some(([band, low, high]) => band === name && hz >= low && hz <= high));
}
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
// The mode in which the DE-19 carries the audio to and from the computer, for a
// radio in `mode`; null when it is in one already. CW, CW-R, AM and FM: the
// usual one for the frequency (owner's decision 2026-12-26).
export function computerAudioMode(mode, hz) {
    if (mode === "USB")
        return "U-D";
    if (mode === "LSB")
        return "L-D";
    if (!["CW", "CW-R", "AM", "FM"].includes(mode))
        return null;
    return hz !== null && hz < LOWER_SIDEBAND_BELOW_HZ ? "L-D" : "U-D";
}
// Whether a key-up of the radio without modulation is a carrier: opening the
// port (a guard start) keys it for an instant (D23), harmless only in SSB.
export function carrierWhenKeyed(mode) {
    return ["CW", "CW-R", "AM", "FM"].includes(mode);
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
