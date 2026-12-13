// SPDX-License-Identifier: GPL-3.0-or-later
//
// EmComm messages (decisions.md D69): the form of the IARU HF International
// Emergency Operating Procedure, the words to say when a message is read by
// voice, and the spelling alphabets. Pure functions; emcomm-view.ts shows
// them. Nothing here transmits.
// The check: the words of the text as divided by spaces, as the server counts
// them (server/emcomm.py count_words).
export function countWords(text) {
    return text.split(/\s+/).filter((w) => w !== "").length;
}
const SPELLING = {
    international: {
        letters: "Alfa Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett Kilo Lima Mike November Oscar Papa Quebec " +
            "Romeo Sierra Tango Uniform Victor Whiskey X-ray Yankee Zulu",
        digits: "zero one two three four five six seven eight nine",
        slash: "stroke",
        hyphen: "hyphen",
    },
    polish: {
        letters: "Adam Barbara Celina Dorota Ewa Franciszek Genowefa Henryk Irena Jadwiga Karol Leon Maria Natalia Olga " +
            "Paweł Quebec Roman Stanisław Tadeusz Urszula Violetta Wacław Xantypa Ypsilon Zygmunt",
        digits: "zero jeden dwa trzy cztery pięć sześć siedem osiem dziewięć",
        slash: "łamane",
        hyphen: "łącznik",
    },
};
// A letter without its marks: ą is spelled as a, ł as l.
function plain(text) {
    return text.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/Ł/g, "L");
}
// "SP1A" -> "Sierra Papa one Alfa"; what has no name (a comma) is left out.
export function spell(text, template) {
    const table = SPELLING[template];
    const letters = table.letters.split(" ");
    const digits = table.digits.split(" ");
    const said = [];
    for (const char of plain(text).toUpperCase()) {
        if (char >= "A" && char <= "Z")
            said.push(letters[char.charCodeAt(0) - 65]);
        else if (char >= "0" && char <= "9")
            said.push(digits[Number(char)]);
        else if (char === "/")
            said.push(table.slash);
        else if (char === "-")
            said.push(table.hyphen);
    }
    return said.join(" ");
}
// The words said around the parts. Polish: after the procedure as EmCom
// Polska and the Polish translation have it, in our own words.
const PHRASES = {
    international: {
        begin: "message begins",
        exercise: "exercise, exercise, exercise",
        number: "number",
        precedence: "precedence",
        E: "emergency",
        P: "priority",
        R: "routine",
        origin: "station of origin",
        check: "check",
        place: "place",
        time: "time, UTC",
        date: "date",
        address: "address",
        text: "text",
        signature: "signature",
        end: "message ends, over",
    },
    polish: {
        begin: "nadaję wiadomość",
        exercise: "ćwiczenia, ćwiczenia, ćwiczenia",
        number: "numer",
        precedence: "ważność",
        E: "alarmowa",
        P: "priorytetowa",
        R: "zwykła",
        origin: "stacja nadania",
        check: "liczba słów",
        place: "miejsce",
        time: "czas UTC",
        date: "data",
        address: "adres",
        text: "tekst",
        signature: "podpis",
        end: "koniec wiadomości, odbiór",
    },
};
const CHUNK_WORDS = 8;
// The text in pieces that can be read and written down at once: up to the
// next "stop" or "X", at a new line, or after CHUNK_WORDS words.
export function chunks(text) {
    const out = [];
    for (const line of text.split("\n")) {
        let piece = [];
        const done = () => {
            if (piece.length > 0)
                out.push(piece.join(" "));
            piece = [];
        };
        for (const word of line.split(/\s+/).filter((w) => w !== "")) {
            piece.push(word);
            if (/^(stop|x)$/i.test(word) || piece.length >= CHUNK_WORDS)
                done();
        }
        done();
    }
    return out;
}
// The whole message in the order it is read. An empty field is left out: what
// was not received cannot be read.
export function readingParts(content) {
    const t = content.template;
    const phrase = PHRASES[t];
    const parts = [];
    const add = (say, words, spelled = "") => {
        if (words !== "")
            parts.push({ say, words, spelled });
    };
    const alone = (say) => void parts.push({ say, words: "", spelled: "" });
    if (content.exercise)
        alone(phrase.exercise);
    alone(phrase.begin);
    if (content.form !== "free") {
        const number = content.number === null ? "" : String(content.number);
        add(phrase.number, number, spell(number, t));
        if (content.form === "full" && (content.precedence === "E" || content.precedence === "P" || content.precedence === "R")) {
            add(phrase.precedence, phrase[content.precedence]);
        }
        add(phrase.origin, content.origin, spell(content.origin, t));
        if (content.form === "full") {
            const check = content.check === null ? "" : String(content.check);
            add(phrase.check, check, spell(check, t));
            add(phrase.place, content.place);
        }
        add(phrase.time, content.time, spell(content.time, t));
        if (content.form === "full")
            add(phrase.date, content.date);
    }
    for (const [say, value] of [
        [phrase.address, content.address],
        [phrase.text, content.text],
        [phrase.signature, content.signature],
    ]) {
        chunks(value).forEach((piece, i) => add(i === 0 ? say : "", piece));
    }
    if (content.exercise)
        alone(phrase.exercise);
    alone(phrase.end);
    return parts;
}
// What is still empty in a message of ours, as the server asks for it
// (server/emcomm.py missing_fields); the number is given by the server.
export function missing(content) {
    const needed = {
        full: ["precedence", "origin", "place", "time", "date", "address", "text", "signature"],
        quick: ["origin", "time", "address", "text"],
        free: ["text"],
    };
    return needed[content.form].filter((name) => content[name] === "" || content[name] === null);
}
export const STATE_NAMES = {
    draft: "draft",
    sent: "sent",
    confirmed: "confirmed",
    undelivered: "not delivered",
    received: "received",
    passed_on: "passed on",
    delivered: "delivered",
};
export function utc(at) {
    return new Date(at * 1000).toISOString().slice(0, 16).replace("T", " ");
}
// One message to print, with its history.
export function printable(message) {
    const c = message.content;
    const preamble = [
        c.number === null ? "" : `NR ${c.number}`,
        c.precedence,
        c.origin,
        c.check === null ? "" : String(c.check),
        c.place,
        c.time,
        c.date,
    ].filter((p) => p !== "");
    const lines = [
        ...(c.exercise ? ["*** EXERCISE ***"] : []),
        `EmComm message ${message.direction}, ${STATE_NAMES[message.state] ?? message.state}`,
        "",
        preamble.join("  "),
        "",
        ...(c.address === "" ? [] : ["To:", c.address, ""]),
        c.text,
        "",
        ...(c.signature === "" ? [] : ["Signed:", c.signature, ""]),
        ...(message.check_ok === false ? [`CHECK DOES NOT AGREE: ${message.words} words, check ${String(c.check)}`, ""] : []),
        ...(message.versions > 1 ? [`Corrected: version ${message.versions}`] : []),
        ...(message.events ?? []).map(eventLine),
        ...(c.exercise ? ["", "*** EXERCISE ***"] : []),
    ];
    return lines.join("\n");
}
export function eventLine(event) {
    const details = [
        event.station,
        event.freq_hz === null ? "" : `${event.freq_hz / 1000} kHz`,
        event.mode,
        event.note,
        `by ${event.account}`,
    ].filter((d) => d !== "");
    return `${utc(event.at)} UTC  ${STATE_NAMES[event.state] ?? event.state}: ${details.join(", ")}`;
}
// A frequency typed in kHz ("3760", "7,110.5" is refused) to Hz; null: empty.
export function parseKhz(text) {
    const typed = text.trim().replace(",", ".");
    if (typed === "")
        return null;
    const khz = Number(typed);
    return Number.isFinite(khz) && khz > 0 ? Math.round(khz * 1000) : undefined;
}
// "2026-12-13 10:05" (UTC) to seconds; undefined when it is no time.
export function parseUtc(text) {
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):?(\d{2})$/.exec(text.trim());
    if (m === null)
        return undefined;
    const ms = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`);
    return Number.isNaN(ms) || utc(ms / 1000) !== `${m[1]} ${m[2]}:${m[3]}` ? undefined : ms / 1000;
}
// A request is one line of at most 4096 bytes for the server; a longer one
// would break the connection, with a transmission on it.
export const MAX_REQUEST_BYTES = 4000;
export function requestBytes(fields) {
    return new TextEncoder().encode(JSON.stringify(fields)).length + 80; // v, id, type
}
