// SPDX-License-Identifier: GPL-3.0-or-later
//
// What to type in each field of the EmComm view, for somebody who has never
// sent such a message (owner's request 2026-12-13): shown in a bubble by the
// "?" beside the field. Keyed by the element's id. The rules are those of the
// IARU HF International Emergency Operating Procedure (decisions.md D69), in
// our own words.
export const HELP = {
    "emcomm-kind": {
        text: "How much goes before the text. Full preamble: the normal choice; take it when in doubt. " +
            "Quick preamble: only number, station and time, for local VHF FM nets. Free text: just the text, for short notes.",
        received: "How the message came: with the full heading, with number, station and time only (quick), or as plain text (free text).",
        polish: {
            text: "Ile danych idzie przed tekstem. Full preamble (pełny nagłówek): zwykły wybór; weź go, gdy nie masz pewności. Quick preamble (krótki): tylko numer, stacja i czas, dla lokalnych sieci VHF FM. Free text: sam tekst, do krótkich notatek.",
            received: "Jak przyszła depesza: z pełnym nagłówkiem (full), tylko z numerem, stacją i czasem (quick) czy jako sam tekst (free text).",
        },
    },
    "emcomm-template": {
        text: "The language of the words you will say when reading it by voice, of the spelling, and of these bubbles. " +
            "International: English (Alfa, Bravo). Polish: for nets in Poland (Adam, Barbara). It does not translate what you type.",
        polish: {
            text: "Język słów, które mówisz przy czytaniu depeszy, literowania i tych dymków. International: angielski (Alfa, Bravo). Polish: polski (Adam, Barbara), dla sieci w Polsce. Nie tłumaczy tego, co wpisujesz.",
        },
    },
    "emcomm-number": {
        text: "Leave it empty: the log gives your message the next number.",
        received: "The number the other station gave, for example 32. Do not change it, even if you have another message with the same number.",
        polish: {
            text: "Zostaw puste: dziennik sam nada następny numer.",
            received: "Numer, który podała druga stacja, na przykład 32. Nie zmieniaj go, nawet jeśli masz już inną depeszę z tym numerem.",
        },
    },
    "emcomm-precedence": {
        text: "How urgent it is. E emergency: somebody's life or health is in danger now. P priority: important, and must arrive soon. " +
            "R routine: everything else. In doubt take R; too many urgent messages hold up the real ones.",
        received: "How urgent it is, as the other station said: E (emergency), P (priority) or R (routine).",
        polish: {
            text: "Jak ważna jest depesza. E alarmowa: czyjeś życie lub zdrowie jest teraz zagrożone. P pilna: ważna i musi dotrzeć szybko. R zwykła: wszystko inne. W razie wątpliwości wybierz R; nadmiar depesz E i P opóźnia te najważniejsze.",
            received: "Jak ważna jest depesza, tak jak podała druga stacja: E (alarmowa), P (pilna) albo R (zwykła).",
        },
    },
    "emcomm-origin": {
        text: "The callsign of the station that first puts this message on the air: yours, if you wrote it or took it from a person beside you.",
        received: "The callsign of the station that first sent this message. It need not be the one you hear now: the message may have been passed on.",
        polish: {
            text: "Znak stacji, która pierwsza nadaje tę depeszę w eter: Twój, jeśli sam ją napisałeś albo przyjąłeś od osoby obok.",
            received: "Znak stacji, która pierwsza nadała tę depeszę. Nie musi to być stacja, którą teraz słyszysz: depesza mogła być przekazana dalej.",
        },
    },
    "emcomm-check": {
        text: "The number of words in the text. It is counted for you; the other station compares it with what it wrote down.",
        received: "The number of words the other station gave. Type what you heard, not what you counted: if the two differ, a word was lost, and you ask for a repeat.",
        polish: {
            text: "Liczba słów w tekście. Liczy się sama; druga stacja porównuje ją z tym, co zapisała.",
            received: "Liczba słów podana przez drugą stację. Wpisz to, co usłyszałeś, a nie to, co sam policzyłeś: jeśli liczby się różnią, zgubiło się słowo i trzeba poprosić o powtórzenie.",
        },
    },
    "emcomm-place": {
        text: "The town or village of the person the message is from, for example Łódź. Not necessarily where your radio is.",
        received: "The town or village the message comes from, as the other station said it.",
        polish: {
            text: "Miejscowość osoby, od której jest depesza, na przykład Łódź. Niekoniecznie miejsce, w którym stoi radio.",
            received: "Miejscowość, z której pochodzi depesza, tak jak podała druga stacja.",
        },
    },
    "emcomm-time": {
        text: "When the message was written, in UTC, four digits: 0944 is 9:44. UTC is the large clock above (in Poland local time is 1 hour ahead of it in winter, 2 in summer). " +
            "It stays the same however late the message is sent.",
        received: "The time given in the message, four digits in UTC, for example 0944. Not the time you received it: that goes below.",
        polish: {
            text: "Kiedy depesza została napisana, w czasie UTC, cztery cyfry: 0944 to 9:44. UTC pokazuje duży zegar u góry (w Polsce czas lokalny to zimą UTC plus 1 godzina, latem plus 2). Nie zmienia się, nawet gdy depesza pójdzie w eter później.",
            received: "Godzina podana w depeszy, cztery cyfry w czasie UTC, na przykład 0944. Nie godzina odbioru: tę wpisuje się niżej.",
        },
    },
    "emcomm-date": {
        text: "The day the message was written, in UTC: year-month-day, for example 2026-12-13.",
        received: "The date given in the message: year-month-day, for example 2026-12-13.",
        polish: {
            text: "Dzień napisania depeszy, według UTC: rok-miesiąc-dzień, na przykład 2026-12-13.",
            received: "Data podana w depeszy: rok-miesiąc-dzień, na przykład 2026-12-13.",
        },
    },
    "emcomm-address": {
        text: "Who the message is for, so that the last station can find them without asking you: name or office, town, and a phone number if there is one. " +
            "Example: Municipal Office, Łódź. Remember that everyone can hear it.",
        received: "Who the message is for, exactly as received.",
        polish: {
            text: "Dla kogo jest depesza, tak żeby ostatnia stacja znalazła tę osobę bez pytania Ciebie: nazwisko lub urząd, miejscowość i telefon, jeśli jest. Przykład: Urząd Miasta, Łódź. Pamiętaj, że każdy może to usłyszeć.",
            received: "Dla kogo jest depesza, dokładnie tak, jak ją odebrałeś.",
        },
    },
    "emcomm-text": {
        text: "What has to be said, short, as in a telegram: what happened, where, what is needed, how much, by when. " +
            "Write “stop” between sentences instead of a full stop (in Polish messages X is also used). " +
            "Example: station ready stop battery power for twelve hours stop road to the north closed. Best up to 25 words; split a longer one.",
        received: "The text word for word, also “stop” or X, and also what looks like a mistake. Ask for a repeat of what you missed; do not guess.",
        polish: {
            text: "Co trzeba przekazać, krótko, jak w telegramie: co się stało, gdzie, czego potrzeba, ile i na kiedy. Między zdaniami pisz „stop” zamiast kropki (używa się też X). Przykład: stacja gotowa stop zasilanie akumulatorowe na dwanaście godzin stop droga na północ zamknięta. Najlepiej do 25 słów; dłuższą podziel.",
            received: "Tekst słowo w słowo, razem ze „stop” albo X, także to, co wygląda na pomyłkę. O to, czego nie usłyszałeś, poproś jeszcze raz; nie zgaduj.",
        },
    },
    "emcomm-signature": {
        text: "Who the message is from: the name and the office of the person who answers for it, for example Jan Nowak, fire brigade. Not your callsign, unless the message is yours.",
        received: "Who the message is from, exactly as received.",
        polish: {
            text: "Od kogo jest depesza: nazwisko i funkcja osoby, która za nią odpowiada, na przykład Jan Nowak, OSP. Nie Twój znak, chyba że depesza jest od Ciebie.",
            received: "Od kogo jest depesza, dokładnie tak, jak ją odebrałeś.",
        },
    },
    "emcomm-station": {
        text: "The callsign of the station you sent it to, or that confirmed it.",
        received: "The callsign of the station you hear it from; for “Passed on”, the station you gave it to.",
        polish: {
            text: "Znak stacji, do której wysłałeś depeszę albo która potwierdziła odbiór.",
            received: "Znak stacji, od której odbierasz depeszę; przy „Passed on” (przekazana dalej) znak stacji, której ją przekazałeś.",
        },
    },
    "emcomm-freq": {
        text: "The frequency it went over, in kHz: 3760 is 3.760 MHz. Taken from the radio; change it only if you used another one, or empty it if it did not go by radio.",
        received: "The frequency you received it on, in kHz: 3760 is 3.760 MHz. Taken from the radio; empty it if the message did not come by radio.",
        polish: {
            text: "Częstotliwość w kHz, na której poszła depesza: 3760 to 3,760 MHz. Wpisana z radia; zmień ją, jeśli użyłeś innej, albo wyczyść, jeśli depesza nie szła przez radio.",
            received: "Częstotliwość w kHz, na której odebrałeś depeszę: 3760 to 3,760 MHz. Wpisana z radia; wyczyść ją, jeśli depesza nie przyszła przez radio.",
        },
    },
    "emcomm-mode": {
        text: "How it went: LSB or USB for voice, CW, RTTY, PSK, JS8, FM. Taken from the radio. For another way write it in the note, for example “by phone”.",
        polish: {
            text: "Jaką emisją poszła: LSB albo USB dla głosu, CW, RTTY, PSK, JS8, FM. Wpisana z radia. Inną drogę opisz w polu note, na przykład „telefonicznie”.",
        },
    },
    "emcomm-at": {
        text: "When it happened, in UTC, for example 2026-12-13 10:05. Leave it empty for now; fill it in when you write it down later.",
        polish: {
            text: "Kiedy to się stało, w czasie UTC, na przykład 2026-12-13 10:05. Puste znaczy teraz; wypełnij, gdy zapisujesz coś później.",
        },
    },
    "emcomm-note": {
        text: "Anything worth remembering that is not part of the message: “second try”, “weak signal”, “given to the officer on duty by phone”.",
        polish: {
            text: "Wszystko, co warto zapamiętać, a nie należy do depeszy: „druga próba”, „słaby sygnał”, „przekazana oficerowi dyżurnemu telefonicznie”.",
        },
    },
    "emcomm-send-to": {
        text: "The callsign of the station that is to write the message down, for example DL1ABC. Agree with it first that it is ready. " +
            "It goes out with the message (RTTY and PSK: at the beginning and at the end) and is written in the log. " +
            "JS8 also takes a group, for example @R1EMCOR: for information meant for all its stations. A request for help goes to one station, which confirms it.",
        polish: {
            text: "Znak stacji, która ma zapisać depeszę, na przykład DL1ABC. Najpierw upewnij się, że jest gotowa do odbioru. Znak idzie razem z depeszą (w RTTY i PSK na początku i na końcu) i zapisuje się w dzienniku. W JS8 możesz też wpisać grupę, na przykład @R1EMCOR: dla informacji przeznaczonej dla wszystkich jej stacji. Prośbę o pomoc wysyłaj do jednej stacji, która ją potwierdzi.",
        },
    },
    "emcomm-read-station": {
        text: "The callsign of the station you are reading to. It is written in the log when you press the button.",
        polish: {
            text: "Znak stacji, której czytasz depeszę. Zapisze się w dzienniku po naciśnięciu przycisku.",
        },
    },
    "emcomm-own-khz": {
        text: "The frequency in kHz: 3740 is 3.740 MHz. CW, RTTY and PSK: where the signal is (RTTY: the mark). JS8: the dial.",
        polish: {
            text: "Częstotliwość w kHz: 3740 to 3,740 MHz. CW, RTTY i PSK: miejsce sygnału (w RTTY ton mark). JS8: częstotliwość na skali radia.",
        },
    },
    "emcomm-own-mode": {
        text: "SSB is voice: the radio is set to LSB below 10 MHz (on 60 m to USB) and to USB above. CW, RTTY, PSK or JS8 only if the net uses it.",
        polish: {
            text: "SSB to głos: radio przełączy się na LSB poniżej 10 MHz (na 60 m na USB), a powyżej na USB. CW, RTTY, PSK albo JS8 tylko wtedy, gdy sieć ich używa.",
        },
    },
    "emcomm-own-name": {
        text: "Whose frequency it is, for example the name of the net or of the group.",
        polish: {
            text: "Czyja to częstotliwość, na przykład nazwa sieci albo grupy.",
        },
    },
    "emcomm-own-source": {
        text: "Where you have it from, with the year, for example “net rules 2026”: so that it can be checked later whether it is still true.",
        polish: {
            text: "Skąd ją masz, z rokiem, na przykład „regulamin sieci 2026”: żeby można było później sprawdzić, czy nadal obowiązuje.",
        },
    },
    "emcomm-net-call": {
        text: "The callsign of the station that reports to the net. Enter checks it in. A station already in the list: its details come up, and you can change them.",
        polish: {
            text: "Znak stacji, która zgłasza się do sieci. Enter wpisuje ją na listę. Gdy stacja już na niej jest, pokażą się jej dane i możesz je zmienić.",
        },
    },
    "emcomm-net-place": {
        text: "Where the station is now, as it says: town, street or locator. It may be somewhere else than its home address.",
        polish: {
            text: "Gdzie stacja jest teraz, tak jak podaje: miejscowość, ulica albo lokator. To może być inne miejsce niż jej adres domowy.",
        },
    },
    "emcomm-net-power": {
        text: "What the station runs on and for how long, for example “battery, 6 h” or “mains”. It tells you who will be there longest.",
        polish: {
            text: "Z czego stacja jest zasilana i na jak długo, na przykład „akumulator, 6 h” albo „sieć”. Dzięki temu wiesz, kto zostanie najdłużej.",
        },
    },
    "emcomm-net-note": {
        text: "Anything useful about the station: which bands it has, whom it can reach, whether it has a car.",
        polish: {
            text: "Wszystko, co się przyda: jakie stacja ma pasma, do kogo może dotrzeć, czy ma samochód.",
        },
    },
    "emcomm-duty-who": {
        text: "The callsign or the name of the operator who takes over this station from now on.",
        polish: {
            text: "Znak albo nazwisko operatora, który od teraz przejmuje tę stację.",
        },
    },
    "emcomm-duty-note": {
        text: "What the next operator has to know: messages waiting, who was promised an answer, what does not work.",
        polish: {
            text: "Co następny operator musi wiedzieć: jakie depesze czekają, komu obiecano odpowiedź, co nie działa.",
        },
    },
};
// In the language of the message's template (owner's decision 2026-12-13). The
// choice of the template itself is explained in both: it is where somebody
// who reads only one of them finds the other.
export function helpFor(id, received, template) {
    const help = HELP[id];
    if (help === undefined)
        return "";
    const pick = (texts) => (received ? (texts.received ?? texts.text) : texts.text);
    if (id === "emcomm-template")
        return `${pick(help)}\n\n${pick(help.polish)}`;
    return pick(template === "polish" ? help.polish : help);
}
// A "?" beside every field that has a text; the bubble opens under the mouse
// and on a tap; it closes on leaving, on a tap elsewhere and on Escape. Tab
// passes over it: a message is typed from field to field. `received`: which of the two texts applies now.
export function installHelp(root, bubble, received, template) {
    let shown = null;
    let pinned = false; // opened by a click: it stays when the mouse leaves
    const hide = () => {
        shown?.setAttribute("aria-expanded", "false");
        shown = null;
        pinned = false;
        bubble.hidden = true;
    };
    const show = (button, id) => {
        if (shown !== button)
            hide();
        shown = button;
        button.setAttribute("aria-expanded", "true");
        bubble.textContent = helpFor(id, received(), template());
        bubble.hidden = false;
        // Under the "?", inside the window; above it when there is no room below.
        const at = button.getBoundingClientRect();
        const box = bubble.getBoundingClientRect();
        const left = Math.max(8, Math.min(at.left - 20, window.innerWidth - box.width - 8));
        const below = at.bottom + 6;
        const top = below + box.height > window.innerHeight - 8 ? Math.max(8, at.top - box.height - 6) : below;
        bubble.style.left = `${left}px`;
        bubble.style.top = `${top}px`;
    };
    for (const id of Object.keys(HELP)) {
        const field = document.getElementById(id);
        const label = field?.closest("label");
        if (field === null || label === null || label === undefined || !root.contains(field))
            continue;
        const name = (label.firstChild?.textContent ?? "").trim();
        const button = document.createElement("button");
        button.type = "button";
        button.className = "emcomm-help";
        button.tabIndex = -1;
        button.textContent = "?";
        button.setAttribute("aria-label", `Help: ${name}`);
        button.setAttribute("aria-expanded", "false");
        button.setAttribute("aria-describedby", bubble.id);
        button.addEventListener("pointerenter", (e) => {
            if (e.pointerType === "mouse" && !pinned)
                show(button, id);
        });
        button.addEventListener("pointerleave", (e) => {
            if (e.pointerType === "mouse" && !pinned)
                hide();
        });
        button.addEventListener("click", (e) => {
            e.preventDefault(); // not a click on the label: the field keeps as it is
            if (shown === button && pinned)
                hide();
            else {
                show(button, id);
                pinned = true;
            }
        });
        // After the name, before the field; a field of several lines has it after its name too.
        label.insertBefore(button, label.firstChild?.nextSibling ?? null);
    }
    document.addEventListener("pointerdown", (e) => {
        if (shown !== null && e.target !== shown && e.target !== bubble)
            hide();
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape")
            hide();
    });
    root.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
}
