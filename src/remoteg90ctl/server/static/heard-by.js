// SPDX-License-Identifier: GPL-3.0-or-later
//
// "Heard by" in the Propagation window (decisions.md D70): the stations that
// reported this station's FT8 and FT4 signals to PSK Reporter in the last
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
const MODES = ["FT8", "FT4"];
const MAX_STATIONS = 3000;
const MAX_REPORT = 2000; // characters
const KEEPALIVE_S = 60;
const FIRST_WAIT_S = 5;
const LONGEST_WAIT_S = 120;
const STEADY_MS = 120000; // a connection that lasted this long: the waits begin anew
// One subscription for each mode; "/" in a call is "." in the feed's topics.
export function topics(call) {
    return MODES.map((mode) => `pskr/filter/v2/+/${mode}/${call.toUpperCase().replace(/\//g, ".")}/#`);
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
    const { sc, rc, rl, b, md, rp, t, t_tx } = spot;
    if (typeof sc !== "string" || sc.toUpperCase() !== call.toUpperCase())
        return null;
    if (typeof rc !== "string" || !/^[A-Za-z0-9/-]{3,20}$/.test(rc))
        return null;
    if (typeof rl !== "string" || !/^[A-Ra-r]{2}\d{2}/.test(rl))
        return null;
    if (typeof b !== "string" || !SPOT_BANDS.some(([name]) => name === b))
        return null;
    if (typeof md !== "string" || !MODES.includes(md))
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
// The newest report of each receiver on each band, for HEARD_KEPT_MS after it came.
export class HeardStations {
    constructor() {
        this.kept = new Map();
    }
    add(report, now) {
        const key = `${report.call} ${report.band}`;
        if (!this.kept.has(key) && this.kept.size >= MAX_STATIONS) {
            this.list(now); // old ones go: with the window closed nothing else lists them
            if (this.kept.size >= MAX_STATIONS)
                return;
        }
        this.kept.set(key, { report, came: now });
    }
    list(now) {
        for (const [key, { came }] of this.kept)
            if (now - came > HEARD_KEPT_MS)
                this.kept.delete(key);
        return [...this.kept.values()].map((k) => k.report);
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
        this.asked = false; // FT8/FT4 Start asked for it in this page load
        this.withFt8 = false; // switched on by Start of FT8/FT4: its Stop switches it off
        this.askedByFt8 = false; // the open question came from that Start
    }
    get given() {
        return this.kept.load() === "1";
    }
    // FT8/FT4 decoding started or stopped (owner's decision 2026-12-15). The
    // first Start in a page load asks; "Heard by" switched on by hand stays on.
    followFt8(on) {
        if (!on) {
            if (this.withFt8)
                this.page.set(false);
            this.withFt8 = false;
            this.askedByFt8 = false;
            return;
        }
        if (this.heardBy.on)
            return;
        if (this.given) {
            this.page.set(true);
            this.withFt8 = true;
        }
        else if (!this.asked) {
            this.asked = true;
            this.askedByFt8 = true;
            this.page.ask();
        }
    }
    // The "Heard by" button.
    press() {
        this.withFt8 = false; // by hand: Stop of FT8/FT4 leaves it as it is
        this.askedByFt8 = false;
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
        this.withFt8 = this.askedByFt8;
        this.askedByFt8 = false;
    }
    // Off, and the next Start of FT8/FT4 asks again (owner's decision 2026-12-19).
    withdraw() {
        this.kept.save("0");
        if (this.heardBy.on)
            this.page.set(false);
        this.asked = false;
        this.withFt8 = false;
        this.askedByFt8 = false;
    }
}
