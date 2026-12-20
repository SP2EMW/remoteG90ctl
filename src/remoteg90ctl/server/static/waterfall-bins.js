// SPDX-License-Identifier: GPL-3.0-or-later
//
// How many points per line the page asks the server for (owner's decision
// 2026-12-20): the waterfall is nearly all the data the page receives.
const MIN_BINS = 256;
const MAX_BINS = 4096;
// FT8/FT4 and JS8 show 3.2 kHz of the band at 1 line/s: more points there make
// the picture sharper (23 Hz each at 96 kHz) for little data.
const DECODING_BINS = 4096;
// Fully zoomed out, a picture this much wider than the points is as good: a
// phone 1080 pixels wide takes 1024, not 2048.
const STRETCH = 1.25;
export function waterfallBins(wanted) {
    let bins = MIN_BINS;
    while (bins < wanted.width && bins < MAX_BINS)
        bins *= 2;
    if (wanted.zoomedOut && bins > MIN_BINS && (bins / 2) * STRETCH >= wanted.width)
        bins /= 2;
    if (wanted.decoding)
        bins = Math.max(bins, DECODING_BINS);
    return wanted.fftSize === null ? bins : Math.min(bins, wanted.fftSize);
}
