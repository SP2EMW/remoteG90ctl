// SPDX-License-Identifier: GPL-3.0-or-later
//
// The guide of the EmComm view (decisions.md D69): how to pass a message, what
// to say, spelling and Q codes, and what works without internet, in English and
// Polish. It comes with the page, so it can be read with no network but the
// station's own.
//
// The rules are those of the IARU HF International Emergency Operating
// Procedure (as adopted by the three regions, 1998) and of its Polish version
// by EmCom Polska, told in our own words; what is not from there is marked as
// practice or as this program's own. The phrases and the spelling are the ones
// "Read" uses (emcomm.ts).
import { PHRASES, spell, spellingTable } from "./emcomm.js";
export const SOURCES = [
    {
        name: "IARU HF International Emergency Operating Procedure (1998)",
        url: "https://www.iaru-r1.org/about-us/committees-and-working-groups/emcomm/emergency-operating-procedures/",
    },
    { name: "EmCom Polska, procedury (2022)", url: "https://emcom.net.pl/procedury/" },
];
const text = (t) => ({ kind: "text", text: t });
const list = (...items) => ({ kind: "list", items });
const steps = (...items) => ({ kind: "steps", items });
// The message every example uses: the quick preamble is enough for voice.
const NUMBER = "7";
const TIME = "1916";
function english() {
    const t = "international";
    const p = PHRASES[t];
    return [
        {
            title: "You hear emergency traffic",
            blocks: [
                steps("Stop transmitting and listen. “Emergency”, “welfare traffic” or QUF mean such traffic.", "Write down everything you hear, with the time.", "Stay on the frequency until you are sure that somebody is helping and you are not needed.", "Transmit only when you are sure that you can help.", "Do what the station controlling the net says. It is the station in the emergency, or one it has named."),
                text("Somebody disturbs the net: only the controlling station, or one it has named, asks them to stop."),
            ],
        },
        {
            title: "What to find out",
            blocks: [
                list("When: date, time, frequency.", "Where: the place of the emergency.", "What: what happened, what has to be done.", "How: how one can help.", "Who: who is able to help."),
                text("You pass messages on. Advice and planning belong to the people in charge of the relief."),
            ],
        },
        {
            title: "Reporting to a net",
            blocks: [
                steps("Listen first, until you know who controls the net.", "Give your callsign when the controlling station asks for reports, or in a pause.", "Say where you are, what power you have and for how long.", "Do not leave without saying so."),
                text("If you control the net yourself, keep the stations under “Stations”: “Check in” when one reports, “Heard” at each contact."),
                text("This part is common practice; the IARU's procedure only says to follow the controlling station."),
            ],
        },
        {
            title: "Passing a message by voice",
            blocks: [
                text("Write the message first, under “New message”. Short, as in a telegram, with an address good enough to find the person. Then open “Read”: it gives you the words one by one."),
                {
                    kind: "talk",
                    lines: [
                        ["you", "DL1ABC, this is SP1ABC. I have a message for you, over."],
                        ["DL1ABC", "This is DL1ABC. I am ready, over."],
                        [
                            "you",
                            `${p.begin}. ${p.number} ${spell(NUMBER, t)}. ${p.origin} ${spell("SP1ABC", t)}. ${p.time} ${spell(TIME, t)}. ${p.address}: Municipal Office. ${p.text}: station ready, battery power for twelve hours. ${p.signature}: station operator. ${p.end}.`,
                        ],
                        ["DL1ABC", "Repeat the word after “ready”, over."],
                        ["you", "Battery, over."],
                        ["DL1ABC", "Received number seven. DL1ABC out."],
                    ],
                },
                list("Read slowly: the other operator writes by hand.", "Release PTT between parts. After 180 s without a break the transmitter is locked until you unlock it.", "When you have read it, press “Mark as sent”. The station has it only when it says “received” with the number: then press “Confirmed” under “Message”.", "In an exercise turn EXERCISE on, and say it before and after the message."),
            ],
        },
        {
            title: "Receiving a message",
            blocks: [
                steps("Press “Received” and say that you are ready.", "Write exactly what you hear. Correct nothing, not even an obvious mistake.", "Count the words of the text. When the number differs from the check, the page warns you: ask for a repeat.", "Ask only for what is missing: “repeat the word after …”.", "Confirm with the number of the message, and save it."),
                text("Passing it on: the preamble, the address and the text stay as they came, also the number and the station of origin."),
            ],
        },
        {
            title: "Sending by RTTY, PSK or JS8",
            blocks: [
                steps("Agree with the other station on the frequency and the mode.", "Start the mode's window: “RTTY” or “PSK”, tuned to the net's signal, or “JS8”, its band and “Start”.", "Open the message, type the station into “send to”, press “Send by …” and read the preview.", "“Transmit” sends it once. “Stop” cuts it; it then counts as interrupted.", "Wait for the confirmation, as by voice."),
                text("JS8 gets through weak signals but needs minutes. RTTY takes about a minute and needs a good signal. PSK31 takes a little longer than RTTY and gets through weaker signals; PSK63 is twice as fast."),
                text("Received text: select it and press “To EmComm”, then check every field."),
            ],
        },
        {
            title: "Without internet",
            blocks: [
                list("The page, the log, the frequencies and this guide work without internet, as long as your device reaches the computer at the radio.", "Remote access by Tailscale may stop. At the station open http://127.0.0.1:8078 on the computer at the radio.", "JS8 and FT8 need the server's clock to be synchronised, or the server refuses to transmit. Use voice, RTTY or PSK then.", "Save power: lower the RF power, send short messages, agree on times to listen.", "Print the log or save it as TXT from time to time."),
            ],
        },
        { title: "Spelling", blocks: [{ kind: "table", rows: spellingTable() }] },
        {
            title: "Q codes",
            blocks: [
                {
                    kind: "table",
                    rows: [
                        ["QTC", "I have a message for you."],
                        ["QRV", "I am ready."],
                        ["QSL", "I confirm that I received it."],
                        ["QUF", "I have received an emergency signal from …"],
                        ["QTX", "I keep my station open for you until … With “?”: will you keep yours open?"],
                        ["QTV", "Listen for me on … kHz from … to … With “?”: shall I listen for you?"],
                        ["QUA", "Here is news of … With “?”: have you news of …?"],
                        ["QUM", "Normal working may be resumed. With “?”: may I resume it?"],
                        ["QOD", "I can use this language: 0 Dutch, 1 English, 2 French, 3 German, 4 Greek, 5 Italian, 6 Japanese, 7 Norwegian, 8 Russian, 9 Spanish."],
                    ],
                },
                text("For CW and digital modes. By voice say it in words."),
            ],
        },
    ];
}
function polish() {
    const t = "polish";
    const p = PHRASES[t];
    return [
        {
            title: "Słyszysz łączność kryzysową",
            blocks: [
                steps("Przestań nadawać i słuchaj. Poznasz ją po słowach „łączność kryzysowa”, „łączność ratunkowa”, „emergency”, „welfare traffic” albo po skrócie QUF.", "Zapisuj wszystko, co słyszysz, z godziną.", "Zostań na częstotliwości, dopóki nie masz pewności, że ktoś pomaga, a Ty nie jesteś potrzebny.", "Nadawaj tylko wtedy, gdy na pewno możesz pomóc.", "Rób to, co mówi stacja kierująca siecią. Jest nią stacja z miejsca zdarzenia albo ta, którą ona wyznaczyła."),
                text("Ktoś przeszkadza: o przerwanie nadawania prosi tylko stacja kierująca albo stacja przez nią wyznaczona."),
            ],
        },
        {
            title: "Czego się dowiedzieć",
            blocks: [
                list("Kiedy: data, godzina, częstotliwość.", "Gdzie: miejsce zdarzenia.", "Co: co się stało i co trzeba zrobić.", "Jak: jak można pomóc.", "Kto: kto może pomóc."),
                text("Ty przekazujesz wiadomości. Doradzanie i planowanie zostaw służbom, które prowadzą akcję."),
            ],
        },
        {
            title: "Zgłoszenie do sieci",
            blocks: [
                steps("Najpierw słuchaj, aż będziesz wiedzieć, kto kieruje siecią.", "Podaj swój znak, gdy stacja kierująca prosi o zgłoszenia, albo w przerwie.", "Powiedz, gdzie jesteś, z czego masz zasilanie i na jak długo.", "Nie odchodź bez uprzedzenia."),
                text("Jeśli sam kierujesz siecią, prowadź listę w zakładce „Stations”: „Check in”, gdy stacja się zgłasza, „Heard” przy każdym kontakcie."),
                text("Ta część to przyjęta praktyka; procedura IARU mówi tylko, żeby słuchać stacji kierującej."),
            ],
        },
        {
            title: "Nadanie depeszy głosem",
            blocks: [
                text("Najpierw napisz depeszę: „New message”. Krótko, jak telegram, z adresatem, którego da się znaleźć. Potem otwórz „Read”: podaje słowa po kolei."),
                {
                    kind: "talk",
                    lines: [
                        ["Ty", "SP2XYZ, tu SP1ABC. Mam dla Ciebie wiadomość, odbiór."],
                        ["SP2XYZ", "Tu SP2XYZ. Jestem gotowy, odbiór."],
                        [
                            "Ty",
                            `${p.begin}. ${p.number} ${spell(NUMBER, t)}. ${p.origin} ${spell("SP1ABC", t)}. ${p.time} ${spell(TIME, t)}. ${p.address}: Urząd Miasta. ${p.text}: stacja gotowa, zasilanie akumulatorowe na dwanaście godzin. ${p.signature}: operator stacji. ${p.end}.`,
                        ],
                        ["SP2XYZ", "Powtórz słowo po „gotowa”, odbiór."],
                        ["Ty", "Zasilanie, odbiór."],
                        ["SP2XYZ", "Odebrałem numer siedem. Tu SP2XYZ, bez odbioru."],
                    ],
                },
                list("Czytaj powoli: druga osoba pisze ręcznie.", "Puszczaj PTT między częściami. Po 180 s bez przerwy nadajnik się blokuje, aż go odblokujesz.", "Po przeczytaniu kliknij „Mark as sent”. Depesza jest odebrana dopiero wtedy, gdy stacja powie „odebrałem” i poda numer: wtedy kliknij „Confirmed” w zakładce „Message”.", "W ćwiczeniach włącz EXERCISE i mów „ćwiczenia” przed depeszą i po niej."),
            ],
        },
        {
            title: "Odbiór depeszy",
            blocks: [
                steps("Kliknij „Received” i powiedz, że jesteś gotowy.", "Pisz dokładnie to, co słyszysz. Niczego nie poprawiaj, nawet oczywistej pomyłki.", "Policz słowa tekstu. Gdy liczba nie zgadza się z polem check, strona ostrzeże: poproś o powtórzenie.", "Proś tylko o to, czego brakuje: „powtórz słowo po …”.", "Potwierdź, podając numer depeszy, i zapisz ją."),
                text("Przekazując dalej, zostaw nagłówek, adresata i tekst tak, jak przyszły, razem z numerem i stacją nadania."),
            ],
        },
        {
            title: "Wysyłanie przez RTTY, PSK albo JS8",
            blocks: [
                steps("Uzgodnij z drugą stacją częstotliwość i emisję.", "Uruchom okno emisji: „RTTY” albo „PSK”, dostrojone do sygnału sieci, albo „JS8”, pasmo i „Start”.", "Otwórz depeszę, wpisz stację w „send to”, kliknij „Send by …” i przeczytaj podgląd.", "„Transmit” nadaje ją jeden raz. „Stop” przerywa; depesza liczy się wtedy jako przerwana.", "Poczekaj na potwierdzenie, tak jak przy łączności głosowej."),
                text("JS8 przechodzi przy słabych sygnałach, ale trwa kilka minut. RTTY trwa około minuty i potrzebuje dobrego sygnału. PSK31 trwa trochę dłużej niż RTTY i przechodzi przy słabszych sygnałach; PSK63 jest dwa razy szybszy."),
                text("Odebrany tekst zaznacz i kliknij „To EmComm”, a potem sprawdź każde pole."),
            ],
        },
        {
            title: "Bez internetu",
            blocks: [
                list("Strona, dziennik, częstotliwości i ta ściąga działają bez internetu, dopóki Twoje urządzenie łączy się z komputerem przy radiu.", "Dostęp zdalny przez Tailscale może przestać działać. Na stacji otwórz http://127.0.0.1:8078 na komputerze przy radiu.", "JS8 i FT8 wymagają zsynchronizowanego zegara serwera, inaczej serwer odmówi nadawania. Zostaje głos, RTTY i PSK.", "Oszczędzaj prąd: mniejsza moc, krótkie depesze, umówione godziny nasłuchu.", "Co jakiś czas wydrukuj dziennik albo zapisz go jako TXT."),
            ],
        },
        { title: "Literowanie", blocks: [{ kind: "table", rows: spellingTable() }] },
        {
            title: "Kody Q",
            blocks: [
                {
                    kind: "table",
                    rows: [
                        ["QTC", "Mam dla Ciebie wiadomość."],
                        ["QRV", "Jestem gotowy."],
                        ["QSL", "Potwierdzam odbiór."],
                        ["QUF", "Odebrałem sygnał alarmowy od …"],
                        ["QTX", "Będę w gotowości do … Z „?”: czy będziesz w gotowości?"],
                        ["QTV", "Nasłuchuj za mnie na … kHz od … do … Z „?”: czy mam nasłuchiwać za Ciebie?"],
                        ["QUA", "Mam wiadomości o … Z „?”: czy masz wiadomości o …?"],
                        ["QUM", "Można wrócić do normalnej pracy. Z „?”: czy mogę wrócić?"],
                        ["QOD", "Mogę rozmawiać w języku: 0 holenderski, 1 angielski, 2 francuski, 3 niemiecki, 4 grecki, 5 włoski, 6 japoński, 7 norweski, 8 rosyjski, 9 hiszpański."],
                    ],
                },
                text("Do telegrafii i emisji cyfrowych. Głosem mów to zwykłymi słowami."),
            ],
        },
    ];
}
export function guide(language) {
    return language === "polish" ? polish() : english();
}
// Every part closed but the first: on a phone the titles are the contents.
export function showGuide(root, language) {
    root.lang = language === "polish" ? "pl" : "en";
    root.replaceChildren(...guide(language).map((section, i) => {
        const details = document.createElement("details");
        details.open = i === 0;
        const summary = document.createElement("summary");
        summary.textContent = section.title;
        details.append(summary, ...section.blocks.map(block));
        return details;
    }));
}
function block(b) {
    if (b.kind === "text") {
        const p = document.createElement("p");
        p.textContent = b.text;
        return p;
    }
    if (b.kind === "list" || b.kind === "steps") {
        const items = document.createElement(b.kind === "steps" ? "ol" : "ul");
        items.append(...b.items.map((item) => {
            const li = document.createElement("li");
            li.textContent = item;
            return li;
        }));
        return items;
    }
    const table = document.createElement("table");
    const rows = b.kind === "talk" ? b.lines : b.rows;
    table.className = b.kind === "talk" ? "emcomm-talk" : "";
    table.append(...rows.map((cells) => {
        const tr = document.createElement("tr");
        tr.append(...cells.map((c) => {
            const td = document.createElement("td");
            td.textContent = c;
            return td;
        }));
        return tr;
    }));
    return table;
}
