// SPDX-License-Identifier: GPL-3.0-or-later
//
// The WSPR decoder in a Web Worker (decisions.md D77), so that it does not
// stall the page's audio and waterfall. One 2-minute slot in, its stations
// out. The callsigns heard are kept between slots: a station with a compound
// callsign sends it in one slot and only its hash, with the locator, in the
// next.
import { to12k } from "./js8.js";
import { decodeSlot } from "./wspr.js";
const hashes = new Map();
const scope = self;
scope.onmessage = (e) => {
    const { startMs, samples, sampleRate } = e.data;
    const started = performance.now();
    try {
        const decodes = decodeSlot(to12k(samples, sampleRate), hashes);
        scope.postMessage({ startMs, ms: performance.now() - started, decodes });
    }
    catch (err) {
        scope.postMessage({ startMs, ms: performance.now() - started, error: String(err) });
    }
};
