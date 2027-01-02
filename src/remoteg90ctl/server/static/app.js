// SPDX-License-Identifier: GPL-3.0-or-later
//
// remoteG90ctl browser frontend, stage 2: spectrum and waterfall from the
// radio's I/Q output, following the VFO; click to tune, frequency and mode.
//
// Messages on /ws are the server protocol (docs/server-protocol.md); waterfall
// lines are binary frames, decoded by parseLine(). Ideas from OpenWebRX
// (AGPL-3.0, ideas only: one line drawn per frame, scrolled rather than
// redrawn) and SDR++ (zoom as a window of the band, max of merged bins), see
// docs/third-party.md. No code is copied.
import { BANDS, bandOf, carrierWhenKeyed, computerAudioMode, inBandOfAnyRegion, modeForRetune, stillUnkept, useRegion, voiceMode } from "./bandmode.js";
import { formatBuffer, orderBuffer, parseBuffer, RX_BUFFER, TX_BUFFER } from "./audio-buffers.js";
import { alertPlayer, newOnList, SpotAlert } from "./spot-alert.js";
import { FRAME_AUDIO, FRAME_BUNDLE, HeardRecorder, heardFileName, quietLoopUrl, RxAudio, TxAudio, unbundle } from "./audio.js";
import { CYCLE_MS, DECODE_AT_MS, CycleCollector, cycleDepth, cycleLabel, cycleNumber, DECODE_BAND_HZ, DIAL_HZ, MIN_COVERAGE, atDial, fitRange, FRAME_CLOCK, kind, cqTarget, cycleIndex, Sequencer, sender, standardCall, gridOf, SIGNAL_WIDTH_HZ, viewRange, FT8_TONE_MAX_HZ, FT8_TONE_MIN_HZ, txLevel, txRepeats, txTone, } from "./ft8.js";
import { EQ_BANDS, isPresetName, parseCustom, presetShown, TX_DSP_DEFAULTS, toCustom, withPreset, } from "./txdsp.js";
import { DEFAULT_COLUMNS, DEFAULT_COLUMNS_NO_IQ, MIN_COLUMN_PX, columnTemplate, dragColumns, parseColumns, } from "./columns.js";
import { composeMacro, usesText, expandMacro, macroFromField, MACRO_ROWS, RTTY_MARK_HZ, RTTY_MARK_MAX_HZ, RTTY_MARK_MIN_HZ, RTTY_SHIFT_HZ, RttyDecoder, rttySnrBands, sendable, } from "./rtty.js";
import { atMostEvery, SPOT_BANDS, SPOT_MODES, filterModes, recentSpots, SPOTS_KEPT, spotBand, spotMode, spotPskSpeed, modeHints, tuneFor, windowModeFor, } from "./cluster.js";
import { LAND_RINGS } from "./land-data.js";
import { addHeard, darkness, distanceKm, heardFrom, BAND_MHZ, countGrade, daylight, estimateDetail, longPathDetail, keptScan, scanSeconds, BEACON_DBM, beaconSnr, dbmText, FT8_DBM, fieldPoint, heardWspr, nextSlot, wsprSeconds, locatorCentre, greatCircle, SNR_COLOURS, FIELD_STEP_DB, snrBand, snrColour, snrField, solarGrade, solarWarnings, estimateK, trend, subsolarPoint, sunElevation, } from "./propagation.js";
import { PutBack } from "./put-back.js";
import { WSPR_DECODE_AT_MS, WSPR_DIAL_HZ, WSPR_LATE_MS, WSPR_SLOT_MS } from "./wspr.js";
import { countryOf, otherPlaces } from "./countries.js";
import { CONTINENT_NAMES, continentAt, spotterContinent } from "./continents.js";
import { CwSkimmer, lastCall, splitCalls } from "./cw.js";
import { CwListener } from "./cw-exact.js";
import { calibrationResult, correctionInUse } from "./calibration.js";
import { OLIVIA_HALF_WIDTH_HZ, OLIVIA_TONE_HZ, OLIVIA_TONE_MAX_HZ, OLIVIA_TONE_MIN_HZ, OLIVIA_TX_MAX_HZ, OLIVIA_TX_MIN_HZ, OliviaDecoder, oliviaSeconds, oliviaSendable, oliviaSnrBands, } from "./olivia.js";
import { PSK_HALF_WIDTH_HZ, PSK_TONE_HZ, PSK_TONE_MAX_HZ, PSK_TONE_MIN_HZ, PskDecoder, pskSendable, pskSnrBands } from "./psk.js";
import { makeDialogMovable, makeFloating } from "./floating.js";
import { loadKept, parseOpen, saveKept, withWindow } from "./open-windows.js";
import { BandHeard, placeText } from "./free-tone.js";
import { bandSummary, BEACON_BANDS, BEACON_TONE_HZ, beaconGrade, BEACONS, beaconAt, callHeard, dashLevels, keptBeacons, measureSlot, SlotCollector, weakestWatts, } from "./beacons.js";
import { addFrame, closeStale, dropOldest, findFreeTone, JS8_DECODE_BAND_HZ, JS8_DIAL_HZ, RATE, SUBMODES } from "./js8.js";
import { buildFrames, checksum16, isOwnGroup, JscEncoder, KNOWN_GROUPS, normalizeText } from "./js8-pack.js";
import { formatJs8Snr, parseQuery, replyText } from "./js8-reply.js";
import { baseCall, deliveryText, isMailGroup, messageIds, parseMail, relayedMail, waitingFor } from "./js8-mailbox.js";
import { alongPath, forwardText, parseRelay } from "./js8-relay.js";
import { isCallsign } from "./callsign.js";
import { Jsc, messageParts, unpackFrame } from "./js8-message.js";
import { FREQ_UNITS, formatFrequency, frequencyExample, freqUnit, parseFrequency } from "./freq-units.js";
import { CREDIT, HEARD_MODES, HeardBy, HeardByConsent, hiddenModes, stationMode } from "./heard-by.js";
import { approxPlace, locatorOf } from "./approx-place.js";
import { startRenewing, tooLong, TxLease } from "./lease.js";
import { onNewLine, TypedQueue } from "./typed-queue.js";
import { UsualList } from "./usual-frequencies.js";
import { describeImport, HEARD_BY_CONSENT_KEY, makeSettingsFile, parseSettingsFile } from "./settings-file.js";
import { LineAcks } from "./line-ack.js";
import { changesOnly, diffLines } from "./line-diff.js";
import { numberField } from "./number-field.js";
import { configuredBand, keptOverrides, passbandWithEdge } from "./passband.js";
import { dialFor, findSignals, maxHold, nextSignal, nextView } from "./seek.js";
import { SHORTCUTS, actionFor, adjacentBand, givesFocusBack, gridStep, nextAgc, rfGainStep, typingTarget, } from "./keys.js";
import { emergencyAt, emergencyMarks, tuneTarget } from "./emcomm.js";
import { js8Seconds, lastMessage, lastNumbered, pskSeconds, rttySeconds } from "./emcomm-text.js";
import { EmcommView } from "./emcomm-view.js";
import { SpikeRemover } from "./spike.js";
import { trafficLines } from "./traffic.js";
import { waterfallBins } from "./waterfall-bins.js";
import { buildPalette, coloursText, DEFAULT_COLOURS, parseColours } from "./waterfall-colours.js";
import { sstvDialForSync, sstvTuneHint, sstvTuningLines } from "./sstv.js";
import { coverCrop, fitFont, PAUSE_S, pictureTexts, powerState, powerText, replyCall, rgbOf, SEND_MODES, waitText, } from "./sstv-send.js";
import { stampCallsign } from "./sstv-stamp.js";
import { isOperatorActivity, PttKeys } from "./ptt-keys.js";
import { drawUnlessPressed } from "./pressed.js";
import { MacroHints } from "./macro-hints.js";
import { READ_BACK, RefusedChanges } from "./refused-changes.js";
import { SnrMeter, snrText } from "./snr.js";
import { defaultMacros, TYPED_MACROS_KEY, typedMacros, written } from "./typed-macros.js";
import { inPassband, pullToSignal } from "./touch-tone.js";
import { TuneHistory } from "./tune-history.js";
const PROTOCOL_VERSION = 2;
const FRAME_WATERFALL = 0x01;
const HEADER_BYTES = 28;
const HISTORY_LINES = 1000;
// The spectrum above the waterfall is redrawn at most this often (ms); the
// waterfall itself takes every line. Under the 100 ms of 10 lines/s, so that
// jitter never skips lines there; at 20 lines/s it halves the work.
const SPECTRUM_LINE_MS = 80;
const MAX_ZOOM = 32;
// Fully zoomed out the view leaves out this much at each edge of the band:
// the card's filter makes the edges unreadable (AGENTS.md section 8, item 1).
// They can still be reached by dragging.
const EDGE_HZ = 10000;
// Span of the frequency scale without an I/Q input and without [iq] sample_rate.
const SCALE_ONLY_SPAN_HZ = 96000;
// While the I/Q input is not running, the page asks the server again this often.
const IQ_RETRY_MS = 5000;
// A pointer moving less than this (CSS pixels) between down and up is a click.
const CLICK_PX = 5;
const TOUCH_CLICK_PX = 10; // a finger trembles
const TOUCH_LINES = 60; // newest lines a tap looks for a signal in (3 s at 20 lines/s)
const MODES = ["LSB", "USB", "L-D", "U-D", "CW", "CW-R", "AM", "FM"];
// The modes remembered as a band's mode. CW, CW-R, AM and FM can be chosen too
// (owner's decision 2026-12-26), but a band change does not bring them back.
const BAND_MEMORY_MODES = new Set(["LSB", "USB", "L-D", "U-D"]);
const BAND_MEMORY_KEY = "remoteg90ctl.bandMemory";
// The last mode set on each band (owner's request 2026-11-15), next to the
// last frequency: a band change brings both back.
const BAND_MODES_KEY = "remoteg90ctl.bandModes";
// After a band change that sends the band's mode, readings of the old mode are
// not remembered for the new band until the radio reports the mode sent (a busy
// CAT queue may delay it past a fixed wait; audit 2026-11-15), and at most this
// long (the radio may refuse the mode, e.g. while transmitting).
const BAND_MODE_SETTLE_MS = 10000;
// What a tap on the waterfall chooses for a window that decodes one signal.
function touchToneOf(running, radio, sideband, widthHz) {
    const dialHz = radio.frequencyHz;
    return running && dialHz !== null && sideband !== null ? { dialHz, sideband, widthHz } : null;
}
export function parseLine(buffer) {
    if (buffer.byteLength < HEADER_BYTES)
        return null;
    const view = new DataView(buffer);
    if (view.getUint8(0) !== FRAME_WATERFALL)
        return null;
    const count = view.getUint16(2, true);
    if (buffer.byteLength !== HEADER_BYTES + count)
        return null;
    const center = view.getFloat64(8, true);
    return {
        seq: view.getUint32(4, true),
        calibrated: (view.getUint8(1) & 0x01) !== 0,
        blanked: (view.getUint8(1) & 0x02) !== 0,
        centerHz: Number.isNaN(center) ? null : center,
        spanHz: view.getFloat32(16, true),
        minDb: view.getFloat32(20, true),
        maxDb: view.getFloat32(24, true),
        bins: new Uint8Array(buffer, HEADER_BYTES, count),
    };
}
function el(id) {
    const found = document.getElementById(id);
    if (found === null)
        throw new Error(`missing #${id}`);
    return found;
}
const PLAN_STRIP_PX = 5;
const EMERGENCY_COLOUR = "#ff5fd0"; // emergency frequencies (D69), on the scale and the spectrum
const PLAN_COLOURS = {
    cw: "#3d6fd1",
    narrow: "#9a5ad6",
    all: "#2f9a55",
    beacon: "#d03a3a",
    satellite: "#c99a2e",
    fm: "#2aa6a6",
    guard: "#d03a3a",
};
const PLAN_KINDS = {
    cw: "CW",
    narrow: "narrow band modes, digimodes",
    all: "all modes",
    beacon: "beacons only",
    satellite: "satellite",
    fm: "FM",
    guard: "guard band, no transmission",
};
const SPOT_COLOUR = "#ffd166";
const CALL_FONT_PX = 12.5; // spots and decoded calls over the spectrum
const SPOT_HIT_PX = 88; // from the top of the spectrum: where the calls are written
const SPOT_HIT_HALF_WIDTH_PX = 7.5;
const MARK_COLOURS = {
    mine: "#ff8080",
    cq: "#7dff9a",
    other: "#e8eef6",
    tx: "#ffb070",
    rtty: "#ffb070",
    sstvSync: "#ffb070",
    sstvTone: "#7dff9a",
};
// Marks drawn as lines through the spectrum and the waterfall.
const LINE_KINDS = new Set(["rtty", "sstvSync", "sstvTone"]);
class Waterfall {
    setJs8Bands(on) {
        this.js8Bands = on;
        this.scaleDrawn = "";
        if (this.scaleOnlySpan !== null)
            this.drawScaleOnly();
        else if (this.history.length)
            this.drawScale(this.history[0]);
    }
    get radioHz() {
        return this.dialHz;
    }
    set radioHz(hz) {
        const first = this.dialHz === null;
        this.dialHz = hz;
        // A retune waits for the line of the new frequency, which moves the scale too.
        if (this.scaleOnlySpan !== null)
            this.drawScaleOnly();
        else if (first && hz !== null)
            this.bandChanged();
    }
    get passband() {
        return this.band_;
    }
    set passband(band) {
        const same = band === this.band_ || (band !== null && this.band_ !== null && band[0] === this.band_[0] && band[1] === this.band_[1]);
        this.band_ = band;
        if (!same)
            this.bandChanged();
    }
    // Drawn at once: the next line may be a second away, or not come at all
    // (owner's report 2026-12-31). A hidden page draws it when it is shown again.
    bandChanged() {
        if (this.scaleOnlySpan !== null)
            this.drawScaleOnly();
        else if (document.hidden)
            this.stale = true;
        else if (this.history.length)
            this.drawSpectrum(this.history[0]);
    }
    setDigitalBand(band) {
        this.digitalBand = band;
        this.bandChanged();
    }
    shownBand() {
        return this.digitalBand ?? this.band_;
    }
    // Scale only (spanHz), or back to the waterfall (null).
    setScaleOnly(spanHz) {
        if (spanHz === this.scaleOnlySpan)
            return;
        this.scaleOnlySpan = spanHz;
        document.body.classList.toggle("scale-only", spanHz !== null);
        this.history = [];
        this.resize(); // the canvases change size with the layout
        if (spanHz !== null)
            this.drawScaleOnly();
    }
    // Why the I/Q input does not run, over the waterfall; null hides it.
    showIqError(text) {
        this.iqError.hidden = text === null;
        this.iqError.textContent = text ?? "";
    }
    // The scale around the dial, from a line without bins.
    drawScaleOnly() {
        const span = this.scaleOnlySpan;
        if (span === null || this.dialHz === null)
            return;
        const line = {
            seq: 0,
            calibrated: true,
            blanked: false,
            centerHz: this.dialHz,
            spanHz: span,
            minDb: 0,
            maxDb: 1,
            bins: new Uint8Array(0),
        };
        this.useSpan(span);
        this.history = [line];
        this.drawScale(line);
    }
    // Fully zoomed out shows the band without EDGE_HZ at each side.
    useSpan(spanHz) {
        const minZoom = spanHz > 4 * EDGE_HZ ? spanHz / (spanHz - 2 * EDGE_HZ) : 1;
        if (minZoom === this.minZoom)
            return;
        // First line, or another span: start fully zoomed out, without the edges.
        const zoomedOut = this.zoom <= this.minZoom;
        this.minZoom = minZoom;
        if (zoomedOut || this.zoom < minZoom)
            this.setView(minZoom, this.pan);
    }
    constructor() {
        this.spectrum = el("spectrum");
        this.scale = el("scale");
        this.fall = el("waterfall");
        this.banner = el("uncalibrated");
        this.iqError = el("iq-error");
        this.history = [];
        // Without an I/Q input ([iq] source = "none" or no [iq]): the span of the
        // scale, which is then all that is shown; null with an I/Q input.
        this.scaleOnlySpan = null;
        this.zoom = 1; // visible part of the band = 1 / zoom
        // Smallest zoom: the band without EDGE_HZ at each side (set from the span).
        this.minZoom = 1;
        this.pan = 0; // centre of the view, as a fraction of the span from the I/Q centre
        this.lowDb = -100;
        this.highDb = -40;
        this.autoLevels = true;
        this.dialHz = null;
        // While JS8 receives: its sub-bands on the scale, as JS8Call-improved draws them.
        this.js8Bands = false;
        // Receive passband of the current mode around the dial, from the server's
        // [iq.passband_hz] (the G90 does not report its filter over CAT).
        this.band_ = null;
        // While FT8/FT4 or JS8 runs: the range the decoder searches, shown instead of the
        // receive filter (the radio's filter is not changed); null: the filter again.
        this.digitalBand = null;
        this.band = el("passband");
        this.txBand = el("tx-band");
        // RTTY: the mark and space tones as orange lines over the waterfall.
        this.toneLines = [el("rtty-line-0"), el("rtty-line-1"), el("rtty-line-2")];
        // Called with the frequency under a click or tap.
        this.onTune = null;
        // Called with the frequency under a right click; true when it was used
        // (then the browser's menu does not open). RTTY sets its tones with it.
        this.onRightClickHz = null;
        // The windows that decode one signal: what a tap chooses for each while it
        // runs, else null (owner's decision 2027-01-01).
        this.touchTones = [];
        // Removes the steady line at the centre (display only); null when off.
        this.spikeRemover = null;
        // FT8/FT4 senders of the last cycle, at their radio frequency (stage 6).
        this.marks = [];
        // Lines kept while the page was hidden, not drawn yet.
        this.stale = false;
        this.spectrumAt = 0;
        // What the scale was drawn for: it is redrawn only when that changes.
        this.scaleDrawn = "";
        this.bandplanVersion = 0;
        // Levels from the line itself: noise at the 20th percentile, top from the
        // peak. The bins are bytes and dB grows with them, so a count of each value
        // gives both without sorting.
        this.levelCounts = new Uint32Array(256);
        // Visible bins of a line, merged or stretched to `width` pixels (max of merged bins).
        this.visibleOf = null;
        this.row = null;
        // The operator's colours (waterfall-colours.ts); new lines take them.
        this.palette = buildPalette(null);
        // DX cluster spots (D63): calls written downwards from the top of the
        // spectrum, a row of their own apart from the decoders' marks, which rise
        // from its bottom. A click on one calls onSpot instead of tuning there.
        this.spotMarks = [];
        this.onSpot = null;
        // A range to zoom to once the radio is there (FT8/FT4 switched on): applied by the
        // first line whose centre is near it, cancelled by the operator's own gesture.
        this.fit = null;
        this.zoomBefore = null;
        // The operator zoomed by hand (wheel, two fingers): the "zoom" buttons of the
        // RTTY, PSK and CW windows go out and the view stays (owner's choice 2026-12-31).
        this.ownZoomListeners = [];
        // IARU band plan of the account's ITU region and the region's amateur bands
        // (D54), drawn as a strip at the top of the scale. Display only: the server
        // refuses transmissions outside the bands.
        this.bandplan = null;
        // Emergency frequencies (D69): a triangle on the scale with a line as wide as
        // the centre of activity, and a name over the spectrum. Display only: a
        // click there tunes as anywhere else.
        this.emergency = [];
        // The zoom or the size changed: another number of points may be wanted.
        this.onView = () => { };
        document.addEventListener("visibilitychange", () => {
            if (document.hidden || !this.stale)
                return;
            this.stale = false;
            this.redraw(); // the lines that came while hidden, at once
        });
        window.addEventListener("resize", () => this.resize());
        // The waterfall's height changes with the drag handle, not only the window.
        new ResizeObserver(() => this.resize()).observe(el("fall-wrap"));
        this.resize();
        this.installGestures();
        this.scale.addEventListener("mousemove", (e) => {
            const hz = this.scaleHz(e.offsetX);
            const line = this.history[0];
            const nearHz = line === undefined ? 0 : (6 * line.spanHz) / this.zoom / Math.max(1, this.scale.clientWidth); // under the triangle
            this.scale.title = hz === null ? "" : [this.planAt(hz), emergencyAt(this.emergency, hz, nearHz)].filter((t) => t !== "").join("\n");
        });
        // A spotted call: its country and the spot (owner's choice 2026-11-27).
        this.spectrum.addEventListener("mousemove", (e) => {
            this.spectrum.title = this.spotAt(e.clientX, e.clientY)?.title ?? "";
        });
    }
    setLevels(low, high) {
        this.lowDb = Math.min(low, high - 3);
        this.highDb = Math.max(high, low + 3);
        this.redraw();
    }
    levels() {
        return [this.lowDb, this.highDb];
    }
    // The newest received lines (newest first), for seek; none in scale-only mode.
    recentLines(count) {
        return this.history.slice(0, count);
    }
    add(received) {
        if (this.scaleOnlySpan !== null)
            return;
        this.showIqError(null); // lines come: the input runs
        const line = this.spikeRemover?.process(received) ?? received;
        this.useSpan(received.spanHz);
        this.history.unshift(line);
        this.applyFit(line);
        if (this.history.length > HISTORY_LINES)
            this.history.pop();
        // Blanked lines (TX, switching clicks) would pull the levels away.
        if (this.autoLevels && !line.blanked)
            this.autoLevel(line);
        this.banner.hidden = line.calibrated;
        // A hidden page keeps the lines and draws them all when it is shown again.
        if (document.hidden) {
            this.stale = true;
            return;
        }
        this.scrollAndDraw(line);
        // The spectrum at most SPECTRUM_LINE_MS apart; the waterfall gets every line.
        const now = performance.now();
        if (now - this.spectrumAt >= SPECTRUM_LINE_MS) {
            this.spectrumAt = now;
            this.drawSpectrum(line);
        }
        if (this.scaleKey(line) !== this.scaleDrawn)
            this.drawScale(line);
    }
    scaleKey(line) {
        const { width, height } = this.scale;
        return [line.centerHz, line.spanHz, this.zoom, this.pan, width, height, this.bandplanVersion, this.js8Bands, this.js8Bands ? this.dialHz : null].join("|");
    }
    autoLevel(line) {
        const counts = this.levelCounts;
        counts.fill(0);
        for (const v of line.bins)
            counts[v]++;
        const rank = Math.floor(line.bins.length * 0.2);
        let seen = 0;
        let noiseValue = 0;
        for (let v = 0; v < 256; v++) {
            seen += counts[v];
            if (seen > rank) {
                noiseValue = v;
                break;
            }
        }
        let peakValue = 255;
        while (peakValue > 0 && counts[peakValue] === 0)
            peakValue--;
        const noise = this.toDb(line, noiseValue);
        const peak = this.toDb(line, peakValue);
        const low = noise - 6;
        const high = Math.max(noise + 30, peak + 3);
        this.lowDb += (low - this.lowDb) * 0.05;
        this.highDb += (high - this.highDb) * 0.05;
    }
    toDb(line, value) {
        return line.minDb + (value / 255) * (line.maxDb - line.minDb);
    }
    visible(line, width) {
        // The waterfall and the spectrum ask for the same line: computed once.
        const last = this.visibleOf;
        if (last !== null && last.line === line && last.width === width && last.zoom === this.zoom && last.pan === this.pan) {
            return last.out;
        }
        const n = line.bins.length;
        const first = (0.5 + this.pan - 0.5 / this.zoom) * n;
        const per = n / this.zoom / width;
        const out = last !== null && last.out.length === width ? last.out : new Float32Array(width);
        this.visibleOf = { line, width, zoom: this.zoom, pan: this.pan, out };
        for (let x = 0; x < width; x++) {
            const a = Math.floor(first + x * per);
            const b = Math.max(a + 1, Math.floor(first + (x + 1) * per));
            let best = 0;
            for (let i = Math.max(0, a); i < Math.min(n, b); i++)
                best = Math.max(best, line.bins[i]);
            out[x] = this.toDb(line, best);
        }
        return out;
    }
    rowPixels(line, width) {
        // One row reused: putImageData copies it at once.
        if (this.row === null || this.row.width !== width)
            this.row = new ImageData(width, 1);
        const row = this.row;
        const values = this.visible(line, width);
        const range = this.highDb - this.lowDb;
        const dim = line.blanked ? 0.3 : 1;
        const palette = this.palette;
        for (let x = 0; x < width; x++) {
            const t = Math.min(1, Math.max(0, (values[x] - this.lowDb) / range));
            const c = Math.round(t * 255) * 3;
            row.data[x * 4] = palette[c] * dim;
            row.data[x * 4 + 1] = palette[c + 1] * dim;
            row.data[x * 4 + 2] = palette[c + 2] * dim;
            row.data[x * 4 + 3] = 255;
        }
        return row;
    }
    scrollAndDraw(line) {
        const ctx = this.fall.getContext("2d");
        if (ctx === null)
            return;
        const { width, height } = this.fall;
        ctx.drawImage(this.fall, 0, 0, width, height - 1, 0, 1, width, height - 1);
        ctx.putImageData(this.rowPixels(line, width), 0, 0);
    }
    redraw() {
        if (this.scaleOnlySpan !== null) {
            if (this.history.length)
                this.drawScale(this.history[0]);
            return;
        }
        const ctx = this.fall.getContext("2d");
        if (ctx === null)
            return;
        const { width, height } = this.fall;
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, width, height);
        this.history.slice(0, height).forEach((line, y) => ctx.putImageData(this.rowPixels(line, width), 0, y));
        if (this.history.length) {
            this.drawSpectrum(this.history[0]);
            this.drawScale(this.history[0]);
        }
    }
    drawSpectrum(line) {
        const ctx = this.spectrum.getContext("2d");
        if (ctx === null)
            return;
        const { width, height } = this.spectrum;
        ctx.fillStyle = "#05070d";
        ctx.fillRect(0, 0, width, height);
        const top = this.highDb + 10;
        const bottom = this.lowDb - 5;
        const y = (db) => ((top - db) / (top - bottom)) * height;
        ctx.strokeStyle = "#1f2a3a";
        ctx.fillStyle = "#6b7a90";
        ctx.font = `${10 * devicePixelRatio}px sans-serif`;
        for (let db = Math.ceil(bottom / 10) * 10; db <= top; db += 10) {
            ctx.beginPath();
            ctx.moveTo(0, y(db));
            ctx.lineTo(width, y(db));
            ctx.stroke();
            ctx.fillText(`${db}`, 2, y(db) - 2);
        }
        this.drawPassband(ctx, line, height);
        const values = this.visible(line, width);
        ctx.strokeStyle = line.blanked ? "#4a5566" : "#9fe3ff";
        ctx.beginPath();
        values.forEach((db, x) => (x === 0 ? ctx.moveTo(x, y(db)) : ctx.lineTo(x, y(db))));
        ctx.stroke();
        this.drawEmergency(ctx, line, height);
        this.drawVfoMark(ctx, line, height);
        this.drawMarks(ctx, line, height);
        this.drawSpots(ctx, line);
    }
    setMarks(marks) {
        this.marks = marks;
        if (this.history.length)
            this.drawSpectrum(this.history[0]);
    }
    setSpots(marks) {
        this.spotMarks = marks;
        if (this.history.length)
            this.drawSpectrum(this.history[0]);
    }
    drawSpots(ctx, line) {
        if (line.centerHz === null || this.spotMarks.length === 0)
            return;
        const width = ctx.canvas.width;
        ctx.save();
        ctx.font = `${CALL_FONT_PX * devicePixelRatio}px sans-serif`;
        ctx.textBaseline = "middle";
        ctx.fillStyle = SPOT_COLOUR;
        for (const mark of this.spotMarks) {
            const x = this.hzPixel(line, mark.hz, width);
            if (x < 0 || x > width)
                continue;
            ctx.translate(x, 2 * devicePixelRatio);
            ctx.rotate(Math.PI / 2);
            ctx.fillText(mark.text, 0, 0);
            ctx.setTransform(1, 0, 0, 1, 0, 0);
        }
        ctx.restore();
    }
    // The spot whose call is under the pointer, if any.
    spotAt(clientX, clientY) {
        const line = this.history[0];
        if (line === undefined || line.centerHz === null || this.spotMarks.length === 0)
            return null;
        const rect = this.spectrum.getBoundingClientRect();
        if (clientY < rect.top || clientY > rect.top + SPOT_HIT_PX)
            return null;
        let best = null;
        let bestDistance = SPOT_HIT_HALF_WIDTH_PX;
        for (const mark of this.spotMarks) {
            const x = rect.left + this.hzPixel(line, mark.hz, rect.width);
            const distance = Math.abs(x - clientX);
            if (distance <= bestDistance) {
                best = mark;
                bestDistance = distance;
            }
        }
        return best;
    }
    // Calls written upwards from the bottom of the spectrum, over their signal.
    drawMarks(ctx, line, height) {
        this.txBand.hidden = true;
        for (const tone of this.toneLines)
            tone.hidden = true;
        if (line.centerHz === null || this.marks.length === 0)
            return;
        const width = ctx.canvas.width;
        let toneLine = 0;
        for (const mark of this.marks) {
            if (mark.shadeToHz === undefined)
                continue;
            // The SSTV picture's band (black to white), on the spectrum only.
            const a = this.hzPixel(line, mark.hz, width);
            const b = this.hzPixel(line, mark.shadeToHz, width);
            const left = Math.max(0, Math.min(a, b));
            const right = Math.min(width, Math.max(a, b));
            if (right <= left)
                continue;
            ctx.fillStyle = "rgba(125, 255, 154, 0.12)";
            ctx.fillRect(left, 0, right - left, height);
        }
        for (const mark of this.marks) {
            if (!LINE_KINDS.has(mark.kind))
                continue;
            // A tone of RTTY, or an SSTV tuning line: through the spectrum and the waterfall.
            const x = this.hzPixel(line, mark.hz, width);
            const tone = this.toneLines[toneLine++];
            if (tone === undefined || x < 0 || x > width)
                continue;
            ctx.fillStyle = MARK_COLOURS[mark.kind];
            ctx.fillRect(Math.round(x) - devicePixelRatio / 2, 0, devicePixelRatio, height);
            tone.hidden = false;
            tone.style.left = `${(x / width) * 100}%`;
            tone.style.background = MARK_COLOURS[mark.kind];
        }
        for (const mark of this.marks) {
            if (mark.widthHz === undefined)
                continue;
            // The band the transmitted signal takes, on the spectrum and over the
            // waterfall; clipped to the view.
            const left = Math.max(0, this.hzPixel(line, mark.hz, width));
            const right = Math.min(width, this.hzPixel(line, mark.hz + mark.widthHz, width));
            if (right <= left)
                continue;
            ctx.fillStyle = "rgba(255, 176, 112, 0.30)";
            ctx.fillRect(left, 0, right - left, height);
            this.txBand.hidden = false;
            this.txBand.style.left = `${(left / width) * 100}%`;
            this.txBand.style.width = `${((right - left) / width) * 100}%`;
        }
        ctx.save();
        ctx.font = `${CALL_FONT_PX * devicePixelRatio}px sans-serif`;
        ctx.textBaseline = "middle";
        for (const mark of this.marks) {
            const x = this.hzPixel(line, mark.hz, width);
            if (x < 0 || x > width)
                continue;
            ctx.fillStyle = MARK_COLOURS[mark.kind];
            ctx.translate(x, height - 2);
            ctx.rotate(-Math.PI / 2);
            ctx.fillText(mark.text, 0, 0);
            ctx.setTransform(1, 0, 0, 1, 0, 0);
        }
        ctx.restore();
    }
    // Frequency of a pixel column: centre + offset of that column within the view.
    pixelHz(line, x, width) {
        const offset = (this.pan + (x / width - 0.5) / this.zoom) * line.spanHz;
        return (line.centerHz ?? 0) + offset;
    }
    hzPixel(line, hz, width) {
        const offset = (hz - (line.centerHz ?? 0)) / line.spanHz;
        return ((offset - this.pan) * this.zoom + 0.5) * width;
    }
    // Shaded passband on the spectrum, and the same band over the waterfall.
    drawPassband(ctx, line, height) {
        const passband = this.shownBand();
        if (this.radioHz === null || passband === null || line.centerHz === null) {
            this.band.hidden = true;
            return;
        }
        const width = ctx.canvas.width;
        // Clipped to the view, so a zoomed-in band never widens the page.
        const left = Math.max(0, this.hzPixel(line, this.radioHz + passband[0], width));
        const right = Math.min(width, this.hzPixel(line, this.radioHz + passband[1], width));
        if (right <= left) {
            this.band.hidden = true;
            return;
        }
        ctx.fillStyle = "rgba(255, 255, 255, 0.10)";
        ctx.fillRect(left, 0, right - left, height);
        this.band.hidden = false;
        this.band.style.left = `${(left / width) * 100}%`;
        this.band.style.width = `${((right - left) / width) * 100}%`;
    }
    drawVfoMark(ctx, line, height) {
        if (this.radioHz === null || line.centerHz === null)
            return;
        const x = this.hzPixel(line, this.radioHz, ctx.canvas.width);
        ctx.strokeStyle = "#ff5555";
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
    }
    showRange(low, high, dial) {
        this.zoomBefore ?? (this.zoomBefore = this.zoom);
        this.fit = { low, high, dial };
    }
    // Back to the zoom from before showRange (centred on the VFO).
    releaseRange() {
        this.fit = null;
        if (this.zoomBefore !== null)
            this.setView(this.zoomBefore, 0);
        this.zoomBefore = null;
    }
    // The view is the operator's own now: nothing to go back to.
    keepRange() {
        this.fit = null;
        this.zoomBefore = null;
    }
    cancelFit() {
        if (this.fit === null)
            return;
        this.fit = null;
        for (const listener of this.ownZoomListeners)
            listener();
    }
    setOwnView(zoom, pan) {
        const before = this.zoom;
        this.setView(zoom, pan);
        if (this.zoom !== before)
            for (const listener of this.ownZoomListeners)
                listener();
    }
    applyFit(line) {
        const fit = this.fit;
        if (fit === null || line.centerHz === null)
            return;
        // The radio retunes first: lines of the old frequency must not be used.
        if (!atDial(line.centerHz, fit.dial))
            return;
        const view = fitRange(line.spanHz, line.centerHz, fit.low, fit.high, MAX_ZOOM, this.minZoom);
        this.fit = null;
        this.setView(view.zoom, view.pan);
    }
    setBandplan(plan) {
        this.bandplan = plan;
        this.bandplanVersion++;
        if (this.history.length)
            this.drawScale(this.history[0]);
    }
    // The band plan's segments (null without a region), for the DX cluster's modes.
    get planSegments() {
        return this.bandplan?.region === null ? null : (this.bandplan?.segments ?? null);
    }
    setEmergency(marks) {
        this.emergency = marks;
        this.scaleDrawn = "";
        const line = this.history[0];
        if (line === undefined)
            return;
        this.drawScale(line);
        if (this.scaleOnlySpan === null)
            this.drawSpectrum(line);
    }
    drawEmergencyOnScale(ctx, line, width) {
        if (line.centerHz === null)
            return;
        const px = devicePixelRatio;
        const top = PLAN_STRIP_PX * px;
        ctx.fillStyle = EMERGENCY_COLOUR;
        for (const mark of this.emergency) {
            const left = Math.max(0, this.hzPixel(line, mark.hz - mark.spanHz, width));
            const right = Math.min(width, this.hzPixel(line, mark.hz + mark.spanHz, width));
            if (right > left)
                ctx.fillRect(left, top, right - left, px);
            const x = this.hzPixel(line, mark.hz, width);
            if (x < 0 || x > width)
                continue;
            ctx.beginPath();
            ctx.moveTo(x - 5 * px, top);
            ctx.lineTo(x + 5 * px, top);
            ctx.lineTo(x, top + 7 * px);
            ctx.fill();
        }
    }
    drawEmergency(ctx, line, height) {
        if (line.centerHz === null || this.emergency.length === 0)
            return;
        const width = ctx.canvas.width;
        const px = devicePixelRatio;
        ctx.save();
        ctx.font = `${10 * px}px sans-serif`;
        ctx.fillStyle = ctx.strokeStyle = EMERGENCY_COLOUR;
        ctx.setLineDash([2 * px, 4 * px]);
        let free = 0; // names do not cover each other; the line and the tooltip stay
        for (const mark of this.emergency) {
            const x = this.hzPixel(line, mark.hz, width);
            if (x < 0 || x > width)
                continue;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();
            const name = ctx.measureText(mark.text).width;
            const at = x + 3 * px + name > width ? x - 3 * px - name : x + 3 * px;
            if (at < free)
                continue;
            ctx.fillText(mark.text, at, height - 4 * px);
            free = at + name + 4 * px;
        }
        ctx.restore();
    }
    // What the band plan says at a frequency, for the scale's tooltip.
    planAt(hz) {
        const plan = this.bandplan;
        if (plan === null || plan.region === null)
            return "";
        const segment = plan.segments.find((s) => s.low <= hz && hz < s.high);
        const inBand = plan.bands.some(([low, high]) => low <= hz && hz <= high);
        const parts = [`IARU Region ${plan.region}`];
        if (segment !== undefined)
            parts.push(`${PLAN_KINDS[segment.kind] ?? segment.kind}${segment.note ? ` (${segment.note})` : ""}`);
        parts.push(inBand ? "" : "outside the region's amateur bands: no transmission");
        return parts.filter((p) => p !== "").join(" — ");
    }
    scaleHz(x) {
        const line = this.history[0];
        if (line === undefined || line.centerHz === null)
            return null;
        return this.pixelHz(line, x * devicePixelRatio, this.scale.width);
    }
    drawPlan(ctx, line, width) {
        const plan = this.bandplan;
        if (plan === null || plan.region === null || line.centerHz === null)
            return;
        const strip = PLAN_STRIP_PX * devicePixelRatio;
        const x = (hz) => Math.min(width, Math.max(0, this.hzPixel(line, hz, width)));
        for (const s of plan.segments) {
            const left = x(s.low);
            const right = x(s.high);
            if (right <= left)
                continue;
            ctx.fillStyle = PLAN_COLOURS[s.kind] ?? "#888";
            ctx.fillRect(left, 0, Math.max(1, right - left), strip);
        }
        // Outside the bands: dimmed, with a red line under the strip ("no TX").
        const edges = [0, ...plan.bands.flatMap(([low, high]) => [x(low), x(high)]), width];
        for (let i = 0; i + 1 < edges.length; i += 2) {
            const left = edges[i];
            const right = edges[i + 1];
            if (right <= left)
                continue;
            ctx.fillStyle = "rgba(11, 16, 24, 0.7)";
            ctx.fillRect(left, 0, right - left, strip);
            ctx.fillStyle = "#c03030";
            ctx.fillRect(left, strip, right - left, 2 * devicePixelRatio);
        }
    }
    drawScale(line) {
        const ctx = this.scale.getContext("2d");
        if (ctx === null)
            return;
        this.scaleDrawn = this.scaleKey(line);
        const { width, height } = this.scale;
        ctx.fillStyle = "#0b1018";
        ctx.fillRect(0, 0, width, height);
        this.drawPlan(ctx, line, width);
        this.drawJs8Bands(ctx, line, width);
        this.drawEmergencyOnScale(ctx, line, width);
        if (this.scaleOnlySpan !== null)
            this.drawDialOnScale(ctx, line, width, height);
        const viewHz = line.spanHz / this.zoom;
        const step = [100, 200, 500, 1000, 2000, 5000, 10000].find((s) => viewHz / s <= 10) ?? 10000;
        const start = Math.ceil(this.pixelHz(line, 0, width) / step) * step;
        ctx.fillStyle = "#c8d3e0";
        ctx.strokeStyle = "#c8d3e0";
        ctx.font = `${10 * devicePixelRatio}px sans-serif`;
        for (let hz = start; hz < this.pixelHz(line, width, width); hz += step) {
            const x = this.hzPixel(line, hz, width);
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height * 0.3);
            ctx.stroke();
            const label = line.centerHz === null
                ? `${(hz / 1000).toFixed(1)}k`
                : (hz / 1e6).toFixed(step >= 1000 ? 3 : 4);
            ctx.fillText(label, x + 2, height - 4);
        }
    }
    // JS8Call-improved's sub-bands (CPlotter.cpp, a455f08), above the dial:
    // grey 0-4000 Hz, yellow 500-3000 Hz, green 1000-2500 Hz; on 30 m the WSPR
    // range (10.1401 MHz, 200 Hz) in orange, not to be stepped on.
    drawJs8Bands(ctx, line, width) {
        const dial = this.dialHz;
        if (!this.js8Bands || dial === null || line.centerHz === null)
            return;
        const y = (PLAN_STRIP_PX + 3) * devicePixelRatio;
        const thick = 3 * devicePixelRatio;
        const bar = (low, high, colour) => {
            const left = Math.max(0, this.hzPixel(line, low, width));
            const right = Math.min(width, this.hzPixel(line, high, width));
            if (right <= left)
                return;
            ctx.fillStyle = colour;
            ctx.fillRect(left, y, right - left, thick);
        };
        bar(dial, dial + 4000, "rgb(149, 165, 166)");
        bar(dial + 500, dial + 3000, "rgb(241, 196, 15)");
        bar(dial + 1000, dial + 2500, "rgb(46, 204, 113)");
        if (dial >= 10100000 && dial <= 10150000) {
            bar(10140100, 10140300, "rgb(230, 126, 34)");
            const x = this.hzPixel(line, 10140200, width);
            if (x >= 0 && x <= width) {
                ctx.fillStyle = "rgb(230, 126, 34)";
                ctx.font = `bold ${10 * devicePixelRatio}px sans-serif`;
                ctx.fillText("WSPR", x - 14 * devicePixelRatio, y + thick + 11 * devicePixelRatio);
            }
        }
    }
    // Without the spectrum: the passband and the dial marked on the scale itself.
    drawDialOnScale(ctx, line, width, height) {
        if (this.dialHz === null)
            return;
        const band = this.shownBand();
        if (band !== null) {
            const left = Math.max(0, this.hzPixel(line, this.dialHz + band[0], width));
            const right = Math.min(width, this.hzPixel(line, this.dialHz + band[1], width));
            if (right > left) {
                ctx.fillStyle = "rgba(255, 220, 120, 0.22)";
                ctx.fillRect(left, 0, right - left, height);
            }
        }
        const x = this.hzPixel(line, this.dialHz, width);
        ctx.strokeStyle = "#ff5555";
        ctx.lineWidth = 2 * devicePixelRatio;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
        ctx.lineWidth = 1;
    }
    resize() {
        const ratio = devicePixelRatio;
        for (const canvas of [this.spectrum, this.scale, this.fall]) {
            const rect = canvas.getBoundingClientRect();
            canvas.width = Math.max(1, Math.round(rect.width * ratio));
            canvas.height = Math.max(1, Math.round(rect.height * ratio));
        }
        this.redraw();
        this.onView();
    }
    setView(zoom, pan) {
        this.zoom = Math.min(MAX_ZOOM, Math.max(this.minZoom, zoom));
        // Keep the view inside the band; fully zoomed out it still moves by EDGE_HZ.
        const limit = 0.5 - 0.5 / this.zoom;
        this.pan = Math.min(limit, Math.max(-limit, pan));
        this.redraw();
        this.onView();
    }
    get zoomedOut() {
        return this.zoom <= this.minZoom * 1.01;
    }
    // Frequency under a client x coordinate, from the newest line.
    hzAt(clientX) {
        const line = this.history[0];
        if (line === undefined || line.centerHz === null)
            return null;
        const rect = this.scale.getBoundingClientRect(); // as wide as the waterfall
        return this.pixelHz(line, clientX - rect.left, rect.width);
    }
    // A tap in the passband while such a window runs: the signal there, as a right
    // click chooses it. False: not for a window, so the tap tunes.
    touchTone(hz) {
        let tone = null;
        for (const ofWindow of this.touchTones)
            tone ?? (tone = ofWindow());
        if (tone === null || !inPassband(tone, hz))
            return false;
        const line = this.history[0];
        const width = this.scale.getBoundingClientRect().width;
        const lines = this.recentLines(TOUCH_LINES).filter((l) => !l.blanked && l.centerHz !== null);
        const hzPerPx = Math.abs(this.pixelHz(line, 1, width) - this.pixelHz(line, 0, width));
        this.onRightClickHz?.(tone.widthHz === null ? hz : pullToSignal(lines, hz, tone.widthHz, hzPerPx));
        return true; // also when the window refused: a tap there must not tune
    }
    // Mouse: wheel = zoom around the cursor, drag = pan, click = tune.
    // Touch: drag = pan, pinch = zoom, tap = tune, or the signal for an open
    // decoding window; holding the finger = right click.
    installGestures() {
        const area = el("display");
        area.addEventListener("wheel", (e) => {
            e.preventDefault();
            this.cancelFit(); // the operator's own zoom wins
            const rect = area.getBoundingClientRect();
            const at = (e.clientX - rect.left) / rect.width - 0.5;
            const factor = e.deltaY < 0 ? 1.25 : 0.8;
            const zoom = Math.min(MAX_ZOOM, Math.max(this.minZoom, this.zoom * factor));
            // Keep the frequency under the cursor in place.
            this.setOwnView(zoom, this.pan + at / this.zoom - at / zoom);
        }, { passive: false });
        const pointers = new Map();
        let startZoom = 1;
        let startPan = 0;
        let startSpread = 0;
        let startX = 0;
        // A gesture is a click until it moves or a second pointer joins.
        let click = null;
        area.addEventListener("contextmenu", (e) => {
            click = null; // a finger held: lifting it must not tune
            const hz = this.hzAt(e.clientX);
            if (hz === null)
                return;
            const touch = e instanceof PointerEvent && e.pointerType === "touch";
            if ((touch && this.touchTone(hz)) || this.onRightClickHz?.(hz) === true)
                e.preventDefault();
        });
        area.addEventListener("pointerdown", (e) => {
            this.cancelFit();
            area.setPointerCapture(e.pointerId);
            pointers.set(e.pointerId, e.clientX);
            click = pointers.size === 1 && e.button === 0 ? { x: e.clientX } : null;
            startZoom = this.zoom;
            startPan = this.pan;
            const xs = [...pointers.values()];
            startX = xs.reduce((a, b) => a + b, 0) / xs.length;
            startSpread = xs.length === 2 ? Math.abs(xs[0] - xs[1]) : 0;
        });
        area.addEventListener("pointermove", (e) => {
            if (!pointers.has(e.pointerId))
                return;
            pointers.set(e.pointerId, e.clientX);
            if (click !== null) {
                if (Math.abs(e.clientX - click.x) < (e.pointerType === "mouse" ? CLICK_PX : TOUCH_CLICK_PX))
                    return;
                click = null;
            }
            const width = area.getBoundingClientRect().width;
            const xs = [...pointers.values()];
            const x = xs.reduce((a, b) => a + b, 0) / xs.length;
            let zoom = startZoom;
            if (xs.length === 2 && startSpread > 10)
                zoom = startZoom * (Math.abs(xs[0] - xs[1]) / startSpread);
            this.setOwnView(zoom, startPan - (x - startX) / width / zoom);
        });
        const end = (e) => {
            pointers.delete(e.pointerId);
            if (click !== null && e.type === "pointerup") {
                const spot = this.onSpot === null ? null : this.spotAt(e.clientX, e.clientY);
                const hz = this.hzAt(e.clientX);
                if (spot !== null)
                    this.onSpot?.(spot);
                else if (hz !== null && (e.pointerType === "mouse" || !this.touchTone(hz)))
                    this.onTune?.(hz);
            }
            click = null;
            startZoom = this.zoom;
            startPan = this.pan;
            const xs = [...pointers.values()];
            startX = xs.length ? xs[0] : 0;
            startSpread = 0;
        };
        area.addEventListener("pointerup", end);
        area.addEventListener("pointercancel", end);
    }
}
class Connection {
    // The connection dot: its colour from data-state, the words in its tooltip.
    showConnection(state, text) {
        this.status.dataset.state = state;
        this.status.title = text;
        this.status.setAttribute("aria-label", text);
        if (state !== "connected") {
            window.clearInterval(this.blinkTimer);
            this.blinkTimer = undefined;
            this.blinkPeriod = null;
            this.status.classList.remove("dim");
        }
    }
    updateBlink() {
        const kbps = (this.received * 8) / 1000;
        this.received = 0;
        const connected = this.status.dataset.state === "connected";
        const blinking = connected && kbps >= 1;
        // Two states switched by a timer: a smooth CSS animation made the browser
        // and the desktop compositor produce a frame at display rate, always.
        // The timer runs on across these updates; restarted only for a new rate.
        const period = blinking
            ? Math.round(500 / Math.min(BLINK_MAX_HZ, Math.max(BLINK_MIN_HZ, kbps / KBPS_PER_HZ)))
            : null;
        if (period !== this.blinkPeriod) {
            window.clearInterval(this.blinkTimer);
            this.blinkTimer = undefined;
            this.blinkPeriod = period;
            if (period === null)
                this.status.classList.remove("dim");
            else
                this.blinkTimer = window.setInterval(() => this.status.classList.toggle("dim"), period);
        }
        if (connected)
            this.status.title = `connected, ${kbps.toFixed(0)} kbit/s from the server before compression`;
    }
    constructor(view, radio, resources, systemLog) {
        this.view = view;
        this.radio = radio;
        this.resources = resources;
        this.systemLog = systemLog;
        this.ws = null;
        this.nextId = 1;
        this.delay = 1000;
        this.status = el("connection");
        // Bytes received since the last blink update.
        this.received = 0;
        this.blinkPeriod = null;
        // Receive audio frames, and what to redo after (re)connecting.
        this.onAudio = () => { };
        this.onOpen = () => { };
        // Every text message, before the radio display handles it (transmit state).
        this.onText = () => { };
        this.onClose = () => { };
        // Waterfall speed (fast ... slowest, shown as lines per second): the server
        // merges lines for slower speeds, so less data crosses a slow link. Kept in
        // this browser only.
        this.speedSelect = el("waterfall-speed");
        // The step between the levels sent, in the server's 0.47 dB units: a coarser
        // one compresses better (owner's decision 2026-12-20).
        this.levelsSelect = el("waterfall-levels");
        // No lines while transmitting (owner's decision 2026-12-21); off by default.
        this.pauseTx = el("waterfall-pause-tx");
        this.bins = 0; // points per line last asked for; 0: none
        this.fftSize = null; // the most the server can send
        // Connects only while logged in (decisions.md D48): the server refuses /ws
        // without a session. Before each reconnection the session is checked again.
        this.running = false;
        // Set by the account UI: true while logged in, false when not (it shows the
        // login); null when the server does not answer, so the page tries again.
        this.checkSession = async () => true;
        // Paused from the header (owner's request 2026-11-14): like "off", without
        // changing the chosen speed.
        this.paused = false;
        // "off" (to save the link): no subscription, so the server sends no lines.
        // FT8/FT4 and JS8 slow the waterfall to 1 line/s while they decode (owner's
        // request 2026-12-09): less data and CPU for the decoder. The operator's
        // own choice comes back when they stop; "off" stays off.
        this.slowHolders = new Set();
        // 4096 points per line without slowing the waterfall: RTTY's "zoom" (owner's
        // decision 2026-12-21).
        this.sharpHolders = new Set();
        this.lineAcks = new LineAcks((frame) => this.sendBinary(frame));
        // Which answers are refused changes: only those make the page read again.
        this.refused = new RefusedChanges();
        // A request whose answer goes to the caller only (not to the radio display).
        this.pending = new Map();
        // Called with events the page's other parts do not handle (e.g. log_changed).
        this.onEvent = () => { };
        // More listeners of events (FT8/FT4 transmission).
        this.eventHandlers = [];
        this.speedSelect.value = loadSetting(SPEED_KEY) ?? "fast";
        if (this.speedSelect.value === "")
            this.speedSelect.value = "fast";
        this.speedSelect.addEventListener("change", () => {
            saveSetting(SPEED_KEY, this.speedSelect.value);
            this.subscribe();
        });
        this.levelsSelect.value = loadSetting(LEVELS_KEY) ?? DEFAULT_LEVELS;
        if (this.levelsSelect.value === "")
            this.levelsSelect.value = DEFAULT_LEVELS;
        this.levelsSelect.addEventListener("change", () => {
            saveSetting(LEVELS_KEY, this.levelsSelect.value);
            this.subscribe();
        });
        this.pauseTx.checked = loadSetting(PAUSE_TX_KEY) === "1";
        this.pauseTx.addEventListener("change", () => {
            saveSetting(PAUSE_TX_KEY, this.pauseTx.checked ? "1" : "0");
            this.subscribe();
        });
        // Once the gesture has come to rest, not at every step of it.
        view.onView = () => {
            window.clearTimeout(this.viewTimer);
            this.viewTimer = window.setTimeout(() => this.adaptBins(), VIEW_REST_MS);
        };
        window.setInterval(() => this.updateBlink(), 1000);
    }
    start() {
        if (this.running)
            return;
        this.running = true;
        this.delay = 1000;
        this.open();
    }
    stop() {
        this.running = false;
        this.ws?.close();
    }
    setWaterfallPaused(paused) {
        this.paused = paused;
        el("waterfall-paused").hidden = !paused;
        if (this.ws?.readyState === WebSocket.OPEN)
            this.subscribe();
    }
    sharpWaterfall(who, on) {
        if (on)
            this.sharpHolders.add(who);
        else
            this.sharpHolders.delete(who);
        this.adaptBins();
    }
    slowWaterfall(who, on) {
        const before = this.slowHolders.size > 0;
        if (on)
            this.slowHolders.add(who);
        else
            this.slowHolders.delete(who);
        const slow = this.slowHolders.size > 0;
        if (slow === before) {
            this.adaptBins(); // FT8/FT4 or JS8 under the EmComm view
            return;
        }
        const chosen = loadSetting(SPEED_KEY) || "fast";
        this.speedSelect.disabled = slow && chosen !== "off";
        this.speedSelect.value = slow && chosen !== "off" ? "slowest" : chosen;
        this.speedSelect.title = this.speedSelect.disabled ? "1 line/s while FT8/FT4 or JS8 decodes; your choice comes back when it stops" : "";
        this.subscribe();
    }
    subscribe() {
        const off = this.speedSelect.value === "off";
        el("waterfall-off").hidden = !off || this.paused;
        if (off || this.paused) {
            this.bins = 0;
            this.send("waterfall_unsubscribe");
            return;
        }
        this.bins = this.wantedBins();
        const level_step = Number(this.levelsSelect.value);
        this.send("waterfall_subscribe", {
            bins: this.bins,
            speed: this.speedSelect.value,
            level_step,
            pause_tx: this.pauseTx.checked,
            acks: true,
        });
    }
    wantedBins() {
        return waterfallBins({
            width: el("waterfall").width,
            zoomedOut: this.view.zoomedOut,
            decoding: this.slowHolders.has("ft8") || this.slowHolders.has("js8") || this.sharpHolders.size > 0,
            fftSize: this.fftSize,
        });
    }
    // Subscribes anew only when another number of points is wanted.
    adaptBins() {
        if (this.bins === 0 || this.ws?.readyState !== WebSocket.OPEN)
            return;
        if (this.wantedBins() !== this.bins)
            this.subscribe();
    }
    // The emergency frequencies for the scale, also after the administrator changed the list.
    loadEmergency() {
        void this.request("emcomm_frequencies").then((answer) => {
            if (answer.ok === true)
                this.view.setEmergency(emergencyMarks(answer));
        });
    }
    open() {
        // wss behind an HTTPS proxy (tailscale serve, D38), ws on loopback.
        const scheme = location.protocol === "https:" ? "wss" : "ws";
        const ws = new WebSocket(`${scheme}://${location.host}/ws`);
        ws.binaryType = "arraybuffer";
        this.ws = ws;
        this.showConnection("connecting", "connecting…");
        ws.onopen = () => {
            this.delay = 1000;
            this.showConnection("connected", "connected");
            this.subscribe();
            this.send("status");
            this.send("get_frequency");
            this.send("get_mode");
            this.send("get_atu");
            this.send("get_vfo");
            this.send("get_front_end");
            this.send("get_agc");
            this.send("get_nb");
            this.send("get_rf_gain");
            this.send("get_s_meter");
            void this.request("get_bandplan").then((answer) => {
                if (answer.ok !== true)
                    return;
                const plan = answer;
                useRegion(plan.region);
                this.view.setBandplan(plan);
            });
            this.loadEmergency();
            this.resources.connected();
            this.systemLog.connected();
            this.onOpen();
        };
        ws.onmessage = (e) => {
            this.received += e.data instanceof ArrayBuffer ? e.data.byteLength : String(e.data).length;
            if (e.data instanceof ArrayBuffer) {
                const type = new DataView(e.data).getUint8(0);
                if (type === FRAME_AUDIO || type === FRAME_CLOCK) {
                    this.onAudio(e.data);
                    return;
                }
                if (type === FRAME_BUNDLE) {
                    for (const frame of unbundle(e.data))
                        this.onAudio(frame);
                    return;
                }
                const line = parseLine(e.data);
                if (line !== null) {
                    this.lineAcks.got(line.seq);
                    this.view.add(line);
                }
                return;
            }
            const message = JSON.parse(String(e.data));
            if (message.event === "emcomm_frequencies_changed")
                this.loadEmergency();
            const waiting = typeof message.id === "number" ? this.pending.get(message.id) : undefined;
            if (waiting !== undefined) {
                this.pending.delete(message.id);
                waiting(message);
                return;
            }
            if (typeof message.event === "string") {
                this.onEvent(message);
                for (const handler of this.eventHandlers)
                    handler(message);
            }
            const fftSize = message.iq?.fft_size; // the status answer
            if (typeof fftSize === "number") {
                this.fftSize = fftSize;
                this.adaptBins();
            }
            this.onText(message);
            if (this.systemLog.handle(message))
                return;
            // The radio answers again: the page shows what it has now (D74).
            if (message.event === "radio_silent" && message.silent === false)
                this.readAgain();
            if (message.event === "system_stats")
                this.resources.show(message);
            else
                this.radio.handle(message);
            if (this.refused.answered(message.id, message.ok))
                this.readAgain();
        };
        ws.onclose = () => {
            this.onClose();
            this.ws = null;
            this.lineAcks.reset();
            for (const resolve of this.pending.values()) {
                resolve({ ok: false, error: "disconnected", message: "the connection to the server broke" });
            }
            this.pending.clear();
            this.refused.clear();
            if (!this.running) {
                this.showConnection("disconnected", "logged out");
                return;
            }
            this.showConnection("disconnected", "disconnected — retrying");
            this.reconnectLater();
        };
    }
    // After the delay: check the session, then open again. A server that does not
    // answer (a phone just unlocked, its network not back yet) is not a logout:
    // try again later instead of asking for the password.
    reconnectLater() {
        setTimeout(() => {
            void this.checkSession().then((loggedIn) => {
                if (!this.running)
                    return;
                if (loggedIn === null)
                    this.reconnectLater();
                else if (loggedIn)
                    this.open();
                else
                    this.running = false;
            });
        }, this.delay);
        this.delay = Math.min(10000, this.delay * 2);
    }
    // Bytes queued in the browser for this connection, not yet sent.
    get bufferedAmount() {
        return this.ws?.bufferedAmount ?? 0;
    }
    sendBinary(data) {
        if (this.ws?.readyState === WebSocket.OPEN)
            this.ws.send(data);
    }
    // Returns the request's id (0 when the connection is not open).
    send(type, fields = {}) {
        if (this.ws?.readyState !== WebSocket.OPEN)
            return 0;
        const id = this.nextId++;
        this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, id, type, ...fields }));
        this.refused.sent(id, type);
        return id;
    }
    // The controls show what was asked for: after a refusal, what the radio has.
    readAgain() {
        const reads = [...new Set(Object.values(READ_BACK))];
        this.refused.reading(reads.map((type) => this.send(type)));
    }
    request(type, fields = {}) {
        return new Promise((resolve) => {
            if (this.ws?.readyState !== WebSocket.OPEN) {
                resolve({ ok: false, error: "disconnected", message: "not connected to the server" });
                return;
            }
            const id = this.nextId++;
            this.pending.set(id, resolve);
            this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, id, type, ...fields }));
        });
    }
}
// The FT8 band scan and transmitting from the page (review 2026-11-30, B1/B4;
// owner's decision 2026-11-30): while the scan runs, PTT, an automatic call or
// a tuning only stop it and put the radio back, and transmit nothing; the next
// press transmits. A scan does not start while the page transmits or calls.
const scanGate = { running: () => false, stopForTx: (_why) => { } };
const txGate = { busy: () => false };
class Radio {
    get modeName() {
        return this.currentMode;
    }
    get frequencyHz() {
        return this.view.radioHz;
    }
    constructor(view) {
        this.view = view;
        this.frequency = el("frequency");
        this.mode = el("mode");
        this.passbands = {};
        this.currentMode = null;
        // Passbands set with the sliders, per mode, kept in this browser only. The
        // G90 neither reports nor accepts its filter over CAT (decisions.md D37).
        this.overrides = loadOverrides();
        this.filterControls = el("filter-controls");
        this.filterLow = el("filter-low");
        this.filterHigh = el("filter-high");
        this.filterValue = el("filter-value");
        this.freqInput = el("freq-input");
        this.modeSelect = el("mode-select");
        this.bandSelect = el("band");
        // The unit the frequency is typed and shown in (owner's request 2026-12-07).
        this.freqUnitSelect = el("freq-unit");
        this.bandMemory = loadBandMemory();
        this.bandModes = loadBandModes();
        this.awaitedMode = null;
        // The decoding window (RTTY, CW, SSTV) that fixes the mode while it is open,
        // and its mode for a frequency (owner's request 2026-11-27): set on opening
        // and on every band change, never remembered for the band.
        this.fixedMode = null;
        this.stepSelect = el("tune-step");
        this.atuOn = el("atu-on");
        // VFO A/B and split (stage 5): the selected VFO's letter, the other VFO below.
        this.vfoName = el("vfo-name");
        this.vfoOther = el("vfo-other");
        this.vfoSwitch = el("vfo-switch");
        this.splitOn = el("split-on");
        this.splitBadge = el("split-badge");
        this.vfo = null;
        this.otherHz = null;
        this.split = false;
        this.transmitting = false; // any transmission of the station, as the server tells it
        // Preamplifier / attenuator: "off", "pre" or "att" ("" until the radio answers).
        this.frontEnd = el("front-end");
        this.frontEndBadge = el("front-end-badge");
        this.agc = el("agc");
        this.agcBadge = el("agc-badge");
        this.rfGain = el("rf-gain-input");
        this.rfGainShown = null;
        this.rfGainInfo = el("rf-gain");
        this.sMeter = el("s-meter");
        this.sMeterText = el("s-meter-text");
        this.sMeterBar = el("s-meter-bar");
        this.nbOn = el("nb-on");
        // One choice for the whole station, kept on the server (D64 point 7).
        this.speakerMute = el("speaker-mute");
        this.speakerMuted = false;
        this.nbLevel = el("nb-level");
        this.nbBadge = el("nb-badge");
        // Tuner state above the waterfall: on, off, or unknown until the radio answers.
        this.atuBadge = el("atu-badge");
        this.atuTune = el("atu-tune");
        this.txBar = el("tx-bar");
        this.txWarning = el("tx-warning");
        this.txSuspect = el("tx-suspect");
        this.power = el("power");
        // Setting the RF power (D44): enabled when the server has safety.max_rf_power_w.
        this.powerInput = el("power-input");
        // Watts the radio reported last, and watts sent since; neither is sent again.
        this.powerShown = null;
        this.powerSent = null;
        this.powerSet = el("power-set");
        this.swrWarning = el("swr-warning");
        this.lastAlc = null; // display, level; while transmitting
        // The last S-meter reading: shown again when a transmission ends, since the
        // server sends one only when it changes (it stayed "TX" with a steady signal).
        this.lastSMeter = null;
        // Set by Connection: sends a request to the server.
        this.send = () => { };
        // The CW skimmer (D62): a narrow receive filter around an audio tone; the
        // filter from before is kept for restoreWide. Only in the sideband modes.
        // Per mode: a mode change with the window open keeps the other mode's
        // filter from before too (review 2026-11-30, A3). The narrow one is never
        // saved: a page reloaded with it came back with it for good (2026-12-31).
        this.beforeNarrow = {};
        // A click or tap on the waterfall or scale: FT8/FT4 may take it (the TX
        // tone) while it runs; otherwise the radio is tuned there.
        this.onClickHz = null;
        // A band chosen on the page (list, Alt + arrows): true when FT8/FT4 reception
        // took it over (owner's report 2026-11-15: the radio went to the band's last
        // frequency and mode, and the FT8 window stayed on the old band).
        this.onBandChange = null;
        // Whether FT8/FT4 reception runs (set by its window).
        this.digitalActive = () => false;
        // A mode asked for by the page (a DX cluster spot): sent, and noted as the
        // one coming, so a window closing at the same moment does not override it.
        this.modeRequests = 0;
        // The mode on the band of the radio's frequency now.
        // A mode set for something other than voice on the band the radio is on:
        // not remembered as the band's mode (a DX cluster spot of another digital
        // mode). Called after the retune, so the band is the new one.
        this.unkeptMode = null;
        // Ctrl + Z (owner's request 2027-01-01): the frequency the radio stood on
        // before, and its mode; a decoding window keeps its own (tune-history.ts).
        this.history = new TuneHistory();
        // The run of Seek that tunes now (set by its class).
        this.seekRun = () => null;
        // What the radio reported last, to put the controls back when a change is
        // not sent (the FT8 band scan goes on, owner's decision 2026-11-27).
        this.reportedHz = null;
        this.reported = { atu: null, nb: null, agc: "", frontEnd: "" };
        // Without safety.max_rf_power_w the server refuses to set the power.
        // The installation's limit (safety.max_rf_power_w), null when none is set.
        this.powerLimitW = null;
        // USB/LSB on the radio (owner's request 2026-11-14), and CW, CW-R, AM or FM
        // (2026-12-26): the DE-19 carries audio only in U-D/L-D, so the page asks
        // whether the radio's own microphone and speaker will be used (keep the mode)
        // or this computer (switch to U-D/L-D). Asked once for a mode, until the
        // radio has been in another one.
        this.ssbDialog = el("ssb-dialog");
        this.ssbAnswered = null;
        // The receive passband (relative to the dial, Hz) and mode, for the audio filter.
        this.onPassband = () => { };
        // Called when the radio's frequency changes (the audio buffer is flushed).
        this.onRetune = () => { };
        // Further listeners of a retune, kept whatever replaces onRetune.
        this.retuneListeners = [];
        // Called when the server refuses audio (another browser listens, no card).
        this.onAudioRefused = () => { };
        view.onTune = (hz) => this.tune(hz);
        el("ssb-computer").addEventListener("click", () => this.answerSsb(true));
        el("ssb-radio").addEventListener("click", () => this.answerSsb(false));
        // Escape keeps the mode, as "The radio's own".
        this.ssbDialog.addEventListener("cancel", () => {
            this.ssbAnswered = this.currentMode;
        });
        this.bandSelect.add(new Option("—", ""));
        this.bandSelect.options[0].hidden = true; // shown when outside every band
        for (const [name] of BANDS)
            this.bandSelect.add(new Option(name, name));
        this.bandSelect.addEventListener("change", () => {
            this.goToBand(this.bandSelect.value);
            this.bandSelect.blur();
        });
        for (const mode of MODES)
            this.modeSelect.add(new Option(mode, mode));
        this.modeSelect.value = "";
        this.modeSelect.addEventListener("change", () => {
            if (this.modeSelect.value !== "")
                this.send("set_mode", { mode: this.modeSelect.value });
        });
        const showFrequency = () => {
            const hz = this.view.radioHz;
            if (hz !== null)
                this.freqInput.value = formatFrequency(hz, this.freqUnit);
        };
        onEnter(this.freqInput, () => {
            const hz = parseFrequency(this.freqInput.value, this.freqUnit);
            if (hz === null) {
                this.showError(`invalid frequency (${this.freqUnit}, e.g. ${frequencyExample(this.freqUnit)})`);
                return false;
            }
            this.setFrequency(hz);
            return true;
        }, showFrequency);
        this.freqUnitSelect.replaceChildren(...FREQ_UNITS.map((unit) => new Option(unit, unit)));
        this.freqUnitSelect.value = freqUnit(loadSetting(FREQ_UNIT_KEY));
        this.freqUnitSelect.addEventListener("change", () => {
            saveSetting(FREQ_UNIT_KEY, this.freqUnit);
            showFrequency(); // the same frequency in the new unit
        });
        this.stepSelect.value = loadSetting(STEP_KEY) ?? "auto";
        this.stepSelect.addEventListener("change", () => saveSetting(STEP_KEY, this.stepSelect.value));
        el("tune-down").addEventListener("click", () => this.tuneBy(-1, null));
        el("tune-up").addEventListener("click", () => this.tuneBy(1, null));
        this.atuOn.addEventListener("change", () => this.send("set_atu", { on: this.atuOn.checked }));
        this.vfoSwitch.addEventListener("click", () => {
            if (this.vfo !== null)
                this.send("set_vfo", { vfo: this.vfo === "A" ? "B" : "A" });
        });
        this.splitOn.addEventListener("change", () => this.send("set_split", { on: this.splitOn.checked }));
        // Typed values are sent on Enter only (owner's request); Escape or leaving the
        // field without Enter puts back what the radio reports.
        onEnter(this.rfGain, () => {
            const percent = Number(this.rfGain.value.trim());
            if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
                this.showError("RF gain in whole percent, 1 to 100");
                return false;
            }
            if (percent !== this.rfGainShown)
                this.send("set_rf_gain", { percent });
            return true;
        }, () => {
            this.rfGain.value = this.rfGainShown === null ? "" : String(this.rfGainShown);
        });
        this.speakerMute.addEventListener("change", () => this.send("set_speaker_mute", { on: this.speakerMute.checked }));
        this.nbOn.addEventListener("change", () => this.send("set_nb", { on: this.nbOn.checked }));
        this.nbLevel.addEventListener("change", () => {
            if (this.nbLevel.value !== "")
                this.send("set_nb", { level: Number(this.nbLevel.value) });
        });
        this.agc.addEventListener("change", () => {
            if (this.agc.value !== "")
                this.send("set_agc", { agc: this.agc.value });
        });
        this.frontEnd.addEventListener("change", () => {
            if (this.frontEnd.value !== "")
                this.send("set_front_end", { state: this.frontEnd.value });
        });
        // The power is set on Enter only; the value the radio has is not sent again.
        onEnter(this.powerInput, () => {
            const watts = Number(this.powerInput.value.trim().replace(",", "."));
            if (!Number.isInteger(watts) || watts < 1 || watts > Number(this.powerInput.max)) {
                this.showError(`power in whole watts, 1 to ${this.powerInput.max} W`);
                return false;
            }
            if (watts === this.powerShown || watts === this.powerSent)
                return true;
            this.powerSent = watts;
            this.send("set_rf_power", { watts });
            return true;
        }, () => {
            this.powerInput.value = this.powerShown === null ? "" : String(this.powerShown);
        });
        // Tuning transmits a carrier the guard cannot stop (decisions.md D43): ask first.
        this.atuTune.addEventListener("click", () => {
            // During an FT8 band scan it only stops the scan (review 2026-11-30, B1).
            if (scanGate.running()) {
                scanGate.stopForTx("antenna tuning");
                return;
            }
            const where = this.frequency.textContent ?? "the current frequency";
            if (window.confirm(`Tune: the radio will transmit a carrier on ${where} (1–1.5 s with a matched antenna, about 10 s with a poor one) and the tuning cannot be stopped. Tune?`)) {
                this.send("atu_tune");
            }
        });
        for (const field of [this.filterLow, this.filterHigh]) {
            numberField(field, () => this.setFromSliders(field));
        }
        el("filter-reset").addEventListener("click", () => {
            if (this.currentMode !== null) {
                delete this.overrides[this.currentMode];
                delete this.beforeNarrow[this.currentMode]; // also after the CW window narrowed it
            }
            saveOverrides(keptOverrides(this.overrides, this.beforeNarrow));
            this.updatePassband();
        });
    }
    narrowTo(audioHz, widthHz) {
        const mode = this.currentMode;
        const below = mode === "LSB" || mode === "L-D";
        const above = mode === "USB" || mode === "U-D";
        if (mode === null || (!below && !above))
            return false;
        if (!(mode in this.beforeNarrow))
            this.beforeNarrow[mode] = this.overrides[mode] ?? null;
        const low = Math.max(50, Math.round(audioHz - widthHz / 2));
        const high = low + Math.round(widthHz);
        this.overrides[mode] = below ? [-high, -low] : [low, high];
        saveOverrides(keptOverrides(this.overrides, this.beforeNarrow));
        this.updatePassband();
        return true;
    }
    // A new width for the narrow filter, around its present centre; false when
    // the filter is not narrowed (nothing to change).
    renarrow(widthHz) {
        const mode = this.currentMode;
        const band = mode === null ? undefined : this.overrides[mode];
        if (mode === null || !(mode in this.beforeNarrow) || band === undefined)
            return false;
        const centre = Math.abs(band[0] + band[1]) / 2;
        return this.narrowTo(centre, widthHz);
    }
    restoreWide() {
        const before = this.beforeNarrow;
        if (Object.keys(before).length === 0)
            return;
        for (const [mode, band] of Object.entries(before)) {
            if (band === null)
                delete this.overrides[mode];
            else
                this.overrides[mode] = band;
        }
        this.beforeNarrow = {};
        saveOverrides(keptOverrides(this.overrides, this.beforeNarrow));
        this.updatePassband();
    }
    // A click on the receive audio spectrum: passband.ts.
    setAudioEdge(edge, audioHz) {
        const mode = this.currentMode;
        const band = this.passbandHz;
        if (band === null || mode === null)
            return;
        const next = passbandWithEdge(mode, band, edge, audioHz);
        if (next === null)
            return;
        this.overrides[mode] = next;
        saveOverrides(keptOverrides(this.overrides, this.beforeNarrow));
        this.updatePassband();
    }
    setFromSliders(moved) {
        if (this.currentMode === null)
            return;
        let low = Number(this.filterLow.value);
        let high = Number(this.filterHigh.value);
        if (low >= high) {
            if (moved === this.filterLow)
                high = low + 50;
            else
                low = high - 50;
        }
        this.overrides[this.currentMode] = [low, high];
        saveOverrides(keptOverrides(this.overrides, this.beforeNarrow));
        this.updatePassband();
    }
    // Tuning grid: chosen, or 10 Hz in CW and 100 Hz in the other modes.
    step() {
        const chosen = Number(this.stepSelect.value);
        if (chosen > 0)
            return chosen;
        return this.currentMode === "CW" || this.currentMode === "CW-R" ? 10 : 100;
    }
    tune(hz) {
        if (this.onClickHz?.(hz) === true)
            return;
        const step = this.step();
        this.setFrequency(Math.round(hz / step) * step);
    }
    // A band: the last frequency used on it in this browser, or its middle.
    goToBand(name) {
        const band = BANDS.find(([n]) => n === name);
        if (band === undefined)
            return;
        if (this.onBandChange?.(name) === true)
            return; // FT8/FT4 moves to its dial there
        const [, low, high] = band;
        const middle = Math.round((low + high) / 2 / 1000) * 1000;
        // A decoding window sets its own mode there; else the band's mode, also
        // when the band is the one the radio is on.
        this.setFrequency(this.bandMemory[name] ?? middle, { always: true });
    }
    // A decoding window opens: its mode now, and on every band change until it
    // closes. A window opened while another one was open takes over.
    enterFixedMode(owner, modeFor) {
        this.fixedMode = { owner, modeFor };
        const hz = this.view.radioHz;
        if (hz !== null)
            this.applyFixedMode(hz);
    }
    // The window closes: back to the voice mode remembered for the band, unless
    // another decoding window opened at once (it sets its own mode). Readings of
    // the window's mode meanwhile are not remembered (awaitedMode).
    leaveFixedMode(owner) {
        if (this.fixedMode?.owner !== owner)
            return;
        this.fixedMode = null;
        const requests = this.modeRequests;
        queueMicrotask(() => {
            const hz = this.view.radioHz;
            // Nor when a mode was asked for meanwhile (a DX cluster spot sets its own).
            if (this.fixedMode !== null || hz === null || this.modeRequests !== requests)
                return;
            const mode = this.voiceModeFor(hz);
            if (mode === this.currentMode)
                return;
            this.awaitedMode = { mode, since: performance.now() };
            this.send("set_mode", { mode });
        });
    }
    applyFixedMode(hz) {
        if (this.fixedMode === null)
            return;
        const mode = this.fixedMode.modeFor(hz);
        if (mode === this.intendedMode)
            return;
        this.awaitedMode = { mode, since: performance.now() };
        this.send("set_mode", { mode });
    }
    requestMode(mode) {
        this.modeRequests++;
        this.awaitedMode = { mode, since: performance.now() };
        this.send("set_mode", { mode });
    }
    // The mode the radio is in, or the one just sent to it (FT8/FT4 notes it as
    // the mode to come back to).
    get intendedMode() {
        const awaited = this.awaitedMode;
        const pending = awaited !== null && performance.now() - awaited.since < BAND_MODE_SETTLE_MS;
        return pending ? awaited.mode : this.currentMode;
    }
    keepModeUnremembered(mode) {
        const hz = this.view.radioHz;
        this.unkeptMode = hz === null ? null : { band: bandOf(hz), mode };
    }
    rememberMode(mode) {
        const hz = this.view.radioHz;
        if (hz === null || !BAND_MEMORY_MODES.has(mode))
            return;
        const awaited = this.awaitedMode;
        if (awaited !== null) {
            if (mode !== awaited.mode && performance.now() - awaited.since < BAND_MODE_SETTLE_MS)
                return;
            this.awaitedMode = null;
        }
        // Not the U-D of a spot of another digital mode (owner's request
        // 2026-12-05: a WSPR spot left 80 m in U-D), while the radio stays in it
        // on that band.
        if (stillUnkept(this.unkeptMode, hz, mode))
            return;
        this.unkeptMode = null;
        // Not FT8/FT4's U-D (owner's request 2026-11-16: after FT8 the next voice
        // QSO on 80 or 40 m came back in U-D): not while its reception runs, and
        // not U-D on one of its dial frequencies (readings around Start and Stop).
        if (this.digitalActive() || this.fixedMode !== null)
            return; // a decoding window's mode
        if (mode === "U-D" && Object.values(DIAL_HZ).some((dials) => Object.values(dials).includes(hz)))
            return;
        const band = BANDS.find(([, low, high]) => hz >= low && hz <= high);
        if (band === undefined || this.bandModes[band[0]] === mode)
            return;
        this.bandModes[band[0]] = mode;
        saveSetting(bandSetting(BAND_MODES_KEY, band[0]), mode);
    }
    // Keyboard shortcuts (keys.ts): what the controls do, without the controls.
    tuneBy(direction, stepHz) {
        const hz = this.view.radioHz;
        if (hz !== null)
            this.setFrequency(gridStep(hz, stepHz ?? this.step(), direction));
    }
    // `ownMode`: the caller sets the mode itself right after (a spot, a window
    // giving back the mode from before), so the band's mode is not sent.
    tuneTo(hz, ownMode = false) {
        this.setFrequency(hz, { ownMode });
    }
    get tuningStep() {
        return this.step();
    }
    get passbandHz() {
        const mode = this.currentMode;
        return mode === null ? null : (this.overrides[mode] ?? configuredBand(mode, this.passbands));
    }
    bandBy(direction) {
        const hz = this.view.radioHz;
        const band = hz === null ? null : adjacentBand(BANDS, hz, direction);
        if (band !== null)
            this.goToBand(band[0]);
    }
    // The voice mode for `hz` after FT8/FT4: the one remembered for its band
    // (never U-D since #179), or L-D below 10 MHz and U-D above, as on the air.
    voiceModeFor(hz) {
        return voiceMode(hz, this.bandModes);
    }
    get bandName() {
        const hz = this.view.radioHz;
        return hz === null ? null : (BANDS.find(([, low, high]) => hz >= low && hz <= high)?.[0] ?? null);
    }
    noteTuning() {
        const hz = this.view.radioHz;
        if (hz === null)
            return;
        this.history.note(hz, this.currentMode, performance.now(), this.digitalActive() ? "digital" : this.seekRun());
    }
    goBack() {
        if (this.digitalActive()) {
            this.showError("Ctrl + Z is off during FT8/FT4 and JS8 reception and band scans");
            return;
        }
        if (this.transmitting) {
            this.showError("Ctrl + Z: the frequency stays while transmitting");
            return;
        }
        const place = this.history.back(performance.now());
        if (place === null) {
            this.showError("Ctrl + Z: no previous frequency since the page was opened");
            return;
        }
        const mode = this.fixedMode === null ? place.mode : null;
        this.setFrequency(place.hz, { ownMode: mode !== null });
        if (mode !== null && mode !== this.intendedMode)
            this.requestMode(mode);
    }
    setFrontEnd(state) {
        this.send("set_front_end", { state });
    }
    nextAgc() {
        this.send("set_agc", { agc: nextAgc(this.agc.value) });
    }
    toggleNb() {
        this.send("set_nb", { on: !this.nbOn.checked });
    }
    rfGainBy(direction) {
        if (this.rfGainShown !== null)
            this.send("set_rf_gain", { percent: rfGainStep(this.rfGainShown, direction) });
    }
    // The frequency first, then any mode: the radio reports a mode change with
    // the frequency it is on, and the mode is remembered for that band.
    //
    // On a new band (owner's request 2026-12-05, bandmode.ts): a decoding
    // window's mode, else the band's own, however the page tuned there; on the
    // same band the operator may choose another mode. Never for a band change
    // made at the radio itself (AGENTS.md rule 18): that is not tuned here.
    setFrequency(hz, how = {}) {
        const before = this.view.radioHz;
        this.send("set_frequency", { hz });
        this.showFrequency(hz); // at once; radio_state or the answer corrects it
        if (before === null || bandOf(before) !== bandOf(hz))
            this.applyFixedMode(hz);
        const mode = modeForRetune({
            beforeHz: before,
            hz,
            always: how.always ?? false,
            ownMode: how.ownMode ?? false,
            windowOpen: this.fixedMode !== null,
            digital: this.digitalActive(),
            intended: this.intendedMode,
            kept: this.bandModes,
        });
        if (mode === null)
            return;
        this.awaitedMode = { mode, since: performance.now() };
        this.send("set_mode", { mode });
    }
    showError(text) {
        errorBox.show(text);
    }
    // S-meter: S0 (-54 dB from S9) to S9+60 on the bar; the server converts the
    // radio's level with the measured scale (server/smeter.py).
    showSMeter(meter) {
        if (typeof meter.db !== "number")
            return;
        this.lastSMeter = meter;
        if (this.transmitting)
            return; // "TX" or the ALC until the transmission ends
        this.sMeter.title = S_METER_TITLE;
        this.sMeterText.textContent = String(meter.text);
        const fraction = Math.min(1, Math.max(0, (meter.db + 54) / 114));
        this.sMeterBar.style.width = `${(fraction * 100).toFixed(1)}%`;
        this.sMeterBar.classList.toggle("over", meter.db > 0);
    }
    // ALC in transmit, in the S-meter's place: the server reads it only then and
    // sends radio_s_meter again after the transmission.
    showAlc(display, level) {
        this.lastAlc = [display, level];
        this.sMeter.title = `${ALC_TITLE} Level now: ${level}.`;
        this.sMeterText.textContent = `ALC ${display}`;
        this.sMeterBar.style.width = `${((Math.min(ALC_DISPLAY_MAX, Math.max(0, display)) / ALC_DISPLAY_MAX) * 100).toFixed(1)}%`;
        this.sMeterBar.classList.remove("over");
    }
    showTransmitting(active, leased) {
        this.txBar.hidden = !active;
        this.transmitting = active;
        this.renderVfo();
        // In transmit the server does not read the S-meter. The ALC is sent only
        // when it changes: a steady one (an FT8 tone, the ALC at its end) may have
        // come before this event and must stay shown.
        if (active && this.lastAlc !== null) {
            this.showAlc(...this.lastAlc);
        }
        else if (active) {
            this.sMeterText.textContent = "TX";
            this.sMeterBar.style.width = "0";
        }
        else {
            this.lastAlc = null; // the server sends the ALC again in the next transmission
            if (this.lastSMeter !== null)
                this.showSMeter(this.lastSMeter);
        }
        // Power on the radio's meter without a lease from us: microphone PTT, TUNE or VOX.
        this.txWarning.hidden = !(active && !leased);
    }
    // The radio's power setting in whole watts, as last reported (null until then).
    get powerWatts() {
        return this.powerShown;
    }
    // The radio's power setting (14 0A) in watts. The power meter is not shown:
    // on the G90 it ends its scale at about 3 W; it only tells that the radio emits.
    showPower(power) {
        const watts = power.setting_watts;
        // Whole watts, as the radio sets and shows them (measured, D44).
        this.power.textContent = `Power: ${typeof watts === "number" ? Math.round(watts) : "—"} W`;
        if (typeof watts === "number") {
            this.powerShown = Math.round(watts);
            this.powerSent = null; // the radio answered: the same value may be sent again
            if (document.activeElement !== this.powerInput) {
                this.powerInput.value = String(this.powerShown);
            }
        }
        // No SWR scale: the G90's meter ends it at about SWR 2 (measured).
        this.swrWarning.hidden = power.swr_high !== true;
    }
    // In split the radio transmits on the other VFO (measured): shown in orange as "TX".
    showVfo(message) {
        const vfo = String(message.vfo);
        const other = vfo === "A" ? "B" : "A";
        this.vfo = vfo;
        this.history.select(vfo, performance.now());
        this.vfoSwitch.textContent = `${vfo}>${other}`;
        if (typeof message.other_hz === "number")
            this.otherHz = message.other_hz;
        if (typeof message.split === "boolean") {
            this.split = message.split;
            this.splitOn.checked = this.split;
            this.splitBadge.dataset.state = this.split ? "on" : "off";
            this.splitBadge.title = this.split ? `Split on: transmitting on VFO ${other}` : "Split off";
        }
        this.renderVfo();
    }
    // The two frequency lines. In split, while the radio transmits, they change
    // places: the top line shows where the radio transmits (owner's request).
    renderVfo() {
        if (this.vfo === null)
            return;
        const mhz = (hz) => (hz === null ? "—" : `${(hz / 1e6).toFixed(6)} MHz`);
        const other = this.vfo === "A" ? "B" : "A";
        const swapped = this.split && this.transmitting;
        this.vfoName.textContent = swapped ? other : this.vfo;
        this.frequency.textContent = mhz(swapped ? this.otherHz : this.view.radioHz);
        this.frequency.classList.toggle("split-tx", swapped);
        if (swapped) {
            this.vfoOther.textContent = `RX ${this.vfo} ${mhz(this.view.radioHz)}`;
            this.vfoOther.title = `Split: the radio receives here, on VFO ${this.vfo}, and transmits on the line above`;
        }
        else {
            this.vfoOther.textContent = `${this.split ? "TX " : ""}${other} ${mhz(this.otherHz)}`;
            this.vfoOther.title = this.split
                ? `Split: the radio transmits here, on VFO ${other}, in that VFO's mode`
                : `The other VFO (${other})`;
        }
        this.vfoOther.classList.toggle("split", this.split && !swapped);
    }
    get reportedFrequencyHz() {
        return this.reportedHz;
    }
    revertControls() {
        if (this.reportedHz !== null && this.view.radioHz !== this.reportedHz)
            this.showFrequency(this.reportedHz);
        const r = this.reported;
        if (r.atu !== null)
            this.atuOn.checked = r.atu;
        if (r.nb !== null) {
            this.nbOn.checked = r.nb[0];
            this.nbLevel.value = Number.isInteger(r.nb[1]) ? String(r.nb[1]) : "";
        }
        this.agc.value = r.agc;
        this.frontEnd.value = r.frontEnd;
        this.rfGain.value = this.rfGainShown === null ? "" : String(this.rfGainShown);
        this.powerInput.value = this.powerShown === null ? "" : String(this.powerShown);
        this.modeSelect.value = this.currentMode ?? "";
        this.splitOn.checked = this.split;
        this.speakerMute.checked = this.speakerMuted;
    }
    showSpeakerMute(muted) {
        this.speakerMuted = muted;
        this.speakerMute.checked = muted;
        this.speakerMute.disabled = false;
    }
    showAtu(on) {
        this.reported.atu = on;
        this.atuOn.checked = on;
        this.atuBadge.dataset.state = on ? "on" : "off";
        this.atuBadge.title = on ? "Antenna tuner on" : "Antenna tuner off";
    }
    showRfGain(percent) {
        this.rfGainShown = percent;
        this.rfGainInfo.textContent = `RF gain: ${percent} %`;
        if (document.activeElement !== this.rfGain)
            this.rfGain.value = String(percent);
    }
    showNb(on, level) {
        this.reported.nb = [on, level];
        this.nbOn.checked = on;
        this.nbLevel.value = Number.isInteger(level) ? String(level) : "";
        this.nbBadge.dataset.state = on ? "on" : "off";
        this.nbBadge.title = `Noise blanker ${on ? "on" : "off"}, level ${level}`;
    }
    // As on the radio's display: AGC-F, AGC-S, AGC-A; AGC-- when off.
    showAgc(agc) {
        this.reported.agc = agc;
        this.agc.value = agc;
        const letters = { fast: "F", slow: "S", auto: "A", off: "-" };
        const letter = letters[agc];
        this.agcBadge.dataset.state = letter === undefined ? "unknown" : agc === "off" ? "off" : "on";
        this.agcBadge.textContent = letter === undefined ? "AGC" : `AGC-${letter}`;
        this.agcBadge.title = letter === undefined ? "AGC: state unknown" : `AGC ${agc}`;
    }
    // RF gain in %, as the radio reported it (null before it did).
    get rfGainPercent() {
        return this.rfGainShown;
    }
    // PRE, ATT or neither, as the radio reported it ("" before it did).
    get frontEndState() {
        return this.reported.frontEnd;
    }
    showFrontEnd(state) {
        this.reported.frontEnd = state;
        this.frontEnd.value = state;
        const badge = this.frontEndBadge;
        badge.dataset.state = state === "pre" || state === "att" ? "on" : "off";
        badge.textContent = state === "pre" ? "PRE" : state === "att" ? "ATT" : "P/A";
        badge.title =
            state === "pre"
                ? "Preamp on"
                : state === "att"
                    ? "Attenuator on (−12 dB)"
                    : "Preamp and attenuator off";
    }
    showPowerLimit(limit) {
        const allowed = typeof limit === "number";
        this.powerLimitW = allowed ? limit : null;
        this.powerInput.disabled = !allowed;
        if (allowed)
            this.powerInput.max = String(limit);
        this.powerSet.title = allowed
            ? `Transmit power set in the radio (1–${limit} W, not while transmitting)`
            : "Setting the power is off: no safety.max_rf_power_w in the server configuration";
    }
    handle(message) {
        if (message.event === "radio_transmitting") {
            this.showTransmitting(message.active === true, message.leased === true);
            return;
        }
        if (message.event === "radio_silent") {
            this.showSilent(message.silent === true);
            return;
        }
        if (message.event === "radio_tx_suspected") {
            this.txSuspect.hidden = message.active !== true;
            return;
        }
        if (message.event === "radio_vfo") {
            this.showVfo(message);
            return;
        }
        if (message.event === "radio_atu") {
            this.showAtu(message.on === true);
            return;
        }
        if (message.event === "radio_alc") {
            this.showAlc(Number(message.display), Number(message.level));
            return;
        }
        if (message.event === "radio_s_meter") {
            this.showSMeter(message);
            return;
        }
        if (message.event === "radio_rf_gain") {
            this.showRfGain(Number(message.rf_gain));
            return;
        }
        if (message.event === "radio_nb") {
            this.showNb(message.nb_on === true, Number(message.nb_level));
            return;
        }
        if (message.event === "radio_agc") {
            this.showAgc(String(message.agc ?? ""));
            return;
        }
        if (message.event === "radio_front_end") {
            this.showFrontEnd(String(message.front_end ?? ""));
            return;
        }
        if (message.event === "radio_power") {
            this.showPower(message);
            return;
        }
        if ("max_rf_power_w" in message)
            this.showPowerLimit(message.max_rf_power_w);
        if (typeof message.setting_watts === "number")
            this.showPower(message); // set_rf_power answer
        const power = message.power;
        if (power !== undefined && power !== null) {
            this.showPower(power);
            const leased = message.tx_active === true;
            this.showTransmitting(power.transmitting === true || leased, leased);
        }
        if (typeof message.hz === "number") {
            this.reportedHz = message.hz;
            this.showFrequency(message.hz);
        }
        if (typeof message.mode === "string")
            this.showMode(message.mode);
        if (typeof message.on === "boolean")
            this.showAtu(message.on); // get_atu answer
        // The status and get_speaker_mute answers, and the event.
        if (typeof message.speaker_muted === "boolean")
            this.showSpeakerMute(message.speaker_muted);
        if (typeof message.vfo === "string")
            this.showVfo(message); // get_vfo, set_vfo, set_split
        if (typeof message.front_end === "string")
            this.showFrontEnd(message.front_end);
        if (typeof message.agc === "string")
            this.showAgc(message.agc);
        if (typeof message.nb_on === "boolean")
            this.showNb(message.nb_on, Number(message.nb_level));
        if (typeof message.rf_gain === "number")
            this.showRfGain(message.rf_gain);
        const sMeter = message.s_meter;
        if (sMeter !== undefined && sMeter !== null)
            this.showSMeter(sMeter); // get_s_meter answer
        if ("iq" in message)
            this.showIq(message.iq ?? null); // the status answer
        if ("hardware_checklist" in message)
            this.showChecklist(message.hardware_checklist);
        if (typeof message.radio_silent === "boolean")
            this.showSilent(message.radio_silent);
        // Said by the bar with its button, not by a message for every question.
        if (message.error === "radio_silent")
            return;
        // waterfall_subscribe without an I/Q input: the status answer tells it.
        if (message.error === "iq_unavailable")
            return;
        if (message.error === "audio_busy" || message.error === "audio_unavailable") {
            this.onAudioRefused(String(message.message ?? message.error));
            return;
        }
        if (message.ok === false) {
            // A refused change is also read back (Connection.readAgain).
            this.showError(String(message.message ?? message.error ?? "error"));
        }
    }
    // The radio does not answer and is not asked until the operator's click (D74).
    showSilent(silent) {
        el("radio-silent").hidden = !silent;
    }
    // The hardware checklist (sudo remoteg90ctl setup) not done or skipped for
    // this radio: a warning that stays up (owner's decision 2026-11-11).
    showChecklist(state) {
        const box = el("checklist-warning");
        const checklist = state;
        if (checklist === null || checklist.result === "passed") {
            box.hidden = true;
            return;
        }
        box.hidden = false;
        box.textContent =
            checklist.result === "skipped"
                ? `Hardware checklist skipped (${(checklist.skipped ?? []).join(", ")}): check the radio and run sudo remoteg90ctl setup`
                : "Hardware checklist not done for this radio: run sudo remoteg90ctl setup on the server";
    }
    // No I/Q input: the scale only. An input that does not run: why, over the
    // waterfall, and the status asked again until it runs.
    showIq(iq) {
        const off = iq === null || iq.source === "none";
        this.view.setScaleOnly(off ? (iq?.sample_rate ?? SCALE_ONLY_SPAN_HZ) : null);
        const failing = !off && iq.running !== true;
        this.view.showIqError(failing ? `I/Q: ${iq.error ?? "off"}` : null);
        if (failing && this.iqRetry === undefined) {
            this.iqRetry = window.setTimeout(() => {
                this.iqRetry = undefined;
                this.send("status");
            }, IQ_RETRY_MS);
        }
        if (iq === null)
            return;
        if (typeof iq.line_rate === "number")
            showSpeedLabels(iq.line_rate);
        this.passbands = iq.passband_hz ?? {};
        this.updatePassband();
    }
    askSsb(mode) {
        const computer = computerAudioMode(mode, this.view.radioHz);
        if (computer === null) {
            this.ssbAnswered = null;
            if (this.ssbDialog.open)
                this.ssbDialog.close();
            return;
        }
        if (this.ssbAnswered === mode || this.transmitting)
            return;
        // Opened, or still open: the texts follow the mode read now (USB may have
        // become LSB meanwhile), and the buttons act on the mode at their click.
        el("ssb-title").textContent = `The radio is in ${mode}`;
        el("ssb-computer").textContent = `This computer (switch to ${computer})`;
        el("ssb-carrier").hidden = !carrierWhenKeyed(mode);
        if (!this.ssbDialog.open)
            this.ssbDialog.showModal();
    }
    // The answer holds for the mode it was given in (also "This computer": the
    // radio has not switched yet, or refused — the error shows then, and the
    // dialog does not come back with every reading).
    answerSsb(computer) {
        const mode = this.currentMode;
        this.ssbDialog.close();
        const target = mode === null ? null : computerAudioMode(mode, this.view.radioHz);
        if (target === null)
            return;
        this.ssbAnswered = mode;
        if (computer)
            this.send("set_mode", { mode: target });
    }
    showMode(mode) {
        this.currentMode = mode;
        this.noteTuning();
        this.rememberMode(mode);
        this.askSsb(mode);
        this.mode.textContent = mode;
        if (document.activeElement !== this.modeSelect)
            this.modeSelect.value = mode;
        this.updatePassband();
    }
    updatePassband() {
        const mode = this.currentMode;
        const band = mode === null
            ? null
            : (this.overrides[mode] ?? configuredBand(mode, this.passbands));
        this.view.passband = band;
        this.onPassband(band, mode);
        this.filterControls.hidden = mode === null;
        if (band !== null) {
            if (document.activeElement !== this.filterLow)
                this.filterLow.value = String(band[0]);
            if (document.activeElement !== this.filterHigh)
                this.filterHigh.value = String(band[1]);
            this.filterValue.textContent = "Hz";
        }
        else {
            this.filterValue.textContent = "none";
        }
    }
    refreshPassband() {
        this.updatePassband();
    }
    showFrequency(hz) {
        if (this.view.radioHz !== null && this.view.radioHz !== hz) {
            this.onRetune();
            for (const listener of this.retuneListeners)
                listener();
        }
        this.view.radioHz = hz;
        this.noteTuning();
        this.frequency.textContent = `${(hz / 1e6).toFixed(6)} MHz`;
        const band = BANDS.find(([, low, high]) => hz >= low && hz <= high);
        if (band !== undefined && this.bandMemory[band[0]] !== hz) {
            this.bandMemory[band[0]] = hz; // the last frequency on this band
            saveSetting(bandSetting(BAND_MEMORY_KEY, band[0]), String(hz));
        }
        if (document.activeElement !== this.bandSelect)
            this.bandSelect.value = band?.[0] ?? "";
        this.renderVfo();
        if (document.activeElement !== this.freqInput)
            this.freqInput.value = formatFrequency(hz, this.freqUnit);
        // The open question names L-D or U-D by the frequency.
        if (this.ssbDialog.open && this.currentMode !== null)
            this.askSsb(this.currentMode);
    }
    get freqUnit() {
        return freqUnit(this.freqUnitSelect.value);
    }
}
const OVERRIDES_KEY = "remoteg90ctl.passband";
const STEP_KEY = "remoteg90ctl.tuneStep";
const FREQ_UNIT_KEY = "remoteg90ctl.freqUnit"; // MHz, kHz or Hz in the frequency field
const S_METER_TITLE = "The radio's S-meter (CI-V 15 02), read every 0.5 s in receive";
const ALC_DISPLAY_MAX = 82; // the radio's display ends there (measured)
const ALC_TITLE = "ALC (CI-V 15 13), read every 0.5 s while transmitting, as the number on the radio's display " +
    "(converted from the radio's level 0-255 with points measured on a steady sound: " +
    "7 → 5-6, 40 → 30, 95 → 82; the display ends at about 82). " +
    "With speech it can differ from the display: the reading is one instant every 0.5 s.";
// Pause after the last keystroke in the power field before it is sent.
const SPEED_KEY = "remoteg90ctl.waterfallSpeed";
const LEVELS_KEY = "remoteg90ctl.waterfallLevels";
const PAUSE_TX_KEY = "remoteg90ctl.waterfallPauseTx";
// 3.8 dB: nearly half the data, no difference seen at the station (owner's
// decision 2026-12-20).
const DEFAULT_LEVELS = "8";
const VIEW_REST_MS = 400;
// Connection dot: one blink per second for every KBPS_PER_HZ kbit/s received,
// kept between a slow pulse and three blinks a second, the most WCAG allows.
const KBPS_PER_HZ = 100;
const BLINK_MIN_HZ = 0.5;
const BLINK_MAX_HZ = 3;
// Lines merged into one sent line per speed (server/waterfall.py SPEEDS).
const SPEED_MERGE = { fast: 1, medium: 2, slow: 4, slower: 10, slowest: 20 };
// Why a transmission ended (tx_ended): the server's own words when it sends
// them (the power above the limit, D44), else the reason's code.
function endReason(message) {
    return typeof message.message === "string" ? message.message : String(message.reason);
}
// Speed options as lines per second, from the server's iq.line_rate.
function showSpeedLabels(lineRate) {
    for (const option of Array.from(el("waterfall-speed").options)) {
        const merge = SPEED_MERGE[option.value];
        if (merge === undefined)
            continue;
        const rate = lineRate / merge;
        const text = Number.isInteger(rate) ? String(rate) : rate.toFixed(1);
        option.text = `${text} ${rate === 1 ? "line" : "lines"}/s`;
    }
}
// Page settings live on the account (decisions.md D48 part C): loaded once
// after login, before the controls are built, and saved a moment after a change.
const SETTINGS_PREFIX = "remoteg90ctl.";
const SETTINGS_SAVE_MS = 1000;
const settings = new Map();
let settingsTimer;
function loadSetting(key) {
    return settings.get(key) ?? null;
}
// A typed field: `apply` runs on Enter (false keeps the field for a correction);
// Escape or leaving the field without a valid Enter calls `restore`.
// On a phone the keyboard often has no Enter for a number (iOS) or moves on
// to the next field ("Next" on Android) without one, so a value typed after a
// touch is set when the field is left, if it changed (owner's report
// 2026-11-16: power and RF gain went back to the old value). With a mouse or
// keyboard: Enter only, as before; leaving the field restores.
function onEnter(input, apply, restore) {
    let applied = false;
    let touched = false;
    let before = "";
    input.addEventListener("pointerdown", (e) => (touched = e.pointerType !== "mouse"));
    input.addEventListener("focus", () => {
        applied = false;
        before = input.value;
    });
    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && apply()) {
            applied = true;
            input.blur();
        }
        else if (e.key === "Escape") {
            touched = false;
            input.blur();
        }
    });
    input.addEventListener("blur", () => {
        if (!applied && touched && input.value !== before && apply())
            return;
        if (!applied)
            restore();
    });
}
// One setting per band (owner's request 2026-12-05): two devices of one
// account each save only the bands they changed, not the other's too. The
// single setting of before (all bands in one) is read for the bands without
// their own yet.
function bandSetting(key, band) {
    return `${key}.${band}`;
}
function oldBandSettings(key) {
    try {
        const stored = JSON.parse(loadSetting(key) ?? "{}");
        return typeof stored === "object" && stored !== null ? stored : {};
    }
    catch {
        return {};
    }
}
function loadBandMemory() {
    const old = oldBandSettings(BAND_MEMORY_KEY);
    const memory = {};
    for (const [name] of BANDS) {
        const own = loadSetting(bandSetting(BAND_MEMORY_KEY, name));
        const hz = own !== null ? Number(own) : old[name];
        if (typeof hz === "number" && Number.isInteger(hz) && inBandOfAnyRegion(name, hz))
            memory[name] = hz;
    }
    return memory;
}
function loadBandModes() {
    const old = oldBandSettings(BAND_MODES_KEY);
    const modes = {};
    for (const [name] of BANDS) {
        const mode = loadSetting(bandSetting(BAND_MODES_KEY, name)) ?? old[name];
        if (typeof mode === "string" && BAND_MEMORY_MODES.has(mode))
            modes[name] = mode;
    }
    return modes;
}
// Only the settings changed here are sent; the server adds them to the
// account's (owner's request 2026-12-05: two devices of one account no longer
// overwrite each other's settings). Not saved (no connection): sent again with
// the next change.
const unsaved = new Set();
function saveSetting(key, value) {
    if (settings.get(key) === value)
        return;
    settings.set(key, value);
    unsaved.add(key);
    window.clearTimeout(settingsTimer);
    settingsTimer = window.setTimeout(() => void sendSettings(), SETTINGS_SAVE_MS);
}
async function sendSettings() {
    const keys = [...unsaved];
    unsaved.clear();
    const page = Object.fromEntries(keys.map((key) => [key, settings.get(key) ?? ""]));
    const answer = await api("PUT", "/api/settings", { page });
    if (answer.ok !== true)
        for (const key of keys)
            unsaved.add(key);
}
// The page's layout (floating windows, the waterfall's height, the column
// widths) belongs to the browser, not the account: a phone and a computer
// differ (owner's request 2026-11-29). A browser with none of its own starts
// from the layout the account kept before. "" means "the default".
const LAYOUT_PREFIX = "remoteg90ctl-layout.";
function loadLayout(key) {
    try {
        const own = localStorage.getItem(LAYOUT_PREFIX + key);
        if (own !== null)
            return own === "" ? null : own;
    }
    catch {
        // no storage (a private window): the account's layout, not kept
    }
    return loadSetting(key);
}
// This browser's layout, for the settings file.
function layoutSettings() {
    const layout = {};
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const name = localStorage.key(i);
            if (name?.startsWith(LAYOUT_PREFIX))
                layout[name.slice(LAYOUT_PREFIX.length)] = localStorage.getItem(name) ?? "";
        }
    }
    catch {
        // no storage: no layout of its own
    }
    return layout;
}
function saveLayout(key, value) {
    try {
        localStorage.setItem(LAYOUT_PREFIX + key, value ?? "");
    }
    catch {
        // no storage: the layout lasts as long as the page
    }
}
// After login: the account's settings.
async function loadSettings() {
    const answer = await api("GET", "/api/settings");
    const page = (answer.page ?? {});
    for (const [key, value] of Object.entries(page)) {
        if (typeof value === "string")
            settings.set(key, value);
    }
}
// Browser storage may be unavailable (private window, blocked site data):
// the sliders then work for this page only.
function loadOverrides() {
    try {
        const raw = loadSetting(OVERRIDES_KEY);
        return raw === null ? {} : JSON.parse(raw);
    }
    catch {
        return {};
    }
}
function saveOverrides(overrides) {
    saveSetting(OVERRIDES_KEY, JSON.stringify(overrides));
}
const HEIGHT_KEY = "remoteg90ctl.waterfallHeight";
// Drag the handle under the waterfall to change its height; remembered in the
// browser (best effort).
function installResizeHandle() {
    const handle = el("resize-handle");
    const wrap = el("fall-wrap");
    const apply = (px) => {
        const max = window.innerHeight - 200;
        const height = Math.round(Math.min(max, Math.max(60, px)));
        document.documentElement.style.setProperty("--fall-height", `${height}px`);
    };
    const saved = Number(loadLayout(HEIGHT_KEY));
    if (saved > 0)
        apply(saved);
    let startY = 0;
    let startHeight = 0;
    handle.addEventListener("pointerdown", (e) => {
        handle.setPointerCapture(e.pointerId);
        startY = e.clientY;
        startHeight = wrap.getBoundingClientRect().height;
    });
    handle.addEventListener("pointermove", (e) => {
        if (handle.hasPointerCapture(e.pointerId))
            apply(startHeight + e.clientY - startY);
    });
    handle.addEventListener("pointerup", (e) => {
        handle.releasePointerCapture(e.pointerId);
        saveLayout(HEIGHT_KEY, String(Math.round(wrap.getBoundingClientRect().height)));
    });
}
const COLUMNS_KEY = "remoteg90ctl.controlColumns";
const COLUMNS_NO_IQ_KEY = "remoteg90ctl.controlColumnsNoIq";
const COLUMN_BAR_PX = 12;
// The bars between the setting blocks (columns.ts): dragging one changes the
// widths of its two neighbours; a double click restores the defaults. On a
// narrow window the blocks wrap as before and the bars are hidden (style.css).
// Without the I/Q input the waterfall block and the bar after it are hidden
// (body.scale-only) and three columns with their own widths remain.
function installColumnHandles() {
    const controls = el("controls");
    const allBlocks = ["radio-block", "waterfall-settings", "rx-dsp", "tx-dsp"].map((id) => el(id));
    const allBars = Array.from(controls.querySelectorAll(".col-handle"));
    const layout = () => {
        if (!document.body.classList.contains("scale-only")) {
            return { key: COLUMNS_KEY, defaults: DEFAULT_COLUMNS, blocks: allBlocks, bars: allBars };
        }
        return {
            key: COLUMNS_NO_IQ_KEY,
            defaults: DEFAULT_COLUMNS_NO_IQ,
            blocks: allBlocks.filter((b) => b.id !== "waterfall-settings"),
            bars: allBars.filter((b) => b.dataset.bar !== "1"),
        };
    };
    let current = layout();
    let fractions = [];
    const load = () => {
        current = layout();
        fractions = parseColumns(loadLayout(current.key), current.defaults) ?? [...current.defaults];
    };
    const apply = () => {
        controls.style.gridTemplateColumns = columnTemplate(fractions, COLUMN_BAR_PX);
    };
    load();
    apply();
    // The waterfall page learns from the server whether there is an I/Q input.
    new MutationObserver(() => {
        if (layout().key === current.key)
            return;
        load();
        apply();
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    for (const bar of allBars) {
        let startX = 0;
        let widths = null;
        let index = 0;
        bar.addEventListener("pointerdown", (e) => {
            index = current.bars.indexOf(bar);
            if (index < 0)
                return;
            bar.setPointerCapture(e.pointerId);
            bar.classList.add("dragging");
            startX = e.clientX;
            widths = current.blocks.map((b) => b.getBoundingClientRect().width);
        });
        bar.addEventListener("pointermove", (e) => {
            if (widths === null || !bar.hasPointerCapture(e.pointerId))
                return;
            fractions = dragColumns(widths, index, e.clientX - startX, MIN_COLUMN_PX, current.defaults);
            apply();
        });
        const end = (e) => {
            if (widths === null)
                return;
            widths = null;
            bar.classList.remove("dragging");
            if (bar.hasPointerCapture(e.pointerId))
                bar.releasePointerCapture(e.pointerId);
            saveLayout(current.key, JSON.stringify(fractions));
        };
        bar.addEventListener("pointerup", end);
        bar.addEventListener("pointercancel", end);
        bar.addEventListener("dblclick", () => {
            fractions = [...current.defaults];
            apply();
            saveLayout(current.key, JSON.stringify(fractions));
        });
    }
}
function installLevelControls(view) {
    const auto = el("auto-levels");
    const low = el("low-db");
    const high = el("high-db");
    auto.addEventListener("change", () => {
        view.autoLevels = auto.checked;
    });
    const manual = () => {
        auto.checked = false;
        view.autoLevels = false;
        view.setLevels(Number(low.value), Number(high.value));
    };
    numberField(low, manual);
    numberField(high, manual);
    setInterval(() => {
        if (view.autoLevels) {
            const [l, h] = view.levels();
            if (document.activeElement !== low)
                low.value = String(Math.round(l));
            if (document.activeElement !== high)
                high.value = String(Math.round(h));
        }
    }, 500);
}
const SPIKE_KEY = "remoteg90ctl.removeCentreLine";
const COLOURS_KEY = "remoteg90ctl.waterfallColours";
// The waterfall's six colors (owner's requests 2026-12-06 and 2026-12-07), on the account,
// set in their own window opened from the Waterfall block; a change colors the
// new lines, "default" brings back the palette the waterfall always had.
function installColorControl(view) {
    const box = el("colors");
    const inputs = Array.from(box.querySelectorAll("#colors-pickers input[type=color]"));
    const preview = el("colors-preview");
    // null: the default palette, which the fields then show.
    const show = (colours) => {
        inputs.forEach((input, i) => (input.value = (colours ?? DEFAULT_COLOURS)[i]));
        view.palette = buildPalette(colours);
        const ctx = preview.getContext("2d");
        if (ctx === null)
            return;
        const row = new ImageData(256, 1);
        for (let i = 0; i < 256; i++) {
            row.data.set(view.palette.subarray(i * 3, i * 3 + 3), i * 4);
            row.data[i * 4 + 3] = 255;
        }
        ctx.putImageData(row, 0, 0);
    };
    show(parseColours(loadSetting(COLOURS_KEY)));
    const save = (colours) => {
        show(colours);
        saveSetting(COLOURS_KEY, coloursText(colours));
    };
    // A changed field: the six fields become the operator's own colours.
    for (const input of inputs) {
        input.addEventListener("input", () => save(parseColours(coloursText(inputs.map((i) => i.value)))));
    }
    el("colors-default").addEventListener("click", () => save(null));
    el("colors-open").addEventListener("click", () => (box.hidden = !box.hidden));
    el("colors-close").addEventListener("click", () => (box.hidden = true));
}
// "DC fix" (was "remove artefacts"): switching it on starts learning the centre line anew, so
// the remover adapts to the conditions of that moment. Remembered per browser.
function installSpikeControl(view) {
    const toggle = el("remove-artefacts");
    const state = el("artefacts-state");
    const apply = () => {
        if (toggle.checked) {
            const remover = new SpikeRemover();
            remover.reset();
            view.spikeRemover = remover;
        }
        else {
            view.spikeRemover = null;
        }
        saveSetting(SPIKE_KEY, toggle.checked ? "on" : "off");
    };
    toggle.checked = loadSetting(SPIKE_KEY) === "on";
    toggle.addEventListener("change", apply);
    apply();
    setInterval(() => {
        const remover = view.spikeRemover;
        const [mode, help] = remover === null
            ? ["off", "Artefact removal off"]
            : remover.learning
                ? ["learning", "Learning the current conditions (a few seconds)…"]
                : remover.lastWidth > 0
                    ? ["on", "Removing the fixed line in the middle of the waterfall"]
                    : ["idle", "On, but no fixed line to remove now"];
        state.dataset.state = mode;
        state.title = help;
    }, 500);
}
// From this CPU temperature on, the line turns orange (Intel's limit is near 100 °C).
const CPU_HOT_C = 85;
// Below this the disk line turns orange (the machine by the radio has 8 GB).
const DISK_LOW_BYTES = 500 * 1024 * 1024;
const PROCESS_NAMES = {
    server: "server",
    guard: "guard",
    tailscaled: "Tailscale",
};
// Small closable window with CPU and memory of the radio processes. The
// server reads them only while the window is open (system_subscribe); closing
// it unsubscribes, so nothing is monitored.
// "System log": the server's recent log lines (INFO and above), then each new one,
// sent only while the window is open (server/logbuffer.py).
const LOG_LINES_KEPT = 500;
// A text that grows at its end follows it, unless the reader scrolled back:
// only a scroll by the reader stops the following, and scrolling to the end
// starts it again. Its own height changing (a status line wrapping above it,
// the window resized) keeps the end in view; before, it ended the following
// for good (owner's report 2026-12-06). The returned function goes to the end
// after new text, while following.
function followEnd(box) {
    let follow = true;
    const toEnd = () => {
        if (follow)
            box.scrollTop = box.scrollHeight;
    };
    // Scroll events come after the change, our own included: at the end, follow.
    box.addEventListener("scroll", () => {
        if (box.clientHeight > 0)
            follow = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
    });
    new ResizeObserver(toEnd).observe(box);
    return toEnd;
}
class LogWindow {
    constructor() {
        this.box = el("system-log");
        this.list = el("system-log-lines");
        this.toEnd = followEnd(this.list);
        this.open = false;
        this.send = () => { };
        el("system-log-open").addEventListener("click", () => this.setOpen(!this.open));
        el("system-log-close").addEventListener("click", () => this.setOpen(false));
    }
    setOpen(open) {
        this.open = open;
        this.box.hidden = !open;
        this.list.replaceChildren();
        this.send(open ? "log_subscribe" : "log_unsubscribe");
    }
    // After (re)connecting: the server forgot the subscription with the old socket.
    connected() {
        if (this.open) {
            this.list.replaceChildren();
            this.send("log_subscribe");
        }
    }
    handle(message) {
        if (message.event === "log_line") {
            if (this.open)
                this.add([String(message.line)]);
            return true;
        }
        if (Array.isArray(message.lines)) {
            this.add(message.lines.map(String)); // the log_subscribe answer
            return true;
        }
        return false;
    }
    add(lines) {
        for (const line of lines) {
            const row = document.createElement("div");
            row.textContent = line;
            if (/ level=(WARNING|ERROR|CRITICAL) /.test(line))
                row.className = "warn";
            this.list.append(row);
        }
        while (this.list.children.length > LOG_LINES_KEPT)
            this.list.firstElementChild?.remove();
        this.toEnd();
    }
}
let installPrompt = null;
let onInstallPrompt = () => { };
window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // the button in the about window offers it instead
    installPrompt = e;
    onInstallPrompt();
});
// The about window: static text in the page; the version comes from the server.
class AboutWindow {
    constructor() {
        this.box = el("about");
        this.version = el("about-version");
        this.install = el("about-install");
        this.installHint = el("about-install-hint");
        // Set by the page: asks the server.
        this.request = () => Promise.resolve({});
        el("about-open").addEventListener("click", () => this.setOpen(this.box.hidden));
        el("about-close").addEventListener("click", () => this.setOpen(false));
        // Install as an app: a button when the browser offers it (Chrome, Edge);
        // otherwise how to do it from the browser's menu (Safari, Firefox, or
        // when the page is already installed).
        onInstallPrompt = () => this.showInstall();
        this.showInstall();
        this.install.addEventListener("click", () => {
            const offer = installPrompt;
            if (offer === null)
                return;
            installPrompt = null; // an offer can be used once
            this.showInstall();
            void offer.prompt();
        });
        window.addEventListener("appinstalled", () => {
            installPrompt = null;
            this.showInstall();
        });
    }
    showInstall() {
        const standalone = window.matchMedia("(display-mode: standalone)").matches;
        this.install.hidden = installPrompt === null || standalone;
        this.installHint.textContent = standalone
            ? "Running as an installed app."
            : installPrompt !== null
                ? "An icon and a window without the browser's bar."
                : "To install as an app: the browser's menu → \"Install\" or \"Add to home screen\" " +
                    "(Safari: Share → \"Add to Home Screen\").";
    }
    setOpen(open) {
        this.box.hidden = !open;
        if (!open)
            return;
        void this.request("status").then((answer) => {
            this.version.textContent =
                typeof answer.version === "string" ? `version ${answer.version}` : "version unknown (not connected)";
        });
    }
}
// config.toml from and to the page (D72, owner's decision 2026-12-15):
// administrator only. The server checks an uploaded file by the rules of the
// start and stages it; a root helper checks it again, keeps a copy, replaces
// it and restarts the guard and the server, and puts the copy back if they do
// not come up. Nothing is sent before the operator has seen the changes.
const CONFIG_POLL_MS = 2000;
const CONFIG_WAIT_MS = 150000;
// The waterfall's frequency scale measured on a carrier the operator tuned to
// (decisions.md D76): nothing is corrected before "Apply".
class WaterfallCalibration {
    constructor(connection) {
        this.connection = connection;
        this.dialog = el("calibration-dialog");
        this.button = el("calibrate");
        this.result = el("calibration-result");
        this.inUse = el("calibration-in-use");
        this.applyButton = el("calibration-apply");
        this.resetButton = el("calibration-reset");
        this.correctionHz = null;
        this.button.hidden = false;
        this.button.addEventListener("click", () => void this.measure());
        this.applyButton.addEventListener("click", () => void this.set(this.correctionHz));
        this.resetButton.addEventListener("click", () => void this.set(null));
        el("calibration-close").addEventListener("click", () => this.dialog.close());
    }
    async measure() {
        this.button.disabled = true;
        this.button.textContent = "measuring…";
        const answer = await this.connection.request("waterfall_calibration_measure");
        const status = await this.connection.request("status");
        this.button.disabled = false;
        this.button.textContent = "calibrate";
        const { text, correctionHz } = calibrationResult(answer);
        this.result.textContent = text;
        this.correctionHz = correctionHz;
        this.applyButton.hidden = correctionHz === null;
        this.showInUse(status.iq?.correction_hz);
        this.dialog.showModal();
    }
    showInUse(hz) {
        this.inUse.textContent = correctionInUse(hz);
        this.resetButton.hidden = typeof hz !== "number";
    }
    async set(correctionHz) {
        const answer = await this.connection.request("waterfall_calibration_set", { correction_hz: correctionHz });
        if (answer.ok !== true) {
            this.result.textContent = `Not changed: ${String(answer.message ?? answer.error)}.`;
            return;
        }
        this.result.textContent = correctionHz === null ? "Back to the scale of the configuration." : "Corrected.";
        this.applyButton.hidden = true;
        this.showInUse(answer.correction_hz);
    }
}
class ConfigUpload {
    constructor() {
        this.dialog = el("config-dialog");
        this.summary = el("config-summary");
        this.diff = el("config-diff");
        this.problems = el("config-problems");
        this.state = el("config-state");
        this.applyButton = el("config-apply");
        this.text = "";
        el("config-download").addEventListener("click", () => void this.download());
        const file = el("config-file");
        el("config-upload").addEventListener("click", () => file.click());
        file.addEventListener("change", () => {
            const chosen = file.files?.[0];
            file.value = "";
            if (chosen !== undefined)
                void this.preview(chosen);
        });
        el("config-cancel").addEventListener("click", () => this.dialog.close());
        this.applyButton.addEventListener("click", () => void this.apply());
    }
    async download() {
        const answer = await api("GET", "/api/config");
        if (answer.ok !== true || typeof answer.text !== "string") {
            errorBox.show(`config.toml: ${String(answer.message ?? answer.error)}`);
            return;
        }
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([answer.text], { type: "text/plain" }));
        link.download = `config-${new Date().toISOString().slice(0, 10)}.toml`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }
    async preview(chosen) {
        this.problems.replaceChildren();
        this.state.textContent = "";
        this.diff.replaceChildren();
        this.applyButton.hidden = true;
        if (chosen.size > 64 * 1024) {
            errorBox.show("config.toml: the file is larger than 64 KiB");
            return;
        }
        this.text = await chosen.text();
        const current = await api("GET", "/api/config");
        if (current.ok !== true || typeof current.text !== "string") {
            errorBox.show(`config.toml: ${String(current.message ?? current.error)}`);
            return;
        }
        const lines = diffLines(current.text, this.text);
        const changed = lines.filter((line) => line.kind !== " ").length;
        for (const line of changesOnly(lines)) {
            const row = document.createElement("div");
            if (line === null) {
                row.className = "gap";
                row.textContent = "…";
            }
            else {
                row.className = line.kind === "+" ? "add" : line.kind === "-" ? "del" : "";
                row.textContent = `${line.kind} ${line.text}`; // as text, never HTML
            }
            this.diff.append(row);
        }
        this.summary.textContent =
            changed === 0
                ? `${chosen.name}: the same as ${String(current.path)}; nothing to apply.`
                : `${chosen.name} against ${String(current.path)}: ${changed} lines differ (- now, + after). ` +
                    "Apply: the server checks it by the rules of the start; the file is replaced with a copy of the current one kept, " +
                    "and the guard and the server restart (any transmission ends; none can start until then). " +
                    "Restarting the guard opens the radio's port, which keys the radio for a fraction of a second " +
                    "(measurements, item 8): have the radio in SSB, not CW, AM or FM (D23). " +
                    "If they do not come up within 25 s, the current file is put back.";
        if (current.helper !== true && changed > 0)
            this.state.textContent = "This installation cannot replace the file yet: run the installer again.";
        this.applyButton.hidden = changed === 0 || current.helper !== true;
        this.dialog.showModal();
    }
    async apply() {
        this.applyButton.hidden = true;
        this.problems.replaceChildren();
        this.state.textContent = "checking…";
        const answer = await api("POST", "/api/config", { text: this.text });
        if (answer.ok !== true) {
            this.state.textContent = `Refused: ${String(answer.message ?? answer.error)}`;
            if (Array.isArray(answer.problems)) {
                for (const problem of answer.problems) {
                    const item = document.createElement("li");
                    item.textContent = String(problem);
                    this.problems.append(item);
                }
            }
            return;
        }
        const sha = String(answer.sha256);
        this.state.textContent = "Applying: the guard and the server restart; the page reconnects…";
        const end = Date.now() + CONFIG_WAIT_MS;
        while (Date.now() < end) {
            await new Promise((resolve) => window.setTimeout(resolve, CONFIG_POLL_MS));
            const poll = await api("GET", "/api/config/result");
            const result = poll.result;
            if (poll.ok !== true || result === null || result === undefined || result.sha256 !== sha)
                continue;
            this.state.textContent = `${String(result.status)}: ${String(result.message)}`;
            if (Array.isArray(result.problems)) {
                for (const problem of result.problems) {
                    const item = document.createElement("li");
                    item.textContent = String(problem);
                    this.problems.append(item);
                }
            }
            return;
        }
        this.state.textContent = "No answer from the helper: see the server's journal (remoteg90ctl-config.service).";
    }
}
class ResourceWindow {
    constructor() {
        this.box = el("resources");
        this.body = el("resources-body");
        this.system = el("resources-system");
        this.network = el("resources-network");
        this.pages = el("resources-pages");
        this.open = false;
        // Previous sample, for rates over the last interval.
        this.last = null;
        // Set by the page: sends a request to the server.
        this.send = () => { };
        // Set by the page: asks the server and waits for the answer.
        this.request = () => Promise.resolve({});
        el("server-restart").addEventListener("click", () => void this.restart());
        el("resources-open").addEventListener("click", () => this.setOpen(!this.open));
        el("resources-close").addEventListener("click", () => this.setOpen(false));
    }
    setOpen(open) {
        this.open = open;
        this.box.hidden = !open;
        if (open) {
            this.last = null;
            this.network.textContent = "";
            this.body.replaceChildren();
            this.system.textContent = "measuring…";
            this.send("system_subscribe");
        }
        else {
            this.send("system_unsubscribe");
        }
    }
    // After (re)connecting: the server forgot the subscription with the old socket.
    // The server program only (owner's decision 2026-11-13): systemd starts it
    // again and the page reconnects. The guard keeps running.
    async restart() {
        const question = "Restart the server? Listening, the waterfall and FT8/FT4 reception stop for a few seconds; " +
            "the page reconnects by itself. The guard and the radio are not restarted.";
        if (!window.confirm(question))
            return;
        const answer = await this.request("server_restart");
        if (answer.ok !== true) {
            errorBox.show(`Restart refused: ${String(answer.message ?? answer.error)}`);
            return;
        }
        this.system.textContent = "server restarting…";
    }
    connected() {
        if (this.open)
            this.send("system_subscribe");
    }
    show(message) {
        if (!this.open)
            return;
        const rows = message.processes ?? [];
        this.body.replaceChildren(...rows.map((p) => {
            const row = document.createElement("tr");
            const cells = p.error !== null
                ? [PROCESS_NAMES[p.name] ?? p.name, p.error === "not connected" ? "not connected" : "no access", "", ""]
                : [
                    PROCESS_NAMES[p.name] ?? p.name,
                    p.cpu_percent === null ? "…" : `${p.cpu_percent.toFixed(1)} %`,
                    p.rss_bytes === null ? "—" : formatBytes(p.rss_bytes),
                    p.threads === null ? "—" : String(p.threads),
                ];
            for (const text of cells) {
                const cell = document.createElement("td");
                cell.textContent = text;
                row.append(cell);
            }
            row.title = p.pid === null ? "" : `pid ${p.pid}`;
            return row;
        }));
        const sys = message.system;
        if (sys === null || sys === undefined) {
            this.system.textContent = "system: no data";
            return;
        }
        const cpu = sys.cpu_percent === null ? "…" : `${sys.cpu_percent.toFixed(0)} %`;
        const used = sys.mem_total_bytes - sys.mem_available_bytes;
        this.system.textContent =
            `system: CPU ${cpu} (${sys.cpus ?? "?"} cores), load ${sys.load.map((v) => v.toFixed(2)).join(" ")}, ` +
                `memory ${formatBytes(used)} / ${formatBytes(sys.mem_total_bytes)}`;
        const temperature = sys.cpu_temperature;
        if (temperature !== null && temperature !== undefined) {
            const line = document.createElement("div");
            line.textContent = `CPU temperature: ${temperature.celsius.toFixed(0)} °C`;
            line.title = `sensor: ${temperature.source}`;
            if (temperature.celsius >= CPU_HOT_C)
                line.className = "warning";
            this.system.append(line);
        }
        const disk = sys.disk;
        if (disk !== null && disk !== undefined) {
            const line = document.createElement("div");
            line.textContent = `disk: ${formatBytes(disk.free_bytes)} free of ${formatBytes(disk.total_bytes)}`;
            line.title = `the file system of ${disk.path} (accounts, settings, the station log)`;
            if (disk.free_bytes < DISK_LOW_BYTES)
                line.className = "warning";
            this.system.append(line);
        }
        const clock = document.createElement("div");
        clock.textContent =
            sys.clock_synchronized === true
                ? "clock: synchronised (NTP)"
                : sys.clock_synchronized === false
                    ? "clock: NOT synchronised — no FT8/FT4 transmission"
                    : "clock: synchronisation unknown — no FT8/FT4 transmission";
        if (sys.clock_synchronized !== true)
            clock.className = "warning";
        clock.title = "The server's clock; FT8/FT4 transmits only with it synchronised (D53)";
        this.system.append(clock);
        const net = message.network;
        if (net !== undefined)
            this.showNetwork(net);
        this.showPages(message.pages);
    }
    // The open pages, sent only to the administrator (owner's request 2026-12-15).
    showPages(pages) {
        this.pages.hidden = pages === undefined;
        if (pages === undefined)
            return;
        el("resources-pages-head").textContent = `open pages: ${pages.length}`;
        el("resources-pages-body").replaceChildren(...pages.map((p) => {
            const row = document.createElement("tr");
            for (const text of [p.account, p.browser, connectedFor(p.connected_s), `↓ ${formatBytes(p.sent_bytes)}`, `↑ ${formatBytes(p.received_bytes)}`]) {
                const cell = document.createElement("td");
                cell.textContent = text;
                row.append(cell);
            }
            return row;
        }));
    }
    showNetwork(net) {
        const now = performance.now() / 1000;
        const last = this.last;
        this.last = { at: now, net };
        const lines = last === null ? ["network: measuring…"] : trafficLines(net, last.net, now - last.at, formatBytes);
        this.network.replaceChildren(...lines.map((text) => {
            const line = document.createElement("div");
            line.textContent = text;
            return line;
        }));
    }
}
// "2 h 05 min", "7 min", "40 s".
function connectedFor(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    if (s < 60)
        return `${s} s`;
    const m = Math.floor(s / 60);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}
function formatBytes(bytes) {
    if (bytes >= 1024 ** 3)
        return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    if (bytes < 1024 ** 2)
        return `${Math.round(bytes / 1024)} kB`;
    return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
// Errors in a window in the middle of the page (owner's request): it opens on a
// new message and stays until closed; the latest ERRORS_KEPT, newest first.
// A confirmation ("info", e.g. an account added) uses the same window, but it is
// headed "Info" and green unless an error is also listed.
const ERRORS_KEPT = 6;
const errorBox = {
    box: el("errors"),
    list: el("errors-list"),
    heading: el("errors-heading"),
    show(text, kind = "error") {
        const now = `${new Date().toISOString().slice(11, 19)} UTC`; // as the rest of the page
        // The same message again (e.g. a lost port reported by every request):
        // one line with a count and the latest time, not a list of copies
        // (owner's report 2026-11-17: six identical lines).
        const last = this.list.firstElementChild;
        if (last instanceof HTMLElement && last.className === kind && last.dataset.text === text) {
            const count = Number(last.dataset.count ?? "1") + 1;
            last.dataset.count = String(count);
            const time = last.querySelector("time");
            if (time !== null)
                time.textContent = now;
            const times = last.querySelector(".count");
            if (times !== null)
                times.textContent = ` (×${count})`;
            this.box.hidden = false;
            return;
        }
        const item = document.createElement("li");
        item.className = kind;
        item.dataset.text = text;
        const time = document.createElement("time");
        time.textContent = now;
        const times = document.createElement("span");
        times.className = "count";
        item.append(time, text, times);
        this.list.prepend(item);
        while (this.list.children.length > ERRORS_KEPT)
            this.list.lastElementChild?.remove();
        const anyError = this.list.querySelector("li.error") !== null;
        this.heading.textContent = anyError ? "Error" : "Info";
        this.box.classList.toggle("info", !anyError);
        this.box.hidden = false;
    },
    close() {
        this.box.hidden = true;
        this.list.replaceChildren();
    },
};
el("errors-close").addEventListener("click", () => errorBox.close());
const AUDIO_BITRATE_KEY = "remoteg90ctl.audioBitrate";
const AUDIO_BACKGROUND_KEY = "remoteg90ctl.audioBackground";
const AUDIO_FEWER_PACKETS_KEY = "remoteg90ctl.audioFewerPackets";
// "fewer packets": audio frames of 20 ms per message (owner's decision 2026-12-21).
const FEWER_PACKETS_FRAMES = 3;
const RX_BUFFER_KEY = "remoteg90ctl.rxBuffer";
const TX_BUFFER_KEY = "remoteg90ctl.txBuffer";
// The Opus encoder's complexity on the server (owner's request 2026-11-15).
const AUDIO_COMPLEXITY_KEY = "remoteg90ctl.audioComplexity";
// FT8/FT4 reception: full quality for weak signals (owner's decision 2026-11-12).
const FT8_COMPLEXITY = 10;
const AUDIO_VOLUME_KEY = "remoteg90ctl.audioVolume";
// The browser's own part of the transmit delay: capture, processing, one frame.
const TX_PAGE_MS = 30;
const TX_BITRATE_KEY = "remoteg90ctl.txBitrate";
const TX_GAIN_KEY = "remoteg90ctl.txGain";
function installAudioControls(connection, radio) {
    const button = el("listen");
    const bitrate = el("audio-bitrate");
    const complexity = el("audio-complexity");
    const volume = el("audio-volume");
    const state = el("audio-state");
    const background = el("audio-background");
    const fewerPackets = el("audio-fewer-packets");
    fewerPackets.checked = loadSetting(AUDIO_FEWER_PACKETS_KEY) === "1";
    const audio = new RxAudio();
    installRxDsp(audio, radio);
    bitrate.value = loadSetting(AUDIO_BITRATE_KEY) ?? "24";
    if (bitrate.value === "")
        bitrate.value = "24";
    complexity.value = loadSetting(AUDIO_COMPLEXITY_KEY) ?? "10";
    if (complexity.value === "")
        complexity.value = "10";
    volume.value = loadSetting(AUDIO_VOLUME_KEY) ?? "80";
    audio.setVolume(Number(volume.value) / 100);
    if (!RxAudio.supported()) {
        button.disabled = true;
        errorBox.show("Listen: browser without WebCodecs (AudioDecoder) — listening unavailable");
        return null;
    }
    let override = null;
    const overrides = new Map();
    const subscribe = () => {
        const chosen = override ?? bitrate.value;
        const raw = chosen === "raw";
        audio.newStream();
        const level = override !== null ? FT8_COMPLEXITY : Number(complexity.value);
        const frames = fewerPackets.checked ? FEWER_PACKETS_FRAMES : 1;
        connection.send("audio_subscribe", raw ? { codec: "raw", frames } : { codec: "opus", bitrate: Number(chosen), complexity: level, frames });
    };
    // Background test (owner's decision 2026-12-02): a media player notification
    // with the frequency and mode; its pause and play stop and start listening.
    const media = "mediaSession" in navigator ? navigator.mediaSession : null;
    let player = null;
    // Plays the quiet loop while listening with the switch on; called from a
    // click (Listen, the switch), as browsers start media only after a gesture.
    const keepAlive = () => {
        if (background.checked && audio.running) {
            player ?? (player = Object.assign(new Audio(quietLoopUrl()), { loop: true }));
            player.play().catch((err) => console.warn("background audio:", err));
        }
        else {
            player?.pause();
        }
        showMedia();
    };
    const showMedia = () => {
        if (media === null)
            return;
        if (!background.checked) {
            media.metadata = null;
            media.playbackState = "none";
            return;
        }
        const hz = radio.frequencyHz;
        const where = hz === null ? "" : `${(hz / 1e6).toFixed(3)} MHz`;
        media.metadata = new MediaMetadata({
            title: "remoteG90ctl",
            artist: [where, radio.intendedMode ?? ""].filter((part) => part !== "").join(" "),
        });
        media.playbackState = audio.running ? "playing" : "paused";
    };
    // Record (owner's order 2026-12-03): what is heard, after the processing
    // and before the volume, to a WAV file on this device; nothing goes to the
    // server or the radio. Ends on Stop, after 5 min or when listening stops.
    const record = el("rx-record");
    let recording = null;
    const showRecord = () => {
        record.disabled = !audio.running;
        if (recording === null) {
            record.textContent = "● Record";
            return;
        }
        const s = Math.floor(recording.recorder.seconds);
        record.textContent = `■ Stop ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    };
    const endRecording = () => {
        if (recording === null)
            return;
        const { recorder, name, timer } = recording;
        recording = null;
        window.clearInterval(timer);
        audio.stopRecording();
        showRecord();
        if (recorder.seconds === 0)
            return;
        const url = URL.createObjectURL(new Blob([recorder.wav()], { type: "audio/wav" }));
        const link = Object.assign(document.createElement("a"), { href: url, download: name });
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    };
    record.addEventListener("click", () => {
        if (recording !== null) {
            endRecording();
            return;
        }
        if (!audio.running)
            return;
        const recorder = new HeardRecorder();
        const name = heardFileName(new Date(), radio.frequencyHz, radio.modeName);
        recording = { recorder, name, timer: window.setInterval(showRecord, 1000) };
        audio.startRecording((samples) => {
            recorder.push(samples);
            if (recorder.full)
                endRecording();
        });
        showRecord();
    });
    const stop = () => {
        endRecording();
        connection.send("audio_unsubscribe");
        audio.stop();
        button.textContent = "Listen";
        state.textContent = "";
        showRecord();
        keepAlive();
    };
    const listen = async () => {
        await audio.start();
        if (audio.waiting) {
            // Started with the page, not by a click: decoding runs, but the browser
            // lets the sound out only after one.
            state.textContent = "click the page for sound";
            const gestures = ["pointerup", "click", "keydown"];
            const wake = () => {
                void audio.wake().then(() => {
                    if (audio.waiting)
                        return; // not a gesture the browser counts
                    for (const kind of gestures)
                        document.removeEventListener(kind, wake, true);
                    keepAlive();
                });
            };
            for (const kind of gestures)
                document.addEventListener(kind, wake, true);
        }
        button.textContent = "Stop";
        subscribe();
        showRecord();
        keepAlive();
    };
    background.checked = loadSetting(AUDIO_BACKGROUND_KEY) === "1";
    background.addEventListener("change", () => {
        saveSetting(AUDIO_BACKGROUND_KEY, background.checked ? "1" : "0");
        keepAlive();
    });
    if (media !== null) {
        media.setActionHandler("pause", () => {
            if (audio.running)
                stop();
        });
        media.setActionHandler("play", () => {
            if (!audio.running)
                void listen();
        });
    }
    radio.retuneListeners.push(showMedia);
    button.addEventListener("click", () => {
        if (audio.running) {
            stop();
            return;
        }
        void listen();
    });
    fewerPackets.addEventListener("change", () => {
        saveSetting(AUDIO_FEWER_PACKETS_KEY, fewerPackets.checked ? "1" : "0");
        if (audio.running)
            subscribe(); // the same audio, packed differently: no flush
    });
    bitrate.addEventListener("change", () => {
        saveSetting(AUDIO_BITRATE_KEY, bitrate.value);
        complexity.disabled = bitrate.value === "raw";
        if (audio.running) {
            audio.flush();
            subscribe();
        }
    });
    complexity.disabled = bitrate.value === "raw";
    complexity.addEventListener("change", () => {
        saveSetting(AUDIO_COMPLEXITY_KEY, complexity.value);
        if (audio.running && override === null) {
            audio.flush();
            subscribe();
        }
    });
    volume.addEventListener("input", () => {
        audio.setVolume(Number(volume.value) / 100);
        saveSetting(AUDIO_VOLUME_KEY, volume.value);
    });
    // Short enough for its place; a fixed explanation (a title changed several
    // times a second never showed; owner's report 2026-11-21).
    state.title =
        "delay: from the radio to the speaker (both clocks by NTP: tens of ms of error); " +
            "buf: the playback buffer now / its target; drop: times the audio ran out";
    audio.onStats = ({ bufferedMs, targetMs, underruns, latencyMs }) => {
        const delay = latencyMs === null ? "delay —" : `delay ${Math.max(0, latencyMs).toFixed(0)} ms`;
        const buffer = `buf ${bufferedMs.toFixed(0)}/${targetMs.toFixed(0)}`;
        state.textContent = `${delay} · ${buffer}${underruns ? ` · ${underruns} drop` : ""}`;
    };
    connection.onAudio = (frame) => audio.handle(frame);
    installBuffer(RX_BUFFER, RX_BUFFER_KEY, "rx-buffer", (b) => audio.setBuffer(b.startMs, b.maxMs));
    audio.onGaps = (report) => connection.send("audio_gaps", { ...report });
    connection.onOpen = () => {
        if (audio.running)
            subscribe();
    };
    radio.onRetune = () => audio.flush();
    radio.onAudioRefused = (text) => {
        endRecording();
        audio.stop();
        showRecord();
        button.textContent = "Listen";
        state.textContent = "";
        keepAlive();
        errorBox.show(`Listen: ${text}`);
    };
    return {
        audio,
        async ensureListening() {
            if (!audio.running)
                await listen();
            return audio.running;
        },
        pause() {
            if (!audio.running)
                return false;
            stop();
            return true;
        },
        async resume() {
            if (!audio.running)
                await listen();
        },
        setBitrateOverride(held, who = "digital") {
            if (held === null)
                overrides.delete(who);
            else
                overrides.set(who, held);
            const value = overrides.values().next().value ?? null;
            if (value === override)
                return;
            override = value;
            bitrate.disabled = value !== null;
            complexity.disabled = value !== null || bitrate.value === "raw";
            bitrate.title = value === null ? "" : `${value} kbit/s while a decoder (FT8/FT4, JS8, RTTY) is on`;
            if (audio.running) {
                audio.flush();
                subscribe();
            }
        },
    };
}
// A graphic equaliser: one vertical slider per band of EQ_BANDS, ±12 dB, set
// into gains() (read each time: presets replace the array). Returns what
// shows the gains again after they were changed elsewhere.
function buildEq(container, gains, changed) {
    const shows = [];
    EQ_BANDS.forEach((hz, i) => {
        const label = document.createElement("label");
        const slider = document.createElement("input");
        slider.type = "range";
        slider.min = "-12";
        slider.max = "12";
        slider.step = "1";
        const name = hz >= 1000 ? `${hz / 1000}k` : String(hz);
        const show = () => {
            const db = gains()[i];
            slider.value = String(db);
            slider.title = `${name} Hz: ${db > 0 ? "+" : ""}${db} dB (double-click: 0)`;
        };
        show();
        shows.push(show);
        slider.addEventListener("input", () => {
            gains()[i] = Number(slider.value);
            show();
            changed();
        });
        slider.addEventListener("dblclick", () => {
            gains()[i] = 0;
            show();
            changed();
        });
        label.append(slider, name);
        container.append(label);
    });
    return () => shows.forEach((show) => show());
}
// Receive audio processing (stage 8, D39, D49): the audio band follows the
// passband sliders; a click on the audio spectrum sets the manual notch;
// automatic notch and noise reduction run in the "rx-dsp" worklet. Settings
// are kept on the account.
const RX_DSP_KEY = "remoteg90ctl.rxDsp";
const SPECTRUM_MAX_HZ = 4000;
// The stored equaliser, or flat when missing or not valid.
function rxEq(value) {
    const valid = Array.isArray(value) &&
        value.length === EQ_BANDS.length &&
        value.every((g) => typeof g === "number" && Number.isFinite(g) && g >= -12 && g <= 12);
    return valid ? [...value] : EQ_BANDS.map(() => 0);
}
// Passband relative to the dial (LSB negative) -> audio band; null: no filter.
function audioBand(band) {
    if (band === null)
        return null;
    const [a, b] = band;
    if (a < 0 && b > 0)
        return [0, Math.max(-a, b)]; // AM, FM: both sides
    return [Math.min(Math.abs(a), Math.abs(b)), Math.max(Math.abs(a), Math.abs(b))];
}
function installRxDsp(audio, radio) {
    const anf = el("rx-anf");
    const nr = el("rx-nr");
    const level = el("rx-nr-level");
    const notchText = el("rx-notch");
    const notchClear = el("rx-notch-clear");
    const latency = el("rx-latency");
    const canvas = el("rx-spectrum");
    let stored = { anf: false, nr: "off", level: 0.5, notch: null, eq: rxEq(null) };
    try {
        stored = { ...stored, ...JSON.parse(loadSetting(RX_DSP_KEY) ?? "{}") };
    }
    catch {
        // defaults
    }
    stored.eq = rxEq(stored.eq);
    let band = null;
    let cw = false;
    let sideband = false; // a voice there gets the sharp filter (owner's order 2026-12-31)
    // Set below: one drawing of the spectrum (band, notch) while not listening.
    let redrawRx = () => { };
    const apply = () => {
        redrawRx();
        anf.checked = stored.anf;
        anf.disabled = cw;
        nr.value = stored.nr;
        level.value = String(Math.round(stored.level * 100));
        level.disabled = stored.nr === "off";
        notchText.textContent = stored.notch === null ? "notch: right-click the spectrum" : `notch ${stored.notch} Hz`;
        notchClear.hidden = stored.notch === null;
        // The automatic notch would remove the CW signal itself (AGENTS.md stage 8).
        audio.setDsp({ anf: stored.anf && !cw, nr: stored.nr, level: stored.level });
        audio.setNotch(stored.notch);
        audio.setEq(stored.eq);
        audio.setBand(band, sideband);
        saveSetting(RX_DSP_KEY, JSON.stringify(stored));
    };
    radio.onPassband = (passband, mode) => {
        band = audioBand(passband);
        cw = mode === "CW" || mode === "CW-R";
        sideband = ["LSB", "USB", "L-D", "U-D"].includes(mode ?? "");
        // U-D/L-D keeps both notches: at this station they carry voice through
        // the DE-19 (owner's decision, decisions.md D49). The automatic one is held off
        // while FT8/FT4, RTTY, PSK, Olivia, SSTV or the CW window decodes instead (RxAudio.holdAnfOff).
        anf.title = cw
            ? "Automatic notch: off in CW (it would remove the signal)"
            : "Automatic notch: removes steady tones (carriers, heterodynes); held off while FT8/FT4, RTTY, PSK, Olivia or SSTV decodes and while the CW window is open";
        apply();
    };
    radio.refreshPassband();
    anf.addEventListener("change", () => {
        stored.anf = anf.checked;
        apply();
    });
    nr.addEventListener("change", () => {
        stored.nr = nr.value;
        apply();
    });
    level.addEventListener("input", () => {
        stored.level = Number(level.value) / 100;
        apply();
    });
    notchClear.addEventListener("click", () => {
        stored.notch = null;
        apply();
    });
    const showEq = buildEq(el("rx-eq"), () => stored.eq, () => apply());
    el("rx-eq-flat").addEventListener("click", () => {
        stored.eq = rxEq(null);
        showEq();
        apply();
    });
    // Click: the filter's lower edge, Shift + click: its upper edge; right-click:
    // the notch (owner's choice 2026-11-15).
    const audioHz = (e) => {
        const rect = canvas.getBoundingClientRect();
        return Math.max(0, ((e.clientX - rect.left) / rect.width) * SPECTRUM_MAX_HZ);
    };
    canvas.addEventListener("click", (e) => radio.setAudioEdge(e.shiftKey ? "high" : "low", audioHz(e)));
    canvas.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        stored.notch = Math.round(audioHz(e) / 10) * 10;
        apply();
    });
    apply();
    // The spectrum of what is played (after every block), drawn while listening.
    let latencyText = "";
    const draw = () => {
        // Not during FT8/FT4 reception (owner's request 2026-11-21): the decoder
        // needs the CPU, and the spectrum of FT8 tones says little.
        const ctx = drawAudioSpectrum(canvas, audio.digitalOn ? null : audio.analyser);
        if (ctx === null)
            return;
        const x = (hz) => (hz / SPECTRUM_MAX_HZ) * canvas.width;
        if (band !== null) {
            ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
            ctx.fillRect(x(band[0]), 0, x(Math.min(band[1], SPECTRUM_MAX_HZ)) - x(band[0]), canvas.height);
        }
        if (stored.notch !== null) {
            ctx.strokeStyle = "#ff6060";
            ctx.beginPath();
            ctx.moveTo(x(stored.notch), 0);
            ctx.lineTo(x(stored.notch), canvas.height);
            ctx.stroke();
        }
        const text = audio.running ? `processing ${audio.dspLatencyMs.toFixed(0)} ms` : "";
        if (text !== latencyText)
            latency.textContent = latencyText = text;
    };
    redrawRx = spectrumLoop(draw, () => audio.analyser !== null && !audio.digitalOn);
}
// Transmit audio processing (stage 8, D49): settings kept on the account; the
// spectrum shows only what is sent, so it is empty outside a transmission
// (AGENTS.md, stage 8).
const TX_DSP_KEY = "remoteg90ctl.txDsp";
const TX_PRESET_KEYS = {
    custom1: "remoteg90ctl.txPresetCustom1",
    custom2: "remoteg90ctl.txPresetCustom2",
};
const TX_PRESET_CHOSEN_KEY = "remoteg90ctl.txPreset"; // the preset chosen or saved into last
// Draws a 0-4 kHz audio spectrum of `analyser` (none: an empty frame).
// One buffer per analyser, reused frame after frame.
const SPECTRUM_BINS = new WeakMap();
// The audio spectra are redrawn at most this often (a spectrum needs no 60 fps:
// every frame the page presents makes the browser and the desktop work).
const SPECTRUM_FPS = 15;
// Runs `draw` at most SPECTRUM_FPS times a second while `active()` holds and the
// page is visible, and once more when it stops (to show the empty grid); no
// frames at all otherwise.
// The returned function asks for one drawing while inactive (a setting, the
// filter or the size changed).
function spectrumLoop(draw, active) {
    let shown = true; // the last drawing showed an active spectrum
    let dirty = true;
    window.setInterval(() => {
        if (document.hidden)
            return;
        const now = active();
        if (now || shown || dirty)
            draw();
        shown = now;
        dirty = false;
    }, 1000 / SPECTRUM_FPS);
    window.addEventListener("resize", () => (dirty = true));
    return () => {
        dirty = true;
    };
}
function drawAudioSpectrum(canvas, analyser, color = "#7fc8ff") {
    const ctx = canvas.getContext("2d");
    if (ctx === null)
        return null;
    // Setting the size reallocates the canvas even when it is the same.
    if (canvas.width !== canvas.clientWidth)
        canvas.width = canvas.clientWidth;
    if (canvas.height !== canvas.clientHeight)
        canvas.height = canvas.clientHeight;
    const { width, height } = canvas;
    ctx.fillStyle = "#05070d";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#6b7a90";
    ctx.font = "10px sans-serif";
    for (let hz = 1000; hz < SPECTRUM_MAX_HZ; hz += 1000) {
        ctx.fillText(`${hz / 1000}k`, (hz / SPECTRUM_MAX_HZ) * width + 2, 10);
    }
    if (analyser === null)
        return ctx;
    let bins = SPECTRUM_BINS.get(analyser);
    if (bins === undefined) {
        bins = new Float32Array(analyser.frequencyBinCount);
        SPECTRUM_BINS.set(analyser, bins);
    }
    analyser.getFloatFrequencyData(bins);
    const hzPerBin = analyser.context.sampleRate / analyser.fftSize;
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (let px = 0; px < width; px++) {
        const db = bins[Math.floor(((px / width) * SPECTRUM_MAX_HZ) / hzPerBin)];
        const y = height - ((Math.max(-110, db) + 110) / 90) * height;
        if (px === 0)
            ctx.moveTo(px, y);
        else
            ctx.lineTo(px, y);
    }
    ctx.stroke();
    return ctx;
}
function installTxDsp(tx) {
    let stored = { ...TX_DSP_DEFAULTS, eq: [...TX_DSP_DEFAULTS.eq] };
    try {
        const saved = JSON.parse(loadSetting(TX_DSP_KEY) ?? "{}");
        stored = { ...stored, ...saved };
        if (!Array.isArray(stored.eq) || stored.eq.length !== EQ_BANDS.length)
            stored.eq = [...TX_DSP_DEFAULTS.eq];
    }
    catch {
        // defaults
    }
    // What the controls show again after a preset was loaded.
    const refreshers = [];
    const range = (id, key, unit) => {
        const input = el(id);
        const value = el(`${id}-value`);
        const show = () => {
            value.textContent = key === "lowCut" && stored.lowCut === 0 ? `${unit} (off)` : unit;
        };
        input.value = String(stored[key]);
        show();
        refreshers.push(() => {
            input.value = String(stored[key]);
            show();
        });
        numberField(input, (v) => {
            stored[key] = v;
            show();
            apply();
        });
    };
    const checkbox = (id, key) => {
        const input = el(id);
        input.checked = stored[key];
        refreshers.push(() => (input.checked = stored[key]));
        input.addEventListener("change", () => {
            stored[key] = input.checked;
            apply();
        });
    };
    // Presets: DX and Local are fixed starting points; Custom 1 and Custom 2 are
    // the operator's own, empty (the neutral chain) until a Save puts the current
    // settings in one of them.
    const customs = {
        custom1: parseCustom(loadSetting(TX_PRESET_KEYS.custom1)),
        custom2: parseCustom(loadSetting(TX_PRESET_KEYS.custom2)),
    };
    const presetSelect = el("tx-preset");
    // The preset chosen or saved into last: two presets may hold the same values.
    const remembered = loadSetting(TX_PRESET_CHOSEN_KEY);
    let chosen = isPresetName(remembered) ? remembered : null;
    const choose = (name) => {
        chosen = name;
        saveSetting(TX_PRESET_CHOSEN_KEY, name);
    };
    const apply = () => {
        tx.setDsp({ ...stored, eq: [...stored.eq] });
        saveSetting(TX_DSP_KEY, JSON.stringify(stored));
        // After any edit the selector says which preset this still is, or "edited".
        presetSelect.value = presetShown(stored, chosen, customs);
    };
    presetSelect.addEventListener("change", () => {
        const name = presetSelect.value;
        choose(name);
        const next = withPreset(stored, name, customs);
        Object.assign(stored, next, { eq: [...next.eq] });
        for (const refresh of refreshers)
            refresh();
        apply();
    });
    for (const slot of ["custom1", "custom2"]) {
        const button = el(`tx-preset-save-${slot.slice(-1)}`);
        const label = button.textContent;
        button.addEventListener("click", () => {
            customs[slot] = toCustom(stored);
            saveSetting(TX_PRESET_KEYS[slot], JSON.stringify(customs[slot]));
            choose(slot);
            apply(); // the selector now reads this Custom slot
            button.textContent = "Saved";
            window.setTimeout(() => (button.textContent = label), 1200);
        });
    }
    range("tx-lowcut", "lowCut", "Hz");
    range("tx-highcut", "highCut", "Hz");
    range("tx-gate-db", "gateDb", "dBFS");
    range("tx-comp-db", "thresholdDb", "dBFS");
    range("tx-makeup", "makeupDb", "dB");
    checkbox("tx-gate", "gate");
    checkbox("tx-comp", "compressor");
    checkbox("tx-monitor", "monitor");
    const ratio = el("tx-comp-ratio");
    ratio.value = String(stored.ratio);
    refreshers.push(() => (ratio.value = String(stored.ratio)));
    ratio.addEventListener("change", () => {
        stored.ratio = Number(ratio.value);
        apply();
    });
    refreshers.push(buildEq(el("tx-eq"), () => stored.eq, apply));
    apply();
    const canvas = el("tx-spectrum");
    // Click: low cut, Shift + click: high cut, at that audio frequency, within
    // the sliders' ranges (owner's request 2026-11-15).
    canvas.addEventListener("click", (e) => {
        const rect = canvas.getBoundingClientRect();
        const hz = ((e.clientX - rect.left) / rect.width) * SPECTRUM_MAX_HZ;
        if (e.shiftKey)
            stored.highCut = Math.max(1500, Math.min(4000, Math.round(hz / 50) * 50));
        else
            stored.lowCut = Math.max(0, Math.min(500, Math.round(hz / 10) * 10));
        for (const refresh of refreshers)
            refresh();
        apply();
    });
    const draw = () => {
        const local = tx.localSpectrumAnalyser;
        const ctx = drawAudioSpectrum(canvas, local ?? tx.spectrumAnalyser, local !== null ? "#8a8f98" : undefined);
        if (local !== null && ctx !== null) {
            ctx.fillStyle = "#c8d3e0";
            ctx.fillText("playback — not sent", 4, canvas.height - 4);
        }
        // The processing delay stays visible (AGENTS.md, stage 8), inside the
        // spectrum instead of beside the controls (owner's request 2026-11-09).
        if (ctx !== null && tx.ready) {
            const text = `delay ${tx.dspLatencyMs} ms`;
            ctx.fillStyle = "#8fa3bb";
            ctx.fillText(text, canvas.width - ctx.measureText(text).width - 4, canvas.height - 4);
        }
    };
    // Only while something goes to the radio, or a recording plays in the browser;
    // once more when the delay to show changes (settings, the chain getting ready).
    let shownDelay = "";
    spectrumLoop(draw, () => {
        const delay = tx.ready ? String(tx.dspLatencyMs) : "";
        const changed = delay !== shownDelay;
        shownDelay = delay;
        return changed || tx.localSpectrumAnalyser !== null || tx.spectrumAnalyser !== null;
    });
}
const TX_CALL_INTERVAL_KEY = "remoteg90ctl.callInterval";
// Automatic calling stops after this long without the operator touching the
// page (owner's decision 2026-11-09).
const CALL_WATCHDOG_MS = 2 * 60 * 1000; // AGENTS.md rule 4: the lease is renewed every 0.5 s
// "Transmit": push to talk, held (owner's decision). The page asks once per
// session before transmitting on the antenna (D46); the server allows it only
// in U-D/L-D, and the guard enforces the lease and every limit.
// A buffer's two fields ("buffer [start]–[most] ms"), kept in order and on
// the account; apply() at once and on every change.
function installBuffer(range, key, id, apply) {
    const start = el(`${id}-start`);
    const most = el(`${id}-max`);
    let buffer = parseBuffer(range, loadSetting(key));
    const show = () => {
        start.value = String(buffer.startMs);
        most.value = String(buffer.maxMs);
    };
    const set = (next, changed) => {
        buffer = orderBuffer(range, next, changed);
        show();
        saveSetting(key, formatBuffer(buffer));
        apply(buffer);
    };
    show();
    apply(buffer);
    numberField(start, (v) => set({ ...buffer, startMs: v }, "start"));
    numberField(most, (v) => set({ ...buffer, maxMs: v }, "max"));
}
function installTxControls(connection) {
    const button = el("ptt");
    const level = el("tx-level");
    const bitrate = el("tx-bitrate");
    bitrate.value = loadSetting(TX_BITRATE_KEY) ?? "24";
    bitrate.addEventListener("change", () => saveSetting(TX_BITRATE_KEY, bitrate.value));
    const tx = new TxAudio();
    installTxDsp(tx);
    // The server takes it from the next voice lease; sent again on every connection.
    let txBuffer = null;
    const sendTxBuffer = () => {
        if (txBuffer !== null)
            connection.send("tx_buffer", { start_ms: txBuffer.startMs, max_ms: txBuffer.maxMs });
    };
    installBuffer(TX_BUFFER, TX_BUFFER_KEY, "tx-buffer", (b) => {
        txBuffer = b;
        tx.backlogLimitMs = b.maxMs; // the browser holds voice as long as the server waits
        sendTxBuffer();
    });
    const opened = connection.onOpen;
    connection.onOpen = () => {
        opened();
        sendTxBuffer();
    };
    tx.send = (frame) => connection.sendBinary(frame);
    tx.backlog = () => connection.bufferedAmount;
    const gain = el("tx-gain");
    const gainValue = el("tx-gain-value");
    const setGain = (db) => {
        gain.value = String(db);
        gainValue.textContent = "dB";
        tx.gain = 10 ** (db / 20);
        saveSetting(TX_GAIN_KEY, String(db));
    };
    const savedGain = Number(loadSetting(TX_GAIN_KEY) ?? "0");
    setGain(Number.isFinite(savedGain) ? Math.max(-20, Math.min(20, Math.round(savedGain))) : 0);
    numberField(gain, setGain);
    gain.addEventListener("dblclick", () => setGain(0));
    const bar = el("tx-meter-bar");
    // The number shows the peak of the last 0.5 s, the bar the peak of the last
    // 0.25 s (owner's choice), so neither flickers.
    let peak = -Infinity;
    let barPeak = -Infinity;
    let shownAt = 0;
    let barAt = 0;
    tx.onLevel = (dbfs) => {
        peak = Math.max(peak, dbfs);
        barPeak = Math.max(barPeak, dbfs);
        const now = performance.now();
        if (now - shownAt >= 500) {
            level.textContent = `${Math.max(-60, peak).toFixed(0)} dBFS`;
            peak = -Infinity;
            shownAt = now;
        }
        if (now - barAt >= 250) {
            // The bar spans -25..0 dBFS (owner's choice); green, yellow above -12, red above -3.
            bar.style.width = `${(Math.max(0, barPeak + 25) / 25) * 100}%`;
            bar.style.background = barPeak > -3 ? "#c01010" : barPeak > -12 ? "#d6b400" : "#2e9e44";
            barPeak = -Infinity;
            barAt = now;
        }
    };
    if (!TxAudio.supported()) {
        button.disabled = true;
        errorBox.show("Transmit: browser without WebCodecs (AudioEncoder) or without a microphone");
        return;
    }
    let confirmed = false; // once per page session
    let held = false;
    let lease = null;
    let renew;
    // The id of our last tx_request: its refusal, whatever the code, ends the
    // transmission and an automatic call (code review 2026-11-10, point 9).
    let txRequestId = 0;
    // The voice path while transmitting (2026-11-21), next to the meter: the
    // delay from the microphone to the radio, estimated from its parts.
    const txState = el("tx-audio-state");
    txState.title =
        "delay: microphone to radio, estimated: the browser's processing (about 30 ms) + voice waiting " +
            "in the browser + half the renewal's round trip + voice waiting on the server + the card; " +
            "margin: the server's adaptive margin; gaps: times the voice ran out on the server; " +
            "skip: frames the browser left out (link too slow)";
    let renewId = 0;
    let renewSentAt = 0;
    const showTxState = (message) => {
        const a = message.audio;
        if (a === undefined)
            return;
        const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
        const oneWay = (performance.now() - renewSentAt) / 2;
        const delay = TX_PAGE_MS + tx.backlogMs + oneWay + num(a.queued_ms) + num(a.card_ms);
        txState.textContent =
            `delay ~${delay.toFixed(0)} ms · margin ${num(a.margin_ms)} · ` +
                `${num(a.ran_dry)} gaps · ${tx.skipped} skip`;
    };
    const end = (why) => {
        window.clearInterval(renew);
        renew = undefined;
        txState.textContent = "";
        tx.sending = false;
        if (lease !== null)
            connection.send("tx_release", { lease });
        lease = null;
        button.classList.remove("transmitting");
        if (why !== "")
            errorBox.show(why);
    };
    // Where and how strong the radio would transmit, for the confirmations.
    const onAir = () => {
        // In split the radio transmits on the other VFO: name that frequency.
        const split = el("split-badge").dataset.state === "on";
        const where = split
            ? `${el("vfo-other").textContent ?? ""} (split)`
            : (el("frequency").textContent ?? "");
        return `${where}, ${el("power").textContent ?? ""}`;
    };
    // Once per page session for PTT (D46).
    const confirmAntenna = (then) => {
        if (confirmed)
            return true;
        confirmed = window.confirm(`You are transmitting ON THE ANTENNA: ${onAir()}. Continue? ${then}`);
        return confirmed;
    };
    const prepareMic = async () => {
        const raw = bitrate.value === "raw";
        await tx.prepare(raw ? "raw" : "opus", raw ? 0 : Number(bitrate.value));
    };
    const press = async () => {
        if (scanGate.running()) {
            held = false;
            scanGate.stopForTx("PTT");
            return;
        }
        if (calling)
            stopCall(""); // PTT takes over from an automatic call
        if (!confirmed) {
            // The dialog blocks the page, so a release during it may go unseen: the
            // confirmation only unlocks PTT, and transmitting needs a fresh press.
            confirmAntenna("(Then press and hold PTT again.)");
            held = false;
            return;
        }
        held = true;
        try {
            await prepareMic();
        }
        catch (err) {
            // No microphone or no permission: nothing keys, and PTT is not left
            // "held" (front-end review D4).
            held = false;
            errorBox.show(`The microphone did not open: ${err instanceof Error ? err.message : String(err)}`);
            return;
        }
        if (!held)
            return; // released while the microphone was opening
        txRequestId = connection.send("tx_request", { antenna_confirmed: true, purpose: "voice" });
    };
    const release = () => {
        held = false;
        if (lease !== null || tx.sending)
            end("");
    };
    txGate.busy = () => calling || held || lease !== null || tx.sending;
    tx.onMicLost = () => {
        // Keying on without sound helps nobody (front-end review D3).
        held = false;
        stopCall("");
        if (lease !== null || tx.sending)
            end("The microphone was lost: the transmission ended. The next PTT opens it again.");
        else
            errorBox.show("The microphone was lost. The next PTT opens it again.");
    };
    // Recorder and automatic call (owner's decisions 2026-11-09): the recording
    // (at most 15 s) lives in this page only. A call is an ordinary transmission
    // — a new lease each time, renewed by this page, with every limit — that
    // sends the recording instead of the microphone; the next one starts after
    // the pause. Calling stops on Stop, PTT, a hidden page, a lost connection,
    // any refusal or ended lease, and after CALL_WATCHDOG_MS without the
    // operator touching the page (like WSJT-X's Tx watchdog; cannot be turned off).
    const recordButton = el("rec-record");
    const playButton = el("rec-play");
    const callButton = el("rec-call");
    const interval = el("rec-interval");
    let recorded = null;
    let localPlay = null;
    let calling = false;
    let callTimer;
    let lastActivity = performance.now();
    for (const kind of ["pointerdown", "keydown"]) {
        document.addEventListener(kind, (e) => {
            if (isOperatorActivity(e))
                lastActivity = performance.now();
        }, true);
    }
    interval.value = loadSetting(TX_CALL_INTERVAL_KEY) ?? "15";
    const intervalS = () => Math.min(120, Math.max(5, Math.round(Number(interval.value) || 15)));
    interval.addEventListener("change", () => {
        interval.value = String(intervalS());
        saveSetting(TX_CALL_INTERVAL_KEY, interval.value);
    });
    const show = () => {
        recordButton.classList.toggle("recording", tx.recordingActive);
        callButton.classList.toggle("calling", calling);
        playButton.disabled = recorded === null || calling || tx.recordingActive;
        callButton.disabled = recorded === null || calling || tx.recordingActive;
        recordButton.disabled = calling;
    };
    const finishRecording = () => {
        const samples = tx.stopRecording();
        if (samples !== null)
            recorded = samples;
        show();
    };
    tx.onRecordEnd = finishRecording;
    const stopCall = (why) => {
        if (!calling)
            return;
        calling = false;
        window.clearTimeout(callTimer);
        tx.stopReplay();
        if (lease !== null || tx.sending || held)
            release();
        if (why !== "")
            errorBox.show(why);
        show();
    };
    const sendCall = () => {
        if (!calling || recorded === null)
            return;
        if (scanGate.running()) {
            stopCall("Automatic call stopped: a band scan is running");
            return;
        }
        held = true;
        tx.startReplay(recorded); // played only once the lease is granted (tx.sending)
        txRequestId = connection.send("tx_request", { antenna_confirmed: true, purpose: "voice" });
    };
    tx.onReplayEnd = () => {
        if (!calling)
            return;
        release(); // this call is over: give the lease back
        callTimer = window.setTimeout(sendCall, intervalS() * 1000);
    };
    window.setInterval(() => {
        if (!calling)
            return;
        if (performance.now() - lastActivity > CALL_WATCHDOG_MS) {
            stopCall("Automatic call stopped: 2 minutes without operator activity");
        }
    }, 1000);
    recordButton.addEventListener("click", () => {
        if (tx.recordingActive) {
            finishRecording();
            return;
        }
        void prepareMic().then(() => {
            tx.startRecording();
            show();
        });
    });
    playButton.addEventListener("click", () => {
        if (recorded === null)
            return;
        localPlay?.stop();
        localPlay = tx.playLocally(recorded);
    });
    callButton.addEventListener("click", () => {
        if (recorded === null)
            return;
        if (scanGate.running()) {
            scanGate.stopForTx("automatic call");
            return;
        }
        // Every automatic call is approved on its own (owner's request 2026-11-09).
        const approved = window.confirm(`Start the AUTOMATIC CALL on the antenna: ${onAir()}.\n\n` +
            `The recording (${(recorded.length / 48000).toFixed(1)} s) is transmitted, then again every ` +
            `${intervalS()} s, until you press Stop — or 2 minutes without you touching the page. Start?`);
        if (!approved)
            return;
        confirmed = true; // also covers the per-session antenna confirmation
        calling = true;
        lastActivity = performance.now();
        show();
        void prepareMic().then(sendCall);
    });
    el("rec-stop").addEventListener("click", () => {
        if (tx.recordingActive)
            finishRecording();
        localPlay?.stop();
        localPlay = null;
        stopCall("");
    });
    connection.onText = (message) => {
        if (typeof message.lease === "string" && typeof message.lease_timeout_s === "number") {
            if (!held) {
                lease = message.lease;
                end(""); // released before the answer came: give the lease back at once
                return;
            }
            lease = message.lease;
            tx.skipped = 0;
            tx.sending = true;
            button.classList.add("transmitting");
            startRenewing(() => {
                if (lease === null)
                    return;
                renewSentAt = performance.now();
                renewId = connection.send("tx_renew", { lease });
            }, (timer) => (renew = timer));
        }
        else if (renewId !== 0 && message.id === renewId && message.ok === true) {
            showTxState(message);
        }
        else if (message.event === "tx_ended" && message.lease === lease) {
            lease = null; // the server or guard ended it (limit, silence, error)
            stopCall("");
            end(`transmission ended: ${endReason(message)}`);
        }
        else if (message.ok === false && txRequestId !== 0 && message.id === txRequestId) {
            stopCall("");
            end(""); // the error window shows the refusal (Radio.handle)
        }
    };
    connection.onClose = () => {
        lease = null; // the server ends a lease whose connection is gone
        stopCall("Automatic call stopped: the connection to the server broke");
        end("");
    };
    button.addEventListener("pointerdown", (e) => {
        button.setPointerCapture(e.pointerId);
        void press();
    });
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
        button.addEventListener(name, release);
    }
    // Keyboard: left Ctrl + left Alt held together (owner's choice); letting
    // go of either one ends the transmission, like releasing the button.
    // Not while the operator types in a field or an open dialog, and any other
    // key pressed meanwhile ends it (front-end review 2026-12-18, W1).
    const keys = new PttKeys();
    const typing = (e) => typingTarget(e.target) || typingTarget(document.activeElement) || document.querySelector("dialog[open]") !== null;
    window.addEventListener("keydown", (e) => {
        const inField = typing(e);
        if (keys.claims(e.code, inField))
            e.preventDefault();
        const action = keys.keydown(e.code, e.repeat, inField);
        if (action === "press" && !held)
            void press();
        else if (action === "release" && held)
            release();
    });
    window.addEventListener("keyup", (e) => {
        if (keys.claims(e.code, typing(e)))
            e.preventDefault();
        if (keys.keyup(e.code) === "release")
            release();
    });
    window.addEventListener("blur", () => {
        keys.clear(); // keys released while the window was elsewhere are never reported
        if (!calling)
            release(); // a call may go on while another window has focus
    });
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden)
            return;
        stopCall("Automatic call stopped: the page was hidden");
        release();
    });
}
async function api(method, path, body) {
    try {
        const response = await fetch(path, {
            method,
            headers: body === undefined ? {} : { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
            credentials: "same-origin",
        });
        return (await response.json());
    }
    catch {
        return { ok: false, error: "network", message: "the server does not answer" };
    }
}
class AccountUi {
    constructor() {
        this.login = el("login-dialog");
        this.create = el("create-dialog");
        this.menu = el("account-dialog");
        this.takeOver = el("takeover-dialog");
        this.button = el("account-open");
        this.firstAccount = false;
        this.connection = null;
        this.account = null;
        for (const dialog of [this.login, this.create, this.takeOver]) {
            dialog.addEventListener("cancel", (e) => {
                if (dialog !== this.create || this.firstAccount)
                    e.preventDefault(); // nothing behind it
            });
        }
        el("takeover-wait").addEventListener("click", () => location.reload());
        el("login-form").addEventListener("submit", (e) => {
            e.preventDefault();
            void this.submitLogin();
        });
        el("create-form").addEventListener("submit", (e) => {
            e.preventDefault();
            void this.submitCreate();
        });
        el("password-form").addEventListener("submit", (e) => {
            e.preventDefault();
            void this.submitPassword();
        });
        el("create-cancel").addEventListener("click", () => this.create.close());
        el("account-close").addEventListener("click", () => this.menu.close());
        el("logout").addEventListener("click", () => void this.logout());
        el("add-account").addEventListener("click", () => {
            this.menu.close();
            this.openCreate(false);
        });
        this.button.addEventListener("click", () => {
            el("account-error").textContent = "";
            this.menu.showModal();
        });
        el("settings-export").addEventListener("click", () => void this.exportSettings());
        el("locator-set").addEventListener("click", () => void this.setLocator());
        const file = el("settings-file");
        el("settings-import").addEventListener("click", () => file.click());
        file.addEventListener("change", () => {
            const chosen = file.files?.[0];
            file.value = "";
            if (chosen !== undefined)
                void this.importSettings(chosen);
        });
    }
    // Settings as a file (owner's decision 2026-12-15): page settings, the
    // window layout and the QTH locator; never the radio's settings (rule 18).
    async exportSettings() {
        const account = this.account;
        if (account === null)
            return;
        const status = this.connection !== null ? await this.connection.request("status") : {};
        const version = typeof status.version === "string" ? status.version : "";
        const text = makeSettingsFile(version, account.callsign, account.locator, settings, layoutSettings());
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
        link.download = `remoteg90ctl-settings-${account.callsign.replace(/\//g, "-")}-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }
    // The administrator sets an account's QTH locator, and so its ITU region
    // (D54; owner's decision 2026-12-18, data review Z10).
    async setLocator() {
        const account = this.account;
        const error = el("account-error");
        error.textContent = "";
        if (account === null || !account.admin)
            return;
        const callsign = el("locator-account").value.trim().toUpperCase();
        const locator = el("locator-value").value.trim();
        if (callsign === "" || locator === "") {
            error.textContent = "give the account's callsign and the locator";
            return;
        }
        if (!window.confirm(`Set the QTH locator of ${callsign} to ${locator}? The ITU region, and the bands ${callsign} may transmit in, follow it.`))
            return;
        const answer = await api("PUT", "/api/locator", { callsign, locator });
        if (answer.ok !== true) {
            error.textContent = `${callsign}: ${String(answer.message ?? answer.error)}`;
            return;
        }
        error.textContent = `${callsign}: QTH locator ${String(answer.locator)}`;
        if (callsign === account.callsign.toUpperCase()) {
            account.locator = String(answer.locator);
            this.loggedIn(account);
        }
    }
    async importSettings(chosen) {
        const account = this.account;
        const error = el("account-error");
        error.textContent = "";
        if (account === null)
            return;
        let file;
        try {
            file = parseSettingsFile(await chosen.text());
        }
        catch (exc) {
            error.textContent = exc instanceof Error ? exc.message : String(exc);
            return;
        }
        if (!window.confirm(describeImport(file, account.callsign, account.locator, account.admin)))
            return;
        // The page settings first: refused (too many), nothing has changed. The
        // locator last, checked here already, so only a transmission can stop it
        // (review 2026-12-16, S1).
        // A file from before the windows shared their macros (typed-macros.ts).
        const page = { ...file.page, ...typedMacros((key) => file.page[key] ?? null).changes };
        window.clearTimeout(settingsTimer);
        await sendSettings(); // what this page changed, first: the file's values win
        const answer = await api("PUT", "/api/settings", { page });
        if (answer.ok !== true) {
            error.textContent = `page settings: ${String(answer.message ?? answer.error)}; nothing imported`;
            return;
        }
        for (const [key, value] of Object.entries(file.layout))
            saveLayout(key, value === "" ? null : value);
        // Only the administrator changes a locator (D54; data review Z10).
        if (account.admin && file.locator !== "" && file.locator.toUpperCase() !== account.locator.toUpperCase()) {
            const changed = await api("PUT", "/api/locator", { locator: file.locator });
            if (changed.ok !== true) {
                window.alert(`The page settings and the layout are imported; the QTH locator is not: ${String(changed.message ?? changed.error)}. Import the file again to change it.`);
            }
        }
        location.reload();
    }
    // The page's connection, once logged in: checked again before reconnecting.
    attach(connection) {
        this.connection = connection;
        connection.checkSession = async () => {
            const session = await this.fetchSession();
            if (session.error === "network")
                return null; // no answer: not a logout
            return this.evaluate(session) !== null;
        };
    }
    // On load: the account, or null (a dialog shows).
    async check() {
        return this.evaluate(await this.fetchSession());
    }
    async fetchSession() {
        return (await api("GET", "/api/session"));
    }
    // The account, or null: then the dialog that fits (login, first account,
    // the station in use) shows.
    evaluate(session) {
        if (session.accounts_unusable) {
            errorBox.show("The accounts file on the server is unusable: nobody can log in (see the system log).");
            return null;
        }
        if (session.first_account_needed) {
            this.openCreate(true);
            return null;
        }
        if (session.account && session.busy) {
            // Another account has the station: this page cannot open. The
            // administrator sees who it is and may close its page (owner's decision
            // 2026-11-13); nobody is thrown out without that click.
            this.connection?.stop();
            if (session.account.admin) {
                this.showTakeOver(session.busy, session.busy_since ?? null, session.busy_transmitting === true);
            }
            else {
                el("login-callsign").value = session.account.callsign;
                this.showLogin(`${session.busy} is logged in`);
            }
            return null;
        }
        if (session.account) {
            this.loggedIn(session.account);
            return session.account;
        }
        this.connection?.stop();
        this.showLogin(session.busy ? `${session.busy} is logged in` : "");
        return null;
    }
    showTakeOver(busy, since, transmitting) {
        this.button.hidden = true;
        const time = since === null ? "" : ` since ${new Date(since * 1000).toISOString().slice(11, 16)} UTC`;
        el("takeover-text").textContent =
            `${busy} is using the station${time}${transmitting ? " and is transmitting now" : ""}.`;
        const go = el("takeover-go");
        go.textContent = `Close ${busy}'s page and take over`;
        go.onclick = () => void this.submitTakeOver(busy, transmitting);
        el("takeover-error").textContent = "";
        if (!this.takeOver.open)
            this.takeOver.showModal();
    }
    async submitTakeOver(busy, transmitting) {
        const question = `Close ${busy}'s page and log ${busy} out?` +
            (transmitting ? ` ${busy} is transmitting: the transmission ends at once.` : "");
        if (!window.confirm(question))
            return;
        const answer = await api("POST", "/api/take-over", {});
        if (answer.ok !== true) {
            el("takeover-error").textContent = String(answer.message ?? answer.error);
            return;
        }
        location.reload(); // the station is free: the page starts with this account
    }
    showLogin(message) {
        this.button.hidden = true;
        el("login-error").textContent = message;
        if (!this.login.open)
            this.login.showModal();
    }
    openCreate(first) {
        this.firstAccount = first;
        el("create-title").textContent = first ? "Create the administrator account" : "Add an account";
        el("create-note").hidden = !first;
        el("create-cancel").hidden = first;
        el("create-error").textContent = "";
        el("create-form").reset();
        this.create.showModal();
    }
    loggedIn(account) {
        this.account = account;
        if (this.login.open)
            this.login.close();
        this.button.textContent = account.callsign;
        this.button.hidden = false;
        el("account-title").textContent = account.callsign;
        el("account-info").textContent =
            `QTH locator ${account.locator}${account.admin ? " · administrator: manages the accounts, restarts the server" : ""}`;
        el("add-account").hidden = !account.admin;
        el("locator-admin").hidden = !account.admin; // D54: the administrator only
        el("server-restart").hidden = !account.admin;
        el("config-download").hidden = !account.admin; // config.toml (D72)
        el("config-upload").hidden = !account.admin;
        el("system-log-open").hidden = !account.admin; // the server's log: administrator only
    }
    async submitLogin() {
        const answer = await api("POST", "/api/login", {
            callsign: el("login-callsign").value,
            password: el("login-password").value,
        });
        el("login-password").value = "";
        if (answer.ok !== true) {
            el("login-error").textContent = String(answer.message ?? answer.error);
            return;
        }
        location.reload(); // starts the page with the account's settings
    }
    async submitCreate() {
        const error = el("create-error");
        const password = el("create-password").value;
        if (password !== el("create-password2").value) {
            error.textContent = "the passwords differ";
            return;
        }
        const body = {
            callsign: el("create-callsign").value,
            locator: el("create-locator").value,
            password,
        };
        const answer = await api("POST", this.firstAccount ? "/api/first-account" : "/api/accounts", body);
        if (answer.ok !== true) {
            error.textContent = String(answer.message ?? answer.error);
            return;
        }
        this.create.close();
        const account = answer.account;
        if (this.firstAccount)
            location.reload();
        else
            errorBox.show(`Account ${account.callsign} added.`, "info");
    }
    async submitPassword() {
        const error = el("account-error");
        const password = el("new-password").value;
        if (password !== el("new-password2").value) {
            error.textContent = "the new passwords differ";
            return;
        }
        const answer = await api("POST", "/api/password", {
            old_password: el("old-password").value,
            new_password: password,
        });
        if (answer.ok !== true) {
            error.textContent = String(answer.message ?? answer.error);
            return;
        }
        el("password-form").reset();
        this.menu.close(); // the server closes the page; it reconnects with the new session
    }
    async logout() {
        this.menu.close();
        this.connection?.stop();
        window.clearTimeout(settingsTimer); // a pending save would be refused after logout
        await api("PUT", "/api/settings", { page: Object.fromEntries(settings) });
        await api("POST", "/api/logout", {});
        location.reload();
    }
}
// Station log (stage 9, D30, D50): this account's own log. The form takes the
// frequency and mode from the radio; the time is the moment of saving (owner's
// decision 2026-11-09). Saving never touches the radio.
const LOG_MODES = ["SSB", "USB", "LSB", "CW", "AM", "FM", "FT8", "FT4", "RTTY", "PSK31", "PSK63", "OLIVIA 8/250", "SSTV", "JS8"];
const RADIO_TO_LOG = {
    USB: "USB",
    "U-D": "USB",
    LSB: "LSB",
    "L-D": "LSB",
    CW: "CW",
    "CW-R": "CW",
    AM: "AM",
    FM: "FM",
};
function defaultRst(mode) {
    if (mode === "CW" || mode === "RTTY" || mode === "PSK31" || mode === "PSK63" || mode === "OLIVIA 8/250")
        return "599";
    if (mode === "SSTV")
        return "595"; // readability, strength, vision (RSV)
    if (mode === "FT8" || mode === "FT4" || mode === "JS8")
        return "";
    return "59";
}
class StationLog {
    constructor(connection, radio, callsign) {
        this.connection = connection;
        this.radio = radio;
        this.box = el("logbook");
        this.form = el("qso-form");
        this.call = el("qso-call");
        this.sent = el("qso-rst-sent");
        this.rcvd = el("qso-rst-rcvd");
        this.mode = el("qso-mode");
        this.freq = el("qso-freq");
        this.date = el("qso-date");
        this.time = el("qso-time");
        this.error = el("qso-error");
        this.worked = el("qso-worked");
        this.search = el("log-search");
        this.rows = el("log-rows");
        this.editing = null;
        // Date and time follow the clock (UTC) until typed in (owner's request
        // 2026-11-26); Save and Clear set them following again.
        this.timeTyped = false;
        el("logbook-name").textContent = `Log — ${callsign}`;
        for (const mode of LOG_MODES)
            this.mode.add(new Option(mode, mode));
        el("log-open").addEventListener("click", () => this.toggle());
        el("logbook-close").addEventListener("click", () => (this.box.hidden = true));
        el("qso-cancel").addEventListener("click", () => this.clear());
        this.form.addEventListener("submit", (e) => {
            e.preventDefault();
            void this.save();
        });
        this.mode.addEventListener("change", () => {
            // Reports still at the old mode's default follow the new mode.
            for (const input of [this.sent, this.rcvd]) {
                if (["59", "599", ""].includes(input.value))
                    input.value = defaultRst(this.mode.value);
            }
        });
        this.call.addEventListener("input", () => {
            window.clearTimeout(this.workedTimer);
            this.workedTimer = window.setTimeout(() => void this.showWorked(), 300);
        });
        this.search.addEventListener("input", () => {
            window.clearTimeout(this.searchTimer);
            this.searchTimer = window.setTimeout(() => void this.refresh(), 300);
        });
        el("log-import").addEventListener("change", (e) => void this.importFile(e));
        for (const input of [this.date, this.time])
            input.addEventListener("input", () => (this.timeTyped = true));
        window.setInterval(() => this.followClock(), 1000);
        connection.onEvent = (message) => {
            if (message.event === "log_changed" && !this.box.hidden)
                void this.refresh();
        };
        // QSOs saved elsewhere while the connection was down.
        const opened = connection.onOpen;
        connection.onOpen = () => {
            opened();
            if (!this.box.hidden)
                void this.refresh();
        };
    }
    toggle() {
        this.box.hidden = !this.box.hidden;
        if (!this.box.hidden) {
            if (this.editing === null)
                this.clear();
            void this.refresh();
            this.call.focus();
        }
    }
    // A QSO from another window (RTTY): the log opens with the call and the mode.
    startQso(call, mode, more = {}) {
        this.box.hidden = false;
        this.clear();
        if (LOG_MODES.includes(mode)) {
            this.mode.value = mode;
            this.sent.value = this.rcvd.value = defaultRst(mode);
        }
        this.call.value = call;
        if (more.grid !== undefined)
            el("qso-grid").value = more.grid;
        if (more.sent !== undefined)
            this.sent.value = more.sent;
        if (more.rcvd !== undefined)
            this.rcvd.value = more.rcvd;
        void this.refresh();
        this.call.focus();
    }
    // A new QSO: frequency and mode from the radio, default reports.
    clear() {
        this.editing = null;
        this.box.classList.remove("editing");
        this.form.reset();
        const mode = RADIO_TO_LOG[this.radio.modeName ?? ""] ?? "SSB";
        this.mode.value = mode;
        this.sent.value = this.rcvd.value = defaultRst(mode);
        const hz = this.radio.frequencyHz;
        this.freq.value = hz === null ? "" : (hz / 1e6).toFixed(6);
        this.error.textContent = this.worked.textContent = "";
        el("qso-save").textContent = "Save";
        this.timeTyped = false;
        this.followClock();
        this.call.focus();
    }
    followClock() {
        if (this.timeTyped || this.editing !== null || this.box.hidden)
            return;
        const now = new Date().toISOString(); // 2026-11-26T19:03:05.123Z
        this.date.value = now.slice(0, 10);
        this.time.value = now.slice(11, 19);
    }
    fields() {
        const value = (id) => el(id).value;
        const fields = {
            call: this.call.value,
            rst_sent: this.sent.value,
            rst_rcvd: this.rcvd.value,
            name: value("qso-name"),
            qth: value("qso-qth"),
            gridsquare: value("qso-grid"),
            comment: value("qso-comment"),
            mode: this.mode.value,
            freq_hz: Math.round(Number(this.freq.value.replace(",", ".")) * 1e6),
        };
        // As shown (2026-11-26, 19:03:05) or typed without the separators.
        fields.qso_date = this.date.value.replace(/[-.\s]/g, "");
        fields.time_on = this.time.value.replace(/[:\s]/g, "");
        if (this.editing !== null)
            fields.qso_id = this.editing;
        return fields;
    }
    async save() {
        const answer = await this.connection.request(this.editing === null ? "log_add" : "log_update", this.fields());
        if (answer.ok !== true) {
            this.error.textContent = String(answer.message ?? answer.error);
            return;
        }
        const qso = answer.qso;
        this.clear();
        if (qso.dupe)
            this.worked.textContent = `${qso.call} saved — a dupe (same band and mode today)`;
        else
            this.worked.textContent = `${qso.call} saved`;
        await this.refresh();
    }
    async showWorked() {
        const call = this.call.value.trim();
        if (call.length < 3 || this.editing !== null) {
            this.worked.textContent = "";
            return;
        }
        const answer = await this.connection.request("log_worked", { call });
        const worked = (answer.worked ?? []);
        this.worked.textContent =
            worked.length === 0
                ? "new"
                : `worked: ${worked.map((q) => `${formatDate(q.qso_date)} ${q.band} ${q.mode}`).join(", ")}`;
    }
    async refresh() {
        const answer = await this.connection.request("log_list", { search: this.search.value, limit: 200 });
        if (answer.ok !== true) {
            this.error.textContent = String(answer.message ?? answer.error);
            return;
        }
        el("log-total").textContent = `${String(answer.total)} QSOs`;
        this.rows.replaceChildren(...answer.qsos.map((qso) => this.row(qso)));
    }
    row(qso) {
        const tr = document.createElement("tr");
        if (qso.dupe) {
            tr.className = "dupe";
            tr.title = "Dupe: the same call, band and mode on the same UTC day";
        }
        const cells = [
            formatDate(qso.qso_date),
            `${qso.time_on.slice(0, 2)}:${qso.time_on.slice(2, 4)}`,
            qso.call,
            qso.band,
            (qso.freq_hz / 1e6).toFixed(4),
            qso.mode,
            qso.rst_sent,
            qso.rst_rcvd,
            qso.name,
            qso.gridsquare,
            qso.comment,
        ];
        for (const text of cells) {
            const td = document.createElement("td");
            td.textContent = text;
            tr.append(td);
        }
        const remove = document.createElement("button");
        remove.textContent = "×";
        remove.title = "Delete this QSO";
        remove.addEventListener("click", (e) => {
            e.stopPropagation();
            if (window.confirm(`Delete the QSO with ${qso.call} on ${formatDate(qso.qso_date)}?`)) {
                void this.connection.request("log_delete", { qso_id: qso.id }).then((answer) => {
                    this.error.textContent = answer.ok === true ? "" : `Not deleted: ${String(answer.message ?? answer.error)}`;
                    void this.refresh();
                });
            }
        });
        const td = document.createElement("td");
        td.append(remove);
        tr.append(td);
        tr.addEventListener("click", () => this.edit(qso));
        return tr;
    }
    edit(qso) {
        this.editing = qso.id;
        this.box.classList.add("editing");
        this.call.value = qso.call;
        this.sent.value = qso.rst_sent;
        this.rcvd.value = qso.rst_rcvd;
        el("qso-name").value = qso.name;
        el("qso-qth").value = qso.qth;
        el("qso-grid").value = qso.gridsquare;
        el("qso-comment").value = qso.comment;
        this.mode.value = qso.mode;
        this.freq.value = (qso.freq_hz / 1e6).toFixed(6);
        this.date.value = formatDate(qso.qso_date);
        this.time.value = qso.time_on.replace(/^(\d\d)(\d\d)(\d\d)?$/, (_m, h, m, s) => `${h}:${m}${s === undefined ? "" : `:${s}`}`);
        el("qso-save").textContent = "Save changes";
        this.error.textContent = "";
        this.worked.textContent = `editing the QSO with ${qso.call}`;
    }
    async importFile(e) {
        const input = e.target;
        const file = input.files?.[0];
        input.value = "";
        if (file === undefined)
            return;
        try {
            const response = await fetch("/api/logbook/import", {
                method: "POST",
                body: await file.text(),
                credentials: "same-origin",
            });
            const answer = (await response.json());
            if (answer.ok !== true)
                throw new Error(String(answer.message ?? answer.error));
            this.worked.textContent =
                `import: ${String(answer.added)} added, ${String(answer.skipped)} already in the log` +
                    (Number(answer.failed) > 0 ? `, ${String(answer.failed)} not readable` : "");
        }
        catch (err) {
            errorBox.show(`ADIF import: ${String(err instanceof Error ? err.message : err)}`);
        }
        await this.refresh();
    }
}
// FT8/FT4 reception (stage 6, decisions.md D52): the radio goes to the mode's
// dial frequency in U-D, the audio to Opus 48 kbit/s, and every whole cycle of
// that audio, before the page's processing, goes to ft8ts in a Web Worker.
// Stopping brings back the frequency, mode and quality from before.
const FT8_KEY = "remoteg90ctl.ft8";
const FT8_ROWS_KEPT = 300;
const FT8_BITRATE = "48";
// FT8/FT4 transmission (stage 7, D53).
const FT8_WATCHDOG_MS = 6 * 60 * 1000; // D53: as WSJT-X's Tx watchdog
// Grids remembered from the decodes (one entry per station).
const GRIDS_KEPT = 5000;
const FT8_LEASE_AHEAD_MS = 1500; // the lease is taken this long before the cycle
// The message goes out once the previous cycle is decoded, at the latest this
// long after the cycle start (the server starts it 0.5 s in, or at once if
// later): FT8 is still decoded when started 1 s late, FT4 only a few tenths
// (review 2026-11-15; an answer decoded later waits a cycle).
const FT8_MESSAGE_DEADLINE_MS = { FT8: 1000, FT4: 300 };
// After tuning to a dial: how long the radio may take to report it before
// automatic transmissions are halted as being off the dial.
const FT8_TUNE_SETTLE_MS = 5000;
const FT8_JOIN_LATE_MS = 1000;
// Server time at a clock frame's arrival: the frame's time plus roughly the
// audio's way here (card block, queue, network).
const FT8_AUDIO_DELAY_MS = 150;
// The server confirms a played signal (ft8_sent) when it is over; without it
// the page gives the lease back this long after the signal should have ended,
// instead of renewing it until the hard limit (code review 2026-11-10, point 1).
const FT8_CONFIRM_GRACE_MS = 3000;
const FT8_SERVER_STALL_MS = 1000; // MAX_STALL_S of the server's player (ft8_tx.py)
// A line across a decode list where reception starts or moves to another band
// (owner's decision 2026-12-10), e.g. "— 80m 3.5780 MHz · 21:15 UTC —".
function bandSeparator(className, columns, label, hz) {
    const tr = document.createElement("tr");
    tr.className = className;
    const td = document.createElement("td");
    td.colSpan = columns;
    td.textContent = `— ${label} ${(hz / 1e6).toFixed(4)} MHz · ${new Date().toISOString().slice(11, 16)} UTC —`;
    tr.append(td);
    return tr;
}
// One of the FT8/FT4, RTTY and CW windows at a time (owner's request
// 2026-11-24): opening one closes the others, with their reception and any
// transmission of theirs.
// A window may refuse to be closed (the FT8 band scan asks the operator):
// then the other window does not open.
const modeWindows = new Map();
function openingModeWindow(name) {
    for (const [other, close] of modeWindows)
        if (other !== name && close() === false)
            return false;
    return true;
}
// JS8 reception (decisions.md D67; D64 point 11): its own window, as the
// FT8/FT4 window: opening or closing it changes nothing in the radio; its
// Start tunes the radio to the band's JS8 frequency in U-D, and every whole
// period of each submode chosen is decoded in a Web Worker (js8-worker.ts), on
// the audio before any processing (as FT8, D52); its Stop puts the radio back
// as it was. Messages are joined frame by frame; the stations heard are
// listed. Transmission (D68) is in the same window; a QSO goes to the
// station log only through its Log button.
const JS8_KEY = "remoteg90ctl.js8";
const JS8_SUBMODE_LETTER = { Normal: "A", Fast: "B", Turbo: "C", Slow: "E" };
const JS8_QUEUE_MAX = 6; // periods waiting for the decoder; older ones are dropped
// In the "to" list besides JS8Call's own groups (owner's decision 2026-12-10).
// A request to pass a message on waits this long for the operator's Forward.
const JS8_RELAY_WAIT_MS = 30 * 60000;
const JS8_FIXED_GROUPS = ["@R1EMCOR"];
const JS8_WATCHDOG_MS = 6 * 60 * 1000; // AGENTS.md section 10 (D68): everything stops
const JS8_LEASE_AHEAD_MS = 300; // the lease is asked for this long before the period
const JS8_SENT_GRACE_MS = 2500; // the server's confirmation may come this late
const JS8_DUTY_S = 420; // D31, D71: in any 600 s; the guard's own limit replaces it
const JS8_NO_AUDIO_MS = 3000;
const JS8_WAITING = "waiting for the first whole periods";
const JS8_HEARD_KEPT = 300; // stations in the list; the longest unheard go first
const JS8_HB_INTERVAL_MS = 30 * 60 * 1000; // D68: an automatic heartbeat at most this often
const JS8_ACK_AGAIN_MS = 30 * 60 * 1000; // one acknowledgement a station in this time
const JS8_ACK_WAIT_MS = 30 * 1000; // a heartbeat not answered by then is left
const JS8_REPLY_WAIT_MS = 60 * 1000; // an automatic reply not sent by then is left
class Js8Window {
    // The radio on the band's JS8 frequency in U-D (code review 2026-12-11,
    // C1 and D1): elsewhere nothing is sent and nothing heard is listed.
    offFrequency() {
        const dial = JS8_DIAL_HZ[this.stored.band];
        if (this.radio.frequencyHz === dial && this.radio.modeName === "U-D")
            return null;
        return `the radio left the JS8 frequency (${this.stored.band} ${dial / 1e6} MHz U-D)`;
    }
    constructor(connection, radio, view, listening, log, mycall, locator, admin) {
        this.connection = connection;
        this.radio = radio;
        this.view = view;
        this.listening = listening;
        this.log = log;
        this.mycall = mycall;
        this.locator = locator;
        this.admin = admin;
        this.box = el("js8");
        this.bandSelect = el("js8-band");
        this.submodeBox = el("js8-submodes");
        this.state = el("js8-state");
        this.rows = el("js8-rows");
        this.heardRows = el("js8-heard-rows");
        this.run = el("js8-run");
        this.starting = false; // listening starting, before the radio is tuned
        this.bands = []; // lines where reception started or changed band
        this.stored = { band: "20m", off: [], txMode: "Normal", tone: 1500, level: -10, groups: [], info: "", status: "", mailGroups: [] };
        // Transmission (D68): each message on a click, one frame a period, a lease each.
        this.toInput = el("js8-to");
        this.textInput = el("js8-text");
        this.previewBox = el("js8-preview");
        this.sendButton = el("js8-send");
        this.txModeSelect = el("js8-tx-mode");
        this.toneInput = el("js8-tone");
        this.freeButton = el("js8-free");
        this.bandHeard = new BandHeard(); // for "free TX"
        this.sentUntil = -Infinity; // UTC ms: periods begun earlier hold our own transmission
        this.levelInput = el("js8-level");
        this.txState = el("js8-txstate");
        this.words = null;
        this.sending = false;
        // The operator's or an automation's message going out: its line in the list
        // and how far it got, to mark it at once when cut short (owner's request
        // 2026-12-11).
        this.outgoing = null;
        this.sendRun = 0;
        this.lastSent = null; // for AGN? // counts the messages begun and the halts
        this.waitingFromFields = false; // the operator's message, before its first frame
        this.txButton = el("js8-send"); // red while sending
        this.stopRequested = false;
        this.lease = null;
        this.sentWaiter = null;
        this.lastActivity = performance.now();
        this.serverOffsets = [];
        this.activity = new Map(); // tone (Hz) -> UTC ms it was last heard
        this.lastAudio = 0; // performance.now() of the last audio frame
        this.noAudio = false; // the window says so
        this.collectors = [];
        this.worker = null;
        this.queue = [];
        this.busy = false;
        this.before = null;
        this.lines = [];
        this.heard = new Map();
        this.tunedAt = 0; // performance.now() of the window's last tuning
        this.reportsBand = null; // the band the reports heard were given on
        // The mailbox (D68; owner's decisions 2026-12-11), kept on the server.
        this.mailbox = [];
        this.askedFor = new Map(); // stored message id -> the path back to the station that asked for it
        // Requests to pass a message on, waiting for the operator's Forward (D68).
        this.relays = [];
        this.mailRows = el("js8-mail-rows");
        this.mailState = el("js8-mail-state");
        this.clockSynchronized = false; // as the server last said; it checks again itself
        this.messageStopped = null;
        this.messageProgress = () => { };
        this.messageOnAir = false;
        // Received text for the EmComm view (set in main).
        this.onMessageReceived = () => { };
        // Set by the page: called before reception starts (it ends a pause).
        this.beforeStart = async () => { };
        /** Decoding started (true) or stopped (false): "Heard by" follows it (D70). */
        this.onListening = () => { };
        // The "to" list: JS8Call's groups, ours, and the operator's own, which the
        // button next to "to" keeps on the account or drops (owner's decision 2026-12-10).
        this.groupKeep = el("js8-group-keep");
        // Heartbeats and their acknowledgements (D68, AGENTS.md section 10): only
        // with their [js8] key, the HB checkbox ticked and reception on; Stop
        // clears the checkbox, and a page load starts with it clear.
        this.hbBox = el("js8-hb-auto");
        this.keys = null;
        this.dutyS = JS8_DUTY_S; // the guard's duty_max_tx_s, once the status has come
        this.dutyWindowS = 600; // and its duty_window_s (review 2026-12-16, D2)
        // Automatic replies (D68, AGENTS.md section 10): only with [js8] auto_reply,
        // the AUTO checkbox ticked and reception on; Stop clears it, and a page
        // load starts with it clear.
        this.autoBox = el("js8-auto");
        this.infoInput = el("js8-info");
        this.statusInput = el("js8-status");
        this.answered = new Set(); // keys of the lines looked at for a query
        // Automatic replies waiting; a stored message handed out is a "delivery".
        // fallback: where a message passed on or handed out goes when it cannot go
        // by itself (waited too long, refused, AUTO cleared): to the operator's
        // Forward or Deliver (code review 2026-12-12).
        this.replies = [];
        this.lastAutoHb = null; // server UTC ms
        this.acks = new Map(); // heartbeats to answer
        this.acked = new Map(); // call -> server UTC ms of our acknowledgement
        el("js8-log").addEventListener("click", () => this.logQso());
        try {
            this.stored = { ...this.stored, ...JSON.parse(loadSetting(JS8_KEY) ?? "{}") };
        }
        catch {
            // keep the defaults
        }
        if (!(this.stored.band in JS8_DIAL_HZ))
            this.stored.band = "20m";
        if (!Array.isArray(this.stored.groups))
            this.stored.groups = [];
        this.stored.groups = this.stored.groups.filter((g) => typeof g === "string" && isOwnGroup(g));
        if (!Array.isArray(this.stored.mailGroups))
            this.stored.mailGroups = [];
        this.stored.mailGroups = this.stored.mailGroups.filter((g) => typeof g === "string" && isMailGroup(g));
        this.installMailGroups();
        this.installRelay();
        this.bandSelect.replaceChildren(...Object.entries(JS8_DIAL_HZ).map(([name, hz]) => new Option(`${name} ${(hz / 1e6).toFixed(4)}`, name)));
        this.bandSelect.value = this.stored.band;
        this.submodeBox.replaceChildren(...SUBMODES.map((mode) => {
            const label = document.createElement("label");
            const input = document.createElement("input");
            input.type = "checkbox";
            input.checked = !this.stored.off.includes(mode.name);
            input.addEventListener("change", () => {
                this.stored.off = SUBMODES.filter((_, i) => !this.submodeBox.querySelectorAll("input")[i].checked).map((m) => m.name);
                this.keep();
                if (this.running)
                    this.collect();
            });
            label.title = `${mode.name}: ${mode.seconds} s periods`;
            label.append(input, ` ${mode.name}`);
            return label;
        }));
        this.bandSelect.addEventListener("change", () => {
            this.stored.band = this.bandSelect.value;
            this.keep();
            if (this.running) {
                this.halt(""); // a message under way belongs to the band it began on
                this.collect(); // a period with two frequencies decodes neither well
                this.tune();
            }
        });
        this.installTx();
        // As the FT8/FT4 window: another decoding window stops reception here;
        // opening and closing the window only shows and hides it.
        modeWindows.set("js8", () => {
            if (this.receiving)
                this.stop();
            this.hide();
        });
        el("js8-open").addEventListener("click", () => {
            if (!this.box.hidden) {
                this.hide();
                return;
            }
            if (!openingModeWindow("js8"))
                return;
            this.box.hidden = false;
            void this.loadMailbox();
            el("js8-open").classList.add("active");
        });
        el("js8-close").addEventListener("click", () => this.hide());
        this.run.addEventListener("click", () => {
            if (this.receiving)
                this.stop();
            else
                void this.start();
        });
        if (listening === null)
            this.run.disabled = true;
        // No mode is remembered for a band while it runs (as FT8/FT4).
        const before = radio.digitalActive;
        radio.digitalActive = () => before() || this.running;
        // While JS8 receives, a click on the waterfall or scale sets the TX tone
        // there instead of tuning (as the FT8/FT4 window; owner's decision
        // 2026-12-10); not while a message is being sent (as JS8Call).
        const click = radio.onClickHz;
        radio.onClickHz = (hz) => {
            const dial = radio.frequencyHz;
            if (!this.running || dial === null)
                return click?.(hz) ?? false;
            if (this.sending) {
                this.txState.textContent = "the tone stays while a message is being sent";
                return true;
            }
            // Only inside the audio passband (code review 2026-12-11, D3).
            const tone = Math.round(hz - dial);
            const highest = Math.floor(2800 - 8 * (RATE / this.txSubmode().nsps));
            if (tone < 200 || tone > highest) {
                this.txState.textContent = `tone ${tone} Hz: outside 200-${highest} Hz, not changed`;
                return true;
            }
            this.setTone(tone);
            return true;
        };
        radio.retuneListeners.push(() => window.setTimeout(() => this.showTxMark(), 0)); // once the new one is read
    }
    get running() {
        return this.collectors.length > 0;
    }
    // Reception started (the radio tuned) or starting.
    get receiving() {
        return this.starting || this.before !== null;
    }
    keep() {
        saveSetting(JS8_KEY, JSON.stringify(this.stored));
    }
    // ---- A message of the EmComm view (D69). It goes out as any message typed
    // here (D68): one frame a period, each a lease of this page, with every
    // limit and Stop.
    // Why a message cannot go now, or "" when it can. The window is started and
    // the band chosen by the operator, not by the message.
    get notReady() {
        if (!this.running)
            return "open the JS8 window first, choose the band and press Start";
        if (this.sending || this.messageStopped !== null)
            return "a JS8 transmission is under way";
        const off = this.offFrequency();
        if (off !== null)
            return off;
        if (this.serverNow() === null)
            return "the server's clock is not known yet; wait a moment";
        if (!this.clockSynchronized)
            return "the server's clock is not synchronised";
        return "";
    }
    // For the station list of the EmComm view: the operator checks them in there.
    get heardStations() {
        const now = this.serverNow() ?? Date.now();
        return [...this.heard.values()].map((h) => ({ call: h.call, grid: h.grid, snr: h.lastSnr, at: h.at, ago: Math.max(0, (now - h.at) / 1000) }));
    }
    // How a message would go: what is read, and the time it takes.
    async planMessage(to, text) {
        const { encoder, reader } = await this.wordList();
        const frames = this.framesOf(to, text, encoder);
        if (frames === null)
            return null;
        const mode = this.txSubmode();
        return {
            shown: frames.map((f) => unpackFrame(f.frame, f.flags, reader).text).join("").trim(),
            submode: mode.name,
            tone: this.stored.tone,
            frames: frames.length,
            seconds: js8Seconds(frames.length, 79 * (mode.nsps / RATE), mode.startDelayMs / 1000),
            lasts: frames.length * mode.seconds,
        };
    }
    // Sends `text` to a station and says how it ended: in full, or why it was cut.
    async sendMessage(to, text, progress) {
        const why = this.notReady;
        if (why !== "")
            return { complete: false, onAir: false, why };
        this.messageOnAir = false;
        this.messageProgress = progress;
        // A stop ends it at once, also while it waits for its next period.
        const stopped = new Promise((resolve) => (this.messageStopped = resolve));
        const result = await Promise.race([
            this.send(to, text).then((sent) => (sent ? null : this.txState.textContent || "not sent")),
            stopped,
        ]);
        this.messageStopped = null;
        this.messageProgress = () => { };
        return result === null ? { complete: true, onAir: true, why: "" } : { complete: false, onAir: this.messageOnAir, why: result };
    }
    stopMessage() {
        if (this.messageStopped !== null)
            this.halt("");
    }
    tune() {
        const dial = JS8_DIAL_HZ[this.stored.band];
        this.tunedAt = performance.now();
        // Reports given to us belong to the band they were given on (code
        // review 2026-12-11, D2; owner's decision): Log takes none from another.
        if (this.reportsBand !== this.stored.band)
            for (const heard of this.heard.values())
                heard.rcvd = null;
        this.reportsBand = this.stored.band;
        this.connection.send("set_mode", { mode: "U-D" });
        this.connection.send("set_frequency", { hz: dial });
        this.view.showRange(dial, dial + 3200, dial);
        this.bands.push({ at: Date.now(), row: bandSeparator("js8-band", 5, this.stored.band, dial) });
        if (this.bands.length > 50)
            this.bands.shift();
        this.show();
    }
    hide() {
        this.box.hidden = true;
        el("js8-open").classList.remove("active");
    }
    async start() {
        if (this.listening === null || this.starting)
            return;
        this.starting = true;
        this.run.textContent = "Stop";
        this.run.classList.add("active");
        el("js8-open").classList.add("listening"); // as Start, seen with the window closed (owner's request 2026-12-12)
        await this.beforeStart();
        this.listening.setBitrateOverride(FT8_BITRATE);
        const listening = await this.listening.ensureListening();
        if (!this.starting)
            return; // stopped meanwhile
        this.starting = false;
        if (!listening) {
            this.listening.setBitrateOverride(null);
            this.state.textContent = "listening could not start";
            this.run.textContent = "Start";
            this.run.classList.remove("active");
            el("js8-open").classList.remove("listening"); // as Start, seen with the window closed (owner's request 2026-12-12)
            return;
        }
        this.before = { hz: this.radio.frequencyHz, mode: this.radio.intendedMode };
        // For transmitting; receiving does not need it.
        this.wordList().then(() => this.preview(), (err) => (this.txState.textContent = String(err instanceof Error ? err.message : err)));
        void this.loadKeys();
        void this.loadMailbox();
        this.listening.audio.setDigital(true);
        this.connection.slowWaterfall("js8", true);
        this.tune();
        this.collect();
        this.view.setJs8Bands(true);
        this.view.setDigitalBand(JS8_DECODE_BAND_HZ);
        this.showTxMark();
        this.onListening(true);
    }
    // One collector a submode switched on, all fed from the same audio.
    collect() {
        const audio = this.listening?.audio;
        if (audio === undefined)
            return;
        this.collectors = SUBMODES.filter((m) => !this.stored.off.includes(m.name)).map((mode) => {
            const collector = new SlotCollector(48000, mode.seconds * 1000);
            collector.onSlot = (slot) => {
                if (slot.coverage < MIN_COVERAGE)
                    return;
                // Off the JS8 frequency: paused until the radio is back (owner's decision 2026-12-11).
                const off = this.offFrequency();
                if (off !== null) {
                    this.state.textContent = `${off}: reception paused`;
                    return;
                }
                this.decode({ submode: mode.name, startMs: slot.startMs, samples: slot.samples, sampleRate: 48000 });
            };
            return collector;
        });
        const collectors = this.collectors;
        const waiting = collectors.length === 0 ? "no submode chosen" : JS8_WAITING;
        this.lastAudio = performance.now(); // counted from here, not from the page's load
        this.noAudio = false;
        audio.onClock = (clock) => {
            this.clockSynchronized = clock.synchronized === true;
            for (const c of collectors)
                c.setClock(clock);
            // The server's clock, for the periods to transmit in (as FT8/FT4).
            this.serverOffsets.push(clock.utcMs + FT8_AUDIO_DELAY_MS - Date.now());
            if (this.serverOffsets.length > 10)
                this.serverOffsets.shift();
        };
        audio.onPcm = (seq, samples) => {
            this.lastAudio = performance.now();
            if (this.noAudio) {
                this.noAudio = false;
                this.state.textContent = waiting;
            }
            for (const c of collectors)
                c.push(seq, samples);
        };
        const previous = this.radio.onRetune;
        this.radio.onRetune = () => {
            previous();
            for (const c of collectors)
                c.reset();
        };
        this.state.textContent = waiting;
    }
    decode(request) {
        this.queue.push(request);
        if (this.queue.length > JS8_QUEUE_MAX) {
            this.queue.shift();
            this.state.textContent = "the decoder is behind: a period was skipped (switch off a submode on a slow device)";
        }
        this.next();
    }
    next() {
        if (this.busy || this.queue.length === 0)
            return;
        const request = this.queue.shift();
        if (request === undefined)
            return;
        if (this.worker === null) {
            this.worker = new Worker("/static/js8-worker.js", { type: "module" });
            this.worker.onmessage = (e) => {
                this.busy = false;
                this.decoded(e.data);
                this.next();
            };
            const worker = this.worker;
            worker.onerror = (e) => {
                // Also when its script could not be loaded (then without a message):
                // a new worker is made for the next period.
                worker.terminate();
                if (this.worker !== worker)
                    return;
                this.worker = null;
                this.busy = false;
                errorBox.show(`JS8 decoder: ${e.message ?? "it could not be loaded"}; tried again with the next period`);
            };
        }
        this.busy = true;
        this.worker.postMessage(request, [request.samples.buffer]);
    }
    decoded(answer) {
        if (!this.running)
            return;
        const when = new Date(answer.startMs).toISOString().slice(11, 19);
        if (answer.error !== undefined) {
            this.state.textContent = `${when} ${answer.submode}: decoder error`;
            errorBox.show(`JS8 decoder: ${answer.error}`);
            return;
        }
        const off = this.offFrequency();
        if (off !== null) {
            this.state.textContent = `${off}: reception paused`;
            return;
        }
        if (!this.sending && answer.startMs >= this.sentUntil)
            this.bandHeard.add(answer.startMs, this.radio.frequencyHz, answer.power);
        const decodes = answer.decodes ?? [];
        closeStale(this.lines, answer.startMs);
        this.state.textContent = `${when} ${answer.submode}: ${decodes.length} decoded in ${(answer.ms / 1000).toFixed(1)} s`;
        for (const d of decodes) {
            addFrame(this.lines, { submode: d.submode, freq: d.freq, snr: d.snr, text: d.text, flags: d.flags }, answer.startMs);
            // Where the band is busy, for a heartbeat's free tone.
            this.activity.set(Math.round(d.freq), answer.startMs);
            if (d.type === "heartbeat" && d.from !== null && d.text.includes("@HB HEARTBEAT") && d.from.replace(/\/P$/, "") !== this.mycall.replace(/\/P$/, "")) {
                this.heardHeartbeat(d.from, d.snr, answer.startMs);
            }
            // Stations heard: the senders only (not whom they call), never this station
            // itself (owner's report 2026-12-10).
            const call = d.from;
            if (call === null || call === "" || call.startsWith("@") || call === "<....>" || call.replace(/\/P$/, "") === this.mycall.replace(/\/P$/, ""))
                continue;
            const old = this.heard.get(call);
            // The strongest SNR heard from the station (owner's choice 2026-12-09); a
            // locator once sent is kept.
            // The report it gave this station: "CALL: MYCALL SNR -12" or "… HEARTBEAT SNR -12".
            const report = /^\S+: (\S+) (?:HEARTBEAT )?SNR ([+-]\d{2})\b/.exec(d.text);
            const rcvd = report !== null && report[1].replace(/\/P$/, "") === this.mycall.replace(/\/P$/, "") ? report[2] : null;
            this.heard.set(call, { call, grid: d.grid ?? old?.grid ?? null, snr: Math.max(d.snr, old?.snr ?? -99), lastSnr: d.snr, rcvd: rcvd ?? old?.rcvd ?? null, at: answer.startMs, submode: d.submode });
        }
        dropOldest(this.heard, JS8_HEARD_KEPT, (h) => h.at);
        this.answerQueries();
        this.show();
    }
    // Queries to this station or its groups (D68), each complete message once:
    // without AUTO the answer goes into an empty text field with the asker in
    // "to" (Send transmits it), as JS8Call without AUTO; with AUTO ticked and
    // the server's [js8] auto_reply on it waits for its turn in automate().
    answerQueries() {
        const groups = [...JS8_FIXED_GROUPS, ...this.stored.groups];
        for (const line of this.lines) {
            if (line.open || line.incomplete || line.fragment || line.key.startsWith("tx:") || this.answered.has(line.key))
                continue;
            this.answered.add(line.key);
            const relay = parseRelay(line.text, this.mycall);
            if (relay !== null) {
                this.handleRelay(relay, line.firstSnr, line.lastMs);
                continue;
            }
            const mail = parseMail(line.text, this.mycall, this.stored.mailGroups);
            if (mail !== null) {
                void this.handleMail(mail, line.lastMs);
                continue;
            }
            const query = parseQuery(line.text, this.mycall, groups);
            if (query === null)
                continue;
            if (query.kind === "AGN?") {
                // Our last message back into the fields, never sent by itself: it may
                // say anything (Send transmits it; owner's go-ahead 2026-12-11).
                const last = this.lastSent;
                if (last !== null && !this.sending && this.textInput.value.trim() === "") {
                    this.setTo(last.to);
                    this.fillText(last.text);
                    this.txState.textContent = `${query.from} asks AGN?: your last message is in the text field; Send repeats it`;
                }
                continue;
            }
            const text = replyText(query, {
                snr: line.firstSnr,
                grid: this.locator,
                info: this.stored.info,
                status: this.stored.status,
                heard: [...this.heard.values()],
                now: this.serverNow() ?? Date.now(),
            });
            if (text === null)
                continue;
            this.answer(query.from, text, line.lastMs);
        }
        if (this.answered.size > 1000)
            this.answered = new Set([...this.answered].slice(-500));
    }
    // An answer goes by itself with AUTO ticked, the server's key on and only
    // to what looks like a callsign (owner's decision 2026-12-11); otherwise
    // into an empty text field, for the operator to judge. mailbox: an answer
    // about stored messages, also under [js8] mailbox.
    answer(to, text, at, mailbox = false) {
        if (this.autoBox.checked && this.keys?.auto_reply === true && (!mailbox || this.keys.mailbox) && isCallsign(to)) {
            if (!this.replies.some((r) => r.to === to && r.text === text))
                this.replies.push({ to, text, at, auto: "reply" });
        }
        else if (!this.sending && this.textInput.value.trim() === "") {
            this.setTo(to);
            this.fillText(text);
        }
    }
    // An answer back along a relay path (as JS8Call-improved): through others
    // it goes by itself only with relay "auto" as well (D68).
    answerPath(path, text, at, mailbox = false, onSent, fallback) {
        if (path.length <= 1 && onSent === undefined) {
            this.answer(path[0] ?? "", text, at, mailbox);
            return;
        }
        const out = alongPath(path, text);
        const keys = this.keys;
        const relayed = path.length > 1;
        const auto = this.autoBox.checked &&
            keys !== null &&
            (relayed ? keys.auto_reply && keys.relay === "auto" : keys.relay === "auto") &&
            (!mailbox || keys.mailbox) &&
            isCallsign(out.to);
        if (auto) {
            const kind = relayed ? "relay" : "delivery";
            if (!this.replies.some((r) => r.to === out.to && r.text === out.text))
                this.replies.push({ to: out.to, text: out.text, at, auto: kind, onSent, fallback });
        }
        else if (onSent !== undefined) {
            fallback?.();
        }
        else if (!this.sending && this.textInput.value.trim() === "") {
            this.setTo(out.to);
            this.fillText(out.text);
        }
    }
    // ---- Relay (D68; owner's decisions 2026-12-11), as JS8Call-improved: a
    // request to pass a message on waits for the operator's Forward, unless
    // relay is "auto" and AUTO is ticked; a message that came here through
    // others is answered back along its path. With relay "off" nothing.
    handleRelay(relay, snr, at) {
        const keys = this.keys;
        if (keys === null || keys.relay === "off") {
            this.mailState.textContent = `${relay.from}: a relayed message; relay is off for this station`;
            return;
        }
        if (relay.kind === "forward") {
            const text = forwardText(relay);
            const ask = () => this.askForward(relay, at);
            if (keys.relay === "auto" && this.autoBox.checked && isCallsign(relay.next)) {
                if (!this.replies.some((r) => r.to === relay.next && r.text === text))
                    this.replies.push({ to: relay.next, text, at, auto: "relay", fallback: ask });
                return;
            }
            ask();
            return;
        }
        // For this station: as if it had come straight from the one who wrote it.
        const path = relay.path;
        const writer = path[path.length - 1];
        const mail = relayedMail(writer, this.mycall, relay.text, this.stored.mailGroups);
        if (mail !== null) {
            void this.handleMail(mail, at, path);
            return;
        }
        const query = parseQuery(`${writer}: ${baseCall(this.mycall)} ${relay.text}`, this.mycall, []);
        const text = query === null || query.kind === "AGN?"
            ? null
            : replyText(query, { snr, grid: this.locator, info: this.stored.info, status: this.stored.status, heard: [...this.heard.values()], now: this.serverNow() ?? Date.now() });
        this.answerPath(path, text ?? "ACK", at);
    }
    // A request to pass a message on, waiting for the operator's Forward.
    askForward(relay, at) {
        if (!this.relays.some((r) => r.from === relay.from && r.next === relay.next && r.text === relay.text)) {
            this.relays.push({ from: relay.from, next: relay.next, text: relay.text, at });
        }
        this.showMailbox();
        this.txState.textContent = `${relay.from} asks to pass a message to ${relay.next}: Forward in the mailbox sends it`;
    }
    forward(relay) {
        this.relays = this.relays.filter((r) => r !== relay);
        this.showMailbox();
        void this.send(relay.next, forwardText(relay));
    }
    // ---- The mailbox (D68; owner's decisions 2026-12-11), as JS8Call-improved:
    // a MSG to this station goes into the account's inbox and is acknowledged;
    // a MSG TO: is kept for the station it names only with [js8] mailbox and
    // AUTO ticked; QUERY MSGS is answered "YES MSG ID n" when something waits
    // (silence otherwise); QUERY MSG n hands it out on the operator's Deliver,
    // or by itself only with relay "auto".
    // path: back to the one who sent it, through any relays (nearest first).
    async handleMail(mail, at, path = [mail.from]) {
        switch (mail.kind) {
            case "msg":
            case "msg_to": {
                const store = mail.kind === "msg_to";
                // A MSG to a chosen group goes into the inbox too, acknowledged as one to
                // this station (owner's decision 2026-12-11, as JS8Call-improved).
                if (store && (this.keys?.mailbox !== true || this.keys.relay === "off" || !this.autoBox.checked)) {
                    this.mailState.textContent = `${mail.from} left a message for ${mail.target}: not kept (needs [js8] mailbox, relay not off and AUTO)`;
                    return;
                }
                const kept = await this.connection.request("js8_mailbox_add", {
                    kind: store ? "store" : "inbox",
                    from: mail.from,
                    to: store ? mail.target : mail.to,
                    text: mail.text,
                });
                if (kept.ok !== true) {
                    this.mailState.textContent = `the message from ${mail.from} was not kept: ${String(kept.message ?? kept.error)}`;
                    return;
                }
                this.answerPath(path, "ACK", at);
                return;
            }
            case "query_msgs": {
                // Only this station's messages, or the group's it was asked as (as JS8Call).
                const ids = messageIds(waitingFor(this.mailbox, mail.from, isMailGroup(mail.to) ? mail.to : false));
                if (ids !== "")
                    this.answerPath(path, `YES ${ids}`, at, true);
                return;
            }
            case "query_msg": {
                const message = waitingFor(this.mailbox, mail.from).find((m) => m.id === mail.id);
                if (message === undefined)
                    return;
                const text = this.deliveryOf(message, mail.from);
                const ask = () => {
                    this.askedFor.set(message.id, path);
                    this.showMailbox();
                    this.txState.textContent = `${mail.from} asks for message ${message.id}: Deliver in the mailbox sends it`;
                };
                // Other people's text: by itself only with relay "auto" (D68, Third parties).
                if (this.keys?.relay === "auto" && this.keys.mailbox && this.autoBox.checked && isCallsign(path[0])) {
                    this.answerPath(path, text, at, true, () => void this.delivered(message.id, mail.from), ask);
                    return;
                }
                ask();
            }
        }
    }
    async loadMailbox() {
        const answer = await this.connection.request("js8_mailbox_list");
        if (answer.ok !== true || !Array.isArray(answer.messages)) {
            this.mailState.textContent = `not available: ${String(answer.message ?? answer.error)}`;
            return;
        }
        this.mailbox = answer.messages;
        this.showMailbox();
    }
    async mailRequest(type, id) {
        const answer = await this.connection.request(type, { message_id: id });
        if (answer.ok !== true)
            this.mailState.textContent = String(answer.message ?? answer.error);
        return answer.ok === true;
    }
    async delivered(id, to) {
        this.askedFor.delete(id);
        const answer = await this.connection.request("js8_mailbox_delivered", { message_id: id, to });
        if (answer.ok !== true)
            this.mailState.textContent = String(answer.message ?? answer.error);
    }
    // The groups the mailbox keeps messages for, on the account; typed as
    // "@SPEMCOMM @R1EMCOR" (owner's decision 2026-12-11).
    installMailGroups() {
        const input = el("js8-mail-groups");
        input.value = this.stored.mailGroups.join(" ");
        input.addEventListener("change", () => {
            const groups = input.value.toUpperCase().split(/[\s,]+/).filter((g) => g !== "");
            const bad = groups.filter((g) => !isMailGroup(g));
            this.stored.mailGroups = [...new Set(groups.filter(isMailGroup))];
            input.value = this.stored.mailGroups.join(" ");
            this.keep();
            this.mailState.textContent = bad.length === 0 ? "" : `not a group: ${bad.join(" ")}`;
        });
    }
    // A stored message handed out, with the next one waiting for the station
    // (JS8Call's lookahead: its own, or for a group's message that group's).
    deliveryOf(message, asker) {
        return deliveryText(message, waitingFor(this.mailbox, asker, isMailGroup(message.to_call) ? message.to_call : false));
    }
    // The operator's Deliver: the stored message goes to the station that
    // asked, back along its path.
    deliver(message, path) {
        const asker = path[path.length - 1];
        const out = alongPath(path, this.deliveryOf(message, asker));
        void this.send(out.to, out.text, undefined, false, () => void this.delivered(message.id, asker));
    }
    showMailbox() {
        const cell = (text) => {
            const td = document.createElement("td");
            td.textContent = text;
            return td;
        };
        const button = (label, title, action) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = label;
            b.title = title;
            b.addEventListener("click", action);
            return b;
        };
        const unread = this.mailbox.filter((m) => m.kind === "inbox" && m.read === null).length;
        this.mailState.textContent = unread > 0 ? `${unread} unread` : "";
        this.mailRows.replaceChildren(...this.mailbox.map((m) => {
            const tr = document.createElement("tr");
            const actions = document.createElement("td");
            const askedPath = this.askedFor.get(m.id);
            const asker = askedPath?.[askedPath.length - 1];
            let state;
            if (m.kind === "inbox") {
                state = "for you";
                if (m.read === null) {
                    tr.className = "unread";
                    actions.append(button("Read", "Mark it read", () => void this.mailRequest("js8_mailbox_read", m.id)));
                }
                actions.append(button("Reply", `Put ${m.from_call} in "to"`, () => {
                    this.setTo(m.from_call);
                    this.textInput.focus();
                }), 
                // Its checksum was checked when it was kept; where it was heard is not kept.
                button("To EmComm", "To the EmComm view as a message received; you check and save it there", () => this.onMessageReceived(`${m.from_call}: ${this.mycall} MSG ${m.text} ${checksum16(m.text)}`, null)));
            }
            else if (m.delivered !== null) {
                state = `for ${m.to_call}, handed out`;
                tr.className = "done";
            }
            else {
                // A group's message goes to every station that asks, each once.
                const taken = m.to_call.startsWith("@") && m.delivered_to.length > 0 ? `, handed out to ${m.delivered_to.join(" ")}` : "";
                state = `for ${m.to_call}${taken}${asker === undefined ? "" : `, asked by ${asker}`}`;
                if (askedPath !== undefined && asker !== undefined) {
                    actions.append(button("Deliver", `Send it to ${asker} now; its text goes out under your callsign`, () => this.deliver(m, askedPath)));
                }
            }
            actions.append(button("Delete", "Delete it", () => void this.mailRequest("js8_mailbox_delete", m.id)));
            tr.append(cell(new Date(m.received * 1000).toISOString().slice(5, 16).replace("T", " ")), cell(m.from_call), cell(state), cell(m.text), actions);
            return tr;
        }), 
        // Requests to pass a message on (relay "ask"): Forward or Drop.
        ...this.relays.map((r) => {
            const tr = document.createElement("tr");
            const actions = document.createElement("td");
            actions.append(button("Forward", `Pass it on to ${r.next} now; its text goes out under your callsign`, () => this.forward(r)), button("Drop", "Do not pass it on", () => {
                this.relays = this.relays.filter((x) => x !== r);
                this.showMailbox();
            }));
            tr.append(cell(new Date(r.at).toISOString().slice(5, 16).replace("T", " ")), cell(r.from), cell(`relay to ${r.next}`), cell(r.text), actions);
            return tr;
        }));
    }
    show() {
        const cell = (text) => {
            const td = document.createElement("td");
            td.textContent = text;
            return td;
        };
        // Newest first, with a line where reception started or changed band.
        const messages = [...this.lines].reverse().map((line) => ({ at: line.startMs, row: this.lineRow(line, cell) }));
        const rows = [...messages, ...this.bands].sort((a, b) => b.at - a.at).map((r) => r.row);
        this.rows.replaceChildren(...rows);
        this.showHeard(cell);
    }
    lineRow(line, cell) {
        const tr = document.createElement("tr");
        tr.className = line.key.startsWith("tx:") ? "js8-sent" : line.open ? "js8-open" : line.incomplete ? "js8-incomplete" : "";
        tr.title = [
            line.full === undefined ? "" : `Not all of it went out; the whole message: ${line.full}`,
            line.fragment ? "Its first frame was not decoded" : "",
            line.open ? "More frames of this message may come" : line.incomplete ? "Incomplete: its last frame was not decoded" : "",
        ]
            .filter((t) => t !== "")
            .join("; ");
        tr.append(cell(new Date(line.startMs).toISOString().slice(11, 19)), cell(JS8_SUBMODE_LETTER[line.submode] ?? "?"), 
        // Our own transmission has no SNR: a dash (owner's request 2026-12-12).
        cell(line.key.startsWith("tx:") ? "-" : signedDb(line.snr)), cell(String(line.freq)), this.messageCell(line.text.trim() + (line.note !== undefined ? ` [${line.note}]` : line.incomplete ? " …" : "")));
        return tr;
    }
    // The sender green, the addressee blue, groups violet, this station bold on
    // yellow; a click on any of them puts it in "to" (owner's decision 2026-12-10).
    messageCell(text) {
        const td = document.createElement("td");
        for (const part of messageParts(text, this.mycall)) {
            if (part.kind === null || part.call === null) {
                td.append(part.text);
                continue;
            }
            const span = document.createElement("span");
            span.className = `js8-${part.kind}`;
            span.textContent = part.text;
            const call = part.call;
            span.title = `Click: send to ${call}`;
            span.addEventListener("click", () => this.setTo(call));
            td.append(span);
        }
        return td;
    }
    setTo(call) {
        this.toInput.value = call;
        this.showGroupKeep();
        this.preview();
    }
    showHeard(cell) {
        const heard = [...this.heard.values()].sort((a, b) => b.at - a.at);
        this.heardRows.replaceChildren(...heard.map((h) => {
            const tr = document.createElement("tr");
            // No locator sent: roughly from the callsign, marked "~" (owner's choice 2026-12-09).
            const guess = h.grid === null ? approxPlace(h.call) : null;
            const grid = cell(h.grid ?? (guess === null ? "" : `~${locatorOf(guess.lat, guess.lon)}`));
            if (guess !== null)
                grid.title = `Approximately, from the callsign: ${guess.area}`;
            tr.append(cell(h.call), countryCell(h.call), grid, cell(`${signedDb(h.snr)} dB`), cell(new Date(h.at).toISOString().slice(11, 16)));
            tr.title = `Click: send to ${h.call}`;
            tr.addEventListener("click", () => this.setTo(h.call));
            return tr;
        }));
    }
    // ---- Transmission (D68)
    installTx() {
        this.txModeSelect.value = SUBMODES.some((m) => m.name === this.stored.txMode) ? this.stored.txMode : "Normal";
        this.toneInput.value = String(this.stored.tone);
        this.levelInput.value = String(this.stored.level);
        this.txModeSelect.addEventListener("change", () => {
            this.stored.txMode = this.txModeSelect.value;
            this.keep();
            this.showTxMark();
            this.preview();
        });
        numberField(this.toneInput, (hz) => this.setTone(hz));
        // The tone only: nothing is sent.
        this.freeButton.addEventListener("click", () => {
            const width = (8 * RATE) / this.txSubmode().nsps;
            const place = this.bandHeard.place(this.serverNow() ?? Date.now(), this.radio.frequencyHz, width);
            if (place !== null)
                this.setTone(place.toneHz);
            this.state.textContent = placeText(place); // the preview writes the transmit line
        });
        numberField(this.levelInput, (db) => {
            this.stored.level = db;
            this.keep();
        });
        for (const input of [this.toInput, this.textInput])
            input.addEventListener("input", () => this.preview());
        this.installGroups();
        this.installMacros();
        this.hbBox.checked = false;
        this.hbBox.addEventListener("change", () => {
            this.acks.clear();
            this.showAutomations();
            if (this.hbBox.checked && !this.running)
                this.txState.textContent = "HB: press Start; heartbeats go while JS8 receives";
        });
        this.autoBox.checked = false;
        this.autoBox.addEventListener("change", () => {
            this.dropReplies();
            this.showAutomations();
            if (this.autoBox.checked && !this.running)
                this.txState.textContent = "AUTO: press Start; replies go while JS8 receives";
        });
        for (const [input, key] of [[this.infoInput, "info"], [this.statusInput, "status"]]) {
            input.value = this.stored[key];
            input.addEventListener("input", () => {
                const value = normalizeText(input.value);
                if (value !== input.value)
                    input.value = value;
                this.stored[key] = value;
                this.keep();
            });
        }
        // As JS8Call's text box: capitals and only what JS8 carries, while typing.
        this.textInput.addEventListener("input", () => {
            this.normalizeInput();
            if (this.sending && this.waitingFromFields) {
                this.halt("");
                this.txState.textContent = "message edited: not sent; Send or Enter sends it as it is now";
            }
        });
        this.textInput.addEventListener("keydown", (e) => {
            if (e.key !== "Enter")
                return;
            e.preventDefault(); // one line: Enter sends
            void this.send(this.toInput.value, this.textInput.value, undefined, true);
        });
        this.sendButton.addEventListener("click", () => void this.send(this.toInput.value, this.textInput.value, undefined, true));
        el("js8-hb").addEventListener("click", () => void this.send("", "HB"));
        // CQ as JS8Call's CQ button: into the text field, "to" cleared; Send transmits.
        el("js8-cq").addEventListener("click", () => {
            this.toInput.value = "";
            this.showGroupKeep();
            this.fillText(`CQ CQ CQ ${this.locator.slice(0, 4).toUpperCase()}`.trim());
        });
        el("js8-stop").addEventListener("click", () => this.halt(""));
        // The selected text, or the last message heard ("NR 4 ..."), to the EmComm
        // view as a message received; the operator checks and saves it there.
        const toEmcomm = el("js8-emcomm");
        let selected = "";
        toEmcomm.addEventListener("pointerdown", () => {
            const selection = window.getSelection();
            const inside = selection !== null && selection.rangeCount > 0 && this.rows.contains(selection.getRangeAt(0).commonAncestorContainer);
            selected = inside ? selection.toString().trim() : "";
        });
        toEmcomm.addEventListener("click", () => {
            const raw = selected !== "" ? selected : lastNumbered(this.lines.filter((l) => !l.key.startsWith("tx:")).map((l) => l.text));
            selected = "";
            if (raw === "")
                errorBox.show("JS8: select the message in the list first");
            else
                this.onMessageReceived(raw, this.radio.frequencyHz);
        });
        for (const kind of ["pointerdown", "keydown"]) {
            document.addEventListener(kind, (e) => {
                if (isOperatorActivity(e))
                    this.lastActivity = performance.now();
            }, true);
        }
        this.connection.eventHandlers.push((message) => {
            if (message.event === "js8_mailbox_changed" && (!this.box.hidden || this.running))
                void this.loadMailbox();
            if (message.event === "js8_keys_changed")
                this.setKeys(message.js8);
        });
        this.connection.eventHandlers.push((message) => {
            if (this.lease === null || message.lease !== this.lease)
                return;
            if (message.event === "js8_sent")
                this.sentWaiter?.(true);
            else if (message.event === "tx_ended") {
                this.lease = null;
                this.sentWaiter?.(false);
                this.halt(`JS8 transmission ended: ${endReason(message)}`);
            }
        });
        // The operator watchdog (AGENTS.md section 10): nothing after 6 minutes without a click or key.
        window.setInterval(() => {
            if (this.sending && performance.now() - this.lastActivity > JS8_WATCHDOG_MS) {
                this.halt("JS8 transmission stopped: 6 minutes without a click or key on the page");
            }
            // No receive audio (the page paused, the connection down): say so
            // rather than "0 decoded" (owner's report 2026-12-10).
            if (this.running && !this.sending && performance.now() - this.lastAudio > JS8_NO_AUDIO_MS) {
                this.noAudio = true;
                this.state.textContent = "no receive audio (paused?): not decoding";
            }
            this.automate();
        }, 1000);
        // As FT8/FT4: nothing transmits without an operator at the page (final
        // review 2026-12-19, R3; owner's decision).
        document.addEventListener("visibilitychange", () => {
            if (!document.hidden)
                return;
            const automatic = this.hbBox.checked || this.autoBox.checked;
            this.endAutomations();
            if (this.sending)
                this.halt("JS8 transmission stopped: the page was hidden");
            else if (automatic)
                errorBox.show("JS8 HB and AUTO cleared: the page was hidden");
        });
        const closed = this.connection.onClose;
        this.connection.onClose = () => {
            closed();
            if (this.sending)
                this.halt("JS8 transmission stopped: the connection to the server broke");
        };
    }
    async loadKeys() {
        const status = await this.connection.request("status");
        this.setKeys(status.js8);
        const limits = status.guard?.limits;
        const most = limits?.duty_max_tx_s;
        if (typeof most === "number" && most > 0)
            this.dutyS = most;
        const span = limits?.duty_window_s;
        if (typeof span === "number" && span > 0)
            this.dutyWindowS = span;
    }
    setKeys(value) {
        const js8 = value;
        this.keys =
            js8 === undefined || js8 === null
                ? null
                : {
                    heartbeat: js8.heartbeat === true,
                    hb_ack: js8.hb_ack === true,
                    auto_reply: js8.auto_reply === true,
                    mailbox: js8.mailbox === true,
                    relay: js8.relay === "auto" || js8.relay === "ask" ? js8.relay : "off",
                    relay_key: js8.relay_key === "auto" ? "auto" : "ask",
                };
        this.showKeys();
    }
    // Relay for the whole station, chosen by the administrator only, never
    // above the [js8] relay key; "auto" only after the warning about ITU RR
    // No. 25.3 (owner's decisions 2026-12-10 and 2026-12-11).
    installRelay() {
        const select = el("js8-relay");
        el("js8-relay-label").hidden = !this.admin;
        select.addEventListener("change", () => {
            const relay = select.value;
            if (relay === "auto" &&
                !window.confirm("Relay \"auto\": requests to pass a message on, and messages kept for others, go out by themselves under your callsign while AUTO is ticked — " +
                    "possibly text from unlicensed senders. ITU Radio Regulations No. 25.3 allows international communications on behalf of third parties " +
                    "only in emergencies or for disaster relief. It is your responsibility. Switch relay to auto?")) {
                select.value = this.keys?.relay ?? "ask";
                return;
            }
            void this.connection.request("js8_relay_set", { relay }).then((answer) => {
                if (answer.ok === true)
                    this.setKeys(answer.js8);
                else {
                    errorBox.show(`JS8 relay not changed: ${String(answer.message ?? answer.error)}`);
                    select.value = this.keys?.relay ?? "ask";
                }
            });
        });
    }
    showKeys() {
        const keys = this.keys;
        const allowed = keys !== null && (keys.heartbeat || keys.hb_ack);
        this.hbBox.disabled = !allowed;
        if (!allowed)
            this.hbBox.checked = false;
        this.showAutomations();
        this.autoBox.disabled = keys?.auto_reply !== true;
        if (keys?.auto_reply !== true)
            this.autoBox.checked = false;
        el("js8-auto-label").title =
            keys?.auto_reply === true
                ? "Automatic replies to SNR?, GRID?, INFO?, STATUS?, HEARING? and QUERY CALL for you or your groups (@R1EMCOR and those added), at your tone, while JS8 receives and you are at the page; without it the reply only fills the text field. Stop and hiding the page clear it"
                : "Automatic replies: off in the server configuration ([js8] auto_reply); a reply only fills the text field";
        const label = el("js8-hb-auto-label");
        label.title = allowed
            ? `Automatic heartbeats every 30 min (${keys.heartbeat ? "on" : "off"} in the server's [js8] heartbeat) and acknowledgements of heartbeats heard (${keys.hb_ack ? "on" : "off"} in [js8] hb_ack), below 1000 Hz, while JS8 receives and you are at the page; Stop and hiding the page clear it`
            : "Automatic heartbeats and their acknowledgements: off in the server configuration ([js8] heartbeat, hb_ack)";
        const onOff = (on) => (on ? "on" : "off");
        el("js8-keys").textContent =
            keys === null
                ? ""
                : `server [js8]: heartbeat ${onOff(keys.heartbeat)} · hb_ack ${onOff(keys.hb_ack)} · auto_reply ${onOff(keys.auto_reply)} · mailbox ${onOff(keys.mailbox)} · relay ${keys.relay} (key ${keys.relay_key})`;
        if (keys !== null) {
            const select = el("js8-relay");
            select.value = keys.relay;
            // Never above the key: with "ask" there, "auto" cannot be chosen.
            for (const option of Array.from(select.options))
                option.disabled = option.value === "auto" && keys.relay_key !== "auto";
        }
    }
    // A heartbeat heard: answered once if the automation is on (not a CQ).
    heardHeartbeat(call, snr, at) {
        if (!this.hbBox.checked || this.keys?.hb_ack !== true)
            return;
        // Not to a decoding error such as 5MURAVO5F (owner's decision 2026-12-11).
        if (!isCallsign(call))
            return;
        // As JS8Call (its HB pause during a QSO, on by default): not while a
        // station is in "to" or a message is coming in.
        if (isCallsign(baseCall(this.toInput.value.trim())) || this.lines.some((l) => l.open && !l.key.startsWith("tx:")))
            return;
        const last = this.acked.get(call);
        if (last !== undefined && at - last < JS8_ACK_AGAIN_MS)
            return;
        this.acks.set(call, { snr, at });
    }
    // Once a second: the next automatic heartbeat or acknowledgement, if any.
    automate() {
        if (!this.running || this.sending || this.keys === null)
            return;
        const now = this.serverNow();
        if (now === null)
            return;
        for (const [call, ack] of this.acks)
            if (now - ack.at > JS8_ACK_WAIT_MS)
                this.acks.delete(call);
        this.dropReplies((r) => now - r.at <= JS8_REPLY_WAIT_MS);
        const relays = this.relays.length;
        this.relays = this.relays.filter((r) => now - r.at <= JS8_RELAY_WAIT_MS);
        if (this.relays.length !== relays)
            this.showMailbox();
        const replying = this.autoBox.checked && this.keys.auto_reply;
        if (!this.hbBox.checked && !replying)
            return;
        // Tuned away: the automations end (code review 2026-12-11, C1), unless
        // the window has just tuned and the radio has not reported it yet.
        const off = this.offFrequency();
        if (off !== null) {
            if (performance.now() - this.tunedAt < FT8_TUNE_SETTLE_MS)
                return;
            this.endAutomations();
            errorBox.show(`JS8 HB and AUTO cleared: ${off}`);
            return;
        }
        // The operator watchdog stops the automations too (AGENTS.md section 10).
        if (performance.now() - this.lastActivity > JS8_WATCHDOG_MS) {
            this.txState.textContent = "HB and AUTO wait: 6 minutes without a click or key on the page";
            return;
        }
        // As JS8Call: nothing goes by itself while the operator has text in the
        // field or a message to this station is still coming in.
        if (this.textInput.value.trim() !== "" || this.messageComing())
            return;
        const reply = replying ? this.replies.shift() : undefined;
        if (reply !== undefined) {
            void this.send(reply.to, reply.text, reply.auto, false, reply.onSent).then((sent) => {
                if (!sent)
                    reply.fallback?.();
            });
            return;
        }
        if (!this.hbBox.checked)
            return;
        const [first] = this.acks;
        if (this.keys.hb_ack && first !== undefined) {
            const [call, ack] = first;
            this.acks.delete(call);
            this.acked.set(call, now);
            // With the mailbox, "MSG ID n" for a station a message waits for (as JS8Call).
            // Only messages for the station itself: our acknowledgements answer @HB, not a group.
            const ids = this.keys.mailbox ? messageIds(waitingFor(this.mailbox, call, false)) : "";
            void this.send(call, `HEARTBEAT SNR ${signedDb(ack.snr)}${ids === "" ? "" : ` ${ids}`}`, "hb_ack");
            return;
        }
        if (this.keys.heartbeat && (this.lastAutoHb === null || now - this.lastAutoHb >= JS8_HB_INTERVAL_MS)) {
            this.lastAutoHb = now;
            void this.send("", "HB", "heartbeat");
        }
    }
    installGroups() {
        this.fillGroups();
        // Callsigns and groups in capitals while typing (owner's request 2026-12-10).
        this.toInput.addEventListener("input", () => {
            const input = this.toInput;
            const upper = input.value.toUpperCase();
            if (upper !== input.value) {
                const caret = input.selectionStart;
                input.value = upper;
                if (caret !== null)
                    input.setSelectionRange(caret, caret);
            }
            this.showGroupKeep();
        });
        this.groupKeep.addEventListener("click", () => {
            const group = this.toInput.value.trim().toUpperCase();
            if (this.stored.groups.includes(group))
                this.stored.groups = this.stored.groups.filter((g) => g !== group);
            else if (isOwnGroup(group))
                this.stored.groups = [...this.stored.groups, group].sort();
            this.keep();
            this.fillGroups();
            this.showGroupKeep();
        });
    }
    fillGroups() {
        const groups = [...new Set([...JS8_FIXED_GROUPS, ...this.stored.groups, ...KNOWN_GROUPS])];
        el("js8-groups").replaceChildren(...groups.map((g) => new Option(g, g)));
    }
    // The button shows only for a group of one's own: "add @NAME" keeps it,
    // "del @NAME" drops it (labels: owner's choice 2026-12-10).
    showGroupKeep() {
        const group = this.toInput.value.trim().toUpperCase();
        const kept = this.stored.groups.includes(group);
        const show = kept || (isOwnGroup(group) && !JS8_FIXED_GROUPS.includes(group));
        this.groupKeep.hidden = !show;
        // "add @NAME" / "del @NAME" (owner's choice 2026-12-10).
        this.groupKeep.textContent = `${kept ? "del" : "add"} ${group}`;
        this.groupKeep.title = kept ? `Remove ${group} from your groups` : `Keep ${group} in your groups (on your account)`;
    }
    // Macros (owner's decision 2026-12-10): a click puts the text in the text
    // field for the station or group in "to"; Send transmits it.
    installMacros() {
        for (const button of Array.from(el("js8-macros").querySelectorAll("button"))) {
            button.addEventListener("click", () => {
                const to = this.toInput.value.trim().toUpperCase();
                if (to === "") {
                    this.txState.textContent = "put a station or group in \"to\" first";
                    return;
                }
                let text = button.dataset.text ?? "";
                if (button.dataset.reply === "snr" || button.dataset.reply === "hb_ack") {
                    // As JS8Call's SNR button: the SNR it was last heard at, "-05"; HB ACK
                    // as a heartbeat's acknowledgement (owner's request 2026-12-12).
                    const heard = this.heard.get(to);
                    if (heard === undefined) {
                        this.txState.textContent = `${to} has not been heard: no SNR to send`;
                        return;
                    }
                    text = `${button.dataset.reply === "hb_ack" ? "HEARTBEAT " : ""}SNR ${formatJs8Snr(heard.lastSnr)}`;
                }
                else if (button.dataset.reply === "grid") {
                    const grid = this.locator.trim().toUpperCase();
                    if (!/^[A-R]{2}\d{2}(?:[A-X]{2})?$/.test(grid)) {
                        this.txState.textContent = "no locator on your account";
                        return;
                    }
                    text = `GRID ${grid}`;
                }
                // Only into the text field (owner's decision 2026-12-10): Send transmits.
                this.fillText(text);
            });
        }
    }
    fillText(text) {
        this.textInput.value = normalizeText(text);
        this.textInput.focus();
        this.textInput.setSelectionRange(this.textInput.value.length, this.textInput.value.length);
        this.preview();
    }
    // Capitals and only the characters JS8 carries, the caret kept in place.
    normalizeInput() {
        const input = this.textInput;
        const value = input.value.replace(/[\r\n]+/g, " ");
        const caret = input.selectionStart;
        const normalized = normalizeText(value);
        if (normalized === input.value)
            return;
        const before = normalizeText(value.slice(0, caret)).length;
        input.value = normalized;
        input.setSelectionRange(before, before);
    }
    // The QSO into the station log, as JS8Call-improved fills its log window
    // (mainwindow.cpp handleLogQSOButton_clicked): the station in "to" (a group
    // is not a call), the locator it sent, our report = the SNR it was last heard
    // at (when above -50), its report to us when it gave one; the mode JS8. The
    // time is the moment of saving, as for every QSO in the log (D30).
    logQso() {
        const to = this.toInput.value.trim().toUpperCase();
        const call = to.startsWith("@") ? "" : to;
        const heard = call === "" ? undefined : this.heard.get(call);
        this.log.startQso(call, "JS8", {
            grid: heard?.grid ?? "",
            sent: heard !== undefined && heard.lastSnr > -50 ? formatJs8Snr(heard.lastSnr) : "",
            rcvd: heard?.rcvd ?? "",
        });
    }
    // The operator's tone; the server still refuses a signal outside 200-2800 Hz.
    setTone(hz) {
        this.stored.tone = hz;
        this.toneInput.value = String(hz);
        this.keep();
        this.showTxMark();
        this.preview();
        const highest = 2800 - 8 * (RATE / this.txSubmode().nsps);
        if (hz < 200 || hz > highest)
            this.txState.textContent = `tone ${hz} Hz: the signal must stay within 200-2800 Hz (at most ${Math.floor(highest)} Hz here); nothing would be sent`;
    }
    // The TX tone over the waterfall while JS8 receives.
    showTxMark() {
        const dial = this.radio.frequencyHz;
        if (!this.running || dial === null)
            return;
        const widthHz = 8 * (RATE / this.txSubmode().nsps);
        this.view.setMarks([{ hz: dial + this.stored.tone, text: "TX", kind: "tx", widthHz }]);
    }
    wordList() {
        this.words ?? (this.words = fetch("/static/js8-words.json")
            .then((r) => {
            if (!r.ok)
                throw new Error(`HTTP ${r.status}`);
            return r.json();
        })
            .then((list) => ({ encoder: new JscEncoder(list), reader: new Jsc(list) }))
            .catch((err) => {
            this.words = null; // fetched again when it is needed next
            throw new Error(`the JS8 word list cannot be loaded (${err instanceof Error ? err.message : String(err)}); try again`);
        }));
        return this.words;
    }
    txSubmode() {
        return SUBMODES.find((m) => m.name === this.stored.txMode) ?? SUBMODES[0];
    }
    framesOf(to, text, encoder) {
        return buildFrames({ mycall: this.mycall, mygrid: this.locator.slice(0, 4), to, text, fast: this.txSubmode().name !== "Normal" }, encoder);
    }
    // How long a message goes on the air and how much of the duty cycle it takes,
    // before it is sent (D68).
    preview() {
        if (this.sending)
            return;
        const words = this.words;
        if (words === null) {
            this.txState.textContent = "";
            return;
        }
        void words.then(({ encoder, reader }) => {
            if (this.sending)
                return;
            const text = normalizeText(this.textInput.value).trim();
            this.previewBox.textContent = "";
            if (text === "") {
                this.txState.textContent = "";
                return;
            }
            const frames = this.framesOf(this.toInput.value, text, encoder);
            const mode = this.txSubmode();
            if (frames === null) {
                this.txState.textContent = "cannot be sent: a callsign or text JS8 does not carry";
                return;
            }
            // What the other stations will read, frame by frame joined.
            this.previewBox.textContent = `→ ${frames.map((f) => unpackFrame(f.frame, f.flags, reader).text).join("").trim()}`;
            const onAir = frames.length * 79 * (mode.nsps / RATE);
            this.txState.textContent = `${frames.length} frame${frames.length === 1 ? "" : "s"}, ${Math.round(onAir)} s on the air in ${Math.ceil((frames.length * mode.seconds) / 60)} min (${Math.round((100 * onAir) / this.dutyS)} % of the ${this.dutyS} s allowed in ${Math.round(this.dutyWindowS / 60)} min)`;
        });
    }
    serverNow() {
        if (this.serverOffsets.length === 0)
            return null;
        return Date.now() + Math.max(...this.serverOffsets);
    }
    heartbeatTone() {
        if (this.stored.tone <= 1000)
            return this.stored.tone;
        return findFreeTone(this.activity, this.serverNow() ?? Date.now(), Math.random);
    }
    // fromFields: the operator's message from "to" and the text field. Edited
    // while it waits for its first frame, it is not sent until Send or Enter
    // again, as edited (owner's decision 2026-12-11).
    // An unexpected error on the way stops the sending and gives the lease back
    // (front-end review 2026-12-18, D9): never a lease renewed without a signal.
    async send(to, text, auto, fromFields = false, onSent) {
        try {
            return await this.sendFrames(to, text, auto, fromFields, onSent);
        }
        catch (exc) {
            this.halt(`JS8 transmission stopped: ${exc instanceof Error ? exc.message : String(exc)}`);
            return false;
        }
    }
    async sendFrames(to, text, auto, fromFields = false, onSent) {
        // true: every frame went out
        if (this.sending)
            return false;
        if (!this.running) {
            this.txState.textContent = "press Start and let it receive first";
            return false;
        }
        const away = this.offFrequency();
        if (away !== null) {
            this.txState.textContent = `not sent: ${away}`;
            return false;
        }
        let loaded;
        try {
            loaded = await this.wordList();
        }
        catch (err) {
            this.txState.textContent = `not sent: ${err instanceof Error ? err.message : String(err)}`;
            return false;
        }
        const { encoder, reader } = loaded;
        text = normalizeText(text);
        const frames = this.framesOf(to, text, encoder);
        if (frames === null) {
            this.txState.textContent = "cannot be sent: a callsign or text JS8 does not carry";
            return false;
        }
        const mode = this.txSubmode();
        // A heartbeat and its acknowledgement go below 1000 Hz, as in
        // JS8Call-improved (owner's decision 2026-12-10): the operator's tone when
        // it is there, else a free place in 500-1000 Hz.
        // An acknowledgement typed or from the HB ACK macro too: the server takes
        // it only below 1000 Hz (code review 2026-12-12).
        const beat = auto === "heartbeat" || (to.trim() === "" && /^\s*(HB|HEARTBEAT)\s*$/i.test(text));
        const heartbeat = beat || auto === "hb_ack" || (to.trim() !== "" && /^\s*HEARTBEAT SNR\b/i.test(text));
        const tone = heartbeat ? this.heartbeatTone() : this.stored.tone;
        this.sending = true;
        this.waitingFromFields = fromFields;
        this.stopRequested = false;
        // This message's run: a Stop or an edit ends it for good, even if Send
        // starts another while it still waits for its period.
        const run = ++this.sendRun;
        const stopped = () => this.stopRequested || this.sendRun !== run;
        // Only the operator's own send counts as activity: an automation never
        // keeps the operator watchdog away (AGENTS.md section 10).
        if (auto === undefined)
            this.lastActivity = performance.now();
        // A heartbeat or its acknowledgement (also an automatic one) marks the HB
        // button red while it waits for its period and while it goes out (owner's
        // request 2026-12-10); any other message the Send button.
        this.txButton = heartbeat ? el("js8-hb") : this.sendButton;
        this.txButton.classList.add("transmitting");
        this.freeButton.disabled = true;
        this.toneInput.disabled = true; // as JS8Call: the tone stays while a message is sent
        const period = mode.seconds * 1000;
        this.outgoing = { line: null, sent: 0, total: frames.length, text: frames.map((f) => unpackFrame(f.frame, f.flags, reader).text).join("").trim() };
        let lineKey = null;
        for (let i = 0; i < frames.length && !stopped(); i++) {
            const now = this.serverNow();
            if (now === null) {
                this.halt("JS8: the server's clock is not known yet");
                return false;
            }
            const start = Math.ceil((now + JS8_LEASE_AHEAD_MS + 200) / period) * period;
            this.txState.textContent = `frame ${i + 1}/${frames.length} at ${new Date(start).toISOString().slice(11, 19)} UTC`;
            await new Promise((resolve) => window.setTimeout(resolve, Math.max(0, start - JS8_LEASE_AHEAD_MS - (this.serverNow() ?? now))));
            if (stopped())
                break;
            // Before every frame, as FT8/FT4 does (code review 2026-12-11, C1).
            const off = this.offFrequency();
            if (off !== null) {
                this.endAutomations();
                this.halt(`JS8 transmission stopped: ${off}`);
                return false;
            }
            const granted = await this.connection.request("tx_request", { antenna_confirmed: true, purpose: "digital" });
            if (this.sendRun !== run) {
                if (typeof granted.lease === "string")
                    void this.connection.request("tx_release", { lease: granted.lease });
                return false; // another message has begun meanwhile
            }
            if (granted.ok !== true || typeof granted.lease !== "string") {
                this.halt(`JS8 transmission refused: ${String(granted.message ?? granted.error)}`);
                return false;
            }
            if (stopped()) {
                void this.connection.request("tx_release", { lease: granted.lease });
                break;
            }
            const lease = granted.lease;
            this.lease = lease;
            this.waitingFromFields = false; // on the air from here: an edit no longer holds it
            startRenewing(() => {
                if (this.lease === lease)
                    void this.connection.request("tx_renew", { lease });
            }, (timer) => (this.renewTimer = timer));
            const frame = frames[i];
            const sent = new Promise((resolve) => (this.sentWaiter = resolve));
            // From the request on some of it may be on the air, whatever is heard of the answer.
            const onAirBefore = this.messageOnAir;
            this.messageOnAir = true;
            const answer = await this.connection.request("js8_transmit", {
                lease,
                submode: mode.name,
                frame: frame.frame,
                flags: frame.flags,
                tone_hz: tone,
                level_db: this.stored.level,
                start_ms: start,
                ...(auto === undefined ? {} : { auto }),
            });
            if (answer.ok !== true) {
                if (stopped())
                    return false; // stopped meanwhile: its lease is released already
                this.messageOnAir = onAirBefore; // refused
                this.halt(`JS8 transmission refused: ${String(answer.message ?? answer.error)}`);
                return false;
            }
            const duration = typeof answer.duration_s === "number" ? answer.duration_s : mode.seconds;
            const timeout = window.setTimeout(() => this.sentWaiter?.(false), start + mode.startDelayMs + duration * 1000 - (this.serverNow() ?? start) + JS8_SENT_GRACE_MS);
            const ok = await sent;
            window.clearTimeout(timeout);
            this.sentWaiter = null;
            if (this.lease === lease) {
                window.clearInterval(this.renewTimer);
                this.lease = null;
                void this.connection.request("tx_release", { lease });
            }
            if (!ok) {
                if (!stopped())
                    this.halt("JS8 transmission stopped: the server did not confirm the frame");
                return false;
            }
            // A heartbeat on the operator's click starts the automatic one's 30
            // minutes again (owner's decision 2026-12-11).
            if (beat && auto === undefined)
                this.lastAutoHb = start;
            // Our own frame in the list, in orange, joined as the others' are.
            const line = addFrame(this.lines, { submode: mode.name, freq: tone, snr: 0, text: unpackFrame(frame.frame, frame.flags, reader).text, flags: frame.flags }, start);
            if (lineKey === null) {
                line.key = `tx:${line.key}`;
                lineKey = line.key;
            }
            if (this.outgoing !== null) {
                this.outgoing.line = line;
                this.outgoing.sent = i + 1;
            }
            this.messageProgress((i + 1) / frames.length);
            this.show();
        }
        // The last message sent in full, for an AGN? (not a heartbeat or its acknowledgement).
        if (this.sendRun === run && !this.stopRequested && !heartbeat)
            this.lastSent = { to, text };
        const done = this.sendRun === run && !this.stopRequested;
        if (done)
            onSent?.();
        if (this.sendRun === run)
            this.finishTx(this.stopRequested ? "stopped" : "");
        return done;
    }
    finishTx(state) {
        this.sending = false;
        this.sentUntil = this.serverNow() ?? Date.now();
        this.freeButton.disabled = false;
        this.outgoing = null;
        this.waitingFromFields = false;
        this.toneInput.disabled = false;
        this.sentWaiter = null;
        this.txButton.classList.remove("transmitting");
        this.txState.textContent = state;
    }
    endAutomations() {
        this.hbBox.checked = false;
        this.acks.clear();
        this.autoBox.checked = false;
        this.dropReplies();
        this.showAutomations();
    }
    // Automatic replies no longer going: a message passed on or handed out goes
    // to the operator's Forward or Deliver, the rest are left.
    dropReplies(keep = () => false) {
        const dropped = this.replies.filter((r) => !keep(r));
        this.replies = this.replies.filter(keep);
        for (const r of dropped)
            r.fallback?.();
    }
    // A message to this station still coming in (JS8Call's message buffer to
    // me): automations wait for it.
    messageComing() {
        const me = [this.mycall, baseCall(this.mycall)];
        return this.lines.some((l) => l.open && !l.key.startsWith("tx:") && me.includes(/^\S+: ([^\s>]+)/.exec(l.text)?.[1] ?? ""));
    }
    // HB and AUTO on the JS8 button too, seen with the window closed (code
    // review 2026-12-11, C5; owner's decision): "JS8 HB", "JS8 AUTO", orange.
    showAutomations() {
        const on = [this.hbBox.checked ? "HB" : "", this.autoBox.checked ? "AUTO" : ""].filter((t) => t !== "");
        const button = el("js8-open");
        button.textContent = ["JS8", ...on].join(" ");
        button.classList.toggle("automating", on.length > 0);
    }
    // Stop at once: the frame on the air is cut, the rest dropped.
    halt(why) {
        this.stopRequested = true;
        this.sendRun++;
        window.clearInterval(this.renewTimer);
        const lease = this.lease;
        this.lease = null;
        if (lease !== null)
            void this.connection.request("tx_release", { lease });
        this.sentWaiter?.(false);
        this.markCut(why);
        this.messageStopped?.(why === "" ? "stopped by the operator" : why.replace(/^JS8( transmission)?( stopped| refused)?:?\s*/, ""));
        if (this.sending)
            this.finishTx(why === "" ? "stopped" : "");
        if (why !== "")
            errorBox.show(why);
    }
    // Our message cut short: its line says so at once, with how many frames
    // went and why; its title has the whole text (owner's request 2026-12-11).
    markCut(why) {
        const out = this.outgoing;
        this.outgoing = null;
        if (out === null || out.line === null || out.sent >= out.total)
            return;
        const reason = why === "" ? "stopped" : why.replace(/^JS8( transmission)?:?\s*/, "");
        out.line.open = false;
        out.line.note = `sent ${out.sent}/${out.total} frames: ${reason}`;
        out.line.full = out.text;
        this.show();
    }
    // Stop: reception and any transmission end; the radio goes back as it was.
    stop() {
        this.halt("");
        // Stop clears the HB and AUTO checkboxes (owner's decisions 2026-12-10).
        this.endAutomations();
        this.run.textContent = "Start";
        this.run.classList.remove("active");
        el("js8-open").classList.remove("listening"); // as Start, seen with the window closed (owner's request 2026-12-12)
        if (this.starting) {
            this.starting = false;
            this.listening?.setBitrateOverride(null);
            return;
        }
        if (this.before === null)
            return;
        this.onListening(false);
        const audio = this.listening?.audio;
        if (audio !== undefined) {
            audio.onPcm = null;
            audio.onClock = () => { };
            audio.setDigital(false);
        }
        this.connection.slowWaterfall("js8", false);
        this.view.setJs8Bands(false);
        this.view.setDigitalBand(null);
        this.view.setMarks([]);
        this.listening?.setBitrateOverride(null);
        this.radio.onRetune = () => this.listening?.audio.flush();
        this.collectors = [];
        this.queue = [];
        this.worker?.terminate();
        this.worker = null;
        this.busy = false;
        this.view.releaseRange();
        const before = this.before;
        this.before = null;
        if (before !== null) {
            // As the FT8/FT4 window: the frequency first, then the voice mode.
            const hz = before.hz ?? this.radio.frequencyHz;
            const mode = before.mode !== null && before.mode !== "U-D" ? before.mode : hz !== null ? this.radio.voiceModeFor(hz) : null;
            if (before.hz !== null)
                this.radio.tuneTo(before.hz, mode !== null);
            if (mode !== null)
                this.radio.requestMode(mode);
        }
        this.state.textContent = "";
    }
}
class DigitalReceiver {
    constructor(connection, radio, view, listening, mycall, locator) {
        this.connection = connection;
        this.radio = radio;
        this.view = view;
        this.listening = listening;
        this.mycall = mycall;
        this.locator = locator;
        this.box = el("ft8");
        this.modeSelect = el("ft8-mode");
        this.bandSelect = el("ft8-band");
        this.depthSelect = el("ft8-depth");
        this.run = el("ft8-run");
        this.state = el("ft8-state");
        this.clockWarning = el("ft8-clock");
        this.cycleNow = el("ft8-cycle-now");
        this.rows = el("ft8-rows");
        /** Decoding started (true) or stopped (false): "Heard by" follows it (D70). */
        this.onListening = () => { };
        this.stored = { mode: "FT8", band: "20m", depth: 3, tone: 1500, level: -10, parity: 0, onlyCq: false, cqTo: "", repeats: 6 };
        // Transmission (stage 7).
        this.toneInput = el("ft8-tone");
        this.levelInput = el("ft8-level");
        this.parityInput = el("ft8-parity");
        this.repeatsInput = el("ft8-repeats");
        this.cqToInput = el("ft8-cq-to");
        this.enableButton = el("ft8-enable");
        this.cqButton = el("ft8-cq");
        this.next = el("ft8-next");
        this.sequencer = null;
        this.txEnabled = false;
        this.lease = null;
        this.sentMessage = null; // what the lease's transmission sends
        this.txStart = null; // cycle being transmitted (UTC ms)
        this.txCycles = new Set();
        this.lastDecoded = null; // last cycle start with decodes in
        this.serverOffsets = [];
        this.bandHeard = new BandHeard(); // for "free TX"
        this.lastActivity = performance.now();
        this.lastMarks = [];
        this.collector = null;
        this.worker = null;
        this.busy = false;
        this.busySince = 0;
        this.before = null;
        // Dial frequency of each cycle still being decoded, for the waterfall marks.
        this.dialOf = new Map();
        // The share of each cycle's audio that arrived (shown when some was lost).
        this.coverageOf = new Map();
        // Set by the page: called before reception starts (it ends a pause).
        this.beforeStart = async () => { };
        // ---- Transmission (stage 7, D53) ----
        // Each transmission is an ordinary lease taken by this page shortly before
        // its cycle and renewed every 0.5 s; the server makes and plays the signal
        // (ft8_transmit) within it. Everything stops on Halt TX, PTT, the end of
        // the QSO's sequence, a hidden page, a lost connection, any refusal or
        // ended lease, stopping the reception, "max repeats" of a message without
        // an answer, and after FT8_WATCHDOG_MS without the operator touching the
        // page (cannot be turned off).
        this.tunedAt = -Infinity;
        this.tunings = 0; // each Start and change of band or mode
        this.decodingTuning = 0; // the one the cycle at the decoder is from
        // After RR73 or 73: the QSO in a dialog, saved to the log on the operator's word.
        // Grids heard from every station since the page opened (owner's report
        // 2026-11-14: a station answering a CQ with a report straight away never
        // sends its grid in the QSO, but it usually did in its own CQ before).
        // A priori decodes are left out: they are more likely to be false.
        this.grids = new Map();
        el("ft8-name").textContent = `FT8/FT4 — ${mycall}`;
        try {
            this.stored = { ...this.stored, ...JSON.parse(loadSetting(FT8_KEY) ?? "{}") };
        }
        catch {
            // keep the defaults
        }
        this.stored.cqTo = cqTarget(typeof this.stored.cqTo === "string" ? this.stored.cqTo : "") ?? "";
        this.modeSelect.value = this.stored.mode;
        this.depthSelect.value = String(this.stored.depth);
        this.fillBands();
        modeWindows.set("ft8", () => {
            if (this.collector !== null)
                this.stop();
            this.box.hidden = true;
        });
        el("ft8-open").addEventListener("click", () => {
            if (this.box.hidden && !openingModeWindow("ft8"))
                return;
            this.box.hidden = !this.box.hidden;
        });
        el("ft8-close").addEventListener("click", () => (this.box.hidden = true));
        this.run.addEventListener("click", () => void (this.collector === null ? this.start() : this.stop()));
        this.modeSelect.addEventListener("change", () => {
            this.stored.mode = this.modeSelect.value;
            this.fillBands();
            this.changed();
        });
        this.bandSelect.addEventListener("change", () => {
            this.stored.band = this.bandSelect.value;
            this.changed();
        });
        this.depthSelect.addEventListener("change", () => {
            this.stored.depth = Number(this.depthSelect.value);
            saveSetting(FT8_KEY, JSON.stringify(this.stored));
        });
        // Only CQ: a view of the list; nothing is dropped, unticking shows all again.
        const onlyCq = el("ft8-only-cq");
        const table = el("ft8-table");
        onlyCq.checked = this.stored.onlyCq === true;
        table.classList.toggle("only-cq", onlyCq.checked);
        onlyCq.addEventListener("change", () => {
            this.stored.onlyCq = onlyCq.checked;
            table.classList.toggle("only-cq", onlyCq.checked);
            saveSetting(FT8_KEY, JSON.stringify(this.stored));
        });
        if (listening === null)
            this.run.disabled = true;
        this.installTx();
        // The cycle now, by the server's clock: 1st or 2nd, to choose the TX cycles by.
        window.setInterval(() => this.showCycle(), 250);
    }
    showCycle() {
        const now = this.collector === null ? null : this.serverNow();
        if (now === null) {
            this.cycleNow.textContent = "";
            return;
        }
        const number = cycleNumber(now, this.stored.mode);
        this.cycleNow.textContent = `cycle ${number.slot} (${number.position}/${number.perMinute})`;
    }
    fillBands() {
        const bands = DIAL_HZ[this.stored.mode];
        this.bandSelect.replaceChildren(...Object.entries(bands).map(([name, hz]) => new Option(`${name} ${(hz / 1e6).toFixed(4)}`, name)));
        if (!(this.stored.band in bands))
            this.stored.band = "20m" in bands ? "20m" : Object.keys(bands)[0];
        this.bandSelect.value = this.stored.band;
    }
    // Another mode or band while running: retune and start the cycles anew.
    changed() {
        saveSetting(FT8_KEY, JSON.stringify(this.stored));
        if (this.collector === null)
            return;
        this.halt("");
        this.stopCollecting();
        this.startCollecting();
        this.tune();
    }
    tune() {
        this.tunings++;
        this.tunedAt = performance.now();
        const dial = DIAL_HZ[this.stored.mode][this.stored.band];
        this.connection.send("set_mode", { mode: "U-D" });
        this.connection.send("set_frequency", { hz: dial });
        // The waterfall zooms to the mode's signals once the radio is on the dial.
        const [low, high] = viewRange(this.stored.mode, dial);
        this.view.showRange(low, high, dial);
        this.rows.insertBefore(bandSeparator("ft8-band", 6, `${this.stored.band} ${this.stored.mode}`, dial), this.rows.firstChild);
    }
    get receiving() {
        return this.collector !== null;
    }
    // F8/F4 (keys.ts): reception of `mode` on `band` (the radio's band), started
    // or switched over while it runs.
    startOn(mode, band) {
        if (!openingModeWindow("ft8"))
            return;
        this.box.hidden = false;
        if (band === null || !(band in DIAL_HZ[mode])) {
            errorBox.show(`${mode}: no frequency on ${band ?? "this frequency (outside the bands)"}`);
            return;
        }
        this.stored.mode = mode;
        this.modeSelect.value = mode;
        this.fillBands();
        this.stored.band = band;
        this.bandSelect.value = band;
        if (this.collector === null) {
            saveSetting(FT8_KEY, JSON.stringify(this.stored));
            void this.start();
        }
        else {
            this.changed();
        }
    }
    // A DX cluster spot (D63): the window with reception on its mode and band;
    // already there, the window only shows (its cycles and any transmission go on).
    openFor(mode, band) {
        if (this.collector !== null && this.stored.mode === mode && this.stored.band === band) {
            if (!openingModeWindow("ft8"))
                return;
            this.box.hidden = false;
            return;
        }
        this.startOn(mode, band);
    }
    async start() {
        if (this.listening === null)
            return;
        await this.beforeStart();
        this.before = { hz: this.radio.frequencyHz, mode: this.radio.intendedMode };
        this.listening.setBitrateOverride(FT8_BITRATE);
        if (!(await this.listening.ensureListening())) {
            this.listening.setBitrateOverride(null);
            return;
        }
        this.listening.audio.setDigital(true);
        this.connection.slowWaterfall("ft8", true);
        this.view.setDigitalBand(DECODE_BAND_HZ);
        this.tune();
        this.startCollecting();
        this.run.textContent = "Stop";
        this.run.classList.add("active");
        el("ft8-open").classList.add("listening"); // as Start, seen with the window closed (owner's request 2026-12-12)
        this.onListening(true);
    }
    stop() {
        this.halt("");
        this.stopCollecting();
        this.listening?.audio.setDigital(false);
        this.connection.slowWaterfall("ft8", false);
        this.listening?.setBitrateOverride(null);
        const before = this.before;
        if (before !== null) {
            // Back to the voice mode: U-D at the start was often FT8/FT4's own (a
            // page closed while it ran), which left 80 and 40 m in U-D afterwards
            // (owner's report 2026-11-21).
            const hz = before.hz ?? this.radio.frequencyHz;
            const mode = before.mode !== null && before.mode !== "U-D"
                ? before.mode
                : hz !== null
                    ? this.radio.voiceModeFor(hz)
                    : null;
            // The frequency first: the mode is remembered for the band the radio
            // reports it on, so sent first it went to the FT8/FT4 band when that
            // band had been changed meanwhile.
            // Through Radio, so the page knows what the radio was told: a window
            // opening at once sets its own mode against it (review 2026-11-30, A1).
            if (before.hz !== null)
                this.radio.tuneTo(before.hz, mode !== null);
            if (mode !== null)
                this.radio.requestMode(mode);
        }
        this.before = null;
        this.worker?.terminate();
        this.worker = null;
        this.busy = false;
        this.view.setMarks([]);
        this.view.setDigitalBand(null);
        this.view.releaseRange();
        this.run.textContent = "Start";
        this.run.classList.remove("active");
        el("ft8-open").classList.remove("listening"); // as Start, seen with the window closed (owner's request 2026-12-12)
        this.onListening(false);
        this.state.textContent = "";
        this.clockWarning.hidden = true;
    }
    startCollecting() {
        const audio = this.listening?.audio;
        if (audio === undefined)
            return;
        const collector = new CycleCollector(this.stored.mode);
        collector.onCycle = (cycle) => this.decode(cycle);
        audio.onClock = (clock) => {
            collector.setClock(clock);
            this.serverOffsets.push(clock.utcMs + FT8_AUDIO_DELAY_MS - Date.now());
            if (this.serverOffsets.length > 10)
                this.serverOffsets.shift();
            this.clockWarning.hidden = clock.synchronized !== false;
        };
        audio.onPcm = (seq, samples) => collector.push(seq, samples);
        const previous = this.radio.onRetune;
        this.radio.onRetune = () => {
            previous();
            collector.reset(); // a cycle with two frequencies decodes neither well
        };
        this.collector = collector;
        this.state.textContent = `waiting for the first whole ${this.stored.mode} cycle`;
        this.lastMarks = [];
        this.showMarks(); // the TX tone at once, not after the first decode
    }
    stopCollecting() {
        const audio = this.listening?.audio;
        if (audio !== undefined) {
            audio.onPcm = null;
            audio.onClock = () => { };
        }
        this.radio.onRetune = () => this.listening?.audio.flush();
        this.collector = null;
    }
    decode(cycle) {
        const label = cycleLabel(cycle.startMs);
        if (this.txCycles.has(cycle.startMs)) {
            this.txCycles.delete(cycle.startMs);
            return; // our own transmission: nothing to hear
        }
        if (this.busy && performance.now() - this.busySince < 2 * CYCLE_MS[cycle.mode]) {
            this.state.textContent = `${label}: skipped — the previous cycle is still being decoded`;
            return;
        }
        if (this.busy) {
            // No answer for two cycles: the decoder hangs; a new one takes over.
            this.worker?.terminate();
            this.worker = null;
            console.warn("FT8/FT4 decoder did not answer for two cycles; restarted");
        }
        if (this.worker === null) {
            this.worker = new Worker("/static/ft8-worker.js", { type: "module" });
            this.worker.onmessage = (e) => this.decoded(e.data);
            this.worker.onerror = (e) => {
                this.busy = false;
                errorBox.show(`FT8/FT4 decoder: ${e.message}`);
            };
        }
        this.busy = true;
        this.busySince = performance.now();
        this.dialOf.set(cycle.startMs, this.radio.frequencyHz);
        this.decodingTuning = this.tunings;
        this.coverageOf.set(cycle.startMs, cycle.coverage);
        // Before one of our transmissions: a quicker depth, so that the answer
        // goes out in the very next cycle.
        const sequencer = this.sequencer;
        const txParity = this.txEnabled && sequencer !== null && sequencer.step !== null ? sequencer.parity : null;
        const depth = cycleDepth(this.stored.depth, cycle.startMs, cycle.mode, txParity);
        this.state.textContent = `${label}: decoding…`;
        this.worker.postMessage({ mode: cycle.mode, startMs: cycle.startMs, samples: cycle.samples, sampleRate: 48000, depth }, [cycle.samples.buffer]);
    }
    decoded(answer) {
        this.busy = false;
        const label = cycleLabel(answer.startMs);
        const dial = this.dialOf.get(answer.startMs) ?? null;
        this.dialOf.delete(answer.startMs);
        const coverage = this.coverageOf.get(answer.startMs) ?? 1;
        this.coverageOf.delete(answer.startMs);
        const lost = coverage < 0.995 ? `, ${(100 * (1 - coverage)).toFixed(0)}% of the audio missing` : "";
        if (this.collector === null)
            return; // stopped meanwhile
        // Another band or mode since: in the list under it, a click would call the
        // station on the wrong band.
        if (this.decodingTuning !== this.tunings)
            return;
        if (answer.error !== undefined) {
            this.state.textContent = `${label}: decoder error`;
            errorBox.show(`FT8/FT4 decoder: ${answer.error}`);
            return;
        }
        this.bandHeard.add(answer.startMs, dial, answer.power);
        const decodes = (answer.decodes ?? []).sort((a, b) => a.freq - b.freq);
        const quick = answer.depth !== undefined && answer.depth < this.stored.depth ? `, depth ${answer.depth} before our TX` : "";
        this.state.textContent = `${label}: ${decodes.length} decoded in ${(answer.ms / 1000).toFixed(1)} s${quick}${lost}`;
        const first = this.rows.firstChild;
        const separator = document.createElement("tr");
        separator.className = "ft8-cycle";
        const cell = document.createElement("td");
        cell.colSpan = 6;
        const number = cycleNumber(answer.startMs, answer.mode);
        cell.textContent =
            `${label.slice(0, 2)}:${label.slice(2, 4)}:${label.slice(4)} ${answer.mode} — ` +
                `cycle ${number.slot} (${number.position}/${number.perMinute})`;
        separator.append(cell);
        const fragment = document.createDocumentFragment();
        fragment.append(separator);
        for (const d of decodes) {
            this.learnGrid(d.msg, d.ap);
            const tr = document.createElement("tr");
            tr.className = `ft8-${kind(d.msg, this.mycall)}`;
            tr.addEventListener("click", () => this.answer({ msg: d.msg, snr: d.snr, startMs: answer.startMs }));
            if (d.ap)
                tr.title = `a priori decode (a${d.ap}): more likely to be false`;
            for (const text of [label, d.snr.toFixed(0), d.dt.toFixed(1), d.freq.toFixed(0), d.msg + (d.ap ? ` a${d.ap}` : "")]) {
                const td = document.createElement("td");
                td.textContent = text;
                tr.append(td);
            }
            tr.append(countryCell(sender(d.msg)));
            fragment.append(tr);
        }
        this.rows.insertBefore(fragment, first);
        while (this.rows.childElementCount > FT8_ROWS_KEPT)
            this.rows.lastElementChild?.remove();
        const marks = [];
        if (dial !== null) {
            for (const d of decodes) {
                const call = sender(d.msg);
                if (call !== null)
                    marks.push({ hz: dial + d.freq, text: call, kind: kind(d.msg, this.mycall) });
            }
        }
        this.lastMarks = marks;
        this.showMarks();
        this.lastDecoded = answer.startMs;
        this.sequencer?.heard(decodes.map((d) => ({ msg: d.msg, snr: d.snr, startMs: answer.startMs })));
        this.showNext();
    }
    showMarks() {
        const dial = this.radio.frequencyHz;
        const tx = this.collector !== null && dial !== null
            ? [{ hz: dial + this.stored.tone, text: "TX", kind: "tx", widthHz: SIGNAL_WIDTH_HZ[this.collector.mode] }]
            : [];
        this.view.setMarks([...this.lastMarks, ...tx]);
    }
    installTx() {
        // Also what was stored or imported (front-end review D7).
        this.stored.tone = txTone(this.stored.tone, 1500);
        this.stored.level = txLevel(this.stored.level, -10);
        this.stored.repeats = txRepeats(this.stored.repeats, 6);
        this.toneInput.value = String(this.stored.tone);
        this.levelInput.value = String(this.stored.level);
        this.parityInput.value = String(this.stored.parity);
        this.repeatsInput.value = String(this.stored.repeats);
        const keep = () => {
            this.stored.tone = txTone(this.toneInput.value, this.stored.tone);
            this.stored.level = txLevel(this.levelInput.value, this.stored.level);
            this.stored.parity = Number(this.parityInput.value) === 1 ? 1 : 0;
            this.stored.repeats = txRepeats(this.repeatsInput.value, this.stored.repeats);
            this.repeatsInput.value = String(this.stored.repeats);
            this.toneInput.value = String(this.stored.tone);
            this.levelInput.value = String(this.stored.level);
            saveSetting(FT8_KEY, JSON.stringify(this.stored));
            this.showMarks();
        };
        for (const input of [this.toneInput, this.levelInput, this.parityInput, this.repeatsInput])
            input.addEventListener("change", keep);
        this.radio.retuneListeners.push(() => window.setTimeout(() => {
            if (this.collector !== null)
                this.showMarks(); // once the new one is read
        }, 0));
        // The tone only: nothing is sent, and a transmission under way keeps its own.
        el("ft8-free").addEventListener("click", () => {
            if (this.txStart !== null) {
                this.state.textContent = "free TX: not during a transmission";
                return;
            }
            const sequencer = this.sequencer;
            const mode = this.stored.mode;
            const parity = sequencer !== null && sequencer.step !== null ? sequencer.parity : this.stored.parity;
            const ours = (startMs) => cycleIndex(startMs, mode) % 2 === parity;
            const place = this.bandHeard.place(this.serverNow() ?? Date.now(), this.radio.frequencyHz, SIGNAL_WIDTH_HZ[mode], ours);
            if (place !== null) {
                this.toneInput.value = String(place.toneHz);
                keep();
            }
            this.state.textContent = placeText(place);
        });
        // A CQ being called moves to the cycles chosen, from the next CQ on (the
        // tone is read at every transmission anyway).
        this.parityInput.addEventListener("change", () => {
            this.sequencer?.changeCqCycles(this.stored.parity);
            this.showNext();
        });
        // While receiving, a click on the waterfall or scale sets the TX tone
        // there (as in WSJT-X), instead of tuning the radio away from the dial.
        this.radio.onClickHz = (hz) => {
            const dial = this.radio.frequencyHz;
            if (this.collector === null || dial === null)
                return false;
            // Outside the tones allowed the click changes nothing (code review 2026-12-11, D3).
            const tone = Math.round(hz - dial);
            if (tone < FT8_TONE_MIN_HZ || tone > FT8_TONE_MAX_HZ)
                return true;
            this.toneInput.value = String(tone);
            keep();
            return true;
        };
        for (const kind of ["pointerdown", "keydown"]) {
            document.addEventListener(kind, (e) => {
                if (isOperatorActivity(e))
                    this.lastActivity = performance.now();
            }, true);
        }
        this.cqToInput.value = this.stored.cqTo;
        this.cqToInput.addEventListener("change", () => {
            const to = cqTarget(this.cqToInput.value);
            if (to === null) {
                errorBox.show("FT8/FT4: after CQ only 1-4 letters or 3 digits fit (DX, JA, NA, 123); left empty: a plain CQ");
                return;
            }
            this.cqToInput.value = to;
            this.stored.cqTo = to;
            // Only kept: it goes with the next CQ; a QSO or transmission under way
            // goes on (review 2026-11-30, B2).
            saveSetting(FT8_KEY, JSON.stringify(this.stored));
        });
        this.cqButton.addEventListener("click", () => {
            const to = cqTarget(this.cqToInput.value);
            if (to === null) {
                errorBox.show("FT8/FT4: after CQ only 1-4 letters or 3 digits fit (DX, JA, NA, 123); nothing sent");
                return;
            }
            if (to !== "" && !standardCall(this.mycall)) {
                errorBox.show(`FT8/FT4: ${this.mycall} is not a standard call, so a CQ ${to} does not fit one message; nothing sent`);
                return;
            }
            const sequencer = this.newSequencer();
            if (sequencer === null || !this.enableTx())
                return;
            sequencer.callCq(this.stored.parity, to);
            this.showNext();
        });
        this.enableButton.addEventListener("click", () => {
            if (this.txEnabled)
                this.halt("");
            else
                this.enableTx();
        });
        el("ft8-halt").addEventListener("click", () => this.halt(""));
        // Voice PTT takes over: the button and the keyboard (left Ctrl + left Alt).
        el("ptt").addEventListener("pointerdown", () => this.halt(""));
        const keys = new Set();
        window.addEventListener("keydown", (e) => {
            keys.add(e.code);
            if (keys.has("ControlLeft") && keys.has("AltLeft"))
                this.halt("");
        });
        window.addEventListener("keyup", (e) => keys.delete(e.code));
        window.addEventListener("blur", () => keys.clear());
        document.addEventListener("visibilitychange", () => {
            if (document.hidden && this.txEnabled)
                this.halt("FT8/FT4 transmission stopped: the page was hidden");
        });
        const closed = this.connection.onClose;
        this.connection.onClose = () => {
            closed();
            this.lease = null; // the server ends a lease whose connection is gone
            if (this.txEnabled)
                this.halt("FT8/FT4 transmission stopped: the connection to the server broke");
        };
        this.connection.eventHandlers.push((message) => {
            if (this.lease === null || message.lease !== this.lease)
                return;
            if (message.event === "ft8_sent") {
                const sent = this.sentMessage;
                const start = this.txStart;
                this.releaseLease();
                if (sent !== null && start !== null)
                    this.sequencer?.transmitted(sent, start);
                this.showNext();
            }
            else if (message.event === "tx_ended") {
                this.lease = null;
                this.halt(`FT8/FT4 transmission ended: ${endReason(message)}`);
            }
        });
        this.radio.digitalActive = () => this.collector !== null;
        this.radio.onBandChange = (band) => {
            if (this.collector === null)
                return false;
            if (!(band in DIAL_HZ[this.stored.mode])) {
                this.halt("");
                return false; // no dial there: an ordinary band change
            }
            this.startOn(this.stored.mode, band);
            return true;
        };
        window.setInterval(() => this.tick(), 100);
    }
    newSequencer() {
        if (this.collector === null) {
            errorBox.show("FT8/FT4: press Start first (transmitting needs the reception)");
            return null;
        }
        const grid = this.locator.slice(0, 4).toUpperCase();
        if (!/^[A-R]{2}\d{2}$/.test(grid)) {
            errorBox.show("FT8/FT4: the account has no QTH locator, needed in the messages");
            return null;
        }
        if (this.sequencer === null || this.sequencer.mode !== this.stored.mode) {
            this.sequencer = new Sequencer(this.mycall, grid, this.stored.mode);
            this.sequencer.onFinished = (qso) => this.offerLog(qso);
        }
        return this.sequencer;
    }
    // Allowing transmissions asks every time (as the automatic call, D51).
    enableTx() {
        if (this.txEnabled)
            return true;
        if (this.collector === null) {
            errorBox.show("FT8/FT4: press Start first (transmitting needs the reception)");
            return false;
        }
        const where = `${el("frequency").textContent ?? ""}, ${el("power").textContent ?? ""}`;
        const approved = window.confirm(`Enable ${this.stored.mode} TRANSMISSIONS ON THE ANTENNA: ${where}, tone ${this.stored.tone} Hz.\n\n` +
            "The page answers stations and finishes QSOs by itself until you press Halt TX, " +
            `a station does not answer ${this.stored.repeats}× in a row (max repeats), ` +
            "or 6 minutes pass without you touching the page. Enable?");
        if (!approved)
            return false;
        this.txEnabled = true;
        this.lastActivity = performance.now();
        this.enableButton.classList.add("enabled");
        this.enableButton.textContent = "TX enabled";
        this.showNext();
        return true;
    }
    answer(heard) {
        const sequencer = this.newSequencer();
        if (sequencer === null)
            return;
        if (!sequencer.answer(heard)) {
            errorBox.show(`FT8/FT4: nothing to answer in "${heard.msg}"`);
            return;
        }
        if (!this.enableTx())
            sequencer.stop();
        this.showNext();
    }
    halt(why) {
        this.sequencer?.stop();
        this.txEnabled = false;
        this.releaseLease();
        this.enableButton.classList.remove("enabled", "transmitting");
        this.enableButton.textContent = "Enable TX";
        this.showNext();
        if (why !== "")
            errorBox.show(why);
    }
    releaseLease() {
        window.clearInterval(this.renewTimer);
        this.renewTimer = undefined;
        window.clearTimeout(this.confirmTimer);
        this.confirmTimer = undefined;
        if (this.lease !== null)
            void this.connection.request("tx_release", { lease: this.lease });
        this.lease = null;
        this.sentMessage = null;
        this.txStart = null;
        this.enableButton.classList.remove("transmitting");
    }
    serverNow() {
        if (this.serverOffsets.length === 0)
            return null;
        return Date.now() + Math.max(...this.serverOffsets);
    }
    showNext() {
        const message = this.txEnabled ? (this.sequencer?.message() ?? null) : null;
        // The cycles this transmission goes out in: the list beside it is the
        // choice for a CQ only; an answer takes the cycles opposite to the station
        // (owner's request 2026-12-07).
        const cycles = this.sequencer?.parity === 1 ? "2nd" : "1st";
        this.next.textContent = message === null ? "" : `TX in ${cycles}, next: ${message}`;
        this.showCq();
    }
    // The CQ button stays lit while CQ is being called (owner's request
    // 2026-11-13): until a station answers, or transmitting is halted.
    showCq() {
        this.cqButton.classList.toggle("active", this.txEnabled && this.sequencer?.step === 6);
    }
    // Every 100 ms: take a lease before our next cycle.
    tick() {
        this.showCq(); // the sequence also moves on with the decodes
        const sequencer = this.sequencer;
        if (!this.txEnabled || sequencer === null || sequencer.step === null)
            return;
        if (performance.now() - this.lastActivity > FT8_WATCHDOG_MS) {
            this.halt("FT8/FT4 transmission stopped: 6 minutes without operator activity");
            return;
        }
        // Tuned away (frequency box, keys, seek) or another mode: no more automatic
        // transmissions there (owner's report 2026-11-15).
        const dial = DIAL_HZ[this.stored.mode][this.stored.band];
        if (this.radio.frequencyHz !== dial || this.radio.modeName !== "U-D") {
            // Just tuned there: the radio has not reported the dial yet. Neither
            // transmit nor halt until it has, or FT8_TUNE_SETTLE_MS have passed.
            if (performance.now() - this.tunedAt < FT8_TUNE_SETTLE_MS)
                return;
            this.halt(`FT8/FT4 transmission stopped: the radio left ${this.stored.band} ${this.stored.mode} (${dial / 1e6} MHz U-D)`);
            return;
        }
        if (this.txStart !== null)
            return; // a transmission is under way
        const now = this.serverNow();
        if (now === null)
            return; // no time from the server yet
        // Before a lease is taken: the radio is not keyed for a message not sent.
        const repeats = sequencer.repeats(this.stored.repeats, this.lastDecoded, now, FT8_MESSAGE_DEADLINE_MS[this.stored.mode]);
        if (repeats === "wait")
            return;
        if (repeats === "stop") {
            this.halt(`FT8/FT4 transmission stopped: no answer from ${sequencer.dx} to ${this.stored.repeats}× "${sequencer.message() ?? ""}" (max repeats)`);
            return;
        }
        const start = sequencer.nextStart(now, FT8_JOIN_LATE_MS);
        if (now < start - FT8_LEASE_AHEAD_MS)
            return;
        void this.transmit(start);
    }
    // An unexpected error on the way halts and gives the lease back (D9).
    async transmit(start) {
        try {
            await this.transmitCycle(start);
        }
        catch (exc) {
            this.halt(`FT8/FT4 transmission stopped: ${exc instanceof Error ? exc.message : String(exc)}`);
        }
    }
    async transmitCycle(start) {
        this.txStart = start;
        const granted = await this.connection.request("tx_request", { antenna_confirmed: true, purpose: "digital" });
        if (granted.ok !== true || typeof granted.lease !== "string") {
            this.txStart = null;
            this.halt(`FT8/FT4 transmission refused: ${String(granted.message ?? granted.error)}`);
            return;
        }
        if (!this.txEnabled || this.txStart !== start) {
            void this.connection.request("tx_release", { lease: granted.lease });
            return; // halted while waiting
        }
        this.lease = granted.lease;
        this.enableButton.classList.add("transmitting");
        const lease = granted.lease;
        startRenewing(() => {
            if (this.lease === lease)
                void this.connection.request("tx_renew", { lease });
        }, (timer) => (this.renewTimer = timer));
        // Wait for the previous cycle's decodes (an answer may change the message).
        const previous = start - CYCLE_MS[this.stored.mode];
        while (this.lease === lease && this.lastDecoded !== previous && (this.serverNow() ?? 0) < start + FT8_MESSAGE_DEADLINE_MS[this.stored.mode]) {
            await new Promise((resolve) => window.setTimeout(resolve, 50));
        }
        const message = this.sequencer?.message() ?? null;
        if (this.lease !== lease)
            return;
        if (message === null) {
            this.releaseLease(); // the QSO ended with the last decodes
            return;
        }
        this.txCycles.add(start);
        if (this.sequencer?.step === 6)
            this.sequencer.cqSent(start);
        const answer = await this.connection.request("ft8_transmit", {
            lease,
            mode: this.stored.mode,
            message,
            tone_hz: this.stored.tone,
            level_db: this.stored.level,
            start_ms: start,
        });
        if (answer.ok !== true) {
            this.halt(`FT8/FT4 transmission refused: ${String(answer.message ?? answer.error)}`);
            return;
        }
        if (this.lease !== lease)
            return; // halted meanwhile: the signal was cut, not sent
        this.sentMessage = message;
        this.addSent(start, message);
        // The signal starts 0.5 s into the cycle, or at once when the request came
        // later (the server allows that), lasts duration_s and may be held up by the
        // card for up to FT8_SERVER_STALL_MS before the server gives it up.
        const duration = typeof answer.duration_s === "number" ? answer.duration_s : CYCLE_MS[this.stored.mode] / 1000;
        const now = this.serverNow() ?? start;
        const endsAt = Math.max(start + 500, now) + duration * 1000;
        const wait = endsAt - now + FT8_SERVER_STALL_MS + FT8_CONFIRM_GRACE_MS;
        this.confirmTimer = window.setTimeout(() => {
            if (this.lease === lease)
                this.halt("FT8/FT4 transmission stopped: the server did not confirm the signal");
        }, wait);
    }
    // Our own messages in the list, in orange.
    addSent(start, message) {
        const tr = document.createElement("tr");
        tr.className = "ft8-tx";
        for (const text of [cycleLabel(start), "", "", String(this.stored.tone), `TX: ${message}`]) {
            const td = document.createElement("td");
            td.textContent = text;
            tr.append(td);
        }
        this.rows.insertBefore(tr, this.rows.firstChild);
    }
    learnGrid(msg, ap) {
        if (ap)
            return;
        const found = gridOf(msg);
        if (found === null)
            return;
        this.grids.delete(found[0]); // the newest last, for the size limit below
        this.grids.set(found[0], found[1]);
        if (this.grids.size > GRIDS_KEPT)
            this.grids.delete(this.grids.keys().next().value);
    }
    offerLog(qso) {
        const dialog = el("ft8-log-dialog");
        const dial = this.radio.frequencyHz;
        const freq = dial === null ? null : dial + this.stored.tone;
        el("ft8-log-call").value = qso.call;
        const gridField = el("ft8-log-grid");
        gridField.value = qso.grid || (this.grids.get(qso.call) ?? "");
        if (gridField.value === "") {
            // Not heard this session: the grid of an earlier QSO in the log, if any.
            void this.connection.request("log_worked", { call: qso.call }).then((answer) => {
                const earlier = answer.worked ?? [];
                const grid = earlier.find((q) => q.gridsquare)?.gridsquare ?? "";
                if (gridField.value === "" && el("ft8-log-call").value === qso.call)
                    gridField.value = grid;
            });
        }
        el("ft8-log-sent").value = qso.sent;
        el("ft8-log-rcvd").value = qso.rcvd;
        el("ft8-log-comment").value = "";
        el("ft8-log-info").textContent =
            `${this.stored.mode}${freq === null ? "" : `, ${(freq / 1e6).toFixed(6)} MHz`}; the time is that of saving (UTC)`;
        const form = el("ft8-log-form");
        form.onsubmit = (e) => {
            e.preventDefault();
            void this.connection
                .request("log_add", {
                call: el("ft8-log-call").value,
                gridsquare: el("ft8-log-grid").value,
                rst_sent: el("ft8-log-sent").value,
                rst_rcvd: el("ft8-log-rcvd").value,
                comment: el("ft8-log-comment").value,
                mode: this.stored.mode,
                ...(freq === null ? {} : { freq_hz: freq }),
            })
                .then((answer) => {
                if (answer.ok === true)
                    dialog.close();
                else
                    errorBox.show(`Log: ${String(answer.message ?? answer.error)}`);
            });
        };
        el("ft8-log-cancel").onclick = () => dialog.close();
        if (!dialog.open)
            dialog.showModal();
    }
}
// A signal-to-noise ratio in whole dB with its sign: +13, -7, 0.
// JS8Call's Varicode::formatSNR: a sign and two digits ("+05", "-12").
function signedDb(snr) {
    const db = Math.round(snr);
    return db > 0 ? `+${db}` : String(db);
}
// The country of a call, and where else its prefix is used; null: unknown.
function countryNote(call) {
    const country = countryOf(call);
    if (country === null)
        return null;
    const others = otherPlaces(call);
    return others.length === 0 ? country : `${country}; may also be ${others.join(", ")}`;
}
// Received text with its callsigns highlighted (green), the country in a
// tooltip; the window puts a clicked one in its call field.
function callSpans(text, className) {
    return splitCalls(text).map((part) => {
        if (typeof part === "string")
            return document.createTextNode(part);
        const span = document.createElement("span");
        span.className = className;
        span.title = `${countryNote(part.call) ?? "country unknown"}\nClick: put this callsign in the call field`;
        span.textContent = part.call;
        return span;
    });
}
// The Country cell of a call.
function countryCell(call) {
    const td = document.createElement("td");
    const country = call === null ? null : countryOf(call);
    if (call !== null && country !== null) {
        td.textContent = country;
        td.title = countryNote(call) ?? "";
    }
    return td;
}
function formatDate(adif) {
    return `${adif.slice(0, 4)}-${adif.slice(4, 6)}-${adif.slice(6, 8)}`;
}
// Every dialog moves by its heading; its place is kept in this browser. Before
// the login: that is a dialog too.
function installDialogs() {
    for (const dialog of Array.from(document.querySelectorAll("dialog"))) {
        const heading = dialog.querySelector("h2");
        const key = `${SETTINGS_PREFIX}dialog.${dialog.id}`;
        if (heading !== null)
            makeDialogMovable(dialog, heading, () => loadLayout(key), (text) => saveLayout(key, text));
    }
}
// The page starts after login: the account's settings first, then the controls.
async function main() {
    installDialogs();
    const accounts = new AccountUi();
    const account = await accounts.check();
    if (account === null || account === undefined)
        return; // a login or first-account dialog shows
    await loadSettings();
    const view = new Waterfall();
    const radio = new Radio(view);
    const resources = new ResourceWindow();
    new ConfigUpload();
    const systemLog = new LogWindow();
    const connection = new Connection(view, radio, resources, systemLog);
    systemLog.send = (type) => connection.send(type);
    radio.send = (type, fields) => connection.send(type, fields);
    el("radio-on").addEventListener("click", () => connection.send("radio_resume"));
    resources.send = (type) => connection.send(type);
    resources.request = (type) => connection.request(type);
    new AboutWindow().request = (type) => connection.request(type);
    accounts.attach(connection);
    const stationLog = new StationLog(connection, radio, account.callsign);
    installLevelControls(view);
    installSpikeControl(view);
    installColorControl(view);
    if (account.admin)
        new WaterfallCalibration(connection);
    const listening = installAudioControls(connection, radio);
    installTxControls(connection);
    // After the transmit controls: it chains their connection handlers.
    const digital = new DigitalReceiver(connection, radio, view, listening, account.callsign.toUpperCase(), account.locator);
    // After FT8/FT4: it chains its click on the waterfall.
    const rtty = new RttyReceiver(connection, radio, view, listening, digital, stationLog, account.callsign.toUpperCase(), account.locator);
    const cw = new CwWindow(connection, radio, view, listening, digital, rtty);
    // After CW: it chains the right click on the waterfall.
    const psk = new PskWindow(connection, radio, view, listening, digital, stationLog, account.callsign.toUpperCase(), account.locator);
    new OliviaWindow(connection, radio, view, listening, digital, stationLog, account.callsign.toUpperCase(), account.locator);
    const sstv = new SstvWindow(connection, radio, view, listening, stationLog, account.callsign.toUpperCase());
    const js8 = new Js8Window(connection, radio, view, listening, stationLog, account.callsign.toUpperCase(), account.locator, account.admin);
    const cluster = new ClusterWindow(connection, radio, view, digital, rtty, psk, cw, sstv, account.admin);
    const putBack = installPutBack(connection, radio);
    const scan = new BandScan(FT8_SCAN, radio, listening, putBack);
    const wspr = new BandScan(WSPR_SCAN, radio, listening, putBack);
    // Every change of a radio setting from the page passes the band scan first:
    // while it runs, it asks whether to stop (owner's decision 2026-11-27).
    const sendToRadio = radio.send;
    const beacons = new BeaconScan(radio, listening, putBack);
    radio.send = (type, fields) => {
        if (scan.allows(type) && wspr.allows(type) && beacons.allows(type)) {
            putBack.changed(type);
            sendToRadio(type, fields);
        }
        else
            window.setTimeout(() => radio.revertControls(), 0); // the controls as the radio is
    };
    cluster.scanRunning = () => scan.running || wspr.running || beacons.running;
    const propagation = new PropagationWindow(cluster, account.locator, scan, wspr, beacons, account.callsign.toUpperCase());
    digital.onListening = (on) => propagation.followDecoding("FT8/FT4", on);
    js8.onListening = (on) => propagation.followDecoding("JS8", on);
    // The EmComm view (D69) keeps and shows messages; it gets no way to transmit,
    // and changes the radio only by the operator's click on "Set radio".
    const emcomm = new EmcommView({
        request: (type, fields) => connection.request(type, fields),
        onEvent: (handler) => void connection.eventHandlers.push(handler),
        frequencyHz: () => radio.frequencyHz,
        modeName: () => radio.modeName,
        callsign: account.callsign.toUpperCase(),
        admin: account.admin,
        tune: (frequency) => {
            // As a spot of the DX cluster: the decoding window open closes first (it
            // gives the radio back its frequency), unless it is of this mode; a
            // running band scan asks.
            if (!openingModeWindow(frequency.mode.toLowerCase()))
                return;
            const target = tuneTarget(frequency, rtty.markHz, psk.toneHz);
            radio.tuneTo(target.hz, true);
            if (frequency.mode !== "SSB")
                radio.keepModeUnremembered(target.mode);
            if (target.mode !== radio.intendedMode)
                radio.requestMode(target.mode);
        },
        load: loadSetting,
        save: saveSetting,
        shown: (on) => connection.slowWaterfall("emcomm", on),
        power: () => el("power").textContent ?? "",
        // Sending a message uses the mode's own window, with its lease, limits and
        // Stop; the view only gives it the text, on the operator's click.
        rtty: {
            notReady: () => rtty.notReady,
            hz: () => rtty.markOnAirHz,
            send: (text, progress) => rtty.sendMessage(text, (sent) => progress(sent / text.length)),
            stop: () => rtty.stopMessage(),
        },
        js8: {
            notReady: () => js8.notReady,
            hz: () => radio.frequencyHz, // the dial, as JS8 frequencies are given
            plan: (to, text) => js8.planMessage(to, text),
            send: (to, text, progress) => js8.sendMessage(to, text, progress),
            stop: () => js8.stopMessage(),
        },
        psk: {
            notReady: () => psk.notReady,
            hz: () => psk.onAirHz,
            speed: () => psk.speed,
            send: (text, progress) => psk.sendMessage(text, (sent) => progress(sent / text.length)),
            stop: () => psk.stopMessage(),
        },
        js8Heard: () => js8.heardStations,
    });
    rtty.onMessageReceived = (raw, hz) => emcomm.receive(raw, "RTTY", hz);
    js8.onMessageReceived = (raw, hz) => emcomm.receive(raw, "JS8", hz);
    psk.onMessageReceived = (raw, hz) => emcomm.receive(raw, "PSK", hz);
    installResizeHandle();
    installColumnHandles();
    const paused = installPause(connection, listening, digital, js8);
    cluster.paused = paused;
    installTxOutput(connection);
    installTuneWarnings(connection);
    // Seek looks at the waterfall's lines: none fresh while paused (old ones would
    // take it to a station from before the pause).
    installShortcuts(radio, digital, new Seeker(radio, view, () => digital.receiving || paused()));
    // Movable, resizable windows; place and size kept in this browser.
    for (const id of [...KEPT_OPEN, "errors"]) {
        const key = `${SETTINGS_PREFIX}window.${id}`;
        makeFloating(el(id), el(`${id}-title`), () => loadLayout(key), (text) => saveLayout(key, text), id === "errors" ? undefined : tabFlag(`${key}.maximized`));
    }
    installOpenWindows(connection, radio);
    connection.start();
}
const TAB_THEN_BROWSER = [() => sessionStorage, () => localStorage];
// A yes or no kept in this browser tab, also over a reload; a new tab starts
// from the one set last in this browser.
function tabFlag(key) {
    return {
        load: () => loadKept(key, TAB_THEN_BROWSER) === "1",
        save: (on) => saveKept(key, on ? "1" : "0", TAB_THEN_BROWSER),
    };
}
// The windows open when the page was last used open again with it (owner's
// request 2026-12-31), as if their buttons were clicked: RTTY, PSK, Olivia, CW and SSTV
// set the radio's mode and start receiving (D64 point 4), FT8/FT4 and JS8 only
// show; their reception and any scan wait for Start. Nothing transmits.
const KEPT_OPEN = ["logbook", "ft8", "js8", "rtty", "psk", "olivia", "cw", "sstv", "cluster", "propagation", "system-log", "resources", "about", "colors"];
const OPEN_WINDOWS_KEY = "remoteg90ctl.openWindows";
const SETS_MODE = ["rtty", "psk", "olivia", "cw", "sstv"];
// The server sets the radio as the account's settings say when the account's
// first page opens, and says so; with another page open it says nothing.
const RESTORE_WAIT_MS = 3000;
function installOpenWindows(connection, radio) {
    let list = parseOpen(loadKept(OPEN_WINDOWS_KEY, TAB_THEN_BROWSER), KEPT_OPEN);
    const wanted = list;
    const save = () => saveKept(OPEN_WINDOWS_KEY, JSON.stringify(list), TAB_THEN_BROWSER);
    for (const id of KEPT_OPEN) {
        const box = el(id);
        let open = !box.hidden;
        new MutationObserver(() => {
            if (open === !box.hidden)
                return;
            open = !box.hidden;
            list = withWindow(list, id, open);
            save();
        }).observe(box, { attributes: true, attributeFilter: ["hidden"] });
    }
    if (wanted.length === 0)
        return;
    const reopen = (id) => {
        const button = el(id === "logbook" ? "log-open" : `${id}-open`);
        // The system log's button is there for the administrator only.
        if (!el(id).hidden || button.hidden)
            return;
        const focused = document.activeElement;
        button.click();
        // The log puts the cursor in its call field; here nobody asked for it, and
        // the keyboard shortcuts must work.
        if (document.activeElement !== focused && document.activeElement instanceof HTMLElement)
            document.activeElement.blur();
    };
    let settled = false; // the account's settings are in the radio
    connection.eventHandlers.push((message) => {
        if (message.event === "radio_settings_restored")
            settled = true;
    });
    let done = false;
    const opened = connection.onOpen;
    connection.onOpen = () => {
        opened();
        if (done)
            return; // a reconnection: the windows are as the operator has them
        done = true;
        for (const id of wanted)
            if (!SETS_MODE.includes(id))
                reopen(id);
        const last = wanted.filter((id) => SETS_MODE.includes(id)).pop();
        if (last === undefined)
            return;
        // Anything the operator does meanwhile comes first: no window of this kind
        // opens by itself over another one, or over a scan.
        let touched = false;
        const touch = (e) => {
            const control = e.target instanceof Element && e.target.closest("button, select, input, canvas") !== null;
            if (e.isTrusted && (e.type === "keydown" || control))
                touched = true;
        };
        document.addEventListener("pointerdown", touch, true);
        document.addEventListener("keydown", touch, true);
        const since = performance.now();
        const timer = window.setInterval(() => {
            if (!touched) {
                if (radio.frequencyHz === null || radio.modeName === null)
                    return;
                if (!settled && performance.now() - since < RESTORE_WAIT_MS)
                    return;
            }
            window.clearInterval(timer);
            document.removeEventListener("pointerdown", touch, true);
            document.removeEventListener("keydown", touch, true);
            if (!touched)
                reopen(last);
            else if (el(last).hidden) {
                list = withWindow(list, last, false);
                save();
            }
        }, 100);
    };
}
// RTTY (decisions.md D61; AGENTS.md section 10). Reception: the decoder
// (rtty.ts) on the received audio before any processing, as FT8/FT4. Opening
// the window starts listening if it is off and decoding; closing it stops
// decoding. The two tones are orange lines over the waterfall; a right click
// there sets them around the click (a left click tunes the radio). Transmission: an ordinary lease of this page, renewed by it; the
// server keys the text out (rtty_start / rtty_text / rtty_end) and only
// within the lease. Macros transmit only on a click; no automation.
const RTTY_KEY = "rtty";
const RTTY_TEXT_KEPT = 20000; // characters shown; older text is dropped
const RTTY_WATCHDOG_MS = 6 * 60 * 1000; // as FT8/FT4 (AGENTS.md section 10)
const MACRO_NEEDS = 'fill in the call and the report (or your name and QTH under "edit macros") first';
function macroTitle(macro) {
    return `${macro.text.trim()}\n(Shift and a click: into the text field, nothing is sent)`;
}
// The macros with the name, QTH and contest number, one set for the RTTY, PSK and
// Olivia windows (owner's request 2027-01-01): their buttons and fields in each
// window, and a change in one shown in the others at once.
class SharedMacros {
    constructor() {
        this.windows = new Map();
        // The macros that fit what was received, by name: their buttons are marked,
        // nothing else (owner's request 2027-01-01).
        this.fitting = new Map();
        const { shared, changes } = typedMacros(loadSetting);
        this.values = shared;
        for (const [key, value] of Object.entries(changes))
            saveSetting(key, value);
    }
    // `prefix`: the window's, of its elements' ids. `send`: a click on a macro;
    // `compose`: Shift and a click.
    show(prefix, send, compose) {
        const name = el(`${prefix}-myname`);
        const qth = el(`${prefix}-myqth`);
        const nr = el(`${prefix}-nr`);
        const hints = el(`${prefix}-hints`);
        hints.addEventListener("change", () => {
            this.values.hints = hints.checked;
            this.changed(prefix);
        });
        const buttons = () => this.drawButtons(prefix, send, compose);
        const fields = () => {
            name.value = this.values.name;
            qth.value = this.values.qth;
            nr.value = String(this.values.nr);
            hints.checked = this.values.hints;
            this.drawFields(prefix);
        };
        this.windows.set(prefix, { buttons, fields });
        buttons();
        fields();
        for (const input of [name, qth, nr]) {
            input.addEventListener("change", () => {
                this.values.name = name.value.trim();
                this.values.qth = qth.value.trim();
                const number = Number(nr.value);
                this.values.nr = Number.isFinite(number) && number >= 1 ? Math.floor(number) : 1;
                nr.value = String(this.values.nr);
                this.changed(prefix);
            });
        }
        const edit = el(`${prefix}-macro-edit`);
        edit.addEventListener("toggle", () => {
            if (edit.open)
                edit.scrollIntoView({ block: "start" });
        });
        el(`${prefix}-macro-defaults`).addEventListener("click", () => {
            this.values.macros = defaultMacros();
            this.changed(null);
        });
    }
    mark(prefix, names) {
        if ((this.fitting.get(prefix) ?? []).join() === names.join())
            return;
        this.fitting.set(prefix, names);
        this.showMarks(prefix);
    }
    showMarks(prefix) {
        const names = this.values.hints ? (this.fitting.get(prefix) ?? []) : [];
        for (const button of Array.from(el(`${prefix}-macros`).querySelectorAll("button"))) {
            button.classList.toggle("fits", names.includes(button.textContent ?? ""));
        }
    }
    // A contact logged: the next contest number.
    nextNr() {
        this.values.nr += 1;
        this.changed(null);
    }
    // Saved, and drawn again; not the fields of the window being typed in, which
    // would lose the focus.
    changed(from) {
        saveSetting(TYPED_MACROS_KEY, written(this.values));
        for (const [prefix, { buttons, fields }] of this.windows) {
            buttons();
            if (prefix !== from)
                fields();
        }
    }
    // One row of buttons for each row that has macros, in the order of a contact.
    drawButtons(prefix, send, compose) {
        const rows = MACRO_ROWS.map((row) => ({ row, macros: this.values.macros.filter((m) => m.row === row) })).filter((r) => r.macros.length > 0);
        el(`${prefix}-macros`).replaceChildren(...rows.map(({ row, macros }) => {
            const line = document.createElement("div");
            line.className = "macro-row";
            const label = document.createElement("span");
            label.textContent = row;
            line.append(label, ...macros.map((macro) => this.button(macro, send, compose)));
            return line;
        }));
        this.showMarks(prefix);
    }
    button(macro, send, compose) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = macro.name;
        button.title = macroTitle(macro);
        // Without this Shift and a click would select the page's text.
        button.addEventListener("mousedown", (e) => {
            if (e.shiftKey)
                e.preventDefault();
        });
        button.addEventListener("click", (e) => {
            if (e.shiftKey)
                compose(macro);
            else
                send(macro);
        });
        return button;
    }
    drawFields(prefix) {
        const fields = this.values.macros.map((macro, index) => {
            const label = document.createElement("label");
            const row = document.createElement("select");
            row.className = "macro-row-choice";
            row.replaceChildren(...MACRO_ROWS.map((name) => new Option(name, name)));
            row.value = macro.row;
            row.setAttribute("aria-label", `macro ${index + 1}: row`);
            const name = document.createElement("input");
            name.className = `${prefix}-macro-name`;
            name.value = macro.name;
            name.setAttribute("aria-label", `macro ${index + 1}: name`);
            const text = document.createElement("input");
            text.className = `${prefix}-macro-text`;
            text.spellcheck = false;
            text.setAttribute("aria-label", `macro ${index + 1}: text`);
            text.value = macro.text.replace(/\n/g, "\\n");
            const save = () => {
                macro.row = MACRO_ROWS.find((r) => r === row.value) ?? "own";
                macro.name = name.value.trim() || `M${index + 1}`;
                macro.text = macroFromField(text.value);
                this.changed(prefix);
            };
            for (const field of [row, name, text])
                field.addEventListener("change", save);
            label.append(row, " ", name, " ", text);
            return label;
        });
        el(`${prefix}-macro-fields`).replaceChildren(...fields);
    }
}
let macrosOfAll = null; // made once the settings are loaded
function sharedMacros() {
    macrosOfAll ?? (macrosOfAll = new SharedMacros());
    return macrosOfAll;
}
// RTTY's "zoom": the audio passband beside the dial, as FT8/FT4's view.
const RTTY_VIEW_HZ = 3200;
class RttyReceiver {
    get receiving() {
        return this.running;
    }
    // The mark tone set in the window (Hz of audio): the DX cluster tunes RTTY spots onto it.
    get markHz() {
        return this.stored.mark;
    }
    // ---- A message of the EmComm view (D69). It goes out as any text typed here:
    // one lease of this page, renewed by it, with every limit and Stop.
    // Why a message cannot go now, or "" when it can. The window is opened and
    // the radio tuned by the operator, not by the message.
    get notReady() {
        if (!this.running)
            return "open the RTTY window first and tune to the net's frequency";
        if (this.lease !== null || this.starting || this.queue.pending || this.messageDone !== null)
            return "an RTTY transmission is under way";
        if (this.radio.modeName !== "L-D")
            return "the radio must be in L-D for RTTY";
        return "";
    }
    // The frequency of the mark on the air (L-D: below the dial).
    get markOnAirHz() {
        const dial = this.radio.frequencyHz;
        return dial === null ? null : dial - this.stored.mark;
    }
    // Sends `text` (Baudot characters only) and says how it ended: in full, or
    // where and why it was cut.
    async sendMessage(text, progress) {
        const why = this.notReady;
        if (why !== "")
            return { complete: false, onAir: false, why };
        const result = new Promise((resolve) => (this.messageDone = resolve));
        this.messageProgress = progress;
        await this.transmit(text, false);
        // Not begun: the question about the antenna answered with Cancel.
        if (this.lease === null && !this.starting)
            this.finishMessage({ complete: false, onAir: false, why: "not started" });
        return result;
    }
    stopMessage() {
        if (this.messageDone !== null)
            this.stopTx("");
    }
    finishMessage(result) {
        const done = this.messageDone;
        this.messageDone = null;
        this.messageProgress = () => { };
        done?.(result);
    }
    // A DX cluster spot (D63): the window opens and reception starts.
    open() {
        return this.start();
    }
    get lease() {
        return this.tx.id;
    }
    get starting() {
        return this.tx.starting;
    }
    constructor(connection, radio, view, listening, digital, log, mycall, locator) {
        this.connection = connection;
        this.radio = radio;
        this.view = view;
        this.listening = listening;
        this.digital = digital;
        this.log = log;
        this.mycall = mycall;
        this.locator = locator;
        this.box = el("rtty");
        this.openButton = el("rtty-open");
        // "zoom" (owner's decision 2026-12-21): the waterfall shows the radio's
        // passband, as for FT8/FT4, with 4096 points per line.
        this.zoomButton = el("rtty-zoom");
        this.zoomed = false;
        this.markInput = el("rtty-mark");
        this.reverseBox = el("rtty-reverse");
        this.afcBox = el("rtty-afc");
        this.afcShown = el("rtty-afc-offset");
        this.state = el("rtty-state");
        this.text = el("rtty-text");
        this.toEnd = followEnd(this.text);
        this.callInput = el("rtty-call");
        this.rstInput = el("rtty-rst");
        this.levelInput = el("rtty-level");
        this.txButton = el("rtty-txbutton");
        this.txState = el("rtty-txstate");
        this.typeArea = el("rtty-type");
        this.decoder = new RttyDecoder(48000);
        this.snr = new SnrMeter(48000);
        this.stored = {
            mark: RTTY_MARK_HZ,
            reverse: false,
            afc: true,
            level: -10,
        };
        this.running = false;
        this.shown = 0; // characters in the text pane
        // The received text still being written: its words are not finished, so
        // callsigns are picked out only up to its last space.
        this.rxTail = null;
        this.messageDone = null;
        this.messageProgress = () => { };
        // Received text for the EmComm view (set in main).
        this.onMessageReceived = () => { };
        // Transmission.
        this.tx = new TxLease({
            name: "RTTY",
            watchdogMs: RTTY_WATCHDOG_MS,
            request: (type, fields) => this.connection.request(type, fields),
            stop: (why) => this.stopTx(why),
            hidden: () => document.hidden,
            now: () => performance.now(),
        });
        this.ending = false; // RX asked: the rest goes out, then the lease ends
        this.asked = false; // rtty_start sent, and not refused
        this.given = ""; // given to the server in this transmission
        this.keyed = 0; // of which this many are out (rtty_sent)
        this.status = {}; // the server's, with the guard's limits, at the start
        this.usual = null; // the frequency list, once the window is set up
        this.queue = new TypedQueue({
            area: this.typeArea,
            clean: sendable,
            busy: () => this.lease !== null || this.starting,
            open: () => this.lease !== null && this.ending && this.messageDone === null,
            fits: (text) => tooLong(rttySeconds(this.given + text), this.status) === "",
            give: (text) => this.give(text),
            transmit: (text, chained) => this.transmit(text, true, chained),
        });
        this.confirmed = false; // transmitting on the antenna, once per page (D46)
        // Received text plain, our own (as it is keyed out) in orange.
        // The macro that fits the text received so far is marked (macro-hints.ts).
        this.hints = new MacroHints();
        this.load();
        this.markInput.value = String(this.stored.mark);
        this.reverseBox.checked = this.stored.reverse;
        this.afcBox.checked = this.stored.afc;
        this.decoder.afc = this.stored.afc;
        this.levelInput.value = String(this.stored.level);
        this.decoder.setTones(this.stored.mark, this.stored.reverse);
        this.decoder.onText = (text) => {
            if (this.lease === null && !this.starting)
                this.append(text, false); // not our own signal
        };
        modeWindows.set("rtty", () => this.stop());
        this.usual = new UsualList(el("rtty-freq"), "RTTY", {
            dialHz: () => this.radio.frequencyHz,
            markHz: () => this.stored.mark,
            transmitting: () => this.lease !== null || this.starting || this.queue.pending,
            tune: (hz, mode) => {
                // The frequency first, then the window's mode for it (as a cluster spot).
                this.radio.tuneTo(hz, true);
                if (mode !== this.radio.intendedMode)
                    this.radio.requestMode(mode);
            },
            refused: () => errorBox.show("RTTY: the frequency stays while transmitting"),
        });
        this.radio.retuneListeners.push(() => window.setTimeout(() => this.usual?.show(), 0)); // once the new one is read
        this.openButton.addEventListener("click", () => void this.start());
        el("rtty-close").addEventListener("click", () => this.stop());
        this.zoomButton.addEventListener("click", () => this.setZoom(!this.zoomed));
        this.view.ownZoomListeners.push(() => {
            if (this.zoomed)
                this.setZoom(false, true);
        });
        el("rtty-clear").addEventListener("click", () => {
            this.text.replaceChildren();
            this.rxTail = null;
            this.shown = 0;
        });
        numberField(this.markInput, (hz) => this.setMark(hz));
        numberField(this.levelInput, () => this.keep());
        this.reverseBox.addEventListener("change", () => this.keep());
        this.afcBox.addEventListener("change", () => this.keep());
        // A left click tunes the radio as always; a right click sets the tones
        // around it (owner's choice 2026-11-24).
        this.view.onRightClickHz = (hz) => {
            const dial = this.radio.frequencyHz;
            const sideband = this.sideband();
            if (!this.running || dial === null || sideband === null)
                return false;
            // On the other side of the dial there is nothing to hear: no mirrored
            // tones (review 2026-11-30, A13).
            const toneHz = sideband * (hz - dial);
            if (toneHz > 0)
                this.setMark(toneHz - RTTY_SHIFT_HZ / 2);
            return true;
        };
        this.view.touchTones.push(() => touchToneOf(this.running, this.radio, this.sideband(), 250)); // both tones
        // A click on a highlighted callsign, or a double click on any word that
        // looks like one, puts it in the call field.
        this.text.addEventListener("click", (e) => {
            const target = e.target;
            if (target instanceof HTMLElement && target.classList.contains("rtty-callsign")) {
                this.callInput.value = target.textContent ?? "";
            }
        });
        this.text.addEventListener("dblclick", () => {
            const word = (window.getSelection()?.toString() ?? "").trim().toUpperCase();
            if (/^[A-Z0-9/]{3,12}$/.test(word) && /\d/.test(word) && /[A-Z]/.test(word))
                this.callInput.value = word;
        });
        this.txButton.addEventListener("click", () => {
            // The typed text goes out and the transmission ends after it (owner's
            // request 2026-11-24): no idle carrier while nothing is typed.
            if (this.lease !== null || this.starting || this.queue.pending)
                return;
            if (!this.queue.enter()) {
                errorBox.show("RTTY: type the text to send first");
            }
        });
        el("rtty-rx").addEventListener("click", () => this.endTx());
        el("rtty-stop").addEventListener("click", () => this.stopTx(""));
        el("rtty-log").addEventListener("click", () => this.logQso());
        // The selected text, or the last message heard ("NR 4 ..."), to the EmComm
        // view as a message received; the operator checks and saves it there.
        const toEmcomm = el("rtty-emcomm");
        let selected = "";
        toEmcomm.addEventListener("pointerdown", () => {
            const selection = window.getSelection();
            const inside = selection !== null && selection.rangeCount > 0 && this.text.contains(selection.getRangeAt(0).commonAncestorContainer);
            selected = inside ? selection.toString().trim() : "";
        });
        toEmcomm.addEventListener("click", () => {
            const heard = Array.from(this.text.childNodes)
                .filter((n) => !(n instanceof HTMLElement && n.classList.contains("rtty-sent"))) // not what this page sent
                .map((n) => n.textContent ?? "")
                .join("");
            const raw = selected !== "" ? selected : lastMessage(heard);
            selected = "";
            if (raw === "")
                errorBox.show("RTTY: select the message in the received text first");
            else
                this.onMessageReceived(raw, this.markOnAirHz);
        });
        // Enter sends, also during a transmission (owner's request 2026-12-24);
        // Shift+Enter is a new line.
        this.typeArea.addEventListener("keydown", (e) => {
            if (e.key !== "Enter" || e.shiftKey || e.isComposing)
                return;
            e.preventDefault();
            if (!e.repeat)
                this.queue.enter();
        });
        for (const kind of ["pointerdown", "keydown"]) {
            document.addEventListener(kind, (e) => {
                if (isOperatorActivity(e))
                    this.tx.operatorActive();
            }, true);
        }
        this.connection.eventHandlers.push((message) => this.onEvent(message));
        const closed = this.connection.onClose;
        this.connection.onClose = () => {
            closed();
            if (this.lease !== null)
                this.cleanup("RTTY transmission stopped: the connection to the server broke");
        };
        document.addEventListener("visibilitychange", () => this.tx.pageHidden());
        sharedMacros().show("rtty", (macro) => this.macro(macro), (macro) => this.compose(macro));
        this.callInput.addEventListener("input", () => this.showFitting());
        this.text.addEventListener("click", () => this.showFitting()); // a callsign picked there
        this.text.addEventListener("dblclick", () => this.showFitting());
        this.radio.retuneListeners.push(() => window.setTimeout(() => this.showFitting(), 0)); // once the new one is read
    }
    load() {
        try {
            const saved = JSON.parse(loadSetting(RTTY_KEY) ?? "{}");
            if (typeof saved.mark === "number")
                this.stored.mark = this.clampMark(saved.mark);
            if (typeof saved.reverse === "boolean")
                this.stored.reverse = saved.reverse;
            if (typeof saved.afc === "boolean")
                this.stored.afc = saved.afc;
            if (typeof saved.level === "number")
                this.stored.level = Math.min(0, Math.max(-40, saved.level));
        }
        catch {
            // keep the defaults
        }
    }
    clampMark(hz) {
        return Math.round(Math.min(RTTY_MARK_MAX_HZ, Math.max(RTTY_MARK_MIN_HZ, hz)));
    }
    setMark(hz) {
        this.markInput.value = String(this.clampMark(hz));
        this.keep();
    }
    keep() {
        const tones = `${this.stored.mark} ${this.stored.reverse}`;
        this.stored.mark = this.clampMark(Number(this.markInput.value) || RTTY_MARK_HZ);
        this.stored.reverse = this.reverseBox.checked;
        this.stored.afc = this.afcBox.checked;
        const level = Number(this.levelInput.value);
        this.stored.level = Number.isFinite(level) ? Math.min(0, Math.max(-40, Math.round(level))) : -10;
        this.markInput.value = String(this.stored.mark);
        this.levelInput.value = String(this.stored.level);
        saveSetting(RTTY_KEY, JSON.stringify(this.stored));
        // Only new tones reset the decoder and AFC; "Log" or a macro does not
        // (review 2026-11-30, A10).
        if (`${this.stored.mark} ${this.stored.reverse}` !== tones)
            this.decoder.setTones(this.stored.mark, this.stored.reverse);
        this.decoder.afc = this.stored.afc;
        this.usual?.show(); // the mark may have moved
        this.showMarks();
    }
    // -1 when audio frequencies lie below the dial (LSB, L-D), +1 above (USB,
    // U-D), null in modes RTTY cannot be received in.
    sideband() {
        const mode = this.radio.modeName;
        if (mode === "LSB" || mode === "L-D")
            return -1;
        if (mode === "USB" || mode === "U-D")
            return 1;
        return null;
    }
    async start() {
        if (!openingModeWindow("rtty"))
            return;
        this.radio.enterFixedMode("rtty", (hz) => windowModeFor("RTTY", hz));
        this.box.hidden = false;
        this.usual?.show();
        if (this.running)
            return;
        if (this.listening === null) {
            this.state.textContent = "receive audio does not work in this browser";
            return;
        }
        // 48 kbit/s: half the errors of 24 at -5 dB (audio review 2026-12-20).
        this.listening.setBitrateOverride(FT8_BITRATE, "rtty");
        if (!(await this.listening.ensureListening())) {
            this.listening.setBitrateOverride(null, "rtty");
            this.state.textContent = "listening could not start";
            return;
        }
        // Closed, or started again, while listening started (review 2026-11-30, A11).
        if (this.running || this.box.hidden)
            return;
        this.decoder.reset();
        this.snr.reset();
        this.listening.audio.onRttyPcm = (_seq, samples) => {
            this.decoder.push(samples);
            this.snr.push(samples);
        };
        this.listening.audio.holdAnfOff("rtty", true);
        this.running = true;
        this.openButton.classList.add("active");
        this.check();
        this.timer = window.setInterval(() => this.check(), 1000);
    }
    stop() {
        this.box.hidden = true;
        this.radio.leaveFixedMode("rtty");
        if (this.lease !== null || this.starting || this.queue.pending)
            this.stopTx("");
        if (!this.running)
            return;
        if (this.listening !== null) {
            this.listening.audio.onRttyPcm = null;
            this.listening.audio.holdAnfOff("rtty", false);
            this.listening.setBitrateOverride(null, "rtty");
        }
        this.setZoom(false);
        this.running = false;
        this.openButton.classList.remove("active");
        window.clearInterval(this.timer);
        if (!this.digital.receiving)
            this.view.setMarks([]);
        this.state.textContent = "";
    }
    setZoom(on, keepView = false) {
        if (on) {
            const dial = this.radio.frequencyHz;
            if (dial === null)
                return;
            const sideband = this.sideband() ?? -1; // RTTY is L-D
            const [low, high] = sideband === 1 ? [dial, dial + RTTY_VIEW_HZ] : [dial - RTTY_VIEW_HZ, dial];
            this.view.showRange(low, high, dial);
        }
        else if (this.zoomed) {
            if (keepView)
                this.view.keepRange();
            else
                this.view.releaseRange();
        }
        this.zoomed = on;
        this.zoomButton.classList.toggle("active", on);
        this.connection.sharpWaterfall("rtty", on);
    }
    // Once a second: the mode hint and the marks (the dial may have moved).
    check() {
        const sideband = this.sideband();
        if (sideband === null)
            this.state.textContent = "set the radio to L-D (or LSB) for RTTY";
        else if (sideband === 1)
            this.state.textContent = "U-D: tones reversed? try REV";
        else
            this.state.textContent = this.decoder.locked ? snrText(this.snr.snr(rttySnrBands(this.decoder.tones))) : "no signal";
        this.showMarks();
    }
    showMarks() {
        if (!this.running || this.digital.receiving)
            return; // FT8/FT4 owns the marks then
        const dial = this.radio.frequencyHz;
        const sideband = this.sideband();
        if (dial === null || sideband === null) {
            this.view.setMarks([]);
            return;
        }
        // The tones decoded now: the set ones, moved by the AFC.
        const { mark, space } = this.decoder.tones;
        const low = Math.min(mark, space);
        const off = Math.round(low - this.stored.mark);
        const shift = Math.round(Math.abs(space - mark));
        this.afcShown.textContent =
            this.stored.afc && (off !== 0 || shift !== RTTY_SHIFT_HZ) ? `${off > 0 ? "+" : ""}${off} Hz, shift ${shift}` : "";
        this.view.setMarks([
            { hz: dial + sideband * mark, text: "M", kind: "rtty" },
            { hz: dial + sideband * space, text: "S", kind: "rtty" },
        ]);
    }
    showFitting() {
        const dial = this.radio.frequencyHz;
        if (dial !== null)
            this.hints.at(dial + (this.sideband() ?? 1) * Number(this.markInput.value));
        sharedMacros().mark("rtty", this.hints.fitting(this.mycall, this.callInput.value));
    }
    append(text, sent) {
        if (text === "")
            return;
        this.showFitting(); // on another signal: what was heard before is dropped first
        if (sent)
            this.hints.sending(text, this.callInput.value);
        else
            this.hints.received(text);
        this.showFitting();
        const last = this.text.lastChild;
        if (sent) {
            this.finishRx();
            if (last instanceof HTMLElement && last.classList.contains("rtty-sent")) {
                last.textContent = (last.textContent ?? "") + text;
            }
            else {
                const span = document.createElement("span");
                span.className = "rtty-sent";
                span.textContent = text;
                this.text.append(span);
            }
        }
        else {
            if (this.rxTail === null || this.rxTail !== last) {
                this.rxTail = document.createTextNode("");
                this.text.append(this.rxTail);
            }
            this.rxTail.data += text;
            const space = this.rxTail.data.search(/\s[^\s]*$/);
            if (space >= 0) {
                const done = this.rxTail.data.slice(0, space + 1);
                this.rxTail.data = this.rxTail.data.slice(space + 1);
                this.rxTail.before(...this.withCalls(done));
            }
        }
        this.shown += text.length;
        while (this.shown > RTTY_TEXT_KEPT && this.text.firstChild !== null) {
            if (this.text.firstChild === this.rxTail)
                this.rxTail = null;
            this.shown -= this.text.firstChild.textContent?.length ?? 0;
            this.text.firstChild.remove();
        }
        this.toEnd();
    }
    // The callsigns of received text highlighted (green, as in the CW window);
    // a click puts one in the call field.
    withCalls(text) {
        return callSpans(text, "rtty-callsign");
    }
    // The unfinished received word ends too (our own text follows it).
    finishRx() {
        const tail = this.rxTail;
        this.rxTail = null;
        if (tail === null || tail.data === "")
            return;
        tail.replaceWith(...this.withCalls(tail.data));
    }
    // ---- Macros
    get macroValues() {
        return {
            MYCALL: this.mycall,
            MYLOC: this.locator,
            MYNAME: sharedMacros().values.name,
            MYQTH: sharedMacros().values.qth,
            CALL: this.callInput.value,
            RST: this.rstInput.value,
            TEXT: this.typeArea.value,
            NR: sharedMacros().values.nr,
        };
    }
    // Shift and a click: the macro goes into the text field, not on the air.
    compose(macro) {
        const text = composeMacro(macro.text, this.macroValues);
        if (text === null) {
            errorBox.show(`RTTY macro "${macro.name}": ${MACRO_NEEDS}`);
            return;
        }
        this.typeArea.value = text;
        this.typeArea.focus();
        this.typeArea.setSelectionRange(text.length, text.length);
    }
    macro(macro) {
        const text = expandMacro(macro.text, this.macroValues);
        if (text === null) {
            const noText = usesText(macro) && sendable(this.typeArea.value).trim() === "";
            errorBox.show(`RTTY macro "${macro.name}": ${noText ? "type the text first; it goes in place of {TEXT}" : MACRO_NEEDS}`);
            return;
        }
        if (this.lease === null && !this.starting && !this.queue.pending) {
            if (usesText(macro))
                this.queue.lend();
            void this.transmit(text, false).then(() => {
                if (this.lease === null && !this.starting)
                    this.queue.giveBack(); // not begun
            });
        }
        else
            errorBox.show(`RTTY macro "${macro.name}": the transmission is finishing; nothing sent (click it again after it ends)`);
    }
    // ---- Transmission
    // More text for the transmission under way; false when the server refused it
    // (its end is already being sent).
    async give(text) {
        const lease = this.lease;
        if (lease === null)
            return false;
        const answer = await this.connection.request("rtty_text", { lease, text });
        if (answer.ok !== true || this.lease !== lease)
            return false;
        this.given += text;
        return true;
    }
    // Sends `first` and ends the transmission after it. `typed`: the
    // text comes from the queue of what was typed in the window; `chained`: it
    // follows by itself on a transmission that ended.
    // An unexpected error on the way stops and gives the lease back (D9).
    async transmit(first, typed, chained = false) {
        try {
            await this.transmitText(first, typed, chained);
        }
        catch (exc) {
            this.stopTx(`RTTY transmission stopped: ${exc instanceof Error ? exc.message : String(exc)}`);
        }
    }
    async transmitText(first, typed, chained) {
        const text = typed ? onNewLine(sendable(first), chained) : sendable(first);
        if (!this.running)
            await this.start();
        if (!this.running)
            return;
        if (!this.confirmed) {
            const where = `${el("frequency").textContent ?? ""}, ${el("power").textContent ?? ""}`;
            this.confirmed = window.confirm(`You are transmitting RTTY ON THE ANTENNA: ${where}, mark ${this.stored.mark} Hz. Continue?`);
            if (!this.confirmed)
                return;
        }
        const run = this.tx.begin(!chained);
        this.txButton.classList.add("transmitting");
        this.txState.textContent = "starting…";
        this.status = await this.connection.request("status");
        const long = tooLong(rttySeconds(text), this.status);
        if (!this.tx.isCurrent(run))
            return; // stopped meanwhile
        if (long !== "") {
            this.stopTx(`RTTY: ${long}`);
            return;
        }
        const lease = await this.tx.obtain(run);
        if (lease === null)
            return; // refused, or stopped while waiting
        this.asked = true;
        const answer = await this.connection.request("rtty_start", {
            lease,
            mark_hz: this.stored.mark,
            reverse: this.stored.reverse,
            level_db: this.stored.level,
            text,
        });
        if (!this.tx.started(run))
            return; // stopped meanwhile
        if (answer.ok !== true) {
            this.asked = false;
            this.stopTx(`RTTY transmission refused: ${String(answer.message ?? answer.error)}`);
            return;
        }
        this.given = text;
        this.keyed = 0;
        if (typed)
            this.queue.taken(first);
        else
            this.queue.macroTaken();
        this.txState.textContent = "transmitting";
        this.endTx();
        this.queue.pump(); // typed while it started
    }
    // RX: what waits goes out, then the server says rtty_done and the lease ends.
    endTx() {
        const lease = this.lease;
        if (lease === null || this.ending)
            return;
        this.ending = true;
        this.txState.textContent = "finishing…";
        void this.connection.request("rtty_end", { lease }).then((answer) => {
            if (answer.ok !== true && this.lease === lease)
                this.stopTx(`RTTY: ${String(answer.message ?? answer.error)}`);
        });
    }
    // Stop: the lease is given back at once; the sound stops, the rest is dropped.
    stopTx(why) {
        this.tx.giveBack();
        this.cleanup(why);
    }
    cleanup(why) {
        this.tx.forget();
        this.ending = false;
        // An EmComm message cut short (one sent in full is finished before this).
        // `asked`: the server was given the text, so some of it may have been on
        // the air, also when the answer was not heard any more.
        this.finishMessage({ complete: false, onAir: this.asked, why: why === "" ? "stopped by the operator" : why });
        this.asked = false;
        this.given = "";
        this.keyed = 0;
        this.txButton.classList.remove("transmitting");
        this.txState.textContent = "";
        this.decoder.reset(); // our own signal is not to be decoded
        this.snr.reset();
        this.queue.giveUp();
        if (why !== "")
            errorBox.show(why);
    }
    onEvent(message) {
        if (this.lease === null || message.lease !== this.lease)
            return;
        if (message.event === "rtty_sent" && typeof message.sent === "number") {
            const out = this.given.slice(this.keyed, message.sent);
            this.keyed = message.sent;
            this.append(out, true);
            this.messageProgress(this.keyed);
        }
        else if (message.event === "rtty_done") {
            const lease = this.lease;
            void this.queue.finished(async () => {
                const released = this.connection.request("tx_release", { lease });
                this.append(this.given.slice(this.keyed), true);
                this.finishMessage({ complete: true, onAir: true, why: "" });
                this.cleanup("");
                await released;
            });
        }
        else if (message.event === "tx_ended") {
            this.cleanup(`RTTY transmission ended: ${endReason(message)}`);
        }
    }
    // The QSO into the station log: call and RTTY; the contest number goes up.
    logQso() {
        const sent = this.rstInput.value.trim().toUpperCase();
        this.log.startQso(this.callInput.value.trim().toUpperCase(), "RTTY", sent === "" ? {} : { sent });
        this.rstInput.value = "599"; // the next station's
        sharedMacros().nextNr();
    }
}
// The CW skimmer (decisions.md D62): the decoder (cw.ts) on the received
// audio before any processing, as FT8/FT4. Opening the window starts
// listening if it is off and reading; closing it stops reading. A click on a
// signal narrows the browser's receive filter around its tone (the width is
// chosen in the window); "wide" brings the filter from before back. The
// calls read are shown over the waterfall (not while FT8/FT4 or RTTY own it).
const CW_KEY = "cw";
const CW_TEXT_SHOWN = 90; // characters of each signal's text in its row
// PSK31 and PSK63 (decisions.md D75): one signal at a time, set by a right
// click on the waterfall or the tone field, followed by the AFC. The window
// sets the radio to U-D on opening and on a band change, and closing it brings
// back the band's voice mode (D64 point 4). The decoder runs on the audio
// before any processing (as FT8, D52), at 48 kbit/s. Transmission as RTTY
// (D61, AGENTS.md section 10): the page holds a lease of its own and renews
// it, the text goes to the server as it is typed and the server keys it out
// on the set tone; a hidden page, 6 minutes without the operator or a lost
// connection end it; macros only on a click.
const PSK_KEY = "psk";
const PSK_VIEW_HZ = 3200;
class PskWindow {
    get lease() {
        return this.tx.id;
    }
    get starting() {
        return this.tx.starting;
    }
    // Why a message cannot go now, or "" when it can. The window is opened and
    // the radio tuned by the operator, not by the message.
    get notReady() {
        if (!this.running)
            return "open the PSK window first and tune to the net's frequency";
        if (this.lease !== null || this.starting || this.queue.pending || this.messageDone !== null)
            return "a PSK transmission is under way";
        if (this.sideband() === null || this.radio.modeName === "USB" || this.radio.modeName === "LSB")
            return "the radio must be in U-D (or L-D) for PSK";
        const { tone, speed } = this.stored;
        const half = PSK_HALF_WIDTH_HZ[speed];
        if (tone - half < 200 || tone + half > 2800)
            return `the tone must be ${200 + half}-${2800 - half} Hz for PSK${speed}`;
        return "";
    }
    get speed() {
        return this.stored.speed;
    }
    // From the click on TX or Enter to the end of the transmission.
    get transmitting() {
        return this.lease !== null || this.starting || this.queue.pending;
    }
    // A DX cluster spot (D63): the window opens and reception starts, at the
    // speed the spot names, if any, and from the tone set: what the AFC found on
    // the station before does not count for this one.
    openAt(speed) {
        if (speed !== null && speed !== this.stored.speed) {
            this.speedSelect.value = String(speed);
            this.keep();
        }
        this.decoder.tone = this.stored.tone;
        return this.start();
    }
    // The tone set in the window: "Set radio" and a cluster spot put a PSK
    // frequency on it.
    get toneHz() {
        return this.stored.tone;
    }
    // Where the signal is on the air.
    get onAirHz() {
        const dial = this.radio.frequencyHz;
        const sideband = this.sideband();
        return dial === null || sideband === null ? null : dial + sideband * this.stored.tone;
    }
    // Sends `text` (printable ASCII only) and says how it ended: in full, or
    // where and why it was cut.
    async sendMessage(text, progress) {
        const why = this.notReady;
        if (why !== "")
            return { complete: false, onAir: false, why };
        const result = new Promise((resolve) => (this.messageDone = resolve));
        this.messageProgress = progress;
        await this.transmit(text, false);
        // Not begun: the question about the antenna answered with Cancel.
        if (this.lease === null && !this.starting)
            this.finishMessage({ complete: false, onAir: false, why: "not started" });
        return result;
    }
    stopMessage() {
        if (this.messageDone !== null)
            this.stopTx("");
    }
    finishMessage(result) {
        const done = this.messageDone;
        this.messageDone = null;
        this.messageProgress = () => { };
        done?.(result);
    }
    constructor(connection, radio, view, listening, digital, log, mycall, locator) {
        this.connection = connection;
        this.radio = radio;
        this.view = view;
        this.listening = listening;
        this.digital = digital;
        this.log = log;
        this.mycall = mycall;
        this.locator = locator;
        this.box = el("psk");
        this.openButton = el("psk-open");
        this.zoomButton = el("psk-zoom");
        this.toneInput = el("psk-tone");
        this.speedSelect = el("psk-speed");
        this.afcBox = el("psk-afc");
        this.afcShown = el("psk-afc-offset");
        this.state = el("psk-state");
        this.text = el("psk-text");
        this.toEnd = followEnd(this.text);
        this.callInput = el("psk-call");
        this.rstInput = el("psk-rst");
        this.levelInput = el("psk-level");
        this.txButton = el("psk-txbutton");
        this.txState = el("psk-txstate");
        this.typeArea = el("psk-type");
        this.decoder = new PskDecoder(48000);
        this.snr = new SnrMeter(48000);
        this.stored = {
            tone: PSK_TONE_HZ,
            speed: 31,
            afc: true,
            level: -10,
        };
        this.running = false;
        this.zoomed = false;
        this.shown = 0;
        this.rxTail = null;
        // Transmission.
        this.tx = new TxLease({
            name: "PSK",
            watchdogMs: RTTY_WATCHDOG_MS,
            request: (type, fields) => this.connection.request(type, fields),
            stop: (why) => this.stopTx(why),
            hidden: () => document.hidden,
            now: () => performance.now(),
        });
        this.ending = false; // RX asked: the rest goes out, then the lease ends
        this.asked = false; // psk_start sent, and not refused
        this.given = ""; // given to the server in this transmission
        this.keyed = 0; // of which this many are out (psk_sent)
        this.keyedSpeed = 31; // of this transmission; the field may change during it
        this.status = {}; // the server's, with the guard's limits, at the start
        this.usual = null; // the frequency list, once the window is set up
        this.queue = new TypedQueue({
            area: this.typeArea,
            clean: pskSendable,
            busy: () => this.lease !== null || this.starting,
            open: () => this.lease !== null && this.ending && this.messageDone === null,
            fits: (text) => tooLong(pskSeconds(this.given + text, this.keyedSpeed), this.status) === "",
            give: (text) => this.give(text),
            transmit: (text, chained) => this.transmit(text, true, chained),
        });
        this.confirmed = false; // transmitting on the antenna, once per page (D46)
        // A message of the EmComm view (D69, D75), sent as any text typed here.
        this.messageDone = null;
        this.messageProgress = () => { };
        // Received text for the EmComm view (set in main).
        this.onMessageReceived = () => { };
        // Received text plain, our own (as it is keyed out) in orange.
        // The macro that fits the text received so far is marked (macro-hints.ts).
        this.hints = new MacroHints();
        this.load();
        this.toneInput.value = String(this.stored.tone);
        this.speedSelect.value = String(this.stored.speed);
        this.afcBox.checked = this.stored.afc;
        this.levelInput.value = String(this.stored.level);
        this.decoder.speed = this.stored.speed;
        this.decoder.tone = this.stored.tone;
        this.decoder.afc = this.stored.afc;
        this.decoder.onText = (text) => {
            if (this.lease === null && !this.starting)
                this.append(text, false); // not our own signal
        };
        this.decoder.onFound = (hz) => {
            this.toneInput.value = String(hz);
            this.keep();
        };
        this.toneInput.addEventListener("input", () => this.decoder.stopSeeking()); // typed: exactly this tone
        modeWindows.set("psk", () => this.stop());
        this.usual = new UsualList(el("psk-freq"), "PSK", {
            dialHz: () => this.radio.frequencyHz,
            markHz: () => 0,
            transmitting: () => this.lease !== null || this.starting || this.queue.pending,
            tune: (hz, mode) => {
                // The frequency first, then the window's mode for it (as a cluster spot).
                this.radio.tuneTo(hz, true);
                if (mode !== this.radio.intendedMode)
                    this.radio.requestMode(mode);
            },
            refused: () => errorBox.show("PSK: the frequency stays while transmitting"),
        });
        this.radio.retuneListeners.push(() => window.setTimeout(() => this.usual?.show(), 0)); // once the new one is read
        this.openButton.addEventListener("click", () => void this.start());
        el("psk-close").addEventListener("click", () => this.stop());
        this.zoomButton.addEventListener("click", () => this.setZoom(!this.zoomed));
        this.view.ownZoomListeners.push(() => {
            if (this.zoomed)
                this.setZoom(false, true);
        });
        el("psk-clear").addEventListener("click", () => {
            this.text.replaceChildren();
            this.rxTail = null;
            this.shown = 0;
        });
        for (const input of [this.toneInput, this.speedSelect, this.afcBox, this.levelInput]) {
            input.addEventListener("change", () => this.keep());
        }
        // A left click tunes the radio as always; a right click sets the tone.
        const before = this.view.onRightClickHz;
        this.view.onRightClickHz = (hz) => before?.(hz) === true || this.pick(hz);
        this.view.touchTones.push(() => touchToneOf(this.running, this.radio, this.sideband(), 60));
        // A click on a highlighted callsign, or a double click on any word that
        // looks like one, puts it in the call field.
        this.text.addEventListener("click", (e) => {
            const target = e.target;
            if (target instanceof HTMLElement && target.classList.contains("psk-callsign")) {
                this.callInput.value = target.textContent ?? "";
            }
        });
        this.text.addEventListener("dblclick", () => {
            const word = (window.getSelection()?.toString() ?? "").trim().toUpperCase();
            if (/^[A-Z0-9/]{3,12}$/.test(word) && /\d/.test(word) && /[A-Z]/.test(word))
                this.callInput.value = word;
        });
        this.txButton.addEventListener("click", () => {
            // The typed text goes out and the transmission ends after it, as RTTY.
            if (this.lease !== null || this.starting || this.queue.pending)
                return;
            if (!this.queue.enter()) {
                errorBox.show("PSK: type the text to send first");
            }
        });
        el("psk-rx").addEventListener("click", () => this.endTx());
        el("psk-stop").addEventListener("click", () => this.stopTx(""));
        el("psk-log").addEventListener("click", () => this.logQso());
        // The selected text, or the last message heard ("NR 4 ..."), to the EmComm
        // view as a message received; the operator checks and saves it there.
        const toEmcomm = el("psk-emcomm");
        let selected = "";
        toEmcomm.addEventListener("pointerdown", () => {
            const selection = window.getSelection();
            const inside = selection !== null && selection.rangeCount > 0 && this.text.contains(selection.getRangeAt(0).commonAncestorContainer);
            selected = inside ? selection.toString().trim() : "";
        });
        toEmcomm.addEventListener("click", () => {
            const heard = Array.from(this.text.childNodes)
                .filter((n) => !(n instanceof HTMLElement && n.classList.contains("psk-sent"))) // not what this page sent
                .map((n) => n.textContent ?? "")
                .join("");
            // In capitals, as the form writes: PSK has small letters too.
            const raw = selected !== "" ? selected.toUpperCase() : lastMessage(heard.toUpperCase());
            selected = "";
            if (raw === "")
                errorBox.show("PSK: select the message in the received text first");
            else
                this.onMessageReceived(raw, this.onAirHz);
        });
        // Enter sends, also during a transmission (owner's request 2026-12-24);
        // Shift+Enter is a new line.
        this.typeArea.addEventListener("keydown", (e) => {
            if (e.key !== "Enter" || e.shiftKey || e.isComposing)
                return;
            e.preventDefault();
            if (!e.repeat)
                this.queue.enter();
        });
        for (const kind of ["pointerdown", "keydown"]) {
            document.addEventListener(kind, (e) => {
                if (isOperatorActivity(e))
                    this.tx.operatorActive();
            }, true);
        }
        this.connection.eventHandlers.push((message) => this.onEvent(message));
        const closed = this.connection.onClose;
        this.connection.onClose = () => {
            closed();
            if (this.lease !== null)
                this.cleanup("PSK transmission stopped: the connection to the server broke");
        };
        document.addEventListener("visibilitychange", () => this.tx.pageHidden());
        sharedMacros().show("psk", (macro) => this.macro(macro), (macro) => this.compose(macro));
        this.callInput.addEventListener("input", () => this.showFitting());
        this.text.addEventListener("click", () => this.showFitting()); // a callsign picked there
        this.text.addEventListener("dblclick", () => this.showFitting());
        this.radio.retuneListeners.push(() => window.setTimeout(() => this.showFitting(), 0)); // once the new one is read
    }
    load() {
        try {
            const saved = JSON.parse(loadSetting(PSK_KEY) ?? "{}");
            if (typeof saved.tone === "number")
                this.stored.tone = clampPskTone(saved.tone);
            if (saved.speed === 31 || saved.speed === 63)
                this.stored.speed = saved.speed;
            if (typeof saved.afc === "boolean")
                this.stored.afc = saved.afc;
            if (typeof saved.level === "number")
                this.stored.level = Math.min(0, Math.max(-40, saved.level));
        }
        catch {
            // keep the defaults
        }
    }
    keep() {
        let tone = clampPskTone(Number(this.toneInput.value) || PSK_TONE_HZ);
        const speed = this.speedSelect.value === "63" ? 63 : 31;
        if (speed !== this.stored.speed)
            this.decoder.speed = speed;
        if (tone !== this.decoder.tone || speed !== this.stored.speed)
            this.decoder.tone = tone;
        this.decoder.afc = this.afcBox.checked;
        tone = clampPskTone(this.decoder.tone); // turned off, the AFC leaves it on the station
        this.toneInput.value = String(tone);
        const level = Number(this.levelInput.value);
        this.stored = {
            ...this.stored,
            tone,
            speed,
            afc: this.afcBox.checked,
            level: Number.isFinite(level) ? Math.min(0, Math.max(-40, Math.round(level))) : -10,
        };
        this.levelInput.value = String(this.stored.level);
        saveSetting(PSK_KEY, JSON.stringify(this.stored));
        this.showMark();
    }
    pick(hz) {
        const dial = this.radio.frequencyHz;
        const sideband = this.sideband();
        if (!this.running || dial === null || sideband === null)
            return false;
        const toneHz = sideband * (hz - dial);
        if (toneHz <= 0)
            return false; // on the other side of the dial: nothing to hear
        this.toneInput.value = String(clampPskTone(toneHz));
        this.keep();
        // A waterfall column is wider than what is decoded without the AFC.
        if (!this.stored.afc && this.lease === null && !this.starting)
            this.decoder.seek();
        return true;
    }
    // -1 when audio frequencies lie below the dial (LSB, L-D), +1 above (USB,
    // U-D), null in modes PSK cannot be received in. BPSK reads the same in
    // either sideband.
    sideband() {
        const mode = this.radio.modeName;
        if (mode === "LSB" || mode === "L-D")
            return -1;
        if (mode === "USB" || mode === "U-D")
            return 1;
        return null;
    }
    async start() {
        if (!openingModeWindow("psk"))
            return;
        this.radio.enterFixedMode("psk", (hz) => windowModeFor("PSK", hz));
        this.box.hidden = false;
        this.usual?.show();
        if (this.running)
            return;
        if (this.listening === null) {
            this.state.textContent = "receive audio does not work in this browser";
            return;
        }
        this.listening.setBitrateOverride(FT8_BITRATE, "psk");
        if (!(await this.listening.ensureListening())) {
            this.listening.setBitrateOverride(null, "psk");
            this.state.textContent = "listening could not start";
            return;
        }
        // Closed, or started again, while listening started.
        if (this.running || this.box.hidden)
            return;
        this.decoder.reset();
        this.snr.reset();
        this.listening.audio.onPskPcm = (_seq, samples) => {
            this.decoder.push(samples);
            this.snr.push(samples);
        };
        this.listening.audio.holdAnfOff("psk", true); // the automatic notch would take the carrier
        this.running = true;
        this.openButton.classList.add("active");
        this.check();
        this.timer = window.setInterval(() => this.check(), 500);
    }
    stop() {
        this.box.hidden = true;
        this.radio.leaveFixedMode("psk");
        if (this.lease !== null || this.starting || this.queue.pending)
            this.stopTx("");
        if (!this.running)
            return;
        if (this.listening !== null) {
            this.listening.audio.onPskPcm = null;
            this.listening.audio.holdAnfOff("psk", false);
            this.listening.setBitrateOverride(null, "psk");
        }
        this.setZoom(false);
        this.running = false;
        this.openButton.classList.remove("active");
        window.clearInterval(this.timer);
        if (!this.digital.receiving)
            this.view.setMarks([]);
        this.state.textContent = "";
    }
    setZoom(on, keepView = false) {
        if (on) {
            const dial = this.radio.frequencyHz;
            if (dial === null)
                return;
            const sideband = this.sideband() ?? 1; // PSK is U-D
            const [low, high] = sideband === 1 ? [dial, dial + PSK_VIEW_HZ] : [dial - PSK_VIEW_HZ, dial];
            this.view.showRange(low, high, dial);
        }
        else if (this.zoomed) {
            if (keepView)
                this.view.keepRange();
            else
                this.view.releaseRange();
        }
        this.zoomed = on;
        this.zoomButton.classList.toggle("active", on);
        this.connection.sharpWaterfall("psk", on);
    }
    // Twice a second: the mode hint, the signal's state and the mark.
    check() {
        if (this.sideband() === null)
            this.state.textContent = "set the radio to U-D (or USB) for PSK";
        else if (this.decoder.carrier)
            this.state.textContent = "carrier, no PSK";
        else
            this.state.textContent = this.decoder.locked ? `signal ${Math.round(this.decoder.quality * 100)} % ${snrText(this.snr.snr(pskSnrBands(this.decoder.toneNow, this.decoder.speed)))}` : "no signal";
        this.showMark();
    }
    showMark() {
        if (!this.running || this.digital.receiving)
            return; // FT8/FT4 owns the marks then
        const dial = this.radio.frequencyHz;
        const sideband = this.sideband();
        if (dial === null || sideband === null) {
            this.view.setMarks([]);
            return;
        }
        const now = this.decoder.toneNow;
        const off = Math.round(now - this.stored.tone);
        this.afcShown.textContent = this.stored.afc && off !== 0 ? `${off > 0 ? "+" : ""}${off} Hz` : "";
        const half = PSK_HALF_WIDTH_HZ[this.stored.speed];
        this.view.setMarks([
            { hz: dial + sideband * (now - half), text: "", kind: "rtty" },
            { hz: dial + sideband * (now + half), text: "", kind: "rtty" },
        ]);
    }
    showFitting() {
        const dial = this.radio.frequencyHz;
        if (dial !== null)
            this.hints.at(dial + (this.sideband() ?? 1) * Number(this.toneInput.value));
        sharedMacros().mark("psk", this.hints.fitting(this.mycall, this.callInput.value));
    }
    append(text, sent) {
        if (text === "")
            return;
        this.showFitting(); // on another signal: what was heard before is dropped first
        if (sent)
            this.hints.sending(text, this.callInput.value);
        else
            this.hints.received(text);
        this.showFitting();
        const last = this.text.lastChild;
        if (sent) {
            const tail = this.rxTail;
            this.rxTail = null;
            if (tail !== null && tail.data !== "")
                tail.replaceWith(...this.withCalls(tail.data));
            if (last instanceof HTMLElement && last.classList.contains("psk-sent")) {
                last.textContent = (last.textContent ?? "") + text;
            }
            else {
                const span = document.createElement("span");
                span.className = "psk-sent";
                span.textContent = text;
                this.text.append(span);
            }
        }
        else {
            if (this.rxTail === null || this.rxTail !== last) {
                this.rxTail = document.createTextNode("");
                this.text.append(this.rxTail);
            }
            this.rxTail.data += text;
            const space = this.rxTail.data.search(/\s[^\s]*$/);
            if (space >= 0) {
                const done = this.rxTail.data.slice(0, space + 1);
                this.rxTail.data = this.rxTail.data.slice(space + 1);
                this.rxTail.before(...this.withCalls(done));
            }
        }
        this.shown += text.length;
        while (this.shown > RTTY_TEXT_KEPT && this.text.firstChild !== null) {
            if (this.text.firstChild === this.rxTail)
                this.rxTail = null;
            this.shown -= this.text.firstChild.textContent?.length ?? 0;
            this.text.firstChild.remove();
        }
        this.toEnd();
    }
    // Callsigns highlighted (green, as in RTTY and CW).
    withCalls(text) {
        return callSpans(text, "psk-callsign");
    }
    // ---- Macros
    get macroValues() {
        return {
            MYCALL: this.mycall,
            MYLOC: this.locator,
            MYNAME: sharedMacros().values.name,
            MYQTH: sharedMacros().values.qth,
            CALL: this.callInput.value,
            RST: this.rstInput.value,
            TEXT: this.typeArea.value,
            NR: sharedMacros().values.nr,
        };
    }
    // Shift and a click: the macro goes into the text field, not on the air.
    compose(macro) {
        const text = composeMacro(macro.text, this.macroValues, pskSendable);
        if (text === null) {
            errorBox.show(`PSK macro "${macro.name}": ${MACRO_NEEDS}`);
            return;
        }
        this.typeArea.value = text;
        this.typeArea.focus();
        this.typeArea.setSelectionRange(text.length, text.length);
    }
    macro(macro) {
        const text = expandMacro(macro.text, this.macroValues, pskSendable);
        if (text === null) {
            const noText = usesText(macro) && pskSendable(this.typeArea.value).trim() === "";
            errorBox.show(`PSK macro "${macro.name}": ${noText ? "type the text first; it goes in place of {TEXT}" : MACRO_NEEDS}`);
            return;
        }
        if (this.lease === null && !this.starting && !this.queue.pending) {
            if (usesText(macro))
                this.queue.lend();
            void this.transmit(text, false).then(() => {
                if (this.lease === null && !this.starting)
                    this.queue.giveBack(); // not begun
            });
        }
        else
            errorBox.show(`PSK macro "${macro.name}": the transmission is finishing; nothing sent (click it again after it ends)`);
    }
    // ---- Transmission
    // More text for the transmission under way; false when the server refused it
    // (its end is already being sent).
    async give(text) {
        const lease = this.lease;
        if (lease === null)
            return false;
        const answer = await this.connection.request("psk_text", { lease, text });
        if (answer.ok !== true || this.lease !== lease)
            return false;
        this.given += text;
        return true;
    }
    // Sends `first` and ends the transmission after it. `typed`: the
    // text comes from the queue of what was typed in the window; `chained`: it
    // follows by itself on a transmission that ended.
    // An unexpected error on the way stops and gives the lease back.
    async transmit(first, typed, chained = false) {
        try {
            await this.transmitText(first, typed, chained);
        }
        catch (exc) {
            this.stopTx(`PSK transmission stopped: ${exc instanceof Error ? exc.message : String(exc)}`);
        }
    }
    async transmitText(first, typed, chained) {
        const text = typed ? onNewLine(pskSendable(first), chained) : pskSendable(first);
        if (!this.running)
            await this.start();
        if (!this.running)
            return;
        this.decoder.stopSeeking(); // the tone sent on is the one shown now
        const { tone, speed } = this.stored;
        const half = PSK_HALF_WIDTH_HZ[speed];
        if (tone - half < 200 || tone + half > 2800) {
            errorBox.show(`PSK${speed}: the tone must be ${200 + half}-${2800 - half} Hz to transmit (the whole signal within 200-2800 Hz)`);
            return;
        }
        if (!this.confirmed) {
            const where = `${el("frequency").textContent ?? ""}, ${el("power").textContent ?? ""}`;
            this.confirmed = window.confirm(`You are transmitting PSK${speed} ON THE ANTENNA: ${where}, tone ${tone} Hz. Continue?`);
            if (!this.confirmed)
                return;
        }
        const run = this.tx.begin(!chained);
        this.txButton.classList.add("transmitting");
        this.txState.textContent = "starting…";
        this.status = await this.connection.request("status");
        const long = tooLong(pskSeconds(text, speed), this.status);
        if (!this.tx.isCurrent(run))
            return; // stopped meanwhile
        if (long !== "") {
            this.stopTx(`PSK: ${long}`);
            return;
        }
        const lease = await this.tx.obtain(run);
        if (lease === null)
            return; // refused, or stopped while waiting
        this.asked = true;
        const answer = await this.connection.request("psk_start", { lease, tone_hz: tone, speed, level_db: this.stored.level, text });
        if (!this.tx.started(run))
            return; // stopped meanwhile
        if (answer.ok !== true) {
            this.asked = false;
            this.stopTx(`PSK transmission refused: ${String(answer.message ?? answer.error)}`);
            return;
        }
        this.given = text;
        this.keyedSpeed = speed;
        this.keyed = 0;
        if (typed)
            this.queue.taken(first);
        else
            this.queue.macroTaken();
        this.txState.textContent = "transmitting";
        this.endTx();
        this.queue.pump(); // typed while it started
    }
    // RX: what waits goes out, then the server says psk_done and the lease ends.
    endTx() {
        const lease = this.lease;
        if (lease === null || this.ending)
            return;
        this.ending = true;
        this.txState.textContent = "finishing…";
        void this.connection.request("psk_end", { lease }).then((answer) => {
            if (answer.ok !== true && this.lease === lease)
                this.stopTx(`PSK: ${String(answer.message ?? answer.error)}`);
        });
    }
    // Stop: the lease is given back at once; the sound stops, the rest is dropped.
    stopTx(why) {
        this.tx.giveBack();
        this.cleanup(why);
    }
    cleanup(why) {
        this.tx.forget();
        this.ending = false;
        // An EmComm message cut short (one sent in full is finished before this).
        // `asked`: the server was given the text, so some of it may have been on
        // the air, also when the answer was not heard any more.
        this.finishMessage({ complete: false, onAir: this.asked, why: why === "" ? "stopped by the operator" : why });
        this.asked = false;
        this.given = "";
        this.keyed = 0;
        this.txButton.classList.remove("transmitting");
        this.txState.textContent = "";
        this.decoder.reset(); // our own signal is not to be decoded
        this.snr.reset();
        this.queue.giveUp();
        if (why !== "")
            errorBox.show(why);
    }
    onEvent(message) {
        if (this.lease === null || message.lease !== this.lease)
            return;
        if (message.event === "psk_sent" && typeof message.sent === "number") {
            const out = this.given.slice(this.keyed, message.sent);
            this.keyed = message.sent;
            this.append(out, true);
            this.messageProgress(this.keyed);
        }
        else if (message.event === "psk_done") {
            const lease = this.lease;
            void this.queue.finished(async () => {
                const released = this.connection.request("tx_release", { lease });
                this.append(this.given.slice(this.keyed), true);
                this.finishMessage({ complete: true, onAir: true, why: "" });
                this.cleanup("");
                await released;
            });
        }
        else if (message.event === "tx_ended") {
            this.cleanup(`PSK transmission ended: ${endReason(message)}`);
        }
    }
    // The QSO into the station log: call and PSK31 or PSK63; the contest number goes up.
    logQso() {
        const sent = this.rstInput.value.trim().toUpperCase();
        this.log.startQso(this.callInput.value.trim().toUpperCase(), `PSK${this.stored.speed}`, sent === "" ? {} : { sent });
        this.rstInput.value = "599"; // the next station's
        sharedMacros().nextNr();
    }
}
function clampPskTone(hz) {
    return Math.round(Math.min(PSK_TONE_MAX_HZ, Math.max(PSK_TONE_MIN_HZ, hz)));
}
// Olivia 8/250 (decisions.md D78): one signal at a time, set by a right click on
// the waterfall or the tone field, followed by the AFC. The window sets the radio
// to U-D on opening and on a band change, and closing it brings back the band's
// voice mode (D64 point 4), as PSK's. The decoder (olivia.ts) runs on the audio
// before any processing (as FT8, D52), at 48 kbit/s. Transmission as PSK (AGENTS.md
// section 10): the page holds a lease of its own and renews it, the server makes
// the signal from the text on the set tone; a hidden page, 6 minutes without the
// operator or a lost connection end it; macros only on a click.
const OLIVIA_KEY = "olivia";
const OLIVIA_VIEW_HZ = 3200;
class OliviaWindow {
    get lease() {
        return this.tx.id;
    }
    get starting() {
        return this.tx.starting;
    }
    // From the click on TX or Enter to the end of the transmission.
    get transmitting() {
        return this.lease !== null || this.starting || this.queue.pending;
    }
    constructor(connection, radio, view, listening, digital, log, mycall, locator) {
        this.connection = connection;
        this.radio = radio;
        this.view = view;
        this.listening = listening;
        this.digital = digital;
        this.log = log;
        this.mycall = mycall;
        this.locator = locator;
        this.box = el("olivia");
        this.openButton = el("olivia-open");
        this.zoomButton = el("olivia-zoom");
        this.toneInput = el("olivia-tone");
        this.afcBox = el("olivia-afc");
        this.afcShown = el("olivia-afc-offset");
        this.state = el("olivia-state");
        this.text = el("olivia-text");
        this.toEnd = followEnd(this.text);
        this.callInput = el("olivia-call");
        this.rstInput = el("olivia-rst");
        this.levelInput = el("olivia-level");
        this.txButton = el("olivia-txbutton");
        this.txState = el("olivia-txstate");
        this.typeArea = el("olivia-type");
        this.decoder = new OliviaDecoder(48000);
        this.snr = new SnrMeter(48000);
        this.stored = {
            tone: OLIVIA_TONE_HZ,
            afc: true,
            level: -10,
        };
        this.running = false;
        this.zoomed = false;
        this.shown = 0;
        this.rxTail = null;
        // Transmission.
        this.tx = new TxLease({
            name: "Olivia",
            watchdogMs: RTTY_WATCHDOG_MS,
            request: (type, fields) => this.connection.request(type, fields),
            stop: (why) => this.stopTx(why),
            hidden: () => document.hidden,
            now: () => performance.now(),
        });
        this.ending = false; // RX asked: the rest goes out, then the lease ends
        this.given = ""; // given to the server in this transmission
        this.keyed = 0; // of which this many are out (olivia_sent)
        this.status = {}; // the server's, with the guard's limits, at the start
        this.usual = null; // the frequency list, once the window is set up
        this.queue = new TypedQueue({
            area: this.typeArea,
            clean: oliviaSendable,
            busy: () => this.lease !== null || this.starting,
            open: () => this.lease !== null && this.ending,
            fits: (text) => tooLong(oliviaSeconds(this.given + text), this.status) === "",
            give: (text) => this.give(text),
            transmit: (text, chained) => this.transmit(text, true, chained),
        });
        this.confirmed = false; // transmitting on the antenna, once per page (D46)
        // Received text plain, our own (as it is keyed out) in orange.
        // The macro that fits the text received so far is marked (macro-hints.ts).
        this.hints = new MacroHints();
        this.load();
        this.toneInput.value = String(this.stored.tone);
        this.afcBox.checked = this.stored.afc;
        this.levelInput.value = String(this.stored.level);
        this.decoder.tone = this.stored.tone;
        this.decoder.afc = this.stored.afc;
        this.decoder.onText = (text) => {
            if (this.lease === null && !this.starting)
                this.append(text, false); // not our own signal
        };
        this.decoder.onFound = (hz) => {
            this.toneInput.value = String(hz);
            this.keep();
        };
        this.toneInput.addEventListener("input", () => this.decoder.stopSeeking()); // typed: exactly this tone
        modeWindows.set("olivia", () => this.stop());
        this.usual = new UsualList(el("olivia-freq"), "OLIVIA", {
            dialHz: () => this.radio.frequencyHz,
            markHz: () => this.stored.tone,
            transmitting: () => this.lease !== null || this.starting || this.queue.pending,
            tune: (hz, mode) => {
                // The frequency first, then the window's mode for it (as a cluster spot).
                this.radio.tuneTo(hz, true);
                if (mode !== this.radio.intendedMode)
                    this.radio.requestMode(mode);
            },
            refused: () => errorBox.show("Olivia: the frequency stays while transmitting"),
        });
        this.radio.retuneListeners.push(() => window.setTimeout(() => this.usual?.show(), 0)); // once the new one is read
        this.openButton.addEventListener("click", () => void this.start());
        el("olivia-close").addEventListener("click", () => this.stop());
        this.zoomButton.addEventListener("click", () => this.setZoom(!this.zoomed));
        this.view.ownZoomListeners.push(() => {
            if (this.zoomed)
                this.setZoom(false, true);
        });
        el("olivia-clear").addEventListener("click", () => {
            this.text.replaceChildren();
            this.rxTail = null;
            this.shown = 0;
        });
        for (const input of [this.toneInput, this.afcBox, this.levelInput]) {
            input.addEventListener("change", () => this.keep());
        }
        // A left click tunes the radio as always; a right click sets the tone.
        const before = this.view.onRightClickHz;
        this.view.onRightClickHz = (hz) => before?.(hz) === true || this.pick(hz);
        this.view.touchTones.push(() => touchToneOf(this.running, this.radio, this.sideband(), 250));
        // A click on a highlighted callsign, or a double click on any word that
        // looks like one, puts it in the call field.
        this.text.addEventListener("click", (e) => {
            const target = e.target;
            if (target instanceof HTMLElement && target.classList.contains("olivia-callsign")) {
                this.callInput.value = target.textContent ?? "";
            }
        });
        this.text.addEventListener("dblclick", () => {
            const word = (window.getSelection()?.toString() ?? "").trim().toUpperCase();
            if (/^[A-Z0-9/]{3,12}$/.test(word) && /\d/.test(word) && /[A-Z]/.test(word))
                this.callInput.value = word;
        });
        this.txButton.addEventListener("click", () => {
            // The typed text goes out and the transmission ends after it, as PSK.
            if (this.lease !== null || this.starting || this.queue.pending)
                return;
            if (!this.queue.enter()) {
                errorBox.show("Olivia: type the text to send first");
            }
        });
        el("olivia-rx").addEventListener("click", () => this.endTx());
        el("olivia-stop").addEventListener("click", () => this.stopTx(""));
        el("olivia-log").addEventListener("click", () => this.logQso());
        // Enter sends, also during a transmission (owner's request 2026-12-24);
        // Shift+Enter is a new line.
        this.typeArea.addEventListener("keydown", (e) => {
            if (e.key !== "Enter" || e.shiftKey || e.isComposing)
                return;
            e.preventDefault();
            if (!e.repeat)
                this.queue.enter();
        });
        for (const kind of ["pointerdown", "keydown"]) {
            document.addEventListener(kind, (e) => {
                if (isOperatorActivity(e))
                    this.tx.operatorActive();
            }, true);
        }
        this.connection.eventHandlers.push((message) => this.onEvent(message));
        const closed = this.connection.onClose;
        this.connection.onClose = () => {
            closed();
            if (this.lease !== null)
                this.cleanup("Olivia transmission stopped: the connection to the server broke");
        };
        document.addEventListener("visibilitychange", () => this.tx.pageHidden());
        sharedMacros().show("olivia", (macro) => this.macro(macro), (macro) => this.compose(macro));
        this.callInput.addEventListener("input", () => this.showFitting());
        this.text.addEventListener("click", () => this.showFitting()); // a callsign picked there
        this.text.addEventListener("dblclick", () => this.showFitting());
        this.radio.retuneListeners.push(() => window.setTimeout(() => this.showFitting(), 0)); // once the new one is read
    }
    load() {
        try {
            const saved = JSON.parse(loadSetting(OLIVIA_KEY) ?? "{}");
            if (typeof saved.tone === "number")
                this.stored.tone = clampOliviaTone(saved.tone);
            if (typeof saved.afc === "boolean")
                this.stored.afc = saved.afc;
            if (typeof saved.level === "number")
                this.stored.level = Math.min(0, Math.max(-40, saved.level));
        }
        catch {
            // keep the defaults
        }
    }
    keep() {
        let tone = clampOliviaTone(Number(this.toneInput.value) || OLIVIA_TONE_HZ);
        if (tone !== this.decoder.tone)
            this.decoder.tone = tone;
        this.decoder.afc = this.afcBox.checked;
        tone = clampOliviaTone(this.decoder.tone); // turned off, the AFC leaves it on the station
        this.toneInput.value = String(tone);
        const level = Number(this.levelInput.value);
        this.stored = {
            ...this.stored,
            tone,
            afc: this.afcBox.checked,
            level: Number.isFinite(level) ? Math.min(0, Math.max(-40, Math.round(level))) : -10,
        };
        this.levelInput.value = String(this.stored.level);
        saveSetting(OLIVIA_KEY, JSON.stringify(this.stored));
        this.usual?.show(); // the list puts a frequency on the tone
        this.showMark();
    }
    pick(hz) {
        const dial = this.radio.frequencyHz;
        const sideband = this.sideband();
        if (!this.running || dial === null || sideband === null)
            return false;
        const toneHz = sideband * (hz - dial);
        if (toneHz <= 0)
            return false; // on the other side of the dial: nothing to hear
        this.toneInput.value = String(clampOliviaTone(toneHz));
        this.keep();
        // A waterfall column is wider than what is decoded without the AFC.
        if (!this.stored.afc && this.lease === null && !this.starting)
            this.decoder.seek();
        return true;
    }
    // -1 when audio frequencies lie below the dial (LSB, L-D), +1 above (USB,
    // U-D), null in modes Olivia cannot be received in.
    sideband() {
        const mode = this.radio.modeName;
        if (mode === "LSB" || mode === "L-D")
            return -1;
        if (mode === "USB" || mode === "U-D")
            return 1;
        return null;
    }
    async start() {
        if (!openingModeWindow("olivia"))
            return;
        this.radio.enterFixedMode("olivia", (hz) => windowModeFor("OLIVIA", hz));
        this.box.hidden = false;
        this.usual?.show();
        if (this.running)
            return;
        if (this.listening === null) {
            this.state.textContent = "receive audio does not work in this browser";
            return;
        }
        this.listening.setBitrateOverride(FT8_BITRATE, "olivia");
        if (!(await this.listening.ensureListening())) {
            this.listening.setBitrateOverride(null, "olivia");
            this.state.textContent = "listening could not start";
            return;
        }
        // Closed, or started again, while listening started.
        if (this.running || this.box.hidden)
            return;
        this.decoder.reset();
        this.snr.reset();
        this.listening.audio.onOliviaPcm = (_seq, samples) => {
            this.decoder.push(samples);
            this.snr.push(samples);
        };
        this.listening.audio.holdAnfOff("olivia", true); // the automatic notch would take its tones
        this.running = true;
        this.openButton.classList.add("active");
        this.check();
        this.timer = window.setInterval(() => this.check(), 500);
    }
    stop() {
        this.box.hidden = true;
        this.radio.leaveFixedMode("olivia");
        if (this.lease !== null || this.starting || this.queue.pending)
            this.stopTx("");
        if (!this.running)
            return;
        if (this.listening !== null) {
            this.listening.audio.onOliviaPcm = null;
            this.listening.audio.holdAnfOff("olivia", false);
            this.listening.setBitrateOverride(null, "olivia");
        }
        this.setZoom(false);
        this.running = false;
        this.openButton.classList.remove("active");
        window.clearInterval(this.timer);
        if (!this.digital.receiving)
            this.view.setMarks([]);
        this.state.textContent = "";
    }
    setZoom(on, keepView = false) {
        if (on) {
            const dial = this.radio.frequencyHz;
            if (dial === null)
                return;
            const sideband = this.sideband() ?? 1; // Olivia is U-D
            const [low, high] = sideband === 1 ? [dial, dial + OLIVIA_VIEW_HZ] : [dial - OLIVIA_VIEW_HZ, dial];
            this.view.showRange(low, high, dial);
        }
        else if (this.zoomed) {
            if (keepView)
                this.view.keepRange();
            else
                this.view.releaseRange();
        }
        this.zoomed = on;
        this.zoomButton.classList.toggle("active", on);
        this.connection.sharpWaterfall("olivia", on);
    }
    // Twice a second: the mode hint, the signal's state and the mark.
    check() {
        const sideband = this.sideband();
        this.decoder.reversed = sideband === -1; // the tones come in the other order
        if (sideband === null)
            this.state.textContent = "set the radio to U-D (or USB) for Olivia";
        else
            this.state.textContent = this.decoder.locked ? `signal ${Math.round(this.decoder.quality * 100)} % ${snrText(this.snr.snr(oliviaSnrBands(this.decoder.toneNow)))}` : "no signal";
        this.showMark();
    }
    showMark() {
        if (!this.running || this.digital.receiving)
            return; // FT8/FT4 owns the marks then
        const dial = this.radio.frequencyHz;
        const sideband = this.sideband();
        if (dial === null || sideband === null) {
            this.view.setMarks([]);
            return;
        }
        const now = this.decoder.toneNow;
        const off = Math.round(now - this.stored.tone);
        this.afcShown.textContent = this.stored.afc && off !== 0 ? `${off > 0 ? "+" : ""}${off} Hz` : "";
        const half = OLIVIA_HALF_WIDTH_HZ;
        this.view.setMarks([
            { hz: dial + sideband * (now - half), text: "", kind: "rtty" },
            { hz: dial + sideband * (now + half), text: "", kind: "rtty" },
        ]);
    }
    showFitting() {
        const dial = this.radio.frequencyHz;
        if (dial !== null)
            this.hints.at(dial + (this.sideband() ?? 1) * Number(this.toneInput.value));
        sharedMacros().mark("olivia", this.hints.fitting(this.mycall, this.callInput.value));
    }
    append(text, sent) {
        if (text === "")
            return;
        this.showFitting(); // on another signal: what was heard before is dropped first
        if (sent)
            this.hints.sending(text, this.callInput.value);
        else
            this.hints.received(text);
        this.showFitting();
        const last = this.text.lastChild;
        if (sent) {
            const tail = this.rxTail;
            this.rxTail = null;
            if (tail !== null && tail.data !== "")
                tail.replaceWith(...this.withCalls(tail.data));
            if (last instanceof HTMLElement && last.classList.contains("olivia-sent")) {
                last.textContent = (last.textContent ?? "") + text;
            }
            else {
                const span = document.createElement("span");
                span.className = "olivia-sent";
                span.textContent = text;
                this.text.append(span);
            }
        }
        else {
            if (this.rxTail === null || this.rxTail !== last) {
                this.rxTail = document.createTextNode("");
                this.text.append(this.rxTail);
            }
            this.rxTail.data += text;
            const space = this.rxTail.data.search(/\s[^\s]*$/);
            if (space >= 0) {
                const done = this.rxTail.data.slice(0, space + 1);
                this.rxTail.data = this.rxTail.data.slice(space + 1);
                this.rxTail.before(...this.withCalls(done));
            }
        }
        this.shown += text.length;
        while (this.shown > RTTY_TEXT_KEPT && this.text.firstChild !== null) {
            if (this.text.firstChild === this.rxTail)
                this.rxTail = null;
            this.shown -= this.text.firstChild.textContent?.length ?? 0;
            this.text.firstChild.remove();
        }
        this.toEnd();
    }
    // Callsigns highlighted (green, as in RTTY and CW).
    withCalls(text) {
        return callSpans(text, "olivia-callsign");
    }
    // ---- Macros
    get macroValues() {
        return {
            MYCALL: this.mycall,
            MYLOC: this.locator,
            MYNAME: sharedMacros().values.name,
            MYQTH: sharedMacros().values.qth,
            CALL: this.callInput.value,
            RST: this.rstInput.value,
            TEXT: this.typeArea.value,
            NR: sharedMacros().values.nr,
        };
    }
    // Shift and a click: the macro goes into the text field, not on the air.
    compose(macro) {
        const text = composeMacro(macro.text, this.macroValues, oliviaSendable);
        if (text === null) {
            errorBox.show(`Olivia macro "${macro.name}": ${MACRO_NEEDS}`);
            return;
        }
        this.typeArea.value = text;
        this.typeArea.focus();
        this.typeArea.setSelectionRange(text.length, text.length);
    }
    macro(macro) {
        const text = expandMacro(macro.text, this.macroValues, oliviaSendable);
        if (text === null) {
            const noText = usesText(macro) && oliviaSendable(this.typeArea.value).trim() === "";
            errorBox.show(`Olivia macro "${macro.name}": ${noText ? "type the text first; it goes in place of {TEXT}" : MACRO_NEEDS}`);
            return;
        }
        if (this.lease === null && !this.starting && !this.queue.pending) {
            if (usesText(macro))
                this.queue.lend();
            void this.transmit(text, false).then(() => {
                if (this.lease === null && !this.starting)
                    this.queue.giveBack(); // not begun
            });
        }
        else
            errorBox.show(`Olivia macro "${macro.name}": the transmission is finishing; nothing sent (click it again after it ends)`);
    }
    // ---- Transmission
    // More text for the transmission under way; false when the server refused it
    // (its end is already being sent).
    async give(text) {
        const lease = this.lease;
        if (lease === null)
            return false;
        const answer = await this.connection.request("olivia_text", { lease, text });
        if (answer.ok !== true || this.lease !== lease)
            return false;
        this.given += text;
        return true;
    }
    // Sends `first` and ends the transmission after it. `typed`: the
    // text comes from the queue of what was typed in the window; `chained`: it
    // follows by itself on a transmission that ended.
    // An unexpected error on the way stops and gives the lease back.
    async transmit(first, typed, chained = false) {
        try {
            await this.transmitText(first, typed, chained);
        }
        catch (exc) {
            this.stopTx(`Olivia transmission stopped: ${exc instanceof Error ? exc.message : String(exc)}`);
        }
    }
    async transmitText(first, typed, chained) {
        const text = typed ? onNewLine(oliviaSendable(first), chained) : oliviaSendable(first);
        if (!this.running)
            await this.start();
        if (!this.running)
            return;
        this.decoder.stopSeeking(); // the tone sent on is the one shown now
        const { tone } = this.stored;
        if (tone < OLIVIA_TX_MIN_HZ || tone > OLIVIA_TX_MAX_HZ) {
            errorBox.show(`Olivia: the tone must be ${OLIVIA_TX_MIN_HZ}-${OLIVIA_TX_MAX_HZ} Hz to transmit (the whole signal within 200-2800 Hz)`);
            return;
        }
        if (!this.confirmed) {
            const where = `${el("frequency").textContent ?? ""}, ${el("power").textContent ?? ""}`;
            this.confirmed = window.confirm(`You are transmitting Olivia 8/250 ON THE ANTENNA: ${where}, tone ${tone} Hz. Continue?`);
            if (!this.confirmed)
                return;
        }
        const run = this.tx.begin(!chained);
        this.txButton.classList.add("transmitting");
        this.txState.textContent = "starting…";
        this.status = await this.connection.request("status");
        const long = tooLong(oliviaSeconds(text), this.status);
        if (!this.tx.isCurrent(run))
            return; // stopped meanwhile
        if (long !== "") {
            this.stopTx(`Olivia: ${long}`);
            return;
        }
        const lease = await this.tx.obtain(run);
        if (lease === null)
            return; // refused, or stopped while waiting
        const answer = await this.connection.request("olivia_start", { lease, tone_hz: tone, reverse: this.sideband() === -1, level_db: this.stored.level, text });
        if (!this.tx.started(run))
            return; // stopped meanwhile
        if (answer.ok !== true) {
            this.stopTx(`Olivia transmission refused: ${String(answer.message ?? answer.error)}`);
            return;
        }
        this.given = text;
        this.keyed = 0;
        if (typed)
            this.queue.taken(first);
        else
            this.queue.macroTaken();
        this.txState.textContent = "transmitting";
        this.endTx();
        this.queue.pump(); // typed while it started
    }
    // RX: what waits goes out, then the server says olivia_done and the lease ends.
    endTx() {
        const lease = this.lease;
        if (lease === null || this.ending)
            return;
        this.ending = true;
        this.txState.textContent = "finishing…";
        void this.connection.request("olivia_end", { lease }).then((answer) => {
            if (answer.ok !== true && this.lease === lease)
                this.stopTx(`Olivia: ${String(answer.message ?? answer.error)}`);
        });
    }
    // Stop: the lease is given back at once; the sound stops, the rest is dropped.
    stopTx(why) {
        this.tx.giveBack();
        this.cleanup(why);
    }
    cleanup(why) {
        this.tx.forget();
        this.ending = false;
        this.given = "";
        this.keyed = 0;
        this.txButton.classList.remove("transmitting");
        this.txState.textContent = "";
        this.decoder.reset(); // our own signal is not to be decoded
        this.snr.reset();
        this.queue.giveUp();
        if (why !== "")
            errorBox.show(why);
    }
    onEvent(message) {
        if (this.lease === null || message.lease !== this.lease)
            return;
        if (message.event === "olivia_sent" && typeof message.sent === "number") {
            const out = this.given.slice(this.keyed, message.sent);
            this.keyed = message.sent;
            this.append(out, true);
        }
        else if (message.event === "olivia_done") {
            const lease = this.lease;
            void this.queue.finished(async () => {
                const released = this.connection.request("tx_release", { lease });
                this.append(this.given.slice(this.keyed), true);
                this.cleanup("");
                await released;
            });
        }
        else if (message.event === "tx_ended") {
            this.cleanup(`Olivia transmission ended: ${endReason(message)}`);
        }
    }
    // The QSO into the station log: call and mode; the contest number goes up.
    logQso() {
        const sent = this.rstInput.value.trim().toUpperCase();
        this.log.startQso(this.callInput.value.trim().toUpperCase(), "OLIVIA 8/250", sent === "" ? {} : { sent });
        this.rstInput.value = "599"; // the next station's
        sharedMacros().nextNr();
    }
}
function clampOliviaTone(hz) {
    return Math.round(Math.min(OLIVIA_TONE_MAX_HZ, Math.max(OLIVIA_TONE_MIN_HZ, hz)));
}
const CW_VIEW_HZ = 3200; // "zoom", as RTTY's and PSK's
const CW_SAME_HZ = 25; // a signal this close to the tone being read is that station
// Text with the call read last in green, its country in the tooltip. Changed in
// place: a tooltip does not last over an element put in anew with every update.
class CwText {
    constructor(box) {
        this.before = document.createTextNode("");
        this.mark = document.createElement("span");
        this.after = document.createTextNode("");
        this.mark.className = "cw-call";
        box.replaceChildren(this.before, this.mark, this.after);
    }
    set(text, lastRead) {
        const at = lastRead === null ? -1 : text.lastIndexOf(lastRead);
        const call = lastRead === null || at < 0 ? "" : lastRead;
        const split = call === "" ? text.length : at;
        setText(this.before, text.slice(0, split));
        setText(this.after, text.slice(split + call.length));
        if (this.mark.textContent === call)
            return;
        this.mark.textContent = call;
        this.mark.title = call === "" ? "" : countryNote(call) ?? "country unknown";
    }
}
function setText(node, text) {
    if (node.textContent !== text)
        node.textContent = text;
}
// A signal's row in the CW window's list: Hz, kHz, WPM and the text.
class CwRow {
    constructor(signal, onClick) {
        this.signal = signal;
        this.tr = document.createElement("tr");
        this.cells = [0, 1, 2].map(() => document.createElement("td"));
        const td = document.createElement("td");
        this.text = new CwText(td);
        this.tr.append(...this.cells, td);
        this.tr.title = "Click: read this signal closely below the list and narrow the receive filter around it";
        this.tr.addEventListener("click", () => onClick(this.signal));
    }
    show(signal, kHz, chosen) {
        this.signal = signal;
        this.tr.classList.toggle("cw-quiet", !signal.active);
        this.tr.classList.toggle("cw-chosen", chosen);
        const values = [String(Math.round(signal.toneHz)), kHz, String(signal.wpm)];
        this.cells.forEach((cell, index) => setText(cell, values[index] ?? ""));
        this.text.set(signal.text.slice(-CW_TEXT_SHOWN), signal.call);
    }
}
class CwWindow {
    constructor(connection, radio, view, listening, digital, rtty) {
        this.connection = connection;
        this.radio = radio;
        this.view = view;
        this.listening = listening;
        this.digital = digital;
        this.rtty = rtty;
        this.box = el("cw");
        this.openButton = el("cw-open");
        this.widthSelect = el("cw-width");
        this.state = el("cw-state");
        this.rows = el("cw-rows");
        this.skimmer = new CwSkimmer(48000);
        this.running = false;
        this.chosen = null; // the signal whose tone the filter is on
        this.last = [];
        this.zoomButton = el("cw-zoom");
        this.zoomed = false;
        // The clicked station, read closely below the list (owner's choice 2026-12-30).
        this.listener = new CwListener(48000);
        this.readBox = el("cw-read");
        this.readHead = el("cw-read-head");
        this.readText = el("cw-read-text");
        this.readShown = new CwText(this.readText);
        this.shownRows = new Map(); // by the signal's id
        this.readToEnd = followEnd(this.readText);
        this.drawRows = drawUnlessPressed(this.rows, window, () => this.render());
        const saved = loadSetting(CW_KEY);
        if (saved !== null && ["200", "300", "500"].includes(saved))
            this.widthSelect.value = saved;
        this.widthSelect.addEventListener("change", () => {
            saveSetting(CW_KEY, this.widthSelect.value);
            // The filter (and its band on the waterfall) takes the new width at
            // once: around the chosen signal, or around where it was narrowed.
            const width = Number(this.widthSelect.value);
            const signal = this.last.find((s) => s.id === this.chosen);
            if (signal === undefined || !this.radio.narrowTo(signal.toneHz, width))
                this.radio.renarrow(width);
        });
        // A right click on the waterfall reads the station there and narrows the
        // filter around it, as RTTY and PSK choose their signal (owner's choices
        // 2026-11-24 and 2026-12-30); RTTY, when it runs, keeps the right click.
        const before = this.view.onRightClickHz;
        this.view.onRightClickHz = (hz) => before?.(hz) === true || this.narrowAt(hz);
        this.view.touchTones.push(() => touchToneOf(this.running, this.radio, this.sideband(), null)); // finds the tone by itself
        // After a retune the tones found belong to the old frequency: start over,
        // so no call is left drawn where its station no longer is.
        this.radio.retuneListeners.push(() => {
            if (!this.running)
                return;
            this.skimmer.reset();
            this.listener.leave(true);
            this.last = [];
            this.chosen = null;
            this.render();
            this.showMarks();
        });
        modeWindows.set("cw", () => this.stop());
        this.openButton.addEventListener("click", () => void this.start());
        el("cw-close").addEventListener("click", () => this.stop());
        this.zoomButton.addEventListener("click", () => this.setZoom(!this.zoomed));
        this.view.ownZoomListeners.push(() => {
            if (this.zoomed)
                this.setZoom(false, true);
        });
        el("cw-wide").addEventListener("click", () => this.wide());
        el("cw-clear").addEventListener("click", () => {
            this.skimmer.reset();
            this.listener.leave(true);
            this.last = [];
            this.chosen = null;
            this.render();
        });
        this.listener.onText = () => this.showRead();
        this.skimmer.onUpdate = (signals) => {
            this.last = signals;
            this.followChosen();
            this.drawRows();
            this.showMarks();
        };
    }
    // A DX cluster spot (D63): the window opens and reading starts.
    open() {
        return this.start();
    }
    async start() {
        if (!openingModeWindow("cw"))
            return;
        this.radio.enterFixedMode("cw", (hz) => windowModeFor("CW", hz));
        this.box.hidden = false;
        if (this.running)
            return;
        if (this.listening === null) {
            this.state.textContent = "receive audio does not work in this browser";
            return;
        }
        if (!(await this.listening.ensureListening())) {
            this.state.textContent = "listening could not start";
            return;
        }
        // Closed, or started again, while listening started (review 2026-11-30, A11).
        if (this.running || this.box.hidden)
            return;
        this.skimmer.reset();
        this.listening.audio.holdAnfOff("cw", true); // the automatic notch would take the signals from the ear and the recording
        this.listener.leave(true);
        this.listening.audio.onCwPcm = (_seq, samples) => {
            this.skimmer.push(samples);
            this.listener.push(samples);
        };
        this.running = true;
        this.openButton.classList.add("active");
        this.state.textContent = "looking for signals…";
    }
    stop() {
        this.box.hidden = true;
        this.radio.leaveFixedMode("cw");
        this.radio.restoreWide(); // the skimmer's narrow filter goes with it (review 2026-11-30, A3)
        if (!this.running)
            return;
        if (this.listening !== null) {
            this.listening.audio.onCwPcm = null;
            this.listening.audio.holdAnfOff("cw", false);
        }
        this.setZoom(false);
        this.listener.leave(true);
        this.chosen = null;
        this.running = false;
        this.openButton.classList.remove("active");
        if (this.ownsMarks())
            this.view.setMarks([]);
        this.state.textContent = "";
    }
    setZoom(on, keepView = false) {
        if (on) {
            const dial = this.radio.frequencyHz;
            if (dial === null)
                return;
            const sideband = this.sideband() ?? -1;
            const [low, high] = sideband === 1 ? [dial, dial + CW_VIEW_HZ] : [dial - CW_VIEW_HZ, dial];
            this.view.showRange(low, high, dial);
        }
        else if (this.zoomed) {
            if (keepView)
                this.view.keepRange();
            else
                this.view.releaseRange();
        }
        this.zoomed = on;
        this.zoomButton.classList.toggle("active", on);
        this.connection.sharpWaterfall("cw", on);
    }
    narrowAt(hz) {
        const dial = this.radio.frequencyHz;
        const sideband = this.sideband();
        if (!this.running || dial === null || sideband === null)
            return false;
        const clickedHz = sideband * (hz - dial);
        if (clickedHz <= 0)
            return false; // on the other side of the dial: nothing to hear
        // The tone nearby (a pixel of the whole waterfall is tens of Hz), in the
        // list or too weak for it; with none, exactly the clicked place.
        const toneHz = this.listener.toneNear(clickedHz);
        const signal = this.last.find((s) => Math.abs(s.toneHz - toneHz) <= CW_SAME_HZ);
        if (!this.read(signal?.toneHz ?? toneHz, signal))
            return false;
        this.render();
        return true;
    }
    // Narrows the filter around a station and reads it closely; false when the
    // mode does not allow it.
    read(toneHz, signal) {
        if (!this.radio.narrowTo(toneHz, Number(this.widthSelect.value)))
            return false;
        const same = signal !== undefined && signal.id === this.chosen && this.listener.reader !== null;
        if (!same)
            this.listener.choose(toneHz);
        this.chosen = signal?.id ?? null;
        return true;
    }
    wide() {
        this.chosen = null;
        this.listener.leave(false);
        this.radio.restoreWide();
        this.render();
    }
    // The reader follows the tone of the chosen signal. A station silent for long
    // leaves the list; when it is back, its new row is the chosen one again.
    followChosen() {
        const { reader } = this.listener;
        if (reader === null)
            return;
        const signal = this.last.find((s) => s.id === this.chosen) ?? this.last.find((s) => Math.abs(s.toneHz - reader.toneHz) <= CW_SAME_HZ);
        if (signal === undefined)
            return;
        this.chosen = signal.id;
        if (signal.toneHz !== reader.toneHz)
            reader.toneHz = signal.toneHz;
        this.showRead();
    }
    showRead() {
        const { reader } = this.listener;
        this.readBox.hidden = reader === null;
        if (reader === null) {
            this.readShown.set("", null);
            return;
        }
        const kHz = this.rfKhz(reader.toneHz);
        this.readHead.textContent = `${Math.round(reader.toneHz)} Hz${kHz === "" ? "" : ` · ${kHz} kHz`} · ${Math.round(reader.wpm)} WPM`;
        if (this.readText.textContent === reader.text)
            return;
        this.readShown.set(reader.text, lastCall(reader.text));
        this.readToEnd();
    }
    rfKhz(toneHz) {
        const dial = this.radio.frequencyHz;
        const sideband = this.sideband();
        return dial !== null && sideband !== null ? ((dial + sideband * toneHz) / 1000).toFixed(2) : "";
    }
    sideband() {
        const mode = this.radio.modeName;
        if (mode === "LSB" || mode === "L-D")
            return -1;
        if (mode === "USB" || mode === "U-D")
            return 1;
        return null;
    }
    render() {
        const sideband = this.sideband();
        this.state.textContent = sideband === null ? "set the radio to U-D or L-D for the skimmer" : this.last.length === 0 ? "looking for signals…" : "";
        const rows = this.last.map((signal) => {
            let row = this.shownRows.get(signal.id);
            if (row === undefined) {
                row = new CwRow(signal, (clicked) => {
                    if (this.read(clicked.toneHz, clicked)) {
                        this.render();
                    }
                    else {
                        errorBox.show("Narrowing works in U-D, L-D, USB and LSB");
                    }
                });
                this.shownRows.set(signal.id, row);
            }
            row.show(signal, this.rfKhz(signal.toneHz), signal.id === this.chosen);
            return row.tr;
        });
        const ids = new Set(this.last.map((signal) => signal.id));
        for (const id of this.shownRows.keys())
            if (!ids.has(id))
                this.shownRows.delete(id);
        // The rows go in anew only when one came, left or changed its place.
        if (rows.length !== this.rows.children.length || rows.some((tr, index) => tr !== this.rows.children[index])) {
            this.rows.replaceChildren(...rows);
        }
    }
    ownsMarks() {
        return !this.digital.receiving && !this.rtty.receiving;
    }
    showMarks() {
        if (!this.running || !this.ownsMarks())
            return;
        const dial = this.radio.frequencyHz;
        const sideband = this.sideband();
        if (dial === null || sideband === null) {
            this.view.setMarks([]);
            return;
        }
        this.view.setMarks(this.last
            .filter((signal) => signal.call !== null)
            .map((signal) => ({
            hz: dial + sideband * signal.toneHz,
            text: signal.call ?? "",
            kind: signal.text.includes("CQ") ? "cq" : "other",
        })));
    }
}
// SSTV reception (decisions.md D60): the decoder (sstv.ts, a port of Robot36)
// in a Web Worker, on the received audio before any processing, as FT8/FT4.
// Opening the window starts listening if it is off and decoding; closing it
// stops decoding. Each picture is drawn line by line; the last ones stay in a
// list for this page (not kept on the server) and can be saved as PNG.
// Reception only: nothing here transmits or changes the radio.
const SSTV_KEPT = 12; // pictures in the list
// Where SSTV is usual (commonly published activity frequencies, not a band
// plan), Hz; picking one tunes the radio, any other frequency decodes too
// (owner's request 2026-11-29).
// [Hz, shown]: a range is tuned at its middle (owner's list 2026-11-29; the
// middle instead of the start, owner's choice 2026-12-08).
const SSTV_WATCHDOG_MS = 6 * 60 * 1000; // as RTTY (AGENTS.md section 10, D66)
const SSTV_FREQUENCIES = [
    [3735000, "3730–3740 kHz 80m EU"],
    [3845000, "3845 kHz 80m NA"],
    [7040000, "7035–7045 kHz 40m narrow"],
    [7165000, "7165 kHz 40m EU"],
    [7171000, "7171 kHz 40m NA"],
    [10132000, "10132 kHz 30m narrow"],
    [14230000, "14230 kHz 20m main"],
    [14233000, "14233 kHz 20m digital, NA"],
    [14240000, "14240 kHz 20m EU"],
    [18117000, "18117 kHz 17m"],
    [18160000, "18160 kHz 17m"],
    [21337000, "21337 kHz 15m digital"],
    [21340000, "21340 kHz 15m EU"],
    [24927000, "24927 kHz 12m"],
    [24940000, "24940 kHz 12m"],
    [24975000, "24975 kHz 12m"],
    [28677000, "28677 kHz 10m EU"],
    [28680000, "28680 kHz 10m main"],
];
class SstvWindow {
    constructor(connection, radio, view, listening, log, mycall) {
        this.connection = connection;
        this.radio = radio;
        this.view = view;
        this.listening = listening;
        this.log = log;
        this.mycall = mycall;
        this.box = el("sstv");
        this.openButton = el("sstv-open");
        this.state = el("sstv-state");
        this.canvas = el("sstv-picture");
        this.list = el("sstv-list");
        this.freqSelect = el("sstv-freq");
        this.worker = null;
        this.pictures = []; // newest first
        this.current = null; // being received
        this.ended = null; // the last one received, which later lines scroll
        this.shown = null; // in the big view
        // ---- Sending a picture (decisions.md D66): the page draws it, the server
        // checks it and makes the signal within this page's lease.
        this.sendBox = el("sstv-send");
        this.sendMode = el("sstv-send-mode");
        this.sendSource = el("sstv-send-source");
        this.sendFile = el("sstv-send-file");
        this.sendCamera = el("sstv-send-camera");
        this.sendCq = el("sstv-send-cq");
        this.sendReply = el("sstv-send-reply");
        this.sendLevel = el("sstv-send-level");
        this.preview = el("sstv-send-preview");
        this.sendButton = el("sstv-send-button");
        this.sendPower = el("sstv-send-power");
        this.sendState = el("sstv-send-state");
        this.logo = new Image();
        this.photo = null; // from a file or the camera
        this.version = "";
        this.tx = new TxLease({
            name: "SSTV",
            watchdogMs: SSTV_WATCHDOG_MS,
            request: (type, fields) => this.connection.request(type, fields),
            stop: (why) => this.stopTx(why),
            hidden: () => document.hidden,
            now: () => performance.now(),
        });
        this.confirmed = false;
        this.sentAt = 0; // when the picture going out started (performance.now)
        this.durationS = 0;
        this.nextAt = 0; // the next picture at the earliest (performance.now)
        this.installSending();
        // As RTTY's: the station log with the call (from the reply) and SSTV.
        el("sstv-log").addEventListener("click", () => this.log.startQso(replyCall(this.sendReply.value), "SSTV"));
        modeWindows.set("sstv", () => this.stop());
        this.openButton.addEventListener("click", () => void this.start());
        el("sstv-close").addEventListener("click", () => this.stop());
        el("sstv-save").addEventListener("click", () => this.save());
        for (const [hz, shown] of SSTV_FREQUENCIES) {
            const option = document.createElement("option");
            option.value = String(hz);
            option.textContent = shown;
            this.freqSelect.append(option);
        }
        this.freqSelect.addEventListener("change", () => {
            const hz = Number(this.freqSelect.value);
            if (hz <= 0)
                return;
            // The frequency first, then the window's mode for it (as a cluster spot).
            this.radio.tuneTo(hz, true);
            const mode = windowModeFor("SSTV", hz);
            if (mode !== this.radio.intendedMode)
                this.radio.requestMode(mode);
        });
        // A click on the waterfall or scale while the window is open puts the sync
        // line there (owner's request 2026-12-06); FT8/FT4 reception, when it
        // runs, keeps the click for its TX tone.
        const before = this.radio.onClickHz;
        this.radio.onClickHz = (hz) => {
            if (before?.(hz) === true)
                return true;
            const lower = this.lowerSideband();
            if (this.box.hidden || lower === null)
                return false;
            this.radio.tuneTo(sstvDialForSync(hz, lower));
            return true;
        };
        // After a retune the picture under way belongs to the old frequency.
        this.radio.retuneListeners.push(() => {
            this.worker?.postMessage({ kind: "end" });
            window.setTimeout(() => {
                // Once the new one is read; the tuning lines follow it at once.
                this.showFrequency();
                if (!this.box.hidden)
                    this.showLines();
            }, 0);
        });
    }
    // The list shows the radio's frequency when it is one of them, else "other".
    showFrequency() {
        const hz = this.radio.frequencyHz;
        const known = SSTV_FREQUENCIES.some(([f]) => f === hz);
        this.freqSelect.value = known ? String(hz) : "";
    }
    // A DX cluster spot (D63): the window opens and decoding starts.
    open() {
        return this.start();
    }
    async start() {
        if (!openingModeWindow("sstv"))
            return;
        this.radio.enterFixedMode("sstv", (hz) => windowModeFor("SSTV", hz));
        this.box.hidden = false;
        this.showFrequency();
        this.tick();
        if (this.worker !== null)
            return;
        if (this.listening === null) {
            this.state.textContent = "receive audio does not work in this browser";
            return;
        }
        if (!(await this.listening.ensureListening())) {
            this.state.textContent = "listening could not start";
            return;
        }
        // Closed, or started again, while listening started (review 2026-11-30, A11).
        if (this.worker !== null || this.box.hidden)
            return;
        const worker = new Worker("/static/sstv-worker.js", { type: "module" });
        worker.onmessage = (e) => this.answer(e.data);
        worker.onerror = (e) => errorBox.show(`SSTV decoder: ${e.message}`);
        this.worker = worker;
        // A copy per listener (RxAudio.tap): it can be handed over.
        this.listening.audio.onSstvPcm = (_seq, samples) => {
            // Not our own picture going out (D66).
            if (this.lease === null)
                worker.postMessage({ kind: "audio", samples }, [samples.buffer]);
        };
        this.listening.audio.holdAnfOff("sstv", true);
        this.openButton.classList.add("active");
        this.showState();
    }
    stop() {
        this.box.hidden = true;
        if (this.lease !== null || this.starting)
            this.stopTx("");
        this.view.setMarks([]);
        this.radio.leaveFixedMode("sstv");
        if (this.worker === null)
            return;
        if (this.listening !== null) {
            this.listening.audio.onSstvPcm = null;
            this.listening.audio.holdAnfOff("sstv", false);
        }
        this.worker.terminate();
        this.worker = null;
        if (this.current !== null)
            this.finish();
        this.openButton.classList.remove("active");
    }
    answer(message) {
        switch (message.kind) {
            case "picture": {
                if (this.current !== null)
                    this.finish();
                const thumb = document.createElement("canvas");
                thumb.width = message.width;
                thumb.height = message.height;
                const picture = {
                    mode: message.mode,
                    at: new Date(),
                    vis: message.vis,
                    hint: sstvTuneHint(message.offsetHz, ["LSB", "L-D"].includes(this.radio.modeName ?? "")),
                    image: new ImageData(message.width, message.height),
                    lines: 0,
                    scrolled: 0,
                    done: false,
                    thumb,
                };
                // Black until its lines come.
                for (let i = 3; i < picture.image.data.length; i += 4)
                    picture.image.data[i] = 255;
                thumb.getContext("2d")?.putImageData(picture.image, 0, 0);
                thumb.title = this.describe(picture);
                thumb.addEventListener("click", () => this.show(picture));
                this.pictures.unshift(picture);
                this.pictures.length = Math.min(this.pictures.length, SSTV_KEPT);
                this.list.replaceChildren(...this.pictures.map((p) => p.thumb));
                this.current = picture;
                this.ended = null;
                this.show(picture);
                break;
            }
            case "lines": {
                const picture = this.current;
                if (picture === null || message.width !== picture.image.width)
                    return;
                picture.image.data.set(message.rgba, message.first * message.width * 4);
                picture.lines = Math.max(picture.lines, message.first + message.rows);
                const rows = new ImageData(message.rgba, message.width, message.rows);
                picture.thumb.getContext("2d")?.putImageData(rows, 0, message.first);
                if (this.shown === picture)
                    this.canvas.getContext("2d")?.putImageData(rows, 0, message.first);
                this.showState();
                break;
            }
            case "scroll": {
                // The transmission goes on after a whole picture (a stronger station
                // that came over a weaker one): up it goes, the new lines below.
                const picture = this.ended;
                if (picture === null || message.width !== picture.image.width)
                    return;
                const { data } = picture.image;
                data.copyWithin(0, message.rgba.length);
                data.set(message.rgba, data.length - message.rgba.length);
                picture.scrolled += message.rows;
                picture.thumb.getContext("2d")?.putImageData(picture.image, 0, 0);
                picture.thumb.title = this.describe(picture);
                if (this.shown === picture)
                    this.canvas.getContext("2d")?.putImageData(picture.image, 0, 0);
                this.showState();
                break;
            }
            case "end":
                if (this.current !== null)
                    this.finish();
                break;
            case "error":
                errorBox.show(`SSTV decoder: ${message.message}`);
                break;
        }
    }
    finish() {
        const picture = this.current;
        if (picture === null)
            return;
        picture.done = true;
        picture.thumb.title = this.describe(picture);
        this.current = null;
        this.ended = picture;
        this.showState();
    }
    show(picture) {
        this.shown = picture;
        this.canvas.width = picture.image.width;
        this.canvas.height = picture.image.height;
        this.canvas.getContext("2d")?.putImageData(picture.image, 0, 0);
        for (const p of this.pictures)
            p.thumb.classList.toggle("sstv-shown", p === picture);
        this.showState();
    }
    describe(picture) {
        const time = picture.at.toISOString().slice(11, 19);
        const lines = picture.done ? `${picture.lines} lines${picture.scrolled > 0 ? ` +${picture.scrolled}` : ""}` : `line ${picture.lines}/${picture.image.height}`;
        const hint = picture.hint === "" ? "" : `  ${picture.hint}`;
        return `${time} UTC  ${picture.mode}${picture.vis ? "" : " (joined late)"}  ${lines}${hint}`;
    }
    showState() {
        const picture = this.shown;
        if (this.worker === null && picture === null)
            this.state.textContent = "";
        else if (picture === null)
            this.state.textContent = "waiting for a picture…";
        else
            this.state.textContent = this.describe(picture);
    }
    // The sideband SSTV is heard in: true lower, false upper, null neither.
    lowerSideband() {
        const mode = this.radio.modeName ?? "";
        if (mode === "L-D" || mode === "LSB")
            return true;
        return mode === "U-D" || mode === "USB" ? false : null;
    }
    // Tuning lines (owner's request 2026-12-06): sync, black and white of a
    // picture for the radio's frequency, in U-D (USB) above it, in L-D below.
    showLines() {
        const dial = this.radio.frequencyHz;
        const lower = this.lowerSideband();
        if (dial === null || lower === null) {
            this.view.setMarks([]);
            return;
        }
        const at = sstvTuningLines(dial, lower);
        this.view.setMarks([
            { hz: at.sync, text: "sync", kind: "sstvSync" },
            { hz: at.black, text: "black", kind: "sstvTone", shadeToHz: at.white },
            { hz: at.white, text: "white", kind: "sstvTone" },
        ]);
    }
    get lease() {
        return this.tx.id;
    }
    get starting() {
        return this.tx.starting;
    }
    installSending() {
        for (const mode of SEND_MODES)
            this.sendMode.add(new Option(mode.name, mode.name));
        this.logo.onload = () => this.drawPreview();
        this.logo.src = "/static/logo.svg";
        const redraw = () => this.drawPreview();
        for (const control of [this.sendMode, this.sendCq, this.sendReply])
            control.addEventListener("input", redraw);
        for (const radio of Array.from(document.querySelectorAll('input[name="sstv-send-kind"]'))) {
            radio.addEventListener("change", redraw);
        }
        this.sendSource.addEventListener("change", () => {
            const source = this.sendSource.value;
            if (source === "file")
                this.sendFile.click();
            else if (source === "camera")
                this.sendCamera.click();
            else if (source === "received" && this.shown === null)
                errorBox.show("SSTV: no received picture yet");
            this.drawPreview();
        });
        for (const input of [this.sendFile, this.sendCamera]) {
            input.addEventListener("change", () => {
                const file = input.files?.[0];
                input.value = "";
                if (file === undefined)
                    return;
                const image = new Image();
                const url = URL.createObjectURL(file);
                image.onload = () => {
                    URL.revokeObjectURL(url);
                    this.photo = image;
                    this.drawPreview();
                };
                image.onerror = () => {
                    URL.revokeObjectURL(url);
                    errorBox.show("SSTV: the picture cannot be read");
                };
                image.src = url;
            });
        }
        this.sendBox.addEventListener("toggle", () => {
            if (!this.sendBox.open)
                return;
            if (this.version === "") {
                void this.connection.request("status").then((answer) => {
                    if (typeof answer.version === "string")
                        this.version = answer.version;
                    this.drawPreview();
                });
            }
            this.drawPreview();
            this.tick();
        });
        this.sendButton.addEventListener("click", () => {
            if (this.lease !== null || this.starting)
                this.stopTx("");
            else
                void this.transmit();
        });
        for (const kind of ["pointerdown", "keydown"]) {
            document.addEventListener(kind, (e) => {
                if (isOperatorActivity(e))
                    this.tx.operatorActive();
            }, true);
        }
        this.connection.eventHandlers.push((message) => this.onSendEvent(message));
        const closed = this.connection.onClose;
        this.connection.onClose = () => {
            closed();
            if (this.lease !== null)
                this.cleanupTx("SSTV transmission stopped: the connection to the server broke");
        };
        document.addEventListener("visibilitychange", () => this.tx.pageHidden());
    }
    get chosenMode() {
        return SEND_MODES.find((m) => m.name === this.sendMode.value) ?? SEND_MODES[0];
    }
    get kind() {
        const checked = document.querySelector('input[name="sstv-send-kind"]:checked');
        return checked?.value === "reply" ? "reply" : "cq";
    }
    // The picture exactly as it goes out (owner's layout 2026-12-06): the
    // source cut to fill the frame, the CQ text or the reply at the top, "de"
    // and the callsign at the bottom; on the logo a line with the version.
    drawPreview() {
        const mode = this.chosenMode;
        const canvas = this.preview;
        canvas.width = mode.width;
        canvas.height = mode.height;
        const ctx = canvas.getContext("2d");
        if (ctx === null)
            return;
        const { width: w, height: h } = canvas;
        ctx.fillStyle = "#0b1018";
        ctx.fillRect(0, 0, w, h);
        const source = this.sendSource.value;
        const logo = source === "logo" || (source === "received" && this.shown === null) || (source !== "received" && this.photo === null);
        if (logo) {
            const size = Math.round((128 * h) / 256);
            if (this.logo.complete && this.logo.naturalWidth > 0)
                ctx.drawImage(this.logo, (w - size) / 2, Math.round((40 * h) / 256), size, size);
        }
        else if (source === "received" && this.shown !== null) {
            const picture = document.createElement("canvas");
            picture.width = this.shown.image.width;
            picture.height = this.shown.image.height;
            picture.getContext("2d")?.putImageData(this.shown.image, 0, 0);
            const [x, y, cw, ch] = coverCrop(picture.width, picture.height, w, h);
            ctx.drawImage(picture, x, y, cw, ch, 0, 0, w, h);
        }
        else if (this.photo !== null) {
            const [x, y, cw, ch] = coverCrop(this.photo.naturalWidth, this.photo.naturalHeight, w, h);
            ctx.drawImage(this.photo, x, y, cw, ch, 0, 0, w, h);
        }
        const kind = this.kind;
        const texts = pictureTexts(kind, kind === "cq" ? this.sendCq.value : this.sendReply.value, this.mycall);
        const outlined = (text, y, max) => {
            const size = fitFont((s) => {
                ctx.font = `bold ${s}px sans-serif`;
                return ctx.measureText(text).width;
            }, w - 12, max);
            ctx.font = `bold ${size}px sans-serif`;
            ctx.textAlign = "center";
            ctx.textBaseline = "alphabetic";
            ctx.lineJoin = "round";
            ctx.lineWidth = Math.max(3, size / 6);
            ctx.strokeStyle = "#000";
            ctx.strokeText(text, w / 2, y);
            ctx.fillStyle = "#fff";
            ctx.fillText(text, w / 2, y);
        };
        if (texts.top !== "")
            outlined(texts.top, 34, 30);
        // On the logo the program's version, white as the other texts (owner's
        // request 2026-12-06: the grey one was lost in the noise).
        if (logo && this.version !== "")
            outlined(`remoteG90ctl v${this.version}`, h - 6, 20);
        outlined(texts.bottom, logo ? h - 56 : h - 20, kind === "cq" ? 36 : 32);
        // The server's own stamp of the callsign (D66), drawn here as well, so the
        // preview is the picture that goes out.
        const pixels = ctx.getImageData(0, 0, w, h);
        stampCallsign(pixels.data, w, this.mycall);
        ctx.putImageData(pixels, 0, 0);
    }
    // Once a second while the window is open: the tuning lines, the power and
    // the pause shown.
    tick() {
        window.clearTimeout(this.tickTimer);
        this.tickTimer = undefined;
        if (this.box.hidden)
            return;
        this.showLines();
        const watts = this.radio.powerWatts;
        this.sendPower.textContent = powerText(watts, this.radio.powerLimitW);
        this.sendPower.dataset.state = powerState(watts, this.radio.powerLimitW);
        const busy = this.lease !== null || this.starting;
        const wait = (this.nextAt - performance.now()) / 1000;
        if (busy) {
            if (this.lease !== null && this.durationS > 0) {
                const done = Math.min(this.durationS, (performance.now() - this.sentAt) / 1000);
                this.sendState.textContent = `sending ${Math.round(done)}/${Math.round(this.durationS)} s`;
            }
        }
        else if (wait > 0) {
            this.sendState.textContent = `next picture in ${waitText(wait)}`;
        }
        else {
            this.sendState.textContent = "";
        }
        this.sendButton.textContent = busy ? "Stop" : "Send";
        this.sendButton.disabled = !busy && (wait > 0 || powerState(watts, this.radio.powerLimitW) === "refuse" || powerState(watts, this.radio.powerLimitW) === "unknown");
        this.tickTimer = window.setTimeout(() => this.tick(), 1000);
    }
    // An unexpected error on the way stops and gives the lease back (D9).
    async transmit() {
        try {
            await this.transmitPicture();
        }
        catch (exc) {
            this.stopTx(`SSTV transmission stopped: ${exc instanceof Error ? exc.message : String(exc)}`);
        }
    }
    async transmitPicture() {
        const watts = this.radio.powerWatts;
        const power = powerState(watts, this.radio.powerLimitW);
        if (power === "refuse" || power === "unknown") {
            errorBox.show(`SSTV: ${powerText(watts, this.radio.powerLimitW)}`);
            return;
        }
        if (this.kind === "reply" && this.sendReply.value.trim() === "") {
            errorBox.show("SSTV: the reply needs the station's call and report, e.g. SP1ABC 595");
            return;
        }
        const mode = this.chosenMode;
        if (!this.confirmed) {
            const where = `${el("frequency").textContent ?? ""}, ${watts} W`;
            this.confirmed = window.confirm(`You are transmitting SSTV ON THE ANTENNA: ${where}, ${mode.name}. Continue?`);
            if (!this.confirmed)
                return;
        }
        // Checked before anything shows "starting" (front-end review D8).
        const ctx = this.preview.getContext("2d");
        if (ctx === null) {
            errorBox.show("SSTV: this browser cannot draw the picture");
            return;
        }
        const run = this.tx.begin();
        this.sendButton.classList.add("transmitting");
        this.sendState.textContent = "starting…";
        this.tick();
        this.drawPreview();
        const rgb = rgbOf(ctx.getImageData(0, 0, mode.width, mode.height).data);
        let uploaded;
        try {
            const response = await fetch(`/api/sstv/picture?mode=${encodeURIComponent(mode.name)}`, {
                method: "POST",
                headers: { "Content-Type": "application/octet-stream" },
                body: rgb,
                credentials: "same-origin",
            });
            uploaded = (await response.json());
        }
        catch {
            uploaded = { ok: false, message: "the server does not answer" };
        }
        if (!this.tx.isCurrent(run))
            return; // stopped meanwhile
        if (uploaded.ok !== true || typeof uploaded.picture !== "string") {
            this.cleanupTx(`SSTV picture refused: ${String(uploaded.message ?? uploaded.error)}`);
            return;
        }
        const lease = await this.tx.obtain(run);
        if (lease === null)
            return; // refused, or stopped while waiting
        const level = Number(this.sendLevel.value);
        const answer = await this.connection.request("sstv_start", {
            lease,
            picture: uploaded.picture,
            level_db: Number.isFinite(level) ? Math.min(0, Math.max(-40, Math.round(level))) : -10,
        });
        if (!this.tx.started(run))
            return; // stopped meanwhile
        if (answer.ok !== true) {
            if (typeof answer.wait_s === "number")
                this.nextAt = performance.now() + answer.wait_s * 1000;
            this.stopTx(`SSTV transmission refused: ${String(answer.message ?? answer.error)}`);
            return;
        }
        this.durationS = typeof answer.duration_s === "number" ? answer.duration_s : 0;
        this.sentAt = performance.now();
        this.worker?.postMessage({ kind: "end" }); // no picture of our own signal
        this.tick();
    }
    // Stop: the lease is given back at once and the picture stops.
    stopTx(why) {
        this.tx.giveBack();
        this.cleanupTx(why);
    }
    cleanupTx(why) {
        if (this.lease !== null && this.sentAt > 0) {
            // The pause as the server counts it: 2 minutes plus what went out (D66).
            const sent = (performance.now() - this.sentAt) / 1000;
            this.nextAt = performance.now() + (PAUSE_S + sent) * 1000;
        }
        this.tx.forget();
        this.sentAt = 0;
        this.durationS = 0;
        this.sendButton.classList.remove("transmitting");
        this.tick();
        if (why !== "")
            errorBox.show(why);
    }
    onSendEvent(message) {
        if (this.lease === null || message.lease !== this.lease)
            return;
        if (message.event === "sstv_done") {
            void this.connection.request("tx_release", { lease: this.lease });
            this.cleanupTx("");
        }
        else if (message.event === "tx_ended") {
            this.cleanupTx(`SSTV transmission ended: ${endReason(message)}`);
        }
    }
    save() {
        const picture = this.shown;
        if (picture === null) {
            errorBox.show("SSTV: no picture to save");
            return;
        }
        const stamp = picture.at.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
        const name = `sstv-${stamp}Z-${picture.mode.replace(/\s+/g, "")}.png`;
        // The picture as received, at its own size (not the window's scale).
        const canvas = document.createElement("canvas");
        canvas.width = picture.image.width;
        canvas.height = picture.image.height;
        canvas.getContext("2d")?.putImageData(picture.image, 0, 0);
        canvas.toBlob((blob) => {
            if (blob === null)
                return;
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = name;
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        }, "image/png");
    }
}
// The DX cluster (decisions.md D63): spots from the station's one telnet
// connection (the remoteg90ctl-cluster process, through the server), in a
// window with filters by band and mode, and, with "spots" checked in the
// waterfall block, the calls of the last 15 minutes in a row at the top of the
// spectrum. A click on a spot tunes the radio and sets the mode the spot
// suggests (cluster.ts); nothing else follows from a spot. The administrator
// sets the cluster in the window. Not one of the decoding windows: it may stay
// open beside them (owner's decision 2026-11-26).
const CLUSTER_KEY = "cluster";
const SPOTS_KEPT_MS = 60 * 60 * 1000; // as the server keeps them
const SPOTS_ON_WATERFALL_MS = 15 * 60 * 1000;
const CLUSTER_ROWS = 300;
const SPOTS_DRAWN_MS = 1000; // new spots are drawn at most this often
const SPOTS_REDRAW_MS = 30000; // old spots leave the waterfall
class ClusterWindow {
    get allSpots() {
        return this.spots;
    }
    constructor(connection, radio, view, digital, rtty, psk, cw, sstv, admin) {
        this.connection = connection;
        this.radio = radio;
        this.view = view;
        this.digital = digital;
        this.rtty = rtty;
        this.psk = psk;
        this.cw = cw;
        this.sstv = sstv;
        this.admin = admin;
        this.box = el("cluster");
        this.openButton = el("cluster-open");
        this.state = el("cluster-state");
        this.rows = el("cluster-rows");
        this.showBox = el("spots-show");
        this.alertBox = el("cluster-alert");
        this.alert = new SpotAlert(alertPlayer(), 
        // The microphone would pick it up: on the air, or into the recorded call.
        () => this.radio.transmitting || el("rec-record").classList.contains("recording"));
        this.stored = { bands: SPOT_BANDS.map(([name]) => name), modes: [...SPOT_MODES], show: false, alert: false };
        this.spots = []; // oldest first
        this.subscribed = false;
        // Other windows that want the cluster's feed (Propagation: its WWV/WCY reports).
        this.wanters = new Set();
        // The last solar report (WWV/WCY) and the cluster's state, for the Propagation window.
        this.solar = null;
        // The reports of the last six hours, oldest first (trend, WCY extras).
        this.solarHistory = [];
        this.statusText = "";
        this.onSolar = () => { };
        this.scanRunning = () => false;
        this.paused = () => false; // the page's pause (installPause)
        this.onSpots = () => { };
        this.dials = { FT8: Object.values(DIAL_HZ.FT8), FT4: Object.values(DIAL_HZ.FT4) };
        this.drawRows = drawUnlessPressed(this.rows, window, () => this.render());
        this.drawSpots = atMostEvery(SPOTS_DRAWN_MS, () => {
            this.drawRows(); // nothing while the window is closed
            this.showOnWaterfall();
            this.onSpots();
        });
        try {
            const saved = JSON.parse(loadSetting(CLUSTER_KEY) ?? "null");
            if (saved !== null) {
                if (Array.isArray(saved.bands))
                    this.stored.bands = saved.bands.filter((b) => typeof b === "string");
                if (Array.isArray(saved.modes)) {
                    const known = Array.isArray(saved.known) ? saved.known : ["CW", "SSB", "FT8", "FT4", "RTTY", "DIGI"];
                    this.stored.modes = filterModes(saved.modes, known);
                }
                if (typeof saved.show === "boolean")
                    this.stored.show = saved.show;
                if (typeof saved.alert === "boolean")
                    this.stored.alert = saved.alert;
            }
        }
        catch {
            // a damaged setting: the defaults
        }
        this.filters("cluster-bands", SPOT_BANDS.map(([name]) => name), this.stored.bands);
        this.filters("cluster-modes", [...SPOT_MODES], this.stored.modes);
        this.showBox.checked = this.stored.show;
        this.showBox.addEventListener("change", () => {
            this.stored.show = this.showBox.checked;
            this.keep();
            this.follow();
            this.showOnWaterfall();
        });
        this.alertBox.checked = this.stored.alert;
        this.alertBox.addEventListener("change", () => {
            this.stored.alert = this.alertBox.checked;
            this.keep();
            this.follow();
            if (this.stored.alert)
                this.alert.ring(); // what it sounds like
        });
        this.openButton.addEventListener("click", () => this.setOpen(this.box.hidden));
        el("cluster-close").addEventListener("click", () => this.setOpen(false));
        el("cluster-set").addEventListener("click", () => void this.setCluster(true));
        el("cluster-off").addEventListener("click", () => void this.setCluster(false));
        el("cluster-admin").hidden = !admin;
        view.onSpot = (mark) => this.tune(mark.spot);
        connection.eventHandlers.push((message) => this.onEvent(message));
        // After a reconnection the server has forgotten the subscription.
        const opened = connection.onOpen;
        connection.onOpen = () => {
            opened();
            this.subscribed = false;
            this.follow();
        };
        window.setInterval(() => this.showOnWaterfall(), SPOTS_REDRAW_MS);
    }
    // The Propagation window opened: the cluster may be asked for the solar
    // figures (at most hourly for the station; the cluster process decides, D63).
    querySolar() {
        void this.connection.request("cluster_query_solar");
    }
    // Another window wants the feed (true) or no longer (false).
    want(who, on) {
        if (on)
            this.wanters.add(who);
        else
            this.wanters.delete(who);
        this.follow();
    }
    // Check boxes for each band or mode; the choice is kept on the account.
    filters(id, names, chosen) {
        const box = el(id);
        for (const name of names) {
            const label = document.createElement("label");
            const input = document.createElement("input");
            input.type = "checkbox";
            input.checked = chosen.includes(name);
            input.addEventListener("change", () => {
                const set = new Set(chosen);
                if (input.checked)
                    set.add(name);
                else
                    set.delete(name);
                chosen.splice(0, chosen.length, ...names.filter((n) => set.has(n)));
                this.keep();
                this.render();
                this.showOnWaterfall();
            });
            label.append(input, ` ${name}`);
            box.append(label);
        }
    }
    keep() {
        saveSetting(CLUSTER_KEY, JSON.stringify({ ...this.stored, known: [...SPOT_MODES] }));
    }
    setOpen(open) {
        this.box.hidden = !open;
        this.openButton.classList.toggle("active", open);
        this.follow();
        if (open) {
            this.render();
            if (this.admin)
                void this.loadConfig();
        }
    }
    // Spots are asked for while the window is open or "spots" or "alert" is checked.
    follow() {
        const wanted = !this.box.hidden || this.stored.show || this.stored.alert || this.wanters.size > 0;
        if (wanted && !this.subscribed) {
            this.subscribed = true;
            void this.connection.request("cluster_subscribe").then((answer) => {
                if (answer.ok !== true) {
                    this.subscribed = false;
                    this.state.textContent = String(answer.message ?? answer.error);
                    return;
                }
                this.spots = Array.isArray(answer.spots) ? answer.spots : [];
                this.solar = typeof answer.solar === "object" && answer.solar !== null ? answer.solar : null;
                this.solarHistory = Array.isArray(answer.solar_history) ? answer.solar_history : [];
                this.showStatus(answer.status);
                this.onSolar();
                this.render();
                this.showOnWaterfall();
            });
        }
        else if (!wanted && this.subscribed) {
            this.subscribed = false;
            void this.connection.request("cluster_unsubscribe");
            this.spots = [];
            this.showOnWaterfall();
        }
    }
    onEvent(message) {
        if (message.event === "cluster_spot" && typeof message.spot === "object" && message.spot !== null) {
            this.spots.push(message.spot);
            const oldest = Date.now() - SPOTS_KEPT_MS;
            while (this.spots.length > SPOTS_KEPT || (this.spots.length > 0 && this.spots[0].received_ms < oldest))
                this.spots.shift();
            if (this.stored.alert)
                this.alertFor(message.spot);
            this.drawSpots();
        }
        else if (message.event === "cluster_status") {
            this.showStatus(message);
            this.onSolar();
        }
        else if (message.event === "cluster_solar" && typeof message.solar === "object" && message.solar !== null) {
            this.solar = message.solar;
            if (Array.isArray(message.history))
                this.solarHistory = message.history;
            this.onSolar();
        }
    }
    showStatus(status) {
        const s = status;
        this.statusText = s === null || typeof s !== "object" ? "" : `${String(s.state ?? "")}: ${String(s.message ?? "")}`;
        this.state.textContent = this.statusText;
    }
    // A spot that has just come (not one of the list sent on subscribing).
    alertFor(spot) {
        const same = this.spots.filter((s) => s.dx === spot.dx);
        const hints = modeHints(same);
        const modeOf = (s) => this.modeOf(s, hints);
        if (this.shown(spot, modeOf(spot)) && newOnList(spot, same, modeOf))
            this.alert.ring();
    }
    modeOf(spot, hints = modeHints(this.spots)) {
        return spotMode(spot, this.view.planSegments, this.dials, hints);
    }
    // A spot of unknown mode ("?") shows with CW or with SSB ticked.
    shown(spot, mode) {
        const band = spotBand(spot.freq_khz);
        if (band === null || !this.stored.bands.includes(band))
            return false;
        if (mode === "?")
            return this.stored.modes.includes("CW") || this.stored.modes.includes("SSB");
        return this.stored.modes.includes(mode);
    }
    render() {
        if (this.box.hidden)
            return;
        const rows = [];
        const hints = modeHints(this.spots);
        for (let i = this.spots.length - 1; i >= 0 && rows.length < CLUSTER_ROWS; i--) {
            const spot = this.spots[i];
            const mode = this.modeOf(spot, hints);
            if (!this.shown(spot, mode))
                continue;
            const tr = document.createElement("tr");
            // Text only (AGENTS.md section 10): nothing from the cluster becomes HTML.
            const cells = [spot.utc, spot.freq_khz.toFixed(1), spot.dx, "", mode, spot.spotter, spot.comment];
            cells.forEach((text, index) => {
                const td = index === 3 ? countryCell(spot.dx) : document.createElement("td");
                if (index === 3) {
                    // Roughly where, from the call (owner's choice 2026-12-09).
                    const guess = approxPlace(spot.dx);
                    if (guess !== null && guess.area !== td.textContent)
                        td.title = `${td.title ? `${td.title}; ` : ""}approx. ${guess.area}`;
                }
                if (index !== 3)
                    td.textContent = text;
                if (index === 2)
                    td.className = "cluster-dx";
                tr.append(td);
            });
            tr.title = `Click: tune the radio to ${spot.dx} (${mode})`;
            tr.addEventListener("click", () => this.tune(spot));
            rows.push(tr);
        }
        this.rows.replaceChildren(...rows);
    }
    showOnWaterfall() {
        if (!this.stored.show) {
            this.view.setSpots([]);
            return;
        }
        const hints = modeHints(this.spots);
        const marks = recentSpots(this.spots, Date.now(), SPOTS_ON_WATERFALL_MS)
            .filter((spot) => this.shown(spot, this.modeOf(spot, hints)))
            .map((spot) => ({
            hz: Math.round(spot.freq_khz * 1000),
            text: spot.dx,
            title: [
                `${spot.dx} — ${countryOf(spot.dx) ?? "country unknown"}`,
                `${spot.freq_khz.toFixed(1)} kHz ${this.modeOf(spot, hints)}, ${spot.utc} UTC, de ${spot.spotter}`,
                spot.comment,
            ]
                .filter((line) => line !== "")
                .join("\n"),
            spot,
        }));
        this.view.setSpots(marks);
    }
    // The radio to the spot (control permission; no transmission follows). An
    // FT8/FT4, RTTY, PSK, CW or SSTV spot also opens its window with reception
    // (owner's requests 2026-11-26, 2026-11-27 and 2026-12-25). The window first: opening it closes the others, and
    // a closing FT8/FT4 window gives the radio back its frequency from before.
    tune(spot) {
        // A band scan running: one question first; on "go on" the spot does nothing.
        if (this.scanRunning() && !openingModeWindow("spot"))
            return;
        const mode = this.modeOf(spot);
        if (mode === "PSK" && (this.radio.transmitting || this.psk.transmitting)) {
            errorBox.show("DX cluster: a PSK spot tunes nothing while transmitting");
            return;
        }
        // A paused page only tunes: the sound and the decoding are on another device,
        // and reception here would end the pause (owner's decision 2026-12-27).
        if (this.paused()) {
            this.tuneRadio(spot, mode, mode !== "SSB" && mode !== "?");
            return;
        }
        const band = spotBand(spot.freq_khz);
        if ((mode === "FT8" || mode === "FT4") && band !== null && band in DIAL_HZ[mode]) {
            this.digital.openFor(mode, band); // it tunes to the calling frequency itself
            return;
        }
        if (mode === "RTTY")
            void this.rtty.open();
        if (mode === "PSK")
            void this.psk.openAt(spotPskSpeed(spot.comment));
        if (mode === "CW")
            void this.cw.open(); // as RTTY (owner's request 2026-11-27)
        if (mode === "SSTV")
            void this.sstv.open();
        // An SSB spot: the decoding window open closes, with its decoding (owner's
        // request 2026-11-27); a running band scan asks first ("go on": no tuning).
        if ((mode === "SSB" || mode === "?") && !openingModeWindow("ssb"))
            return;
        this.tuneRadio(spot, mode, mode === "WSPR" || mode === "FT2" || mode === "DIGI");
    }
    // `unkept`: the mode is not remembered as the band's voice mode.
    tuneRadio(spot, mode, unkept) {
        const target = tuneFor(spot, mode, this.dials, this.rtty.markHz, this.psk.toneHz);
        // The frequency first: the radio reports the mode with the frequency it is
        // on, and a mode sent first was remembered for the band left behind.
        this.radio.tuneTo(target.hz, true);
        if (unkept)
            this.radio.keepModeUnremembered(target.mode);
        if (target.mode !== this.radio.intendedMode)
            this.radio.requestMode(target.mode);
    }
    async loadConfig() {
        const answer = await this.connection.request("cluster_config");
        if (answer.ok !== true)
            return;
        el("cluster-host").value = typeof answer.host === "string" ? answer.host : "";
        el("cluster-port").value = typeof answer.port === "number" ? String(answer.port) : "";
        el("cluster-call").value = typeof answer.call === "string" ? answer.call : "";
        this.showStatus(answer.status);
    }
    async setCluster(on) {
        const fields = on
            ? {
                host: el("cluster-host").value.trim(),
                port: Number(el("cluster-port").value),
                call: el("cluster-call").value.trim().toUpperCase(),
            }
            : { host: null };
        if (on && fields.host === "") {
            errorBox.show("DX cluster: type the cluster's host first");
            return;
        }
        const answer = await this.connection.request("cluster_set", fields);
        if (answer.ok !== true)
            errorBox.show(`DX cluster: ${String(answer.message ?? answer.error)}`);
        else if (!on)
            el("cluster-host").value = "";
    }
}
const MAP_WIDTH = 720; // the map's own pixels (equirectangular, 2 per degree)
const MAP_HEIGHT = 360;
const NIGHT_GRID = 4; // one darkness value per 4 x 4 map pixels, smoothed when drawn
const MAP_REDRAW_MS = 60000;
const MAP_TIP_MAX = 8; // stations in the map's bubble; then "+N more"
// The band estimate is worked out when the window opens, when a solar report
// comes in, and every minute (owner's request 2026-11-30: with 30 min, 160 and
// 80 m stayed "good" for up to half an hour after sunrise); the other rows
// follow the spots and the scan.
const ESTIMATE_EVERY_MS = 60000;
// The FT8 band scan (D64 point 9; owner's decisions 2026-11-27): started only by
// its button in the Propagation window, on the bands chosen in its dialog. The
// preamp and the attenuator are off for the whole scan; on each band the radio goes to the FT8
// calling frequency in U-D and one to four full 15 s periods (chosen in the
// dialog, four by default) are decoded (from the
// audio before any processing, as the FT8 window). The stations heard go on
// the window's map. At the end, or when stopped, the frequency, the mode and
// PRE/ATT from before come back (the frequency first, #40). Another decoding
// window, a spot or any change of a radio setting asks whether to stop; PTT
// and audio that stops flowing (a sleeping phone) stop it; a hidden page goes
// on. Nothing transmits. The results stay until the next scan, at most three
// hours (in this browser).
const SCAN_RF_GAIN = 50; // % during the FT8 and beacon scans (owner's decision 2026-12-09)
const SCAN_PERIODS_MAX = 4; // 15 s periods on a band: 1 to this many, the operator's choice (2026-12-07)
const SCAN_PERIODS_KEY = "ft8scan.periods"; // kept on the account
const SCAN_TUNE_WAIT_MS = 5000; // a reading of the old frequency may come this long after tuning
const SCAN_CONFIRM_MS = 15000; // for the radio to report the new frequency; else the scan ends
const SCAN_AUDIO_DELAY_MS = 1000; // older audio may still be from the band before
const SCAN_STORE_KEY = "remoteg90ctl.ft8BandScan"; // localStorage: this browser
const SCAN_BANDS_KEY = "ft8scan.bands"; // the bands chosen, kept on the account
const SCAN_DEPTH = 2;
const SCAN_STALL_MS = 10000; // no audio this long: the scan ends
// A scan started while another one runs stops that one: it then brings back
// what that one had to, not the settings of that scan (the radio may not have
// reported the ones put back yet).
let lastPutBack = null;
// Puts the radio back after a scan, after a broken connection too (put-back.ts).
function installPutBack(connection, radio) {
    const putBack = new PutBack(async () => {
        const answer = await connection.request("get_frequency");
        return answer.ok === true && typeof answer.hz === "number" ? answer.hz : null;
    }, (before) => {
        if (before.hz !== null)
            radio.tuneTo(before.hz, before.mode !== null);
        if (before.mode !== null)
            radio.requestMode(before.mode); // review 2026-11-30, B3
        if (before.frontEnd !== "")
            radio.send("set_front_end", { state: before.frontEnd });
        radio.send("set_rf_gain", { percent: before.rfGain });
    }, (text) => errorBox.show(text, "info"));
    const opened = connection.onOpen;
    connection.onOpen = () => {
        opened();
        putBack.connected();
    };
    const closed = connection.onClose;
    connection.onClose = () => {
        closed();
        putBack.disconnected();
    };
    connection.eventHandlers.push((message) => {
        if (message.event === "radio_settings_restored")
            putBack.settingsRestored();
    });
    return putBack;
}
const FT8_SCAN = {
    name: "FT8 band scan",
    window: "scan",
    unit: "period",
    dials: DIAL_HZ.FT8,
    max: SCAN_PERIODS_MAX,
    usual: SCAN_PERIODS_MAX,
    lengthMs: CYCLE_MS.FT8,
    decodeAtMs: DECODE_AT_MS.FT8,
    lateMs: 0,
    worker: "/static/ft8-worker.js",
    request: (cycle) => ({ mode: "FT8", startMs: cycle.startMs, samples: cycle.samples, sampleRate: 48000, depth: SCAN_DEPTH }),
    heard: (answer) => (answer.decodes ?? []).flatMap((d) => {
        const heard = heardFrom(d.msg, sender(d.msg));
        return heard === null ? [] : [{ ...heard, snr: d.snr }];
    }),
    lingerMs: 4000,
    store: SCAN_STORE_KEY,
    bandsKey: SCAN_BANDS_KEY,
    unitsKey: SCAN_PERIODS_KEY,
};
// The WSPR band scan (D64 point 13, D77; owner's decisions 2026-12-09 and
// 2026-12-27): 2-minute slots, 1 to 5 on a band. A slot goes to the decoder
// 114 s in and the radio to the next band in the 6 s left (the signals are
// over), so no slot is lost; one the radio reached a little late still counts.
const WSPR_SCAN = {
    name: "WSPR band scan",
    window: "wspr-scan",
    unit: "slot",
    dials: WSPR_DIAL_HZ,
    max: 5,
    usual: 3,
    lengthMs: WSPR_SLOT_MS,
    decodeAtMs: WSPR_DECODE_AT_MS,
    lateMs: WSPR_LATE_MS,
    worker: "/static/wspr-worker.js",
    request: (cycle) => ({ startMs: cycle.startMs, samples: cycle.samples, sampleRate: 48000 }),
    heard: (answer) => heardWspr(answer.decodes ?? []),
    lingerMs: 120000, // the decoder may take a minute, on a phone longer
    store: "remoteg90ctl.wsprScan",
    bandsKey: "wsprscan.bands",
    unitsKey: "wsprscan.slots",
};
class BandScan {
    constructor(kind, radio, listening, putBack) {
        this.kind = kind;
        this.radio = radio;
        this.listening = listening;
        this.putBack = putBack;
        this.running = false;
        this.bands = [];
        this.index = 0;
        this.periods = 0;
        this.stations = new Map();
        this.savedAt = null; // when the results shown were made
        // Why the last scan ended before its last band (shown with the results).
        this.stoppedWhy = null;
        this.onChange = () => { };
        this.before = null;
        this.collector = null;
        this.worker = null;
        this.dial = null; // the band's calling frequency, once tuned
        this.countFrom = Infinity; // UTC ms: cycles from here on count
        this.lastClock = 0; // UTC ms of the newest clock frame
        this.bandOf = new Map(); // cycle start -> band, for the decodes
        this.confirmTuned = () => { }; // looks whether the radio is on the band
        this.closeWorker = null; // while the last decodes are awaited
        this.asking = false;
        this.starting = false; // listening starting for a new scan
        this.tunedAt = 0; // performance.now() of the scan's own tuning
        this.lastAudio = 0; // performance.now() of the last audio frame
        this.wanted = kind.usual;
        const kept = (() => {
            try {
                return keptScan(localStorage.getItem(kind.store), Date.now());
            }
            catch {
                return null;
            }
        })();
        if (kept !== null) {
            this.savedAt = kept.at;
            this.bands = kept.bands;
            for (const station of kept.stations)
                addHeard(this.stations, station);
        }
        // Another decoding window: ask first; "continue" keeps it closed.
        modeWindows.set(kind.window, () => {
            if (!this.running)
                return true;
            if (!this.confirmStop("another decoding window is opening"))
                return false;
            this.stop("another decoding window opened");
            return true;
        });
        // A frequency change not made by the scan: ask; "continue" tunes back.
        // The listeners run before the page notes the new frequency: look once it has.
        radio.retuneListeners.push(() => window.setTimeout(() => this.retuned(), 0));
        // PTT, an automatic call: the scan stops and the radio goes back, and
        // nothing is transmitted (scanGate, owner's decision 2026-11-30).
        const gate = { running: scanGate.running, stopForTx: scanGate.stopForTx };
        scanGate.running = () => this.running || gate.running();
        scanGate.stopForTx = (why) => {
            if (!this.running) {
                gate.stopForTx(why);
                return;
            }
            this.stop(why);
            errorBox.show(`${kind.name} stopped (${why}); the radio is back as before the scan. Nothing was transmitted: press again to transmit.`);
        };
        // A page closed or reloaded during the scan: try to put the radio back
        // (review 2026-11-30, B6; it may not reach the server).
        window.addEventListener("pagehide", () => this.stop("the page was closed"));
        // No mode is remembered for a band while the scan runs (as FT8/FT4).
        const before = radio.digitalActive;
        radio.digitalActive = () => before() || this.running;
    }
    // The radio's frequency changed: by the scan itself, or by someone else (the
    // radio's knob, another program). Then ask; "go on" tunes back to the band.
    retuned() {
        const dial = this.dial;
        if (!this.running || dial === null || this.radio.frequencyHz === dial || this.asking)
            return;
        // A reading of the old frequency may still come in just after tuning:
        // look again once that time is over, so that a real change is not missed
        // (review 2026-11-30, B12).
        const since = performance.now() - this.tunedAt;
        if (since < SCAN_TUNE_WAIT_MS) {
            window.setTimeout(() => this.retuned(), SCAN_TUNE_WAIT_MS - since + 50);
            return;
        }
        if (this.confirmStop("the frequency was changed"))
            this.stop("the frequency was changed");
        else
            this.tune();
    }
    // A request to the radio from the page: while the scan runs, a change of a
    // setting asks first. Stop: the settings from before come back, then the
    // change goes out. Go on: the change is not sent.
    allows(type) {
        if (!this.running || this.asking || !(type.startsWith("set_") || type === "atu_tune"))
            return true;
        // A tuning transmits: it only stops the scan (owner's decision 2026-11-30).
        if (type === "atu_tune") {
            scanGate.stopForTx("antenna tuning");
            return false;
        }
        if (!this.confirmStop("a radio setting is being changed")) {
            this.tunedAt = performance.now(); // the page may show the change for a moment
            return false;
        }
        this.stop(`a radio setting was changed (${type})`);
        return true;
    }
    get chosenBands() {
        try {
            const saved = JSON.parse(loadSetting(this.kind.bandsKey) ?? "null");
            if (Array.isArray(saved))
                return saved.filter((b) => typeof b === "string" && b in this.kind.dials);
        }
        catch {
            // the default below
        }
        return Object.keys(this.kind.dials);
    }
    // The periods (slots) on a band chosen last time.
    get chosenPeriods() {
        const saved = Number(loadSetting(this.kind.unitsKey) ?? "");
        return Number.isInteger(saved) && saved >= 1 && saved <= this.kind.max ? saved : this.kind.usual;
    }
    // From the dialog's Start (a click: listening may start).
    async start(bands, periods) {
        if (this.running || this.starting || bands.length === 0)
            return;
        if (!Number.isInteger(periods) || periods < 1 || periods > this.kind.max)
            return;
        saveSetting(this.kind.bandsKey, JSON.stringify(bands));
        saveSetting(this.kind.unitsKey, String(periods));
        if (this.listening === null) {
            errorBox.show(`${this.kind.name}: receive audio does not work in this browser`);
            return;
        }
        // PRE/ATT must be known, to be put back after the scan (review 2026-11-30, B6).
        if (this.radio.frontEndState === "") {
            this.radio.send("get_front_end");
            errorBox.show(`${this.kind.name}: the radio's PRE/ATT is not known yet; try again in a moment`);
            return;
        }
        // So must RF gain (owner's decision 2026-12-09: the scans set it to 50 %).
        const rfGain = this.radio.rfGainPercent;
        if (rfGain === null) {
            this.radio.send("get_rf_gain");
            errorBox.show(`${this.kind.name}: the radio's RF gain is not known yet; try again in a moment`);
            return;
        }
        // Not while the page transmits or calls (review 2026-11-30, B1).
        if (txGate.busy()) {
            errorBox.show(`${this.kind.name}: not while transmitting or calling; stop that first`);
            return;
        }
        const scanning = scanGate.running();
        if (!openingModeWindow(this.kind.window))
            return;
        const putBack = scanning ? lastPutBack : null;
        // One scan at a time, also while listening starts (review 2026-11-30, B5).
        this.starting = true;
        let listening;
        try {
            listening = await this.listening.ensureListening();
        }
        finally {
            this.starting = false;
        }
        if (!listening) {
            errorBox.show(`${this.kind.name}: listening could not start`);
            return;
        }
        if (this.running || txGate.busy())
            return;
        const audio = this.listening.audio;
        const notYet = this.putBack.take(); // the connection broke before the last scan's end
        this.before = putBack ?? notYet ?? { hz: this.radio.frequencyHz, mode: this.radio.intendedMode, frontEnd: this.radio.frontEndState, rfGain };
        this.closeWorker?.(); // of the scan before
        this.bandOf.clear();
        this.bands = bands;
        this.wanted = periods;
        this.stations.clear();
        this.savedAt = null;
        this.stoppedWhy = null;
        this.running = true;
        this.listening.setBitrateOverride(FT8_BITRATE);
        audio.setDigital(true);
        audio.onClock = (clock) => {
            this.lastClock = clock.utcMs;
            this.collector?.setClock(clock);
            this.confirmTuned(); // the timers of a hidden page are slow
        };
        audio.onPcm = (seq, samples) => {
            this.lastAudio = performance.now();
            this.collector?.push(seq, samples);
        };
        // A hidden page goes on while the audio flows; a sleeping phone or a lost
        // connection stops it, and the scan ends (owner's decision 2026-11-27).
        this.lastAudio = performance.now();
        this.stallTimer = window.setInterval(() => {
            if (this.running && performance.now() - this.lastAudio > SCAN_STALL_MS) {
                this.stop(`no receive audio for ${SCAN_STALL_MS / 1000} s`);
            }
        }, 1000);
        const worker = new Worker(this.kind.worker, { type: "module" });
        // Its decodes count for this scan only: after it ends (for a few seconds),
        // not in a new scan started meanwhile (review 2026-11-30, B11).
        worker.onmessage = (e) => {
            if (this.worker === worker || !this.running)
                this.decoded(e.data);
        };
        this.worker = worker;
        this.asking = true; // the scan's own change
        // No attenuator or preamp, RF gain 50 % (owner's decision 2026-12-09;
        // before, the attenuator was on).
        this.radio.send("set_front_end", { state: "off" });
        this.radio.send("set_rf_gain", { percent: SCAN_RF_GAIN });
        this.asking = false;
        this.goTo(0);
    }
    goTo(index) {
        if (!this.running)
            return;
        if (index >= this.bands.length) {
            this.finish();
            return;
        }
        this.index = index;
        this.tune();
    }
    // The band's frequency in U-D; cycles count once the radio is there.
    tune() {
        const dial = this.kind.dials[this.bands[this.index]];
        this.periods = 0;
        this.countFrom = Infinity;
        this.dial = dial;
        const collector = new CycleCollector("FT8", 48000, { cycleMs: this.kind.lengthMs, decodeAtMs: this.kind.decodeAtMs });
        collector.onCycle = (cycle) => this.cycle(cycle);
        this.collector = collector;
        this.asking = true; // our own retune is not the operator's
        this.tunedAt = performance.now();
        this.radio.tuneTo(dial, true);
        if (this.radio.intendedMode !== "U-D")
            this.radio.send("set_mode", { mode: "U-D" });
        this.asking = false;
        const since = performance.now();
        this.confirmTuned = () => {
            if (!this.running || this.dial !== dial || this.countFrom !== Infinity)
                return;
            // As the radio reported it, not as the page shows what it asked for.
            if (this.radio.reportedFrequencyHz === dial) {
                this.countFrom = this.lastClock + SCAN_AUDIO_DELAY_MS;
                this.onChange();
            }
            else if (performance.now() - since > SCAN_CONFIRM_MS) {
                this.stop(`the radio did not confirm ${(dial / 1e6).toFixed(4)} MHz in ${SCAN_CONFIRM_MS / 1000} s`);
            }
        };
        const wait = () => {
            this.confirmTuned();
            if (this.running && this.dial === dial && this.countFrom === Infinity)
                window.setTimeout(wait, 200);
        };
        wait();
        this.onChange();
    }
    cycle(cycle) {
        if (!this.running || cycle.startMs + this.kind.lateMs < this.countFrom || cycle.coverage < MIN_COVERAGE)
            return;
        this.bandOf.set(cycle.startMs, this.bands[this.index]);
        this.worker?.postMessage(this.kind.request(cycle), [cycle.samples.buffer]);
        this.periods++;
        this.onChange();
        if (this.periods >= this.wanted)
            this.goTo(this.index + 1);
    }
    decoded(answer) {
        const band = this.bandOf.get(answer.startMs);
        this.bandOf.delete(answer.startMs);
        if (band !== undefined) {
            for (const heard of this.kind.heard(answer)) {
                // Whole dB, as the FT8 list shows them (the decoder gives fractions).
                addHeard(this.stations, { ...heard, band, snr: Math.round(heard.snr), at: answer.startMs });
            }
            this.onChange();
        }
        if (!this.running && this.bandOf.size === 0)
            this.closeWorker?.();
    }
    confirmStop(why) {
        this.asking = true;
        const stop = window.confirm(`The ${this.kind.name} is running (${this.bands[this.index] ?? ""}, ${this.kind.unit} ${this.periods + 1}/${this.wanted}): ${why}.\n\n` +
            "OK: stop the scan (the radio goes back to the frequency, mode, PRE/ATT and RF gain from before).\nCancel: go on with the scan.");
        this.asking = false;
        return stop;
    }
    // The last band done: the results are kept; the radio as before.
    finish() {
        this.end();
    }
    stop(why) {
        if (!this.running)
            return;
        this.stoppedWhy = `${why}, on ${this.bands[this.index] ?? "?"}`;
        console.info(`${this.kind.name} stopped: ${this.stoppedWhy}`);
        this.end();
    }
    end() {
        this.running = false;
        window.clearInterval(this.stallTimer);
        const left = [this.dial, this.radio.reportedFrequencyHz];
        this.dial = null;
        this.collector = null;
        const audio = this.listening?.audio;
        if (audio !== undefined) {
            audio.onPcm = null;
            audio.onClock = () => { };
            audio.setDigital(false);
        }
        this.listening?.setBitrateOverride(null);
        // The decodes still under way come in for a while more.
        const worker = this.worker;
        this.worker = null;
        const close = () => {
            window.clearTimeout(timer);
            worker?.terminate();
            if (this.closeWorker !== close)
                return;
            this.closeWorker = null;
            this.bandOf.clear();
            this.save();
        };
        const timer = window.setTimeout(close, this.kind.lingerMs);
        this.closeWorker = close;
        const before = this.before;
        this.before = null;
        if (before !== null) {
            lastPutBack = before;
            this.putBack.put(before, left, this.kind.name);
        }
        this.save();
        if (this.bandOf.size === 0)
            close(); // nothing awaited
    }
    save() {
        this.savedAt = Date.now();
        try {
            localStorage.setItem(this.kind.store, JSON.stringify({ at: this.savedAt, bands: this.bands, stations: [...this.stations.values()] }));
        }
        catch {
            // the results stay on the page until it is closed
        }
        this.onChange();
    }
    progress() {
        if (!this.running) {
            if (this.savedAt === null)
                return "";
            const n = this.stations.size;
            const more = this.bandOf.size === 0 ? "" : `, decoding the last ${this.kind.unit}`;
            const stopped = this.stoppedWhy === null ? "" : ` (stopped: ${this.stoppedWhy})`;
            return `last scan ${new Date(this.savedAt).toISOString().slice(11, 16)} UTC: ${n} station${n === 1 ? "" : "s"} heard${more}${stopped}`;
        }
        const bandsLeft = this.bands.length - this.index - 1;
        let waiting = this.countFrom === Infinity || this.lastClock < this.countFrom ? ", tuning" : "";
        let left;
        if (this.kind === WSPR_SCAN) {
            const next = nextSlot(this.lastClock, this.countFrom);
            if (waiting === "" && this.lastClock < next)
                waiting = `, waiting for ${new Date(next).toISOString().slice(11, 16)} UTC`;
            left = (next - this.lastClock) / 1000 + wsprSeconds(bandsLeft, this.wanted, this.wanted - this.periods);
        }
        else {
            left = scanSeconds(bandsLeft, this.wanted, this.wanted - this.periods + (this.periods === 0 ? 1 : 0));
        }
        return `scanning ${this.bands[this.index]} (${this.index + 1}/${this.bands.length}), ${this.kind.unit} ${Math.min(this.periods + 1, this.wanted)}/${this.wanted}${waiting}; about ${Math.ceil(left / 60)} min left`;
    }
}
// The NCDXF/IARU beacon scan (decisions.md D64 point 10; owner's decisions
// 2026-12-07): started only by its button in the Propagation window. On each
// beacon band chosen the radio listens 1 kHz below the beacon in U-D, with the
// preamp and the attenuator off, for one full 3-minute cycle (all 18 beacons);
// each 10-second slot is measured (beacons.ts) and the beacons heard go on the
// window's map. It transmits nothing, and is stopped and put back as the FT8
// band scan is: by a transmission, another decoding window, a change of a
// radio setting (after a question), a closed page.
const BEACON_STORE_KEY = "remoteg90ctl.beaconScan"; // localStorage: this browser
const BEACON_BANDS_KEY = "beaconscan.bands"; // the bands chosen, kept on the account
const BEACON_SLOTS = BEACONS.length; // a full cycle
const MAP_ZOOM_MAX = 8;
const MAP_SOURCES = ["ft8", "wspr", "beacons", "spots"]; // what the map shows: the scans and the DX cluster, each with a checkbox
const MAP_SOURCES_KEY = "propagation.sources"; // those checked, kept on the account
const HEARD_MODES_KEY = "propagation.heardmodes"; // likewise, in the "Heard by" tab
const HEARD_BY_KEY = HEARD_BY_CONSENT_KEY; // the account agreed to connect (D70)
const HEARD_DRAW_MS = 2000;
const HEARD_LIST_MAX = 500;
const FIELD_OPACITY = 0.75; // of the FT8 SNR field where many stations were heard
const BEACON_MARK_STEP = 9; // map pixels between a beacon's band circles
const BEACON_SLOTS_MAX = BEACON_SLOTS + 6; // slots lost (audio gaps) are waited for this long
class BeaconScan {
    constructor(radio, listening, putBack) {
        this.radio = radio;
        this.listening = listening;
        this.putBack = putBack;
        this.running = false;
        this.bands = [];
        this.index = 0;
        this.slots = 0; // on this band
        this.heard = new Map(); // "band beacon" -> the result
        this.savedAt = null;
        this.stoppedWhy = null;
        this.onChange = () => { };
        this.before = null;
        this.collector = null;
        this.dial = null;
        this.countFrom = Infinity; // UTC ms: slots from here on count
        this.lastClock = 0;
        this.measured = new Set(); // beacons measured on this band
        this.asking = false;
        this.starting = false;
        this.tunedAt = 0;
        this.lastAudio = 0;
        const kept = (() => {
            try {
                return keptBeacons(localStorage.getItem(BEACON_STORE_KEY), Date.now());
            }
            catch {
                return null;
            }
        })();
        if (kept !== null) {
            this.savedAt = kept.at;
            this.bands = kept.bands;
            for (const h of kept.heard)
                this.heard.set(`${h.band} ${h.beacon}`, h);
        }
        // Another decoding window (or the FT8 band scan): ask first.
        modeWindows.set("beacons", () => {
            if (!this.running)
                return true;
            if (!this.confirmStop("another decoding window is opening"))
                return false;
            this.stop("another decoding window opened");
            return true;
        });
        radio.retuneListeners.push(() => window.setTimeout(() => this.retuned(), 0));
        // PTT, an automatic call, a tuning: the scan stops and the radio goes
        // back, and nothing is transmitted (as the FT8 band scan, scanGate).
        const gate = { running: scanGate.running, stopForTx: scanGate.stopForTx };
        scanGate.running = () => this.running || gate.running();
        scanGate.stopForTx = (why) => {
            if (!this.running) {
                gate.stopForTx(why);
                return;
            }
            this.stop(why);
            errorBox.show(`Beacon scan stopped (${why}); the radio is back as before the scan. Nothing was transmitted: press again to transmit.`);
        };
        window.addEventListener("pagehide", () => this.stop("the page was closed"));
        // No mode is remembered for a band while the scan runs.
        const before = radio.digitalActive;
        radio.digitalActive = () => before() || this.running;
    }
    retuned() {
        const dial = this.dial;
        if (!this.running || dial === null || this.radio.frequencyHz === dial || this.asking)
            return;
        const since = performance.now() - this.tunedAt;
        if (since < SCAN_TUNE_WAIT_MS) {
            window.setTimeout(() => this.retuned(), SCAN_TUNE_WAIT_MS - since + 50);
            return;
        }
        if (this.confirmStop("the frequency was changed"))
            this.stop("the frequency was changed");
        else
            this.tune();
    }
    // A request to the radio from the page while the scan runs: a change of a
    // setting asks first; a tuning (it transmits) only stops the scan.
    allows(type) {
        if (!this.running || this.asking || !(type.startsWith("set_") || type === "atu_tune"))
            return true;
        if (type === "atu_tune") {
            scanGate.stopForTx("antenna tuning");
            return false;
        }
        if (!this.confirmStop("a radio setting is being changed")) {
            this.tunedAt = performance.now();
            return false;
        }
        this.stop(`a radio setting was changed (${type})`);
        return true;
    }
    get chosenBands() {
        const all = BEACON_BANDS.map((b) => b.band);
        try {
            const saved = JSON.parse(loadSetting(BEACON_BANDS_KEY) ?? "null");
            if (Array.isArray(saved))
                return saved.filter((b) => typeof b === "string" && all.includes(b));
        }
        catch {
            // the default below
        }
        return all;
    }
    // From the dialog's Start (a click: listening may start).
    async start(bands) {
        if (this.running || this.starting || bands.length === 0)
            return;
        saveSetting(BEACON_BANDS_KEY, JSON.stringify(bands));
        if (this.listening === null) {
            errorBox.show("Beacon scan: receive audio does not work in this browser");
            return;
        }
        // PRE/ATT must be known, to be put back after the scan.
        if (this.radio.frontEndState === "") {
            this.radio.send("get_front_end");
            errorBox.show("Beacon scan: the radio's PRE/ATT is not known yet; try again in a moment");
            return;
        }
        // So must RF gain (owner's decision 2026-12-09: the scans set it to 50 %).
        const rfGain = this.radio.rfGainPercent;
        if (rfGain === null) {
            this.radio.send("get_rf_gain");
            errorBox.show("Beacon scan: the radio's RF gain is not known yet; try again in a moment");
            return;
        }
        if (txGate.busy()) {
            errorBox.show("Beacon scan: not while transmitting or calling; stop that first");
            return;
        }
        const scanning = scanGate.running();
        if (!openingModeWindow("beacons"))
            return;
        const putBack = scanning ? lastPutBack : null;
        this.starting = true;
        let listening;
        try {
            listening = await this.listening.ensureListening();
        }
        finally {
            this.starting = false;
        }
        if (!listening) {
            errorBox.show("Beacon scan: listening could not start");
            return;
        }
        if (this.running || txGate.busy() || scanGate.running())
            return;
        const audio = this.listening.audio;
        const notYet = this.putBack.take(); // the connection broke before the last scan's end
        this.before = putBack ?? notYet ?? { hz: this.radio.frequencyHz, mode: this.radio.intendedMode, frontEnd: this.radio.frontEndState, rfGain };
        this.bands = bands;
        this.heard.clear();
        this.savedAt = null;
        this.stoppedWhy = null;
        this.running = true;
        audio.onClock = (clock) => {
            this.lastClock = clock.utcMs;
            this.collector?.setClock(clock);
        };
        audio.onPcm = (seq, samples) => {
            this.lastAudio = performance.now();
            this.collector?.push(seq, samples);
        };
        this.lastAudio = performance.now();
        this.stallTimer = window.setInterval(() => {
            if (this.running && performance.now() - this.lastAudio > SCAN_STALL_MS) {
                this.stop(`no receive audio for ${SCAN_STALL_MS / 1000} s`);
            }
        }, 1000);
        this.asking = true; // the scan's own change
        this.radio.send("set_front_end", { state: "off" });
        this.radio.send("set_rf_gain", { percent: SCAN_RF_GAIN });
        this.asking = false;
        this.goTo(0);
    }
    goTo(index) {
        if (!this.running)
            return;
        if (index >= this.bands.length) {
            this.end();
            return;
        }
        this.index = index;
        this.tune();
    }
    // 1 kHz below the band's beacon frequency in U-D; slots count once the radio is there.
    tune() {
        const band = this.bands[this.index];
        const dial = (BEACON_BANDS.find((b) => b.band === band)?.hz ?? 0) - BEACON_TONE_HZ;
        this.slots = 0;
        this.measured.clear();
        this.countFrom = Infinity;
        this.dial = dial;
        const collector = new SlotCollector();
        collector.onSlot = (slot) => this.slot(band, slot);
        this.collector = collector;
        this.asking = true; // our own retune is not the operator's
        this.tunedAt = performance.now();
        this.radio.tuneTo(dial, true);
        if (this.radio.intendedMode !== "U-D")
            this.radio.send("set_mode", { mode: "U-D" });
        this.asking = false;
        const since = performance.now();
        const wait = () => {
            if (!this.running || this.dial !== dial)
                return;
            // As the radio reported it, not as the page shows what it asked for.
            if (this.radio.reportedFrequencyHz === dial) {
                this.countFrom = this.lastClock + SCAN_AUDIO_DELAY_MS;
                this.onChange();
                return;
            }
            if (performance.now() - since > SCAN_CONFIRM_MS) {
                this.stop(`the radio did not confirm ${(dial / 1e6).toFixed(4)} MHz in ${SCAN_CONFIRM_MS / 1000} s`);
                return;
            }
            window.setTimeout(wait, 200);
        };
        wait();
        this.onChange();
    }
    // One 10-second slot of the band: the beacon whose turn it was.
    slot(band, slot) {
        if (!this.running || band !== this.bands[this.index] || slot.startMs < this.countFrom)
            return;
        this.slots++;
        if (slot.coverage >= MIN_COVERAGE) {
            const beacon = beaconAt(band, slot.startMs);
            const result = measureSlot(slot.samples);
            const confirmed = callHeard(slot.samples, 48000, result, BEACONS[beacon].call);
            this.heard.set(`${band} ${beacon}`, { band, beacon, dashes: result.dashes, snrDb: result.snrDb, dashDb: result.dashDb, confirmed, at: slot.startMs });
            this.measured.add(beacon);
        }
        this.onChange();
        if (this.measured.size >= BEACON_SLOTS || this.slots >= BEACON_SLOTS_MAX)
            this.goTo(this.index + 1);
    }
    confirmStop(why) {
        this.asking = true;
        const stop = window.confirm(`The beacon scan is running (${this.bands[this.index] ?? ""}, slot ${Math.min(this.slots + 1, BEACON_SLOTS)}/${BEACON_SLOTS}): ${why}.\n\n` +
            "OK: stop the scan (the radio goes back to the frequency, mode, PRE/ATT and RF gain from before).\nCancel: go on with the scan.");
        this.asking = false;
        return stop;
    }
    stop(why) {
        if (!this.running)
            return;
        this.stoppedWhy = `${why}, on ${this.bands[this.index] ?? "?"}`;
        console.info(`Beacon scan stopped: ${this.stoppedWhy}`);
        this.end();
    }
    end() {
        this.running = false;
        window.clearInterval(this.stallTimer);
        const left = [this.dial, this.radio.reportedFrequencyHz];
        this.dial = null;
        this.collector = null;
        const audio = this.listening?.audio;
        if (audio !== undefined) {
            audio.onPcm = null;
            audio.onClock = () => { };
        }
        const before = this.before;
        this.before = null;
        if (before !== null) {
            lastPutBack = before;
            this.putBack.put(before, left, "Beacon scan");
        }
        this.savedAt = Date.now();
        try {
            localStorage.setItem(BEACON_STORE_KEY, JSON.stringify({ at: this.savedAt, bands: this.bands, heard: [...this.heard.values()] }));
        }
        catch {
            // the results stay on the page until it is closed
        }
        this.onChange();
    }
    progress() {
        if (!this.running) {
            if (this.savedAt === null)
                return "";
            const n = [...this.heard.values()].filter((h) => h.dashes > 0).length;
            const stopped = this.stoppedWhy === null ? "" : ` (stopped: ${this.stoppedWhy})`;
            return `last beacon scan ${new Date(this.savedAt).toISOString().slice(11, 16)} UTC: ${n} heard${stopped}`;
        }
        const left = (this.bands.length - this.index) * BEACON_SLOTS - Math.min(this.slots, BEACON_SLOTS);
        const waiting = this.countFrom === Infinity || this.lastClock < this.countFrom ? ", tuning" : "";
        return `beacons on ${this.bands[this.index]} (${this.index + 1}/${this.bands.length}), slot ${Math.min(this.slots + 1, BEACON_SLOTS)}/${BEACON_SLOTS}${waiting}; about ${Math.ceil((left * 10) / 60)} min left`;
    }
}
const BAND_COLOURS = {
    "160m": "#b48cff",
    "80m": "#7aa2ff",
    "60m": "#5bd6ff",
    "40m": "#4fe0a0",
    "30m": "#a6e35a",
    "20m": "#ffd166",
    "17m": "#ffab5e",
    "15m": "#ff7b6b",
    "12m": "#ff6fb1",
    "10m": "#e8eef6",
};
const SOLAR_KEEP_MS = 6 * 60 * 60 * 1000;
const BAND_SPOTS_MS = 30 * 60 * 1000; // owner's choice 2026-11-27
const SOLAR_SIGNS = { SFI: "☀", A: "◎", K: "ϟ" };
const SOLAR_TITLES = {
    SFI: "Solar flux index (10.7 cm): the higher, the higher the bands that open. Green 120+, yellow 80-119, red below 80",
    A: "A index: how unsettled the Earth's magnetic field was over the day. Green below 10, yellow 10-29, red 30+",
    K: "K index: the Earth's magnetic field over the last three hours, 0-9. Green 0-2, yellow 3-4, red 5+",
};
class PropagationWindow {
    constructor(cluster, locator, scan, wspr, beacons, mycall) {
        this.cluster = cluster;
        this.scan = scan;
        this.wspr = wspr;
        this.beacons = beacons;
        this.box = el("propagation");
        this.openButton = el("propagation-open");
        this.solarLine = el("propagation-solar");
        this.warnings = el("propagation-warnings");
        this.clock = el("propagation-clock");
        this.map = el("propagation-map");
        this.landRings = null; // parsed once: lon, lat… degrees
        // The map's view (owner's request 2026-12-09): zoom 1..MAP_ZOOM_MAX and the
        // top left corner of what is shown, in the whole map's own pixels.
        this.view = { z: 1, x0: 0, y0: 0 };
        this.pointers = new Map();
        this.dragMoved = false;
        this.scanList = el("scan-list");
        this.sourceBoxes = {
            ft8: el("map-ft8"),
            wspr: el("map-wspr"),
            beacons: el("map-beacons"),
            spots: el("map-spots"),
        };
        this.beaconButton = el("beacon-start");
        this.beaconState = el("beacon-state");
        this.beaconDialog = el("beacon-dialog");
        this.beaconBands = el("beacon-bands");
        this.mapBands = el("map-bands");
        // The band shown on the map (owner's request 2026-12-07); null: all.
        // Each tab keeps its own: the bands of the one are not those of the other.
        this.viewBands = { scans: null, heard: null };
        this.bandTable = el("prop-bands");
        this.bandsShownAt = 0;
        this.estimates = [];
        this.mapTip = el("propagation-map-tip");
        this.scanMapTitle = this.map.title;
        this.mapTitle = this.scanMapTitle;
        // "Heard by" (D70), in its own tab: there the map and the list show only the
        // stations that reported this one to PSK Reporter.
        this.heardTab = false; // that tab is open
        this.heardModes = new Map(); // the checkbox of each mode
        this.heard = []; // as last shown
        this.heardDrawnAt = 0;
        this.home = locatorCentre(locator);
        this.heardBy = new HeardBy(mycall);
        this.heardConsent = new HeardByConsent({ load: () => loadSetting(HEARD_BY_KEY), save: (value) => saveSetting(HEARD_BY_KEY, value) }, this.heardBy, { set: (on) => this.setHeardBy(on), ask: () => el("heard-dialog").showModal() });
        this.installHeardBy(mycall);
        this.map.width = MAP_WIDTH;
        this.map.height = MAP_HEIGHT;
        // The stations under the pointer in a bubble; on a phone a touch shows it
        // (owner's request 2026-11-30).
        let chosen = null;
        try {
            chosen = JSON.parse(loadSetting(MAP_SOURCES_KEY) ?? "null");
        }
        catch {
            // all of them
        }
        for (const source of MAP_SOURCES) {
            const box = this.sourceBoxes[source];
            box.checked = !Array.isArray(chosen) || chosen.includes(source);
            box.addEventListener("change", () => {
                saveSetting(MAP_SOURCES_KEY, JSON.stringify(MAP_SOURCES.filter((name) => this.shown(name))));
                this.hideMapTip();
                this.showMapBands();
                this.showWsprList(); // by the band chosen, which may have gone
                this.drawMap();
            });
        }
        // Zoom and drag (owner's request 2026-12-09): the wheel or two fingers
        // zoom, one finger or the mouse drags, a double click shows it whole; a
        // tap or a click without moving shows the bubble as before.
        this.map.addEventListener("wheel", (e) => {
            e.preventDefault();
            const at = this.canvasPoint(e.clientX, e.clientY);
            if (at !== null)
                this.zoomAt(e.deltaY < 0 ? 1.25 : 1 / 1.25, at.x, at.y);
        }, { passive: false });
        this.map.addEventListener("dblclick", () => this.setView(1, 0, 0));
        this.map.addEventListener("pointerdown", (e) => {
            this.map.setPointerCapture(e.pointerId);
            this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            this.dragMoved = false;
        });
        this.map.addEventListener("pointermove", (e) => {
            const last = this.pointers.get(e.pointerId);
            if (last === undefined) {
                if (e.pointerType === "mouse")
                    this.showMapTip(e); // hovering
                return;
            }
            const rect = this.map.getBoundingClientRect();
            const scale = Math.min(rect.width / MAP_WIDTH, rect.height / MAP_HEIGHT) || 1;
            if (this.pointers.size >= 2) {
                // Two fingers: zoom by the change of their distance, about their middle.
                const [a, b] = [...this.pointers.entries()];
                const other = a[0] === e.pointerId ? b[1] : a[1];
                const before = Math.hypot(last.x - other.x, last.y - other.y);
                const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
                const mid = this.canvasPoint((e.clientX + other.x) / 2, (e.clientY + other.y) / 2);
                if (before > 0 && mid !== null)
                    this.zoomAt(after / before, mid.x, mid.y);
                this.dragMoved = true;
            }
            else if (this.dragMoved || Math.hypot(e.clientX - last.x, e.clientY - last.y) > 4) {
                const { z, x0, y0 } = this.view;
                this.dragMoved = true;
                this.setView(z, x0 - (e.clientX - last.x) / scale / z, y0 - (e.clientY - last.y) / scale / z);
            }
            else {
                return; // not a drag yet: keep the start point
            }
            this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        });
        const release = (e) => {
            if (this.pointers.delete(e.pointerId) && !this.dragMoved && this.pointers.size === 0)
                this.showMapTip(e);
        };
        this.map.addEventListener("pointerup", release);
        this.map.addEventListener("pointercancel", (e) => this.pointers.delete(e.pointerId));
        this.map.addEventListener("pointerleave", (e) => {
            if (e.pointerType === "mouse" && this.pointers.size === 0)
                this.hideMapTip();
        });
        el("map-zoom-in").addEventListener("click", () => this.zoomAt(1.5, MAP_WIDTH / 2, MAP_HEIGHT / 2));
        el("map-zoom-out").addEventListener("click", () => this.zoomAt(1 / 1.5, MAP_WIDTH / 2, MAP_HEIGHT / 2));
        el("map-zoom-reset").addEventListener("click", () => this.setView(1, 0, 0));
        document.addEventListener("pointerdown", (e) => {
            if (e.target !== this.map)
                this.hideMapTip();
        });
        this.openButton.addEventListener("click", () => this.setOpen(this.box.hidden));
        el("propagation-close").addEventListener("click", () => this.setOpen(false));
        // A new solar report (or the first one after subscribing) is worked into
        // the estimate at once (owner's decision 2026-11-29).
        cluster.onSolar = () => {
            this.showSolar();
            if (this.box.hidden)
                return;
            this.estimate();
            this.showBands();
        };
        // The FT8 and WSPR band scans: the bands in a dialog, then Start (D64 points 9 and 13).
        this.installScan(scan, "scan", (bands, periods) => scanSeconds(bands, periods));
        this.installScan(wspr, "wspr", (bands, slots) => {
            const now = Date.now();
            return (nextSlot(now, now) - now) / 1000 + wsprSeconds(bands, slots);
        });
        // The NCDXF beacon scan: the beacon bands in a dialog, then Start (D64 point 10).
        this.beaconButton.addEventListener("click", () => {
            if (beacons.running) {
                beacons.stop("Stop scan");
                return;
            }
            const chosen = beacons.chosenBands;
            this.beaconBands.replaceChildren(...BEACON_BANDS.map(({ band, hz }) => {
                const label = document.createElement("label");
                const input = document.createElement("input");
                input.type = "checkbox";
                input.value = band;
                input.checked = chosen.includes(band);
                label.append(input, ` ${band} (${(hz / 1e6).toFixed(3)} MHz)`);
                return label;
            }));
            this.beaconDialog.showModal();
        });
        el("beacon-cancel").addEventListener("click", () => this.beaconDialog.close());
        el("beacon-go").addEventListener("click", () => {
            const bands = Array.from(this.beaconBands.querySelectorAll("input:checked")).map((i) => i.value);
            this.beaconDialog.close();
            if (bands.length === 0) {
                errorBox.show("Beacon scan: choose at least one band");
                return;
            }
            void beacons.start(bands);
        });
        beacons.onChange = () => this.showScan();
        cluster.onSpots = () => {
            // New spots come often: the table and the map at most every 5 s.
            if (!this.box.hidden && performance.now() - this.bandsShownAt > 5000) {
                this.showBands();
                this.showMapBands();
                this.drawMap();
            }
        };
        el("scan-legend").replaceChildren(...Object.keys(DIAL_HZ.FT8).map((band) => {
            const span = document.createElement("span");
            span.textContent = `■ ${band}`;
            span.style.color = BAND_COLOURS[band] ?? "";
            return span;
        }));
        this.showScan();
    }
    // A band scan's button and its dialog; `id` begins the names of their elements.
    installScan(scan, id, seconds) {
        const { name, unit, max, dials } = scan.kind;
        const dialog = el(`${id}-dialog`);
        const bandBoxes = el(`${id}-bands`);
        const units = el(`${id}-periods`);
        const go = el(`${id}-go`);
        const chosenBands = () => Array.from(bandBoxes.querySelectorAll("input:checked")).map((i) => i.value);
        const valid = (n) => Number.isInteger(n) && n >= 1 && n <= max;
        // How long what is chosen takes; Start only with something to scan.
        const showTime = () => {
            const bands = chosenBands().length;
            const n = Number(units.value);
            el(`${id}-time`).textContent =
                bands === 0
                    ? "nothing chosen"
                    : valid(n)
                        ? `about ${Math.ceil(seconds(bands, n) / 60)} min in all`
                        : `${unit}s on a band: 1 to ${max}`;
            go.disabled = bands === 0 || !valid(n);
        };
        el(`${id}-start`).addEventListener("click", () => {
            if (scan.running) {
                scan.stop("Stop scan");
                return;
            }
            const chosen = scan.chosenBands;
            bandBoxes.replaceChildren(...Object.keys(dials).map((band) => {
                const label = document.createElement("label");
                const input = document.createElement("input");
                input.type = "checkbox";
                input.value = band;
                input.checked = chosen.includes(band);
                label.append(input, ` ${band}`);
                return label;
            }));
            units.value = String(scan.chosenPeriods);
            showTime();
            dialog.showModal();
        });
        dialog.addEventListener("input", showTime);
        el(`${id}-cancel`).addEventListener("click", () => dialog.close());
        go.addEventListener("click", () => {
            const bands = chosenBands();
            dialog.close();
            if (bands.length === 0) {
                errorBox.show(`${name}: choose at least one band`);
                return;
            }
            const n = Number(units.value);
            if (!valid(n)) {
                errorBox.show(`${name}: ${unit}s on a band must be 1 to ${max}`);
                return;
            }
            void scan.start(bands, n);
        });
        scan.onChange = () => this.showScan();
    }
    setOpen(open) {
        // Closing during the scan stops it, after a warning (owner's decision 2026-11-27).
        for (const scan of [this.scan, this.wspr]) {
            if (open || !scan.running)
                continue;
            const where = `${scan.bands[scan.index]}, ${scan.kind.unit} ${Math.min(scan.periods + 1, scan.wanted)}/${scan.wanted}`;
            const ok = window.confirm(`The ${scan.kind.name} is running (band ${where}). Closing the window stops it, and the radio goes back to the frequency, mode, PRE/ATT and RF gain from before the scan. Close?`);
            if (!ok)
                return;
            scan.stop("the Propagation window was closed");
        }
        if (!open && this.beacons.running) {
            const ok = window.confirm(`The beacon scan is running (band ${this.beacons.bands[this.beacons.index]}). Closing the window stops it, and the radio goes back to the frequency, mode, PRE/ATT and RF gain from before the scan. Close?`);
            if (!ok)
                return;
            this.beacons.stop("the Propagation window was closed");
        }
        this.box.hidden = !open;
        this.openButton.classList.toggle("active", open);
        this.cluster.want("propagation", open);
        if (open)
            this.cluster.querySolar();
        window.clearInterval(this.clockTimer);
        window.clearInterval(this.mapTimer);
        window.clearInterval(this.estimateTimer);
        if (!open)
            return;
        this.showSolar();
        this.tick();
        if (this.heardTab)
            this.showHeardBy(); // reports came while the window was closed
        else
            this.drawMap();
        this.clockTimer = window.setInterval(() => this.tick(), 1000);
        this.estimate();
        this.showBands();
        this.estimateTimer = window.setInterval(() => {
            this.estimate();
            this.showBands();
        }, ESTIMATE_EVERY_MS);
        this.mapTimer = window.setInterval(() => {
            if (this.heardTab)
                this.showHeardBy(); // old reports go
            else
                this.drawMap();
            this.showSolar(); // a report older than six hours goes
            this.showBands();
        }, MAP_REDRAW_MS);
    }
    tick() {
        this.clock.textContent = `${new Date().toISOString().slice(11, 19)} UTC`;
        if (this.wspr.running)
            this.showScanState(this.wspr, "wspr", "Scan WSPR"); // its slots are long
    }
    // ---- Heard by (D70; owner's decision 2026-12-14)
    // FT8/FT4 or JS8 decoding started or stopped: "Heard by" goes on and off
    // with it, with the account's consent (owner's decisions 2026-12-15 and
    // 2026-12-29, D70).
    followDecoding(decoding, on) {
        this.heardConsent.follow(decoding, on);
    }
    get viewBand() {
        return this.viewBands[this.heardTab ? "heard" : "scans"];
    }
    set viewBand(band) {
        this.viewBands[this.heardTab ? "heard" : "scans"] = band;
    }
    installHeardBy(mycall) {
        el("prop-tab-scans").addEventListener("click", () => this.openTab(false));
        el("prop-tab-heard").addEventListener("click", () => this.openTab(true));
        const hidden = hiddenModes(loadSetting(HEARD_MODES_KEY));
        for (const mode of HEARD_MODES) {
            const label = document.createElement("label");
            const input = document.createElement("input");
            input.type = "checkbox";
            input.checked = !hidden.has(mode);
            input.addEventListener("change", () => {
                saveSetting(HEARD_MODES_KEY, JSON.stringify({ hidden: HEARD_MODES.filter((name) => this.heardModes.get(name)?.checked === false) }));
                this.hideMapTip();
                this.showHeardBy();
            });
            label.append(input, ` ${mode}`);
            el("heard-modes").append(label);
            this.heardModes.set(mode, input);
        }
        this.showHeardState();
        const dialog = el("heard-dialog");
        el("heard-call").textContent = mycall;
        el("heard-credit").textContent = CREDIT;
        const withdraw = el("heard-withdraw");
        const showWithdraw = () => void (withdraw.hidden = !this.heardConsent.given);
        showWithdraw();
        el("heard-start").addEventListener("click", () => this.heardConsent.press());
        el("heard-cancel").addEventListener("click", () => dialog.close());
        el("heard-go").addEventListener("click", () => {
            dialog.close();
            this.heardConsent.agree();
            showWithdraw();
        });
        withdraw.addEventListener("click", () => {
            this.heardConsent.withdraw();
            void sendSettings(); // at once: closing the page now must not bring it back
            showWithdraw();
        });
        // Reports come in bursts: drawn at most every two seconds.
        let waiting;
        this.heardBy.onChange = () => {
            this.showHeardState();
            // With the window closed, or its other tab open, the reports are only
            // collected (owner's decision 2026-12-14).
            if (waiting !== undefined || !this.heardBy.on || !this.heardTab || this.box.hidden)
                return;
            waiting = window.setTimeout(() => {
                waiting = undefined;
                if (this.heardBy.on && this.heardTab && !this.box.hidden)
                    this.showHeardBy();
            }, Math.max(0, HEARD_DRAW_MS - (performance.now() - this.heardDrawnAt)));
        };
    }
    setHeardBy(on) {
        if (on === this.heardBy.on)
            return;
        if (on)
            this.heardBy.start();
        else
            this.heardBy.stop();
        const button = el("heard-start");
        button.textContent = on ? "Disconnect" : "Connect";
        button.classList.toggle("active", on);
        if (this.heardTab)
            this.showHeardBy();
        else
            this.showHeardState();
    }
    // The tabs (owner's request 2026-12-29): the scans and the spots, or who
    // heard this station. One map, which shows what is of the open tab.
    openTab(heard) {
        if (heard === this.heardTab)
            return;
        this.heardTab = heard;
        this.box.classList.toggle("heard-by", heard);
        el("prop-tab-scans").setAttribute("aria-pressed", String(!heard));
        el("prop-tab-heard").setAttribute("aria-pressed", String(heard));
        this.mapTitle = heard ? "The stations that reported your digital signals in the last 12 minutes, at the middle of their locator square. The colours around them, with one band shown: how strong they heard you" : this.scanMapTitle;
        this.hideMapTip();
        if (heard)
            this.showHeardBy();
        else
            this.showScan();
    }
    showHeardState() {
        const { on, state } = this.heardBy;
        const n = new Set(this.heard.map((h) => h.call)).size;
        const far = this.home === null ? null : this.heard.reduce((km, h) => Math.max(km, this.heardKm(h) ?? 0), 0);
        el("heard-state").textContent =
            !on ? "off: not connected" : state !== "connected" ? state : n === 0 ? "connected; nobody yet in the modes checked: receivers report about every 5 minutes" : `${n} station${n === 1 ? "" : "s"} in the last 12 min${far === null ? "" : `, the farthest ${Math.round(far)} km`}`;
    }
    heardKm(h) {
        const at = locatorCentre(h.grid);
        return at === null || this.home === null ? null : distanceKm(this.home, at);
    }
    showHeardBy() {
        this.heardDrawnAt = performance.now();
        this.heard = this.heardBy.stations.list(Date.now(), (mode) => this.heardModes.get(mode)?.checked ?? true);
        this.showHeardState();
        this.showMapBands();
        this.showHeardList();
        this.drawMap();
    }
    showHeardList() {
        const shown = this.heard.filter((h) => this.shows(h.band)).sort((a, b) => (this.heardKm(b) ?? 0) - (this.heardKm(a) ?? 0) || a.call.localeCompare(b.call));
        el("heard-list").replaceChildren(...shown.slice(0, HEARD_LIST_MAX).map((h) => {
            const tr = document.createElement("tr");
            const cell = (text) => {
                const td = document.createElement("td");
                td.textContent = text;
                return td;
            };
            const km = this.heardKm(h);
            const band = cell(h.band);
            band.style.color = BAND_COLOURS[h.band] ?? "";
            tr.append(cell(h.call), countryCell(h.call.split("-")[0]), cell(h.grid), cell(km === null ? "" : String(Math.round(km))), band, cell(h.mode), cell(signedDb(h.snr)), cell(new Date(h.at).toISOString().slice(11, 16)));
            return tr;
        }));
    }
    // The stations on the map: those that heard this one, or those the scan heard.
    mapStations() {
        return this.heardTab ? this.heard : this.shown("ft8") ? this.scan.stations.values() : [];
    }
    // Whether a scan's results, or the spots, are on the map: its checkbox (owner's requests 2026-12-27).
    shown(source) {
        return this.sourceBoxes[source].checked;
    }
    // What the beacon scan heard or missed, while it is on the map.
    beaconResults() {
        return this.heardTab || !this.shown("beacons") ? [] : [...this.beacons.heard.values()];
    }
    // The field's points on a band. "Heard by": the SNR as reported. The scans
    // shown, together: how strong a 20 W station there would be (fieldPoint),
    // one band at a time (owner's decisions 2026-12-27).
    fieldPoints(band) {
        const now = Date.now();
        const points = [];
        const add = (st, dbm, trust) => {
            const at = st.band === band ? this.placeOf(st) : null;
            if (at === null)
                return;
            // A place guessed from the callsign weighs half (owner's choice 2026-12-09).
            const weight = at.approx === null ? 1 : 0.5;
            points.push(dbm === null ? { lat: at.lat, lon: at.lon, snr: st.snr, weight } : fieldPoint(at, st.snr, dbm, weight, trust, now - st.at));
        };
        for (const st of this.mapStations())
            add(st, this.heardTab ? null : FT8_DBM, 0.5);
        for (const st of this.wsprStations())
            add(st, st.dbm ?? null, 1);
        for (const h of this.beaconResults()) {
            // One not heard may be off the air; one whose callsign was not read may be another signal.
            if (h.band !== band || h.dashes === 0 || !h.confirmed || h.snrDb === null)
                continue;
            const at = locatorCentre(BEACONS[h.beacon].grid);
            if (at !== null)
                points.push(fieldPoint(at, beaconSnr(h.snrDb), BEACON_DBM, 1, 1, now - h.at));
        }
        return points;
    }
    // Those the WSPR scan heard: with marks of their own.
    wsprStations() {
        return this.heardTab || !this.shown("wspr") ? [] : this.wspr.stations.values();
    }
    // The band whose field is drawn; with one band only, "all" is that band.
    fieldBand() {
        if (this.viewBand !== null || !this.heardTab)
            return this.viewBand;
        const bands = new Set(this.heard.map((h) => h.band));
        return bands.size === 1 ? [...bands][0] : null;
    }
    showScanState(scan, id, label) {
        const button = el(`${id}-start`);
        button.textContent = scan.running ? "Stop scan" : label;
        button.classList.toggle("active", scan.running);
        el(`${id}-state`).textContent = scan.progress();
    }
    // The whole result of the last WSPR scan, the farthest first.
    showWsprList() {
        const km = new Map();
        for (const st of this.wspr.stations.values()) {
            const at = this.home === null ? null : this.placeOf(st);
            km.set(st, at === null || this.home === null ? null : distanceKm(this.home, at));
        }
        const shown = [...km.keys()]
            .filter((st) => this.shows(st.band))
            .sort((a, b) => (km.get(b) ?? 0) - (km.get(a) ?? 0) || a.call.localeCompare(b.call));
        el("wspr-list-title").hidden = this.wspr.stations.size === 0;
        el("wspr-list-wrap").hidden = this.wspr.stations.size === 0;
        el("wspr-list").replaceChildren(...shown.map((st) => {
            const tr = document.createElement("tr");
            const cell = (text) => {
                const td = document.createElement("td");
                td.textContent = text;
                return td;
            };
            const away = km.get(st) ?? null;
            const band = cell(st.band);
            band.style.color = BAND_COLOURS[st.band] ?? "";
            // A distance to a place guessed from the callsign is marked.
            const far = away === null ? "" : `${st.grid === null ? "~" : ""}${Math.round(away)}`;
            tr.append(cell(st.call), countryCell(st.call), cell(st.grid ?? ""), cell(far), band, cell(st.dbm === undefined ? "" : dbmText(st.dbm)), cell(signedDb(st.snr)), cell(new Date(st.at).toISOString().slice(11, 16)));
            return tr;
        }));
    }
    // The scan's progress, the stations without a locator, and the map.
    showScan() {
        this.showScanState(this.scan, "scan", "Scan FT8 bands");
        this.showScanState(this.wspr, "wspr", "Scan WSPR");
        this.beaconButton.textContent = this.beacons.running ? "Stop scan" : "Scan beacons";
        this.beaconButton.classList.toggle("active", this.beacons.running);
        this.beaconState.textContent = this.beacons.progress();
        // Neither a locator nor a callsign that places the station (owner's
        // request 2026-12-09: the ones placed roughly are on the map now).
        const unplaced = [...this.scan.stations.values()].filter((st) => this.placeOf(st) === null);
        unplaced.sort((a, b) => a.band.localeCompare(b.band, undefined, { numeric: true }) || b.snr - a.snr);
        // The list holds only these; the others are on the map (owner's request 2026-11-30).
        el("scan-list-title").hidden = unplaced.length === 0;
        this.scanList.replaceChildren(...unplaced.map((st) => {
            const tr = document.createElement("tr");
            for (const text of [st.band, st.call]) {
                const td = document.createElement("td");
                td.textContent = text;
                tr.append(td);
            }
            tr.append(countryCell(st.call));
            const snr = document.createElement("td");
            snr.textContent = `${signedDb(st.snr)} dB`;
            tr.append(snr);
            tr.style.color = BAND_COLOURS[st.band] ?? "";
            return tr;
        }));
        this.showBeaconList();
        this.showMapBands();
        this.showWsprList();
        if (!this.box.hidden) {
            this.drawMap();
            this.showBands();
        }
    }
    // Where a scanned station is: its locator, or roughly from its callsign
    // (approx-place.ts, owner's request 2026-12-09; `approx` says what of).
    placeOf(st) {
        const at = st.grid === null ? null : locatorCentre(st.grid);
        if (at !== null)
            return { ...at, approx: null };
        const guess = approxPlace(st.call);
        return guess === null ? null : { lat: guess.lat, lon: guess.lon, approx: guess.area };
    }
    // The bands the scans shown covered, in the order of the band table.
    scannedBands() {
        const scanned = new Set([
            ...(this.shown("ft8") ? this.scan.bands : []),
            ...(this.shown("wspr") ? this.wspr.bands : []),
            ...this.beaconResults().map((h) => h.band),
        ]);
        return SPOT_BANDS.map(([name]) => name).filter((band) => scanned.has(band));
    }
    // The DX cluster's spots of the last 30 minutes with a place for the
    // spotted station (its callsign, roughly) and a band (owner's choice
    // 2026-12-09: a layer on the map).
    recentSpots() {
        if (!this.shown("spots"))
            return [];
        const now = Date.now();
        const out = [];
        for (const spot of this.cluster.allSpots) {
            if (now - spot.received_ms > BAND_SPOTS_MS)
                continue;
            const band = spotBand(spot.freq_khz);
            const at = band === null ? null : approxPlace(spot.dx);
            if (band !== null && at !== null)
                out.push({ spot, band, lat: at.lat, lon: at.lon, area: at.area });
        }
        return out;
    }
    // The bands the switch above the map offers: scanned, or spotted lately.
    mapBandNames() {
        if (this.heardTab) {
            const reported = new Set(this.heard.map((h) => h.band));
            return SPOT_BANDS.map(([name]) => name).filter((band) => reported.has(band));
        }
        const have = new Set([...this.scannedBands(), ...this.recentSpots().map((s) => s.band)]);
        return SPOT_BANDS.map(([name]) => name).filter((band) => have.has(band));
    }
    shows(band) {
        return this.viewBand === null || this.viewBand === band;
    }
    // The switch right above the map: one band or all (owner's choice 2026-12-07).
    showMapBands() {
        const bands = this.mapBandNames();
        if (this.viewBand !== null && !bands.includes(this.viewBand))
            this.viewBand = null;
        this.mapBands.hidden = bands.length === 0;
        this.mapBands.replaceChildren(...[null, ...bands].map((band) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = band ?? "all";
            if (band !== null)
                button.style.color = BAND_COLOURS[band] ?? "";
            button.classList.toggle("active", this.viewBand === band);
            button.addEventListener("click", () => {
                this.viewBand = band;
                this.showMapBands();
                this.hideMapTip();
                if (this.heardTab)
                    this.showHeardList();
                this.showWsprList();
                this.drawMap();
            });
            return button;
        }));
        // The field's colours, while a band with a field is shown.
        const fieldBand = this.fieldBand();
        const field = fieldBand !== null && this.fieldPoints(fieldBand).length > 0;
        if (field) {
            const legend = document.createElement("span");
            legend.className = "snr-legend";
            legend.title = (this.heardTab ? "The field on the map, like a hypsometric map: how strong the stations say they heard you," : "The field on the map, like a hypsometric map, from the scans checked: how strong a 20 W station there would be heard here. WSPR stations and beacons count with the power they send, FT8 stations roughly, as if with 50 W, and half as much; newer results count more. The SNR in 2500 Hz,") + " in 5 dB bands from blue (-20 dB and below) through green and yellow to red (+10 dB and above); opaque where many stations were heard, faint around a lone one";
            const bar = document.createElement("span");
            bar.className = "snr-bar";
            // The bands as they are drawn: one colour each.
            const bands = [];
            const lowest = SNR_COLOURS[0][0];
            const highest = SNR_COLOURS[SNR_COLOURS.length - 1][0];
            const count = (highest - lowest) / FIELD_STEP_DB + 1;
            for (let k = 0; k < count; k++) {
                const [r, g, b] = snrColour(snrBand(lowest + k * FIELD_STEP_DB));
                bands.push(`rgb(${r}, ${g}, ${b}) ${(100 * k) / count}% ${(100 * (k + 1)) / count}%`);
            }
            bar.style.background = `linear-gradient(to right, ${bands.join(", ")})`;
            legend.append(`${this.heardTab ? "heard you:" : "20 W:"} ${SNR_COLOURS[0][0]} dB`, bar, `+${SNR_COLOURS[SNR_COLOURS.length - 1][0]} dB`);
            this.mapBands.append(legend);
        }
    }
    // The whole result of the last beacon scan under the map (owner's request
    // 2026-12-07): a row for each beacon, a column for each band scanned.
    showBeaconList() {
        const bands = this.beacons.bands.filter((band) => [...this.beacons.heard.values()].some((h) => h.band === band));
        el("beacon-list-title").hidden = bands.length === 0;
        const cell = (tag, text) => {
            const td = document.createElement(tag);
            td.textContent = text;
            return td;
        };
        const head = document.createElement("tr");
        if (bands.length > 0)
            head.append(cell("th", "beacon"), cell("th", "place"), cell("th", "km"), ...bands.map((band) => cell("th", band)));
        el("beacon-list-head").replaceChildren(head);
        el("beacon-list").replaceChildren(...(bands.length === 0 ? [] : BEACONS).map((beacon, index) => {
            const tr = document.createElement("tr");
            const at = locatorCentre(beacon.grid);
            const km = at === null || this.home === null ? "" : String(Math.round(distanceKm(this.home, at)));
            tr.append(cell("td", beacon.call), cell("td", beacon.place), cell("td", km));
            for (const band of bands) {
                const h = this.beacons.heard.get(`${band} ${index}`);
                const td = cell("td", "");
                if (h !== undefined) {
                    const time = `${new Date(h.at).toISOString().slice(11, 16)} UTC`;
                    if (h.dashes === 0) {
                        td.textContent = "—";
                        td.className = "not-heard";
                        td.title = `${band} ${beacon.call}: not heard, ${time}`;
                    }
                    else {
                        const levels = h.dashDb ?? [h.snrDb ?? 0];
                        td.textContent = levels.map((db) => signedDb(db)).join(" ") + (h.confirmed ? "" : " ?");
                        td.style.color = BAND_COLOURS[band] ?? "";
                        td.title = `${band} ${beacon.call}: heard down to ${weakestWatts(h.dashes)} (${dashLevels(h.dashDb) || `${signedDb(h.snrDb ?? 0)} dB`}), callsign ${h.confirmed ? "read" : "not read"}, ${time}`;
                    }
                }
                tr.append(td);
            }
            return tr;
        }));
    }
    // Band conditions (owner's request 2026-11-27): spots heard by spotters on
    // this station's continent in the last 30 min (owner's request 2026-11-28:
    // right for the station's QTH), the last FT8 scan, and a dimmer estimate
    // from the solar figures (see estimateGrade: rough, not a prediction).
    // The estimate, short and long path, from SFI, K (the expected one when a
    // storm is likely), A, the solar activity and aurora of the newest WCY
    // report, the season and day or night (owner's requests 2026-11-27/28).
    estimate() {
        const now = Date.now();
        const latest = this.cluster.solar;
        const solar = latest !== null && now - (latest.report_ms ?? latest.received_ms) <= SOLAR_KEEP_MS ? latest : null;
        const light = this.home === null ? null : daylight(this.home, now);
        const figures = solar === null ? null : this.solarFigures(solar);
        this.estimates = SPOT_BANDS.map(([b]) => {
            if (solar === null || solar.sfi === null || light === null || figures === null)
                return null;
            const sp = estimateDetail(BAND_MHZ[b], solar.sfi, light, { k: estimateK(figures), a: solar.a, sa: figures.sa });
            return { sp, lp: longPathDetail(sp, BAND_MHZ[b], figures.au) };
        });
    }
    showBands() {
        this.bandsShownAt = performance.now();
        const bands = SPOT_BANDS.map(([name]) => name);
        const now = Date.now();
        const continent = this.home === null ? null : continentAt(this.home.lat, this.home.lon);
        const area = continent === null ? null : (CONTINENT_NAMES[continent] ?? continent);
        const spots = new Map();
        for (const spot of continent === null ? [] : this.cluster.allSpots) {
            if (now - spot.received_ms > BAND_SPOTS_MS)
                continue;
            if (spotterContinent(spot.spotter, spot.locator) !== continent)
                continue;
            const band = spotBand(spot.freq_khz);
            if (band !== null)
                spots.set(band, (spots.get(band) ?? 0) + 1);
        }
        const cell = (text, grade, title) => {
            const td = document.createElement("td");
            td.textContent = text;
            if (grade !== null)
                td.className = `band-${grade}`;
            td.title = title;
            return td;
        };
        const head = document.createElement("tr");
        head.append(document.createElement("th"));
        for (const b of bands) {
            const th = document.createElement("th");
            th.textContent = b;
            head.append(th);
        }
        const rowOf = (label, title, cells) => {
            const tr = document.createElement("tr");
            const th = document.createElement("th");
            th.textContent = label;
            th.title = title;
            tr.append(th, ...cells);
            return tr;
        };
        const clusterRow = rowOf("cluster", area === null
            ? "No QTH locator on the account (or none on land): the station's continent is not known"
            : `Spots by spotters in ${area} (this station's continent; from the spotter's locator, else its call) in the last 30 min (green 10+, yellow 3-9, red 0-2)`, bands.map((b) => {
            if (area === null)
                return cell("—", null, "no QTH locator on the account: the station's continent is not known");
            const n = spots.get(b) ?? 0;
            return cell(String(n), countGrade(n), `${b}: ${n} spot${n === 1 ? "" : "s"} by spotters in ${area} in 30 min`);
        }));
        const stationRow = (scan, label, title) => {
            const heard = new Map(); // the stations' SNR on each band
            for (const st of scan.stations.values())
                heard.set(st.band, [...(heard.get(st.band) ?? []), st.snr]);
            const scanned = new Set(scan.bands);
            return rowOf(label, title, bands.map((b) => {
                if (!scanned.has(b))
                    return cell("—", null, `${b}: not in the last scan`);
                // The median SNR in the table (owner's choice 2026-11-27), the rest in its tooltip.
                const snrs = (heard.get(b) ?? []).sort((x, y) => x - y);
                const n = snrs.length;
                if (n === 0)
                    return cell("0", countGrade(0), `${b}: no station heard`);
                const median = n % 2 === 1 ? snrs[(n - 1) / 2] : (snrs[n / 2 - 1] + snrs[n / 2]) / 2;
                const title = `${b}: ${n} station${n === 1 ? "" : "s"} heard, median ${signedDb(median)} dB, best ${signedDb(snrs[n - 1])} dB, weakest ${signedDb(snrs[0])} dB`;
                return cell(`${n} (${signedDb(median)})`, countGrade(n), title);
            }));
        };
        const scanRow = stationRow(this.scan, "FT8 scan", "Stations heard on each band by the last FT8 band scan, and their median SNR (green 10+, yellow 3-9, red 0-2)");
        const wsprRow = stationRow(this.wspr, "WSPR", "Stations heard on each band by the last WSPR band scan, and their median SNR (green 10+, yellow 3-9, red 0-2); most send with 5 W or less. The whole result is under the map (beside it in a wide window)");
        // The last beacon scan in short: beacons heard and the weakest power heard.
        const beaconBands = new Set(BEACON_BANDS.map((x) => x.band));
        const beaconRow = rowOf("beacons", "NCDXF beacons heard on each band by the last beacon scan (of 18), and the weakest power heard from any of them (100, 10, 1 or 0.1 W); green 5+, yellow 2-4, red 0-1. The whole result is under the map", bands.map((b) => {
            if (!beaconBands.has(b))
                return cell("", null, `${b}: no NCDXF beacons on this band`);
            const sum = bandSummary(this.beacons.heard.values(), b);
            if (sum.measured === 0)
                return cell("—", null, `${b}: not in the last beacon scan`);
            if (sum.heard === 0)
                return cell("0", beaconGrade(0), `${b}: none of ${sum.measured} beacons heard`);
            const best = sum.best === null ? "" : `; strongest ${BEACONS[sum.best.beacon].call} ${signedDb(sum.best.snrDb ?? 0)} dB`;
            const title = `${b}: ${sum.heard} of ${sum.measured} beacons heard (${sum.confirmed} with the callsign read), down to ${weakestWatts(sum.dashes)}${best}`;
            return cell(`${sum.heard} (${weakestWatts(sum.dashes).replace(" ", "")})`, beaconGrade(sum.heard), title);
        }));
        const estimates = this.estimates;
        const estimateCell = (b, e, path) => {
            if (e === null)
                return cell("—", "estimate", "no SFI report or no locator");
            const why = e.reasons.length === 0 ? "" : `; lowered by: ${e.reasons.join(", ")}`;
            // Coloured as the measurements, but dimmer (owner's request 2026-11-27).
            const td = cell(e.grade, e.grade, `${b} ${path}: ${e.grade} (rough estimate${why})`);
            td.classList.add("band-estimate");
            return td;
        };
        const estimateRow = rowOf("estimate", "Short path: a rough estimate from SFI, K, A, the solar activity, the season and day or night about 1500 km away; not a measurement", bands.map((b, i) => estimateCell(b, estimates[i]?.sp ?? null, "short path")));
        estimateRow.className = "band-estimate-row";
        const longRow = rowOf("long path", "Long path: a step below the short path (more hops); with aurora the low bands poor and the others lower (absorption near the poles); a rough estimate", bands.map((b, i) => estimateCell(b, estimates[i]?.lp ?? null, "long path")));
        longRow.className = "band-estimate-row";
        this.bandTable.replaceChildren(head, clusterRow, scanRow, wsprRow, beaconRow, estimateRow, longRow);
    }
    showSolar() {
        const latest = this.cluster.solar;
        // Kept six hours unless a newer one comes (owner's decision 2026-11-27).
        const s = latest !== null && Date.now() - (latest.report_ms ?? latest.received_ms) <= SOLAR_KEEP_MS ? latest : null;
        this.warnings.replaceChildren();
        if (s === null) {
            const state = this.cluster.statusText;
            this.solarLine.textContent = `no WWV/WCY report from the DX cluster yet${state === "" ? "" : ` (${state})`}`;
            return;
        }
        // The trend against the report before (owner's request 2026-11-28), of the
        // same kind: WWV and WCY give their own K and SFI (review 2026-11-30, B9).
        const earlier = this.cluster.solarHistory.filter((r) => r.kind === s.kind && (r.report_ms ?? r.received_ms) < (s.report_ms ?? s.received_ms));
        const before = (pick) => {
            for (let i = earlier.length - 1; i >= 0; i--) {
                const value = pick(earlier[i]);
                if (value !== null)
                    return value;
            }
            return null;
        };
        // Each figure coloured: green good, yellow fair, red poor for HF.
        const parts = [];
        for (const [name, value] of [["SFI", s.sfi], ["A", s.a], ["K", s.k]]) {
            if (value === null)
                continue;
            if (parts.length > 0)
                parts.push(" · ");
            const span = document.createElement("span");
            span.className = `solar-${solarGrade(name, value)}`;
            // A sign for each (owner's choice 2026-11-27): the Sun, the field over
            // a day, the field now.
            const arrow = name === "SFI" ? trend(value, before((r) => r.sfi)) : name === "K" ? trend(value, before((r) => r.k)) : "";
            span.textContent = `${SOLAR_SIGNS[name]} ${name} ${value}${arrow === "" ? "" : ` ${arrow}`}`;
            span.title = SOLAR_TITLES[name];
            parts.push(span);
        }
        const received = new Date(s.received_ms).toISOString().slice(11, 16);
        parts.push(` — ${s.kind} de ${s.source}, ${String(s.hour).padStart(2, "0")} UTC (received ${received} UTC)`);
        this.solarLine.replaceChildren(...parts);
        for (const text of solarWarnings(this.solarFigures(s))) {
            const line = document.createElement("div");
            line.textContent = `⚠ ${text}`;
            this.warnings.append(line);
        }
    }
    // The newest figures, with the expected K, activity and aurora of the
    // newest WCY report (a WWV report has none).
    solarFigures(s) {
        const wcy = [...this.cluster.solarHistory].reverse().find((r) => r.kind === "WCY");
        return { sfi: s.sfi, k: s.k, exp_k: wcy?.exp_k ?? null, sa: wcy?.sa ?? null, au: wcy?.au ?? null };
    }
    // Where on the map (in its own pixels) the pointer is: the canvas is shown
    // with object-fit: contain.
    mapPoint(e) {
        const rect = this.map.getBoundingClientRect();
        const scale = Math.min(rect.width / MAP_WIDTH, rect.height / MAP_HEIGHT);
        if (!(scale > 0))
            return null;
        const left = rect.left + (rect.width - MAP_WIDTH * scale) / 2;
        const top = rect.top + (rect.height - MAP_HEIGHT * scale) / 2;
        const { z, x0, y0 } = this.view;
        return { x: x0 + (e.clientX - left) / scale / z, y: y0 + (e.clientY - top) / scale / z, perPx: 1 / scale / z };
    }
    // The canvas's own pixel under a client position (before the view).
    canvasPoint(clientX, clientY) {
        const rect = this.map.getBoundingClientRect();
        const scale = Math.min(rect.width / MAP_WIDTH, rect.height / MAP_HEIGHT);
        if (!(scale > 0))
            return null;
        return {
            x: (clientX - rect.left - (rect.width - MAP_WIDTH * scale) / 2) / scale,
            y: (clientY - rect.top - (rect.height - MAP_HEIGHT * scale) / 2) / scale,
        };
    }
    // Zoom by `factor` keeping the map's point under (cx, cy) canvas pixels in place.
    zoomAt(factor, cx, cy) {
        const { z, x0, y0 } = this.view;
        const nz = Math.min(MAP_ZOOM_MAX, Math.max(1, z * factor));
        const bx = x0 + cx / z;
        const by = y0 + cy / z;
        this.setView(nz, bx - cx / nz, by - cy / nz);
    }
    setView(z, x0, y0) {
        this.view = {
            z,
            x0: Math.min(MAP_WIDTH - MAP_WIDTH / z, Math.max(0, x0)),
            y0: Math.min(MAP_HEIGHT - MAP_HEIGHT / z, Math.max(0, y0)),
        };
        this.hideMapTip();
        this.drawMap();
    }
    showMapTip(e) {
        const point = this.mapPoint(e);
        if (point === null)
            return;
        // A finger is less precise than a mouse.
        const reach = (e.pointerType === "mouse" ? 6 : 14) * point.perPx;
        const near = [];
        for (const st of [...this.mapStations(), ...this.wsprStations()]) {
            const at = this.shows(st.band) ? this.placeOf(st) : null;
            if (at === null)
                continue;
            const sx = ((at.lon + 180) / 360) * MAP_WIDTH;
            const sy = ((90 - at.lat) / 180) * MAP_HEIGHT;
            if (Math.abs(sx - point.x) <= reach && Math.abs(sy - point.y) <= reach)
                near.push(st);
        }
        // DX cluster spots there (the last 30 minutes, roughly placed).
        const spotLines = [];
        for (const r of this.heardTab ? [] : this.recentSpots()) {
            if (!this.shows(r.band))
                continue;
            const sx = ((r.lon + 180) / 360) * MAP_WIDTH;
            const sy = ((90 - r.lat) / 180) * MAP_HEIGHT;
            if (Math.abs(sx - point.x) > reach || Math.abs(sy - point.y) > reach)
                continue;
            const mode = this.cluster.modeOf(r.spot);
            spotLines.push(`spot ${r.band} ${mode === "?" ? "" : `${mode} `}${r.spot.dx} — approx. ${r.area}, ${r.spot.freq_khz.toFixed(1)} kHz, by ${r.spot.spotter}, ${r.spot.utc.slice(0, 2)}:${r.spot.utc.slice(2)} UTC`);
        }
        // The NCDXF beacons there (their row of circles is wider than a station).
        const beaconLines = [];
        (this.heardTab || !this.shown("beacons") ? [] : BEACONS).forEach((beacon, index) => {
            const at = locatorCentre(beacon.grid);
            const results = this.beacons.bands
                .filter((band) => this.shows(band))
                .map((band) => this.beacons.heard.get(`${band} ${index}`))
                .filter((h) => h !== undefined);
            if (at === null || results.length === 0)
                return;
            const sx = ((at.lon + 180) / 360) * MAP_WIDTH;
            const sy = ((90 - at.lat) / 180) * MAP_HEIGHT;
            const half = (results.length * BEACON_MARK_STEP) / 2 / this.view.z; // marks keep their size when zoomed
            if (Math.abs(sx - point.x) > half + reach || Math.abs(sy - point.y) > BEACON_MARK_STEP / 2 + reach)
                return;
            const km = this.home === null ? "" : `, ${Math.round(distanceKm(this.home, at))} km`;
            beaconLines.push(`${beacon.call} — CW beacon, ${beacon.place}${km}`);
            for (const h of results) {
                const time = new Date(h.at).toISOString().slice(11, 16);
                beaconLines.push(h.dashes === 0
                    ? `  ${h.band} not heard, ${time} UTC`
                    : `  ${h.band} heard down to ${weakestWatts(h.dashes)} (${dashLevels(h.dashDb) || `${signedDb(h.snrDb ?? 0)} dB`}), callsign ${h.confirmed ? "read" : "not read"}, ${time} UTC`);
            }
        });
        if (near.length === 0 && beaconLines.length === 0 && spotLines.length === 0) {
            this.hideMapTip();
            return;
        }
        near.sort((a, b) => a.band.localeCompare(b.band, undefined, { numeric: true }) || b.snr - a.snr);
        const lines = near.slice(0, MAP_TIP_MAX).map((st) => {
            const at = this.placeOf(st);
            const km = at === null || this.home === null ? "" : `, ${at.approx === null ? "" : "~"}${Math.round(distanceKm(this.home, at))} km`;
            const time = new Date(st.at).toISOString().slice(11, 16);
            const where = at?.approx != null ? `approx. ${at.approx} (no locator sent)` : (st.grid ?? "");
            return `${st.band} ${stationMode(st)} ${st.call} — ${countryOf(st.call.split("-")[0]) ?? "country unknown"}, ${where}, ${st.dbm === undefined ? "" : `${dbmText(st.dbm)}, `}${signedDb(st.snr)} dB, ${time} UTC${km}`;
        });
        if (near.length > MAP_TIP_MAX)
            lines.push(`+${near.length - MAP_TIP_MAX} more`);
        lines.unshift(...beaconLines);
        lines.push(...spotLines.slice(0, MAP_TIP_MAX));
        this.mapTip.textContent = lines.join("\n");
        this.mapTip.hidden = false;
        this.map.title = ""; // not the map's own tooltip over the bubble
        // Next to the pointer, inside the window.
        const width = this.mapTip.offsetWidth;
        const height = this.mapTip.offsetHeight;
        const x = e.clientX + 14 + width > window.innerWidth ? e.clientX - 14 - width : e.clientX + 14;
        const y = Math.min(e.clientY + 14, window.innerHeight - height - 4);
        this.mapTip.style.left = `${Math.max(4, x)}px`;
        this.mapTip.style.top = `${Math.max(4, y)}px`;
    }
    hideMapTip() {
        this.mapTip.hidden = true;
        this.map.title = this.mapTitle;
    }
    drawMap() {
        const ctx = this.map.getContext("2d");
        if (ctx === null)
            return;
        // The view: the whole map's own pixels, zoomed by z from (x0, y0).
        const { z, x0, y0 } = this.view;
        const x = (lon) => (((lon + 180) / 360) * MAP_WIDTH - x0) * z;
        const y = (lat) => (((90 - lat) / 180) * MAP_HEIGHT - y0) * z;
        const span = MAP_WIDTH * z; // the whole map's width on the canvas
        ctx.fillStyle = "#0d2238";
        ctx.fillRect(0, 0, MAP_WIDTH, MAP_HEIGHT);
        ctx.strokeStyle = "#1d3550";
        for (let lon = -150; lon < 180; lon += 30)
            ctx.strokeRect(x(lon), 0, 0, MAP_HEIGHT);
        for (let lat = -60; lat <= 60; lat += 30)
            ctx.strokeRect(0, y(lat), MAP_WIDTH, 0);
        this.landRings ?? (this.landRings = LAND_RINGS.map((ring) => Float32Array.from(ring.split(",").map((v) => Number(v) / 10))));
        ctx.fillStyle = "#3b6b46";
        for (const v of this.landRings) {
            ctx.beginPath();
            for (let i = 0; i < v.length; i += 2) {
                if (i === 0)
                    ctx.moveTo(x(v[i]), y(v[i + 1]));
                else
                    ctx.lineTo(x(v[i]), y(v[i + 1]));
            }
            ctx.closePath();
            ctx.fill();
        }
        // Night and the grey line, computed on a coarse grid and smoothed.
        const sun = subsolarPoint(Date.now());
        const w = MAP_WIDTH / NIGHT_GRID;
        const h = MAP_HEIGHT / NIGHT_GRID;
        const night = document.createElement("canvas");
        night.width = w;
        night.height = h;
        const nctx = night.getContext("2d");
        if (nctx === null)
            return;
        const image = nctx.createImageData(w, h);
        for (let row = 0; row < h; row++) {
            const lat = 90 - ((row + 0.5) / h) * 180;
            for (let col = 0; col < w; col++) {
                const lon = ((col + 0.5) / w) * 360 - 180;
                const dark = darkness(sunElevation(lat, lon, sun));
                const i = 4 * (row * w + col);
                image.data[i + 3] = Math.round(dark * 150);
            }
        }
        nctx.putImageData(image, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(night, x(-180), y(90), span, MAP_HEIGHT * z);
        // The Sun overhead, and this station.
        ctx.fillStyle = "#ffd166";
        ctx.beginPath();
        ctx.arc(x(sun.lon), y(sun.lat), 6, 0, 2 * Math.PI);
        ctx.fill();
        // What the last scans heard (owner's choices 2026-12-08; the sectors of
        // the first version widened with the distance and misled).
        // With one band chosen: a field around what the scans shown heard there,
        // coloured by the SNR heard in 5 dB bands, like a hypsometric map: opaque
        // where many stations were heard, a faint glow around a lone one, nothing
        // where nobody was heard (owner's choice 2026-12-09).
        const fieldBand = this.fieldBand();
        if (fieldBand !== null) {
            const points = this.fieldPoints(fieldBand);
            if (points.length > 0) {
                const field = snrField(points);
                const small = document.createElement("canvas");
                small.width = field.cols;
                small.height = field.rows;
                const sctx = small.getContext("2d");
                if (sctx !== null) {
                    const image = sctx.createImageData(field.cols, field.rows);
                    for (let i = 0; i < field.snr.length; i++) {
                        if (!(field.alpha[i] > 0))
                            continue;
                        image.data.set(snrColour(snrBand(field.snr[i])), 4 * i);
                        image.data[4 * i + 3] = Math.round(FIELD_OPACITY * 255 * field.alpha[i]);
                    }
                    sctx.putImageData(image, 0, 0);
                    ctx.imageSmoothingEnabled = true;
                    ctx.drawImage(small, x(-180), y(90), span, MAP_HEIGHT * z);
                }
            }
        }
        // The beacon scan: a line along the great circle to each beacon heard, in
        // the band's colour; the weaker the dash still heard, the thicker; dashed
        // when the callsign was not read.
        const home = this.home;
        if (home !== null) {
            for (const h of this.beaconResults()) {
                const at = h.dashes === 0 || !this.shows(h.band) ? null : locatorCentre(BEACONS[h.beacon].grid);
                if (at === null)
                    continue;
                const path = greatCircle(home, at);
                ctx.strokeStyle = `${BAND_COLOURS[h.band] ?? "#ffffff"}c0`;
                ctx.lineWidth = 0.4 + 0.6 * h.dashes;
                ctx.setLineDash(h.confirmed ? [] : [5, 4]);
                // Drawn three times, a map's width apart: a line that crosses 180 degrees shows on both sides.
                for (const shift of [-span, 0, span]) {
                    ctx.beginPath();
                    path.forEach((p, i) => (i === 0 ? ctx.moveTo(x(p.lon) + shift, y(p.lat)) : ctx.lineTo(x(p.lon) + shift, y(p.lat))));
                    ctx.stroke();
                }
            }
            ctx.setLineDash([]);
            ctx.lineWidth = 1;
        }
        // Stations heard by the scan, by band: a square at the locator sent, an
        // empty one where the callsign alone places it (roughly).
        for (const st of this.mapStations()) {
            const at = this.shows(st.band) ? this.placeOf(st) : null;
            if (at === null)
                continue;
            if (at.approx === null) {
                ctx.fillStyle = BAND_COLOURS[st.band] ?? "#fff";
                ctx.fillRect(x(at.lon) - 2.5, y(at.lat) - 2.5, 5, 5);
            }
            else {
                ctx.strokeStyle = BAND_COLOURS[st.band] ?? "#fff";
                ctx.lineWidth = 1;
                ctx.strokeRect(x(at.lon) - 2.5, y(at.lat) - 2.5, 5, 5);
            }
        }
        // Those of the WSPR scan: a diamond in the same way.
        for (const st of this.wsprStations()) {
            const at = this.shows(st.band) ? this.placeOf(st) : null;
            if (at === null)
                continue;
            const cx = x(at.lon);
            const cy = y(at.lat);
            ctx.beginPath();
            ctx.moveTo(cx, cy - 4);
            ctx.lineTo(cx + 4, cy);
            ctx.lineTo(cx, cy + 4);
            ctx.lineTo(cx - 4, cy);
            ctx.closePath();
            if (at.approx === null) {
                ctx.fillStyle = BAND_COLOURS[st.band] ?? "#fff";
                ctx.fill();
            }
            else {
                ctx.strokeStyle = BAND_COLOURS[st.band] ?? "#fff";
                ctx.lineWidth = 1;
                ctx.stroke();
            }
        }
        // The DX cluster's spots of the last 30 minutes: a small cross in the
        // band's colour where the spotted call places the station, roughly.
        for (const r of this.heardTab ? [] : this.recentSpots()) {
            if (!this.shows(r.band))
                continue;
            ctx.strokeStyle = BAND_COLOURS[r.band] ?? "#fff";
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(x(r.lon) - 3, y(r.lat) - 3);
            ctx.lineTo(x(r.lon) + 3, y(r.lat) + 3);
            ctx.moveTo(x(r.lon) + 3, y(r.lat) - 3);
            ctx.lineTo(x(r.lon) - 3, y(r.lat) + 3);
            ctx.stroke();
            ctx.lineWidth = 1;
        }
        // The NCDXF beacons of the last beacon scan: a circle for each band
        // scanned, in a row at the beacon's place.
        (this.heardTab || !this.shown("beacons") ? [] : BEACONS).forEach((beacon, index) => {
            const at = locatorCentre(beacon.grid);
            const results = this.beacons.bands
                .filter((band) => this.shows(band))
                .map((band) => this.beacons.heard.get(`${band} ${index}`))
                .filter((h) => h !== undefined);
            if (at === null)
                return;
            results.forEach((h, i) => {
                const cx = x(at.lon) + (i - (results.length - 1) / 2) * BEACON_MARK_STEP;
                const cy = y(at.lat);
                const colour = BAND_COLOURS[h.band] ?? "#fff";
                ctx.beginPath();
                if (h.dashes === 0) {
                    ctx.fillStyle = "#7d8794";
                    ctx.arc(cx, cy, 1.5, 0, 2 * Math.PI);
                    ctx.fill();
                    return;
                }
                // The weaker the dash still heard, the larger.
                ctx.arc(cx, cy, 2 + 0.6 * h.dashes, 0, 2 * Math.PI);
                if (h.confirmed) {
                    ctx.fillStyle = colour;
                    ctx.fill();
                    ctx.strokeStyle = "#000";
                    ctx.lineWidth = 0.7;
                    ctx.stroke();
                }
                else {
                    ctx.strokeStyle = colour;
                    ctx.lineWidth = 1.3;
                    ctx.stroke();
                }
                ctx.lineWidth = 1;
            });
        });
        if (this.home !== null) {
            ctx.strokeStyle = "#ff8080";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(x(this.home.lon), y(this.home.lat), 5, 0, 2 * Math.PI);
            ctx.stroke();
            ctx.lineWidth = 1;
        }
    }
}
// Seek (seek.ts, owner's request 2026-11-13): the next station in the
// waterfall's spectrum; with none in view the radio moves STEP_HZ and the
// search goes on, also outside the amateur bands (receiving only). Off while
// FT8/FT4 reception runs. A second press, a retune by anything else or the
// start of FT8/FT4 reception stops it.
const SEEK_LINES = 60; // newest lines held (3 s at 20 lines/s)
const SEEK_MIN_LINES = 3; // fewer at the start: fresh lines are awaited first
const SEEK_DWELL_MS = 2500; // after a retune: listen this long before looking
const SEEK_WAIT_MS = 6000; // no line of the new frequency by then: give up
const SEEK_POLL_MS = 100;
// The radio may report the frequency rounded (its step is not measured): a
// smaller difference is not someone else retuning.
const SEEK_RETUNED_HZ = 100;
class Seeker {
    constructor(radio, view, blocked) {
        this.radio = radio;
        this.view = view;
        this.blocked = blocked;
        this.up = el("seek-up");
        this.down = el("seek-down");
        this.running = null;
        this.radio.seekRun = () => this.running;
        this.up.addEventListener("click", () => this.toggle(1));
        this.down.addEventListener("click", () => this.toggle(-1));
        window.setInterval(() => {
            const off = this.blocked();
            this.up.disabled = off;
            this.down.disabled = off;
            if (off)
                this.stop();
        }, 500);
    }
    toggle(direction) {
        if (this.running !== null) {
            this.stop();
            return;
        }
        if (this.blocked()) {
            errorBox.show("Seek is off during FT8/FT4 reception and while paused");
            return;
        }
        void this.run(direction);
    }
    stop() {
        if (this.running !== null)
            this.running.cancelled = true;
        this.running = null;
        this.up.classList.remove("active");
        this.down.classList.remove("active");
    }
    // Lines of one I/Q centre, newest first, without transmit-blanked ones.
    held() {
        const lines = this.view.recentLines(SEEK_LINES).filter((line) => !line.blanked && line.centerHz !== null);
        const center = lines[0]?.centerHz;
        return lines.filter((line) => line.centerHz === center);
    }
    async run(direction) {
        const run = { cancelled: false };
        this.running = run;
        (direction > 0 ? this.up : this.down).classList.add("active");
        try {
            let lines = this.held();
            if (lines.length < SEEK_MIN_LINES)
                lines = (await this.collect(null, run, this.radio.frequencyHz)) ?? [];
            while (!run.cancelled) {
                const dial = this.radio.frequencyHz;
                const hold = maxHold(lines);
                if (dial === null || hold === null) {
                    if (!run.cancelled)
                        errorBox.show("Seek needs the waterfall (it is off or shows no lines)");
                    return;
                }
                const passband = this.radio.passbandHz ?? [-1500, 1500];
                const from = dial + (direction > 0 ? Math.max(...passband) : Math.min(...passband));
                const target = nextSignal(findSignals(hold), from, direction);
                if (target !== null) {
                    this.radio.tuneTo(dialFor(target, this.radio.modeName, this.radio.tuningStep));
                    return;
                }
                const next = nextView(dial, direction);
                if (next === null) {
                    errorBox.show(`Seek: no station ${direction > 0 ? "up to 30 MHz" : "down to 0.5 MHz"}`);
                    return;
                }
                this.radio.tuneTo(next);
                const fresh = await this.collect(hold.centerHz, run, next);
                if (fresh === null) {
                    if (!run.cancelled)
                        errorBox.show("Seek needs the waterfall (no lines after retuning)");
                    return;
                }
                lines = fresh;
            }
        }
        finally {
            if (this.running === run)
                this.stop();
        }
    }
    // Waits for lines of another I/Q centre than `oldCenter`, then SEEK_DWELL_MS
    // more; null if none come, or when cancelled or retuned by something else.
    async collect(oldCenter, run, dial) {
        const start = performance.now();
        let firstAt = null;
        while (!run.cancelled) {
            await new Promise((resolve) => window.setTimeout(resolve, SEEK_POLL_MS));
            const now = this.radio.frequencyHz;
            if (dial !== null && (now === null || Math.abs(now - dial) > SEEK_RETUNED_HZ)) {
                this.stop(); // the operator (or another page) tuned elsewhere
                return null;
            }
            const lines = this.held();
            const fresh = lines.length > 0 && lines[0].centerHz !== oldCenter;
            if (fresh && firstAt === null)
                firstAt = performance.now();
            if (firstAt !== null && performance.now() - firstAt >= SEEK_DWELL_MS)
                return lines;
            if (firstAt === null && performance.now() - start > SEEK_WAIT_MS)
                return null;
        }
        return null;
    }
}
// Antenna tuning results in the red message window (owner's decision
// 2026-11-14): a tuning in which the radio's meter never showed power means
// the radio did not tune, so the antenna is not tuned; with its screen blanked
// the G90 keeps the tuning and transmits it when the screen comes on
// (section 8 item 13). A tuning that does not end locks transmitting.
function installTuneWarnings(connection) {
    connection.eventHandlers.push((message) => {
        if (message.event === "atu_tune_end" && message.reason === "meter_zero" && message.emitted !== true) {
            errorBox.show("The radio did not tune: the antenna is not tuned. If the G90's screen is blanked, " +
                "it tunes (transmits a carrier) only when the screen comes on.");
        }
        else if (message.event === "atu_tune_overrun") {
            errorBox.show(`Antenna tuning: ${String(message.message)}`);
        }
    });
}
// The sound card's output level (owner's request 2026-11-14, server/mixer.py):
// it drives the radio after the server's limiter, for voice and FT8/FT4.
// Shown when the server has a card for the radio; changed also while
// transmitting, so it can be tuned watching the ALC. Kept on the server.
function installTxOutput(connection) {
    const label = el("tx-output-label");
    const slider = el("tx-output");
    const value = el("tx-output-value");
    const show = (db) => {
        if (typeof db !== "number")
            return;
        if (document.activeElement !== slider)
            slider.value = String(Math.round(db));
        value.textContent = "dB";
    };
    numberField(slider, (db) => {
        void connection.request("set_tx_output", { db }).then((answer) => {
            if (answer.ok === true)
                show(answer.db);
            else
                errorBox.show(`Card out: ${String(answer.message ?? answer.error)}`);
        });
    });
    connection.eventHandlers.push((message) => {
        if (message.event === "tx_output")
            show(message.db);
    });
    const opened = connection.onOpen;
    connection.onOpen = () => {
        opened();
        void connection.request("get_tx_output").then((answer) => {
            // Hidden also where the card has no such control (db: null; audit
            // 2026-11-15): every change would only fail.
            label.hidden = answer.ok !== true || typeof answer.db !== "number";
            show(answer.db);
        });
    };
}
// Pause (owner's request 2026-11-14): the header button stops listening and
// the waterfall, so no audio or spectrum crosses the link, and starts them
// again. Not while FT8/FT4 or JS8 reception runs (it needs the audio);
// starting it ends a pause. Transmitting and the radio are not touched.
function installPause(connection, listening, digital, js8) {
    const button = el("pause");
    let paused = false;
    let wasListening = false;
    const show = () => {
        button.classList.toggle("active", paused);
        button.textContent = paused ? "paused" : "pause";
        connection.setWaterfallPaused(paused);
    };
    const goOn = async (listen) => {
        if (!paused)
            return;
        paused = false;
        show();
        if (listen && wasListening)
            await listening?.resume();
    };
    button.addEventListener("click", () => {
        if (paused) {
            void goOn(true);
            return;
        }
        if (digital.receiving) {
            errorBox.show("Pause: stop the FT8/FT4 reception first (it needs the audio)");
            return;
        }
        if (js8.receiving) {
            errorBox.show("Pause: stop the JS8 reception first (it needs the audio)");
            return;
        }
        wasListening = listening?.pause() ?? false;
        paused = true;
        show();
    });
    // The reception subscribes the audio itself, at its own bitrate.
    digital.beforeStart = () => goOn(false);
    js8.beforeStart = () => goOn(false);
    return () => paused;
}
// Keyboard shortcuts (keys.ts). Held arrows repeat at most every TUNE_REPEAT_MS,
// so that a held key does not queue CAT commands faster than the radio takes them.
const TUNE_REPEAT_MS = 100;
// The focus back to the page after a control was used with the mouse (owner's
// choice 2026-11-15): a list after its choice, a slider when released, a box
// or a button after the click. Controls reached with the keyboard (Tab) keep
// it. Escape leaves any field outside a dialog.
function installFocusReturn() {
    let pointed = null;
    document.addEventListener("pointerdown", (e) => (pointed = e.target), true);
    // A key press makes the next click one of the keyboard (Space or Enter on a
    // control clicked earlier with the mouse; audit 2026-11-15).
    document.addEventListener("keydown", () => (pointed = null), true);
    const giveBack = (e) => {
        const target = e.target;
        if (!givesFocusBack(target) || !(target instanceof HTMLElement))
            return;
        // The control itself, or its label (a click on "NB" ticks the box).
        const label = target.closest("label");
        const byMouse = target === pointed || (label !== null && pointed instanceof Node && label.contains(pointed));
        if (!byMouse)
            return;
        // After the control's own handlers have run.
        window.setTimeout(() => {
            if (document.activeElement === target)
                target.blur();
        });
    };
    document.addEventListener("change", giveBack);
    document.addEventListener("click", (e) => {
        // Lists change on "change"; a click only opens them.
        if (!(e.target instanceof HTMLSelectElement))
            giveBack(e);
    });
    document.addEventListener("keydown", (e) => {
        const target = e.target;
        if (e.key !== "Escape" || !(target instanceof HTMLElement) || target.closest("dialog") !== null)
            return;
        if (typingTarget(target) || givesFocusBack(target))
            target.blur();
    });
}
function installShortcuts(radio, digital, seeker) {
    installFocusReturn();
    let lastRepeat = 0;
    const run = (action) => {
        switch (action.kind) {
            case "tune":
                radio.tuneBy(action.direction, action.stepHz);
                break;
            case "band":
                radio.bandBy(action.direction);
                break;
            case "back":
                radio.goBack();
                break;
            case "digital":
                digital.startOn(action.mode, radio.bandName);
                break;
            case "log":
                el("log-open").click();
                break;
            case "frontEnd":
                radio.setFrontEnd(action.state);
                break;
            case "agc":
                radio.nextAgc();
                break;
            case "nb":
                radio.toggleNb();
                break;
            case "rfGain":
                radio.rfGainBy(action.direction);
                break;
            case "seek":
                seeker.toggle(action.direction);
                break;
        }
    };
    window.addEventListener("keydown", (e) => {
        if (typingTarget(e.target))
            return;
        const action = actionFor(e);
        if (action === null)
            return;
        e.preventDefault(); // Alt + arrows would go back or forward in the history
        if (e.repeat) {
            if (action.kind !== "tune" && action.kind !== "rfGain")
                return;
            if (e.timeStamp - lastRepeat < TUNE_REPEAT_MS)
                return;
            lastRepeat = e.timeStamp;
        }
        run(action);
    });
    const list = el("about-keys");
    list.replaceChildren(...SHORTCUTS.map(([keys, what]) => {
        const row = document.createElement("tr");
        for (const text of [keys, what]) {
            const cell = document.createElement("td");
            cell.textContent = text;
            row.append(cell);
        }
        return row;
    }));
}
void main();
