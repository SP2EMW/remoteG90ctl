// SPDX-License-Identifier: GPL-3.0-or-later
//
// Where a station heard without a locator roughly is, from its callsign
// alone (owner's request 2026-12-09): the state its call sign series belongs
// to (countries.ts, the ITU's table), at a point inside it
// (country-places-data.ts, Natural Earth); in the largest states, the call
// district its digit names (the region's middle, by hand, below). An
// approximation for the Propagation map and the station lists, shown as such:
// a portable or moved station can be anywhere. Pure functions.
import { COUNTRY_PLACE } from "./country-places-data.js";
import { countryOf } from "./countries.js";
// By the call's digit: [lat, lon, region]. The usual call districts.
const BY_DIGIT = {
    "United States of America": {
        "1": [43.0, -71.5, "New England"],
        "2": [41.5, -74.5, "New York, New Jersey"],
        "3": [40.0, -77.0, "Pennsylvania, Maryland, Delaware"],
        "4": [33.5, -83.5, "the Southeast"],
        "5": [32.5, -96.0, "Texas to Mississippi"],
        "6": [36.5, -120.0, "California"],
        "7": [43.0, -114.0, "the Northwest and the mountain states"],
        "8": [41.0, -83.5, "Michigan, Ohio, West Virginia"],
        "9": [41.5, -88.0, "Illinois, Indiana, Wisconsin"],
        "0": [41.5, -97.0, "the central plains"],
    },
    Canada: {
        "1": [45.5, -64.0, "Nova Scotia"],
        "2": [47.0, -72.0, "Quebec"],
        "3": [45.0, -79.0, "Ontario"],
        "4": [50.0, -97.5, "Manitoba"],
        "5": [52.0, -106.0, "Saskatchewan"],
        "6": [53.0, -114.0, "Alberta"],
        "7": [50.0, -123.0, "British Columbia"],
        "8": [62.5, -114.0, "Northwest Territories"],
        "9": [46.5, -66.0, "New Brunswick"],
    },
    "Russian Federation": {
        "1": [59.9, 30.3, "the Northwest"],
        "2": [54.7, 20.5, "Kaliningrad"],
        "3": [55.7, 37.6, "Central Russia"],
        "4": [53.2, 50.1, "the Volga"],
        "5": [55.7, 37.6, "Central Russia"],
        "6": [45.0, 40.0, "the South"],
        "7": [43.5, 44.0, "the North Caucasus"],
        "8": [56.0, 85.0, "Siberia"],
        "9": [56.0, 65.0, "the Urals and Western Siberia"],
        "0": [55.0, 120.0, "Eastern Siberia and the Far East"],
    },
    Japan: {
        "1": [35.7, 139.7, "Kanto"],
        "2": [35.2, 137.0, "Tokai"],
        "3": [34.7, 135.5, "Kansai"],
        "4": [34.5, 132.5, "Chugoku"],
        "5": [33.7, 133.5, "Shikoku"],
        "6": [32.8, 130.7, "Kyushu"],
        "7": [39.0, 140.5, "Tohoku"],
        "8": [43.1, 141.3, "Hokkaido"],
        "9": [36.6, 136.6, "Hokuriku"],
        "0": [36.6, 138.2, "Shinetsu"],
    },
    Australia: {
        "1": [-35.3, 149.1, "the ACT"],
        "2": [-33.0, 147.0, "New South Wales"],
        "3": [-37.5, 144.5, "Victoria"],
        "4": [-22.0, 145.0, "Queensland"],
        "5": [-31.0, 136.0, "South Australia"],
        "6": [-28.0, 121.0, "Western Australia"],
        "7": [-42.0, 146.5, "Tasmania"],
        "8": [-19.5, 133.5, "the Northern Territory"],
    },
    Brazil: {
        "1": [-22.0, -42.5, "Rio de Janeiro, Espírito Santo"],
        "2": [-23.0, -47.5, "São Paulo"],
        "3": [-30.0, -53.0, "Rio Grande do Sul"],
        "4": [-18.5, -44.5, "Minas Gerais"],
        "5": [-26.0, -50.5, "Santa Catarina, Paraná"],
        "6": [-12.5, -41.5, "Bahia, Sergipe"],
        "7": [-7.0, -37.5, "the Northeast"],
        "8": [-4.0, -56.0, "the North"],
        "9": [-16.0, -54.0, "the Centre-West"],
    },
    China: {
        "1": [39.9, 116.4, "Beijing"],
        "2": [44.0, 126.0, "the Northeast"],
        "3": [40.0, 114.0, "Tianjin, Hebei, Inner Mongolia"],
        "4": [33.0, 119.0, "Shanghai, Shandong, Jiangsu"],
        "5": [27.5, 118.0, "Zhejiang, Jiangxi, Fujian"],
        "6": [31.5, 113.5, "Anhui, Henan, Hubei"],
        "7": [24.0, 112.0, "Hunan, Guangdong, Guangxi, Hainan"],
        "8": [27.0, 104.0, "Sichuan, Chongqing, Guizhou, Yunnan"],
        "9": [36.0, 104.0, "Shaanxi, Gansu, Ningxia, Qinghai"],
        "0": [38.0, 85.0, "Xinjiang, Tibet"],
    },
};
// Calls whose prefix, not their digit, names the place.
const BY_PREFIX = [
    [/^[AKNW]H[67]/, 20.8, -156.3, "Hawaii"],
    [/^[AKNW]H2/, 13.45, 144.8, "Guam"],
    [/^[AKNW]H0/, 15.2, 145.75, "the Northern Mariana Islands"],
    [/^[AKNW]H8/, -14.3, -170.7, "American Samoa"],
    // Every KL digit is Alaska; the other KH islands are not the mainland
    // districts their digit names (code review 2026-12-11, E3).
    [/^[AKNW]L\d/, 63.0, -150.0, "Alaska"],
    [/^[AKNW]H1/, 0.2, -176.5, "Baker and Howland Islands"],
    [/^[AKNW]H3/, 16.7, -169.5, "Johnston Atoll"],
    [/^[AKNW]H4/, 28.2, -177.4, "Midway"],
    [/^[AKNW]H5/, 5.9, -162.1, "Palmyra and Jarvis"],
    [/^[AKNW]H9/, 19.3, 166.6, "Wake Island"],
    [/^[KNW]P[34]/, 18.2, -66.5, "Puerto Rico"],
    [/^[KNW]P2/, 18.3, -64.8, "the US Virgin Islands"],
    [/^VO1/, 48.5, -56.0, "Newfoundland"],
    [/^VO2/, 53.5, -60.0, "Labrador"],
    [/^VY0/, 64.0, -90.0, "Nunavut"],
    [/^VY1/, 61.0, -135.0, "Yukon"],
    [/^VY2/, 46.3, -63.2, "Prince Edward Island"],
];
const NOT_A_PLACE = /^(P|M|MM|AM|QRP|QRPP|A|B|LH|\d)$/;
export function approxPlace(call) {
    const country = countryOf(call);
    if (country === null)
        return null;
    const parts = call
        .trim()
        .toUpperCase()
        .split("/")
        .filter((p) => p !== "" && !NOT_A_PLACE.test(p));
    const prefix = parts.length === 0 ? "" : parts.reduce((a, b) => (b.length < a.length ? b : a));
    for (const [pattern, lat, lon, area] of BY_PREFIX) {
        if (pattern.test(prefix))
            return { lat, lon, area };
    }
    // The district's digit is the first after a letter: 7K1 is Kanto, not 7
    // (code review 2026-12-11, E2).
    const match = /[A-Z](\d)/.exec(prefix);
    const digit = match?.[1];
    const district = digit === undefined ? undefined : BY_DIGIT[country]?.[digit];
    if (match !== null && district !== undefined)
        return { lat: district[0], lon: district[1], area: `${prefix.slice(0, match.index + 2)}: ${district[2]}` };
    const point = COUNTRY_PLACE[country];
    return point === undefined ? null : { lat: point[0], lon: point[1], area: country };
}
// The 4-character locator of a point, e.g. for "~JO72" in a list.
export function locatorOf(lat, lon) {
    const x = Math.min(359.999, Math.max(0, lon + 180));
    const y = Math.min(179.999, Math.max(0, lat + 90));
    return `${String.fromCharCode(65 + Math.floor(x / 20))}${String.fromCharCode(65 + Math.floor(y / 10))}${Math.floor((x % 20) / 2)}${Math.floor(y % 10)}`;
}
