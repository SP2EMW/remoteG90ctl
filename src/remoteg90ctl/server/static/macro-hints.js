// SPDX-License-Identifier: GPL-3.0-or-later
//
// Which macro fits what was received (owner's request 2027-01-01; RTTY, PSK and
// Olivia): the page marks its button and nothing more; the operator reads the
// text and sends. Simple words of an ordinary contact are looked for, so a text
// with errors or in plain language may get no mark, or a wrong one. Pure code.
import { findCallsigns } from "./callsign.js";
const HEARD_KEPT = 600; // characters of the other station's turn
const SENT_KEPT = 4000;
const JUMP_HZ = 100;
const CQ_WITHIN = 150; // a CQ further back in the text is over
// A question about one of `words`: "NAME?", "NAME ES QTH ?", "PSE UR NAME".
function asks(text, words) {
    const list = `(?:${words})(?:[ ,]+(?:ES|AND|${words}))*`;
    return new RegExp(`\\b${list} ?\\?|\\bPSE (?:RPT |AGN )?(?:UR |YOUR |MY )?${list}\\b(?! ?(?:IS\\b|\\d))`).test(text);
}
function has(text, call) {
    return call !== "" && new RegExp(`(?<![A-Z0-9])${call.replace(/[^A-Z0-9]/g, "\\$&")}(?![A-Z0-9])`).test(text);
}
export class MacroHints {
    constructor() {
        this.heard = ""; // since our last transmission
        this.sent = ""; // in this contact
        this.partner = "";
        this.hz = null;
    }
    received(text) {
        this.heard = (this.heard + text.toUpperCase()).slice(-HEARD_KEPT);
    }
    // Our own text, as it goes out, to the station in the call field.
    sending(text, call) {
        this.with(call);
        this.sent = (this.sent + text.toUpperCase()).slice(-SENT_KEPT);
        const cq = this.sent.lastIndexOf("CQ "); // a CQ starts anew
        if (cq > 0)
            this.sent = this.sent.slice(cq);
        this.heard = "";
    }
    // The signal's frequency on the air. A jump (not the AFC or a small
    // correction) is another station: what was heard before is not its text.
    at(hz) {
        if (this.hz !== null && Math.abs(hz - this.hz) > JUMP_HZ) {
            this.heard = "";
            if (/\b73\b/.test(this.sent))
                this.sent = ""; // that contact is over
        }
        this.hz = hz;
    }
    with(call) {
        const partner = call.trim().toUpperCase();
        if (partner !== this.partner)
            this.sent = "";
        this.partner = partner;
    }
    // The names of the default macros that fit, in the order of a contact.
    fitting(mycall, call) {
        this.with(call);
        const me = mycall.toUpperCase();
        const text = this.heard.replace(/\s+/g, " ");
        const begun = has(this.sent, this.partner);
        if (!has(text, me) && !(begun && has(text, this.partner)))
            return !begun && callsAll(text, me) ? ["answer"] : [];
        const at = text.search(new RegExp(`(?<![A-Z0-9])${(has(text, me) ? me : this.partner).replace(/[^A-Z0-9]/g, "\\$&")}`));
        const turn = text.slice(at);
        const given = {
            report: /\bRST [1-5]/.test(this.sent.replace(/\s+/g, " ")),
            info: /\bNAME (?!ES\b|\?)/.test(this.sent.replace(/\s+/g, " ")),
            station: /\bRIG (?!ES\b|\?)/.test(this.sent.replace(/\s+/g, " ")),
            end: /\b73\b/.test(this.sent),
        };
        const asked = [];
        if (asks(turn, "RST|RPRT|REPORT"))
            asked.push("report");
        if (asks(turn, "NAME|QTH|LOC|LOCATOR"))
            asked.push("info");
        if (asks(turn, "RIG|ANT|PWR|STN|STATION"))
            asked.push("station");
        if (asked.length > 0)
            return asked;
        if (/\b(?:73|88|SK)\b/.test(turn))
            return given.end ? [] : ["73"];
        if (given.end)
            return [];
        // Nothing asked: the next step of the contact.
        return [!given.report ? "report" : !given.info ? "info" : !given.station ? "station" : "73"];
    }
}
// The last thing heard is a CQ (not a contest's), or QRZ?, with its callsign.
function callsAll(text, me) {
    const last = Math.max(text.lastIndexOf("CQ "), text.lastIndexOf("QRZ?"));
    if (last < 0 || text.length - last > CQ_WITHIN)
        return false;
    const after = text.slice(last);
    return !/\bTEST\b/.test(after) && / DE /.test(after) && findCallsigns(after).some(({ call }) => call !== me);
}
