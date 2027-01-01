// SPDX-License-Identifier: GPL-3.0-or-later
//
// "Heard by" in the Propagation window (decisions.md D70): the stations that
// reported this station's digital signals to PSK Reporter in the last
// minutes. The browser asks the live feed for reports of the operator's own
// callsign, and only while the operator has it switched on; nothing goes
// through this program's server, nothing is kept, and nothing here reaches
// the radio. What the feed says is untrusted: checked, limited, and shown as
// text only.
//
// The feed: mqtt.pskreporter.info by Tom Fanning M0LTE, with the data of PSK
// Reporter by Philip Gladstone. Its terms (read 2026-12-14): one connection a
// user, for that user's own callsign; a client id with the program's name and a
// contact; longer and longer waits before connecting again; credit where the
// user sees it.
import { SPOT_BANDS } from "./cluster.js";
import { connectPacket, DISCONNECT, MqttReader, PINGREQ, subscribePacket } from "./mqtt.js";
export const FEED_URL = "wss://mqtt.pskreporter.info:1886/mqtt";
export const CREDIT = "Data from PSK Reporter by Philip Gladstone. Live spots from mqtt.pskreporter.info by Tom Fanning M0LTE.";
export const HEARD_KEPT_MS = 12 * 60000; // receivers report about every 5 minutes
// The digital modes this program transmits, by PSK Reporter's names (owner's
// request 2026-12-29); in the feed's topics and in the checkboxes.
export const HEARD_MODES = ["FT8", "FT4", "JS8", "RTTY", "PSK31", "PSK63", "OLIVIA", "SSTV"];
// Olivia is reported under two names (PSK Reporter's list, 2027-01-01): with the
// variant, which is the one sent here, or without it.
const NAMES = { "OLIVIA 8/250": "OLIVIA" };
// The variant's "/" splits a topic, and how the feed writes it there was not
// seen (Olivia reports are rare): both ways are asked for.
const TOPIC_MODES = [...HEARD_MODES, "OLIVIA 8.250", "OLIVIA 8/250"];
const MAX_STATIONS = 3000;
const MAX_REPORT = 2000; // characters
const KEEPALIVE_S = 60;
const FIRST_WAIT_S = 5;
const LONGEST_WAIT_S = 120;
const STEADY_MS = 120000; // a connection that lasted this long: the waits begin anew
// A subscription for each mode; "/" in a call is "." in the feed's topics.
export function topics(call) {
    return TOPIC_MODES.map((mode) => `pskr/filter/v2/+/${mode}/${call.toUpperCase().replace(/\//g, ".")}/#`);
}
// "remoteG90ctl-SP1ABC-3f9a2c1b": the program, a contact, and something of its own.
export function clientId(call, random = Math.random) {
    const own = Math.floor(random() * 2 ** 32).toString(16).padStart(8, "0");
    return `remoteG90ctl-${call.toUpperCase().replace(/[^A-Z0-9]/g, ".")}-${own}`;
}
// Before connecting again: 5 s, 10 s, ... 2 min, up to a quarter longer, so that
// not everybody comes back at once.
export function waitBefore(attempt, random = Math.random) {
    return Math.min(LONGEST_WAIT_S, FIRST_WAIT_S * 2 ** attempt) * (1 + random() / 4) * 1000;
}
// The mode a station on the map was heard in: a report of "Heard by" names it;
// of the scans, WSPR's stations say their power and FT8's do not.
export function stationMode(station) {
    if ("mode" in station)
        return station.mode;
    return station.dbm === undefined ? "FT8" : "WSPR";
}
// A report of the feed about `call`, or null when it is not one to show.
export function parseReport(payload, call, now) {
    if (payload.length > MAX_REPORT)
        return null;
    let spot;
    try {
        spot = JSON.parse(payload);
    }
    catch {
        return null;
    }
    if (typeof spot !== "object" || spot === null)
        return null;
    const { sc, rc, rl, b, rp, t, t_tx } = spot;
    const md = typeof spot.md === "string" ? (NAMES[spot.md] ?? spot.md) : null;
    if (typeof sc !== "string" || sc.toUpperCase() !== call.toUpperCase())
        return null;
    if (typeof rc !== "string" || !/^[A-Za-z0-9/-]{3,20}$/.test(rc))
        return null;
    if (typeof rl !== "string" || !/^[A-Ra-r]{2}\d{2}/.test(rl))
        return null;
    if (typeof b !== "string" || !SPOT_BANDS.some(([name]) => name === b))
        return null;
    if (md === null || !HEARD_MODES.includes(md))
        return null;
    if (typeof rp !== "number" || !Number.isFinite(rp) || Math.abs(rp) > 99)
        return null;
    const at = typeof t_tx === "number" ? t_tx : t;
    return {
        call: rc.toUpperCase(),
        band: b,
        mode: md,
        snr: Math.round(rp),
        grid: rl.slice(0, 4).toUpperCase(),
        at: typeof at === "number" && Number.isFinite(at) && at > 0 && at < 1e11 ? at * 1000 : now,
    };
}
// The modes whose checkbox is cleared, from what the account keeps. Until
// 2027-01-01 the ticked ones were kept: a mode added since is ticked.
export function hiddenModes(saved) {
    let kept = null;
    try {
        kept = JSON.parse(saved ?? "null");
    }
    catch {
        // all are shown
    }
    if (Array.isArray(kept))
        return new Set(HEARD_MODES.filter((mode) => mode !== "OLIVIA" && !kept.includes(mode)));
    const hidden = kept?.hidden;
    return new Set(Array.isArray(hidden) ? HEARD_MODES.filter((mode) => hidden.includes(mode)) : []);
}
// The newest report of each receiver on each band in each mode, for
// HEARD_KEPT_MS after it came.
export class HeardStations {
    constructor() {
        this.kept = new Map();
    }
    add(report, now) {
        const key = `${report.call} ${report.band} ${report.mode}`;
        if (!this.kept.has(key) && this.kept.size >= MAX_STATIONS) {
            this.list(now); // old ones go: with the window closed nothing else lists them
            if (this.kept.size >= MAX_STATIONS)
                return;
        }
        this.kept.set(key, { report, came: now });
    }
    // The newest report of each receiver on each band, of the modes shown.
    list(now, shown = () => true) {
        const newest = new Map();
        for (const [key, kept] of this.kept) {
            if (now - kept.came > HEARD_KEPT_MS) {
                this.kept.delete(key);
                continue;
            }
            if (!shown(kept.report.mode))
                continue;
            const place = `${kept.report.call} ${kept.report.band}`;
            const other = newest.get(place);
            if (other === undefined || kept.came >= other.came)
                newest.set(place, kept);
        }
        return [...newest.values()].map((k) => k.report);
    }
    clear() {
        this.kept.clear();
    }
}
// The connection, from start() to stop(); it comes back by itself in between.
export class HeardBy {
    constructor(call, open = (url) => new WebSocket(url, "mqtt")) {
        this.call = call;
        this.open = open;
        this.stations = new HeardStations();
        this.state = ""; // for the operator
        this.onChange = () => { };
        this.ws = null;
        this.running = false;
        this.attempt = 0;
        this.lastHeard = 0; // performance.now() of the last bytes
    }
    get on() {
        return this.running;
    }
    start() {
        if (this.running)
            return;
        this.running = true;
        this.attempt = 0;
        this.connect();
    }
    stop() {
        if (!this.running)
            return;
        this.running = false;
        window.clearTimeout(this.retry);
        const ws = this.ws;
        this.drop();
        if (ws !== null && ws.readyState === WebSocket.OPEN)
            ws.send(DISCONNECT);
        ws?.close();
        this.stations.clear();
        this.say("");
    }
    say(state) {
        this.state = state;
        this.onChange();
    }
    drop() {
        window.clearInterval(this.ping);
        window.clearTimeout(this.steady);
        if (this.ws !== null)
            this.ws.onopen = this.ws.onmessage = this.ws.onclose = this.ws.onerror = null;
        this.ws = null;
    }
    connect() {
        this.say("connecting to PSK Reporter…");
        const reader = new MqttReader();
        let ws;
        try {
            ws = this.open(FEED_URL);
        }
        catch {
            this.lost("cannot connect");
            return;
        }
        this.ws = ws;
        ws.binaryType = "arraybuffer";
        this.lastHeard = performance.now();
        ws.onopen = () => ws.send(connectPacket(clientId(this.call), KEEPALIVE_S));
        ws.onclose = () => this.lost("no connection");
        ws.onmessage = (e) => {
            if (!(e.data instanceof ArrayBuffer))
                return;
            this.lastHeard = performance.now();
            try {
                for (const event of reader.push(new Uint8Array(e.data))) {
                    if (event.kind === "connected") {
                        if (event.code !== 0)
                            throw new Error(`the feed refused the connection (${event.code})`);
                        ws.send(subscribePacket(1, topics(this.call)));
                    }
                    else if (event.kind === "subscribed") {
                        if (!event.ok)
                            throw new Error("the feed refused the subscription");
                        // Not at once: a service in trouble may take connections and drop them.
                        window.clearTimeout(this.steady);
                        this.steady = window.setTimeout(() => (this.attempt = 0), STEADY_MS);
                        this.say("connected");
                    }
                    else if (event.kind === "message") {
                        const report = parseReport(event.payload, this.call, Date.now());
                        if (report === null)
                            continue;
                        this.stations.add(report, Date.now());
                        this.onChange();
                    }
                }
            }
            catch (err) {
                ws.close();
                this.lost(err instanceof Error ? err.message : String(err));
            }
        };
        // Twice a keepalive without a word: the connection is dead.
        this.ping = window.setInterval(() => {
            if (performance.now() - this.lastHeard > 2 * KEEPALIVE_S * 1000) {
                ws.close();
                this.lost("no answer");
            }
            else if (ws.readyState === WebSocket.OPEN)
                ws.send(PINGREQ);
        }, (KEEPALIVE_S * 1000) / 2);
    }
    lost(why) {
        if (!this.running)
            return;
        this.drop();
        const wait = waitBefore(this.attempt++);
        this.say(`${why}; again in ${Math.round(wait / 1000)} s`);
        this.retry = window.setTimeout(() => this.connect(), wait);
    }
}
// Whether "Heard by" may connect, and when it goes on and off (D70): nothing
// connects without the account's consent, which can be withdrawn.
export class HeardByConsent {
    constructor(kept, heardBy, page) {
        this.kept = kept;
        this.heardBy = heardBy;
        this.page = page;
        this.asked = false; // a Start of decoding asked for it in this page load
        this.withDecoding = null; // switched on by its Start: its Stop switches it off
        this.askedBy = null; // the open question came from its Start
    }
    get given() {
        return this.kept.load() === "1";
    }
    // Decoding started or stopped. The first Start in a page load asks;
    // "Heard by" switched on by hand stays on.
    follow(decoding, on) {
        if (!on) {
            if (this.withDecoding === decoding) {
                this.withDecoding = null;
                this.page.set(false);
            }
            if (this.askedBy === decoding)
                this.askedBy = null;
            return;
        }
        if (this.heardBy.on) {
            if (this.withDecoding !== null)
                this.withDecoding = decoding; // the newest one's Stop ends it
            return;
        }
        if (this.given) {
            this.page.set(true);
            this.withDecoding = decoding;
        }
        else if (!this.asked) {
            this.asked = true;
            this.askedBy = decoding;
            this.page.ask();
        }
    }
    // The "Connect" / "Disconnect" button of the tab.
    press() {
        this.withDecoding = null; // by hand: Stop of decoding leaves it as it is
        this.askedBy = null;
        if (this.heardBy.on)
            this.page.set(false);
        else if (this.given)
            this.page.set(true);
        else
            this.page.ask();
    }
    // "Connect" in the question.
    agree() {
        this.kept.save("1");
        this.page.set(true);
        this.withDecoding = this.askedBy;
        this.askedBy = null;
    }
    // Off, and the next Start of decoding asks again (owner's decision 2026-12-19).
    withdraw() {
        this.kept.save("0");
        if (this.heardBy.on)
            this.page.set(false);
        this.asked = false;
        this.withDecoding = null;
        this.askedBy = null;
    }
}
