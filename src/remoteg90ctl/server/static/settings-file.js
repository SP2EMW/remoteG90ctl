// SPDX-License-Identifier: GPL-3.0-or-later
// The account's and the page's settings as a file (owner's decision
// 2026-12-15): exported to move them to another station or keep a copy, and
// imported back. Without the radio's settings (rule 18); the QTH locator goes
// with them and is checked by the server as when an account is made (rule 17).
export const SETTINGS_FORMAT = "remoteg90ctl-settings";
export const SETTINGS_VERSION = 1;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_ENTRIES = 200; // as the server keeps (MAX_SETTINGS)
const MAX_VALUE = 8 * 1024; // as the server (MAX_SETTING_VALUE)
export function makeSettingsFile(program, callsign, locator, page, layout, now = new Date()) {
    const file = {
        format: SETTINGS_FORMAT,
        version: SETTINGS_VERSION,
        program,
        exported: now.toISOString(),
        callsign,
        locator,
        page: Object.fromEntries([...page].sort(([a], [b]) => a.localeCompare(b))),
        layout,
    };
    return JSON.stringify(file, null, 1) + "\n";
}
function strings(value, what) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error(`${what}: not an object`);
    const entries = Object.entries(value);
    if (entries.length > MAX_ENTRIES)
        throw new Error(`${what}: more than ${MAX_ENTRIES} entries`);
    for (const [key, item] of entries) {
        if (typeof item !== "string" || item.length > MAX_VALUE || key.length > 200)
            throw new Error(`${what}: ${key.slice(0, 40)} is not a short text`);
    }
    return Object.fromEntries(entries);
}
/** The file read back; an error names what is wrong. Nothing in it is trusted. */
export function parseSettingsFile(text) {
    if (text.length > MAX_FILE_BYTES)
        throw new Error("the file is too large for a settings file");
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        throw new Error("not a settings file (not JSON)");
    }
    if (typeof raw !== "object" || raw === null)
        throw new Error("not a settings file");
    const data = raw;
    if (data.format !== SETTINGS_FORMAT)
        throw new Error("not a remoteG90ctl settings file");
    if (data.version !== SETTINGS_VERSION)
        throw new Error(`settings file version ${String(data.version)}: this program reads ${SETTINGS_VERSION}`);
    const text40 = (value) => (typeof value === "string" ? value.slice(0, 40) : "");
    const locator = text40(data.locator);
    // As the server checks it (accounts.normalize_locator): 4 or 6 characters.
    if (locator !== "" && !/^[A-Ra-r]{2}\d{2}([A-Xa-x]{2})?$/.test(locator))
        throw new Error(`QTH locator ${locator}: 4 or 6 characters, e.g. JO82 or JO82lj`);
    return {
        format: SETTINGS_FORMAT,
        version: SETTINGS_VERSION,
        program: text40(data.program),
        exported: text40(data.exported),
        callsign: text40(data.callsign),
        locator,
        page: strings(data.page, "page"),
        layout: data.layout === undefined ? {} : strings(data.layout, "layout"),
    };
}
/** What an import will do, for the operator to confirm. */
export function describeImport(file, callsign, locator) {
    const lines = [
        `Settings of ${file.callsign || "?"}${file.exported ? `, exported ${file.exported.slice(0, 16).replace("T", " ")} UTC` : ""}${file.program ? ` (remoteG90ctl ${file.program})` : ""}.`,
        `${Object.keys(file.page).length} page settings and ${Object.keys(file.layout).length} of the window layout replace those of the same name; others stay.`,
    ];
    if (file.callsign !== "" && file.callsign.toUpperCase() !== callsign.toUpperCase())
        lines.push(`They are another account's (${file.callsign}), not ${callsign}'s.`);
    if (file.locator !== "" && file.locator.toUpperCase() !== locator.toUpperCase()) {
        lines.push(`QTH locator: ${locator} → ${file.locator}. The ITU region, and the bands this account may transmit in, follow the locator.`);
    }
    lines.push("The radio's settings are not changed. The page reloads afterwards. Import?");
    return lines.join("\n");
}
