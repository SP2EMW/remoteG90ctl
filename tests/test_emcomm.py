# SPDX-License-Identifier: GPL-3.0-or-later
"""The EmComm message log (decisions.md D69): what is kept, and that it never
transmits or changes the radio."""

import csv
import io
import json
import sqlite3
import stat
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from remoteg90ctl.bandplan import in_band
from remoteg90ctl.server import emcomm, emcomm_freq
from remoteg90ctl.server.emcomm import (
    EMCOMM_NET_REQUESTS,
    EMCOMM_REQUESTS,
    EmcommError,
    EmcommLog,
    count_words,
)
from remoteg90ctl.server.main import open_emcomm
from remoteg90ctl.server.protocol import REQUEST_PERMISSIONS, Permission
from server_helpers import radio_changes
from test_ft8_tx import web  # noqa: F401  (web is a fixture)
from test_web import FIRST, OURS, ask

ROOT = Path(__file__).resolve().parents[1]
ME = FIRST["callsign"]
# The examples of the IARU procedure and of EmCom Polska's.
IARU = (
    "please send us information about following persons stop walter smith harbour street 4 stop "
    "adam brown and family water avenue 16 stop eva black rain-way 28"
)
POLISH = (
    "Proszę o informacje o następujących osobach stop Jan Nowak ulica Wierzbowa 4 "
    "stop Adam Kowalski z rodziną Aleja Kwiatowa 16 stop"
)
FULL = {
    "precedence": "P",
    "origin": "sp1abc",
    "place": "pool-town",
    "time": "2215",
    "date": "2026-01-14",
    "address": "red cross lake city",
    "text": IARU,
    "signature": "information bureau",
}
HEARD = {"station": "DL1ABC", "freq_hz": 3_760_000, "mode": "L-D"}


class Clock:
    def __init__(self) -> None:
        self.now = 1_790_000_000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def log(tmp_path: Path, clock: Clock) -> EmcommLog:
    return EmcommLog(tmp_path, clock=clock)


def test_the_check_counts_the_words_of_the_text() -> None:
    assert count_words(IARU) == 26
    assert count_words(POLISH) == 21
    assert count_words("osobach X Jan Kowalski") == 4
    assert count_words(" ") == 0


def test_a_message_of_ours_from_draft_to_confirmed(log: EmcommLog, clock: Clock) -> None:
    draft = log.add(ME, "sent", {**FULL, "check": 99})
    assert (draft["state"], draft["content"]["number"], draft["events"]) == ("draft", 1, [])
    assert draft["content"]["check"] == 26  # counted, whatever the page gave
    assert draft["content"]["origin"] == "SP1ABC"
    assert log.add(ME, "sent", FULL)["content"]["number"] == 2
    # A draft is changed in place.
    changed = log.update("SP2XYZ", draft["id"], {**draft["content"], "text": "two  ambulances"})
    assert (changed["versions"], changed["content"]["check"]) == (1, 2)
    assert changed["content"]["text"] == "two  ambulances"  # kept as written
    clock.now += 60
    sent = log.mark(ME, draft["id"], "sent", HEARD)
    assert (sent["state"], sent["events"][0]["station"]) == ("sent", "DL1ABC")
    log.mark(ME, draft["id"], "undelivered")
    log.mark(ME, draft["id"], "sent", {"at": clock.now - 5, "station": "OK1XYZ"})
    done = log.mark("SP2XYZ", draft["id"], "confirmed", {"station": "OK1XYZ", "note": "QSL 1"})
    assert [e["state"] for e in done["events"]] == ["sent", "undelivered", "sent", "confirmed"]
    assert done["events"][-1]["account"] == "SP2XYZ"
    assert done["events"][2]["at"] == clock.now - 5
    assert done["account"] == ME


def test_a_correction_keeps_the_first_version(log: EmcommLog) -> None:
    got = log.add(ME, "received", {**FULL, "number": 32, "check": 25}, HEARD)
    assert (got["state"], got["words"], got["check_ok"]) == ("received", 26, False)
    assert got["content"]["check"] == 25  # as received, never corrected
    fixed = log.update("SP2XYZ", got["id"], {**got["content"], "check": 26})
    assert (fixed["versions"], fixed["check_ok"]) == (2, True)
    assert [v["content"]["check"] for v in fixed["history"]] == [25, 26]
    assert [v["account"] for v in fixed["history"]] == [ME, "SP2XYZ"]
    assert log.update(ME, got["id"], fixed["content"])["versions"] == 2  # nothing changed
    assert log.mark(ME, got["id"], "passed_on", {"station": "SP9ZZZ"})["state"] == "passed_on"


def test_only_a_draft_is_deleted(log: EmcommLog) -> None:
    draft = log.add(ME, "sent", FULL)
    got = log.add(ME, "received", {"form": "free", "text": "QRV"}, HEARD)
    log.delete(draft["id"])
    with pytest.raises(EmcommError) as unknown:
        log.get(draft["id"])
    assert unknown.value.code == "unknown_message"
    with pytest.raises(EmcommError):
        log.delete(got["id"])
    assert log.messages()[1] == 1


def test_an_incomplete_message_is_not_marked_as_sent(log: EmcommLog) -> None:
    draft = log.add(ME, "sent", {"text": "help", "address": "x"})
    with pytest.raises(EmcommError) as refused:
        log.mark(ME, draft["id"], "sent")
    assert "precedence, origin, place, time, date, signature" in refused.value.message
    assert log.get(draft["id"])["state"] == "draft"
    quick = log.add(
        ME,
        "sent",
        {"form": "quick", "origin": ME, "time": "1832", "address": "hospital", "text": "two more"},
    )
    assert quick["content"]["check"] is None
    assert log.mark(ME, quick["id"], "sent")["state"] == "sent"
    with pytest.raises(EmcommError):  # nor emptied afterwards
        log.update(ME, quick["id"], {**quick["content"], "text": ""})
    free = log.add(ME, "sent", {"form": "free", "text": "net at 18"})
    assert free["content"]["number"] is None
    assert log.mark(ME, free["id"], "sent")["state"] == "sent"


@pytest.mark.parametrize(
    "content",
    [
        None,
        "text",
        {"text": "x", "colour": "red"},
        {"text": 5},
        {"text": "x" * 1001},
        {"text": "a\x1b[2Jb"},
        {"text": f"a{chr(0x202E)}b"},
        {"text": "x", "address": "a\x00"},
        {"text": "x", "place": "a\nb"},
        {"text": "x", "precedence": "Z"},
        {"text": "x", "precedence": ["P"]},
        {"text": "x", "form": "long"},
        {"text": "x", "form": None},
        {"text": "x", "template": "german"},
        {"text": "x", "exercise": "yes"},
        {"text": "x", "number": 0},
        {"text": "x", "number": True},
        {"text": "x", "check": 1.5},
        {"text": "x", "origin": "SP 1ABC"},
        {"text": "x", "origin": "/"},
        {"text": "x", "time": "2460"},
        {"text": "x", "time": "12:00"},
        {"text": "x", "date": "2026-02-30"},
        {"text": "x", "date": "20260228"},
    ],
)
def test_content_that_is_refused(log: EmcommLog, content: object) -> None:
    for direction in ("sent", "received"):
        with pytest.raises(EmcommError) as refused:
            log.add(ME, direction, content, HEARD if direction == "received" else None)
        assert refused.value.code == "invalid_value"
    assert log.messages()[1] == 0


@pytest.mark.parametrize(
    "event",
    [
        None,
        {},
        "DL1ABC",
        {**HEARD, "station": "DL 1"},
        {**HEARD, "freq_hz": "3760"},
        {**HEARD, "freq_hz": -1},
        {**HEARD, "mode": "U D"},
        {**HEARD, "at": float("nan")},
        {**HEARD, "at": float("inf")},
        {**HEARD, "at": True},
        {**HEARD, "at": 9e12},
        {**HEARD, "note": "a\nb"},
        {**HEARD, "power": 5},
    ],
)
def test_events_that_are_refused(log: EmcommLog, event: object) -> None:
    with pytest.raises(EmcommError):
        log.add(ME, "received", {"text": "x"}, event)
    assert log.messages()[1] == 0


def test_states_that_are_refused(log: EmcommLog) -> None:
    draft = log.add(ME, "sent", FULL)
    got = log.add(ME, "received", {"text": "x"}, HEARD)
    for message, state in (
        (draft, "confirmed"),
        (draft, "draft"),
        (draft, "passed_on"),
        (got, "sent"),
        (got, "received"),
        (got, None),
    ):
        with pytest.raises(EmcommError):
            log.mark(ME, message["id"], state)
    with pytest.raises(EmcommError):
        log.add(ME, "sent", FULL, HEARD)  # sent only by marking it


def test_a_transmission_that_was_cut_is_not_sent(log: EmcommLog) -> None:
    draft = log.add(ME, "sent", FULL)
    cut = log.mark(ME, draft["id"], "interrupted", {**HEARD, "note": "stopped by the operator"})
    assert cut["state"] == "interrupted"
    with pytest.raises(EmcommError):
        log.delete(draft["id"])  # a part of it was on the air
    assert log.mark(ME, draft["id"], "sent", HEARD)["state"] == "sent"
    got = log.add(ME, "received", {"text": "x"}, HEARD)
    assert log.mark(ME, got["id"], "interrupted")["state"] == "interrupted"
    incomplete = log.add(ME, "sent", {"text": "x"})
    with pytest.raises(EmcommError):
        log.mark(ME, incomplete["id"], "interrupted")


def test_the_list_and_its_search(log: EmcommLog, clock: Clock) -> None:
    for i in range(3):
        clock.now += 1
        log.add(ME, "received", {"text": f"Ćma {i}"}, {**HEARD, "station": f"DL{i}ABC"})
    log.update(ME, 1, {"text": "replaced"})
    messages, total = log.messages(limit=2)
    assert ([m["content"]["text"] for m in messages], total) == (["Ćma 2", "Ćma 1"], 3)
    assert log.messages("ćMA")[1] == 2  # the latest version only
    assert log.messages("dl0a")[1] == 1
    assert log.messages("%")[1] == 0
    assert log.messages("international")[1] == 0  # not the names of the choices


def test_the_log_cannot_fill_the_disk(log: EmcommLog, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(emcomm, "MAX_MESSAGES", 1)
    monkeypatch.setattr(emcomm, "MAX_VERSIONS", 2)
    got = log.add(ME, "received", {"text": "x"}, HEARD)
    for attempt in (
        lambda: log.add(ME, "received", {"text": "y"}, HEARD),
        lambda: [log.update(ME, got["id"], {"text": str(i)}) for i in range(3)],
        lambda: [log.mark(ME, got["id"], "delivered", {"note": str(i)}) for i in range(3)],
    ):
        with pytest.raises(EmcommError) as full:
            attempt()
        assert full.value.code == "emcomm_full"
    kept = log.get(got["id"])
    assert (kept["versions"], len(kept["events"])) == (2, 2)


def test_the_log_survives_a_restart_and_is_private(tmp_path: Path) -> None:
    first = EmcommLog(tmp_path)
    first.add(ME, "sent", FULL)
    first.close()
    second = EmcommLog(tmp_path)
    assert second.messages()[1] == 1
    for file in tmp_path.iterdir():
        assert stat.S_IMODE(file.stat().st_mode) == 0o600, file


def test_a_log_that_cannot_be_used_is_left_alone(tmp_path: Path) -> None:
    path = tmp_path / emcomm.EMCOMM_FILE
    path.write_bytes(b"not a database, but somebody's file" * 40)
    before = path.read_bytes()
    assert open_emcomm(tmp_path) is None
    assert path.read_bytes() == before
    path.unlink()
    newer = sqlite3.connect(path)
    newer.execute("PRAGMA user_version=99")
    newer.close()
    assert open_emcomm(tmp_path) is None


def test_the_export(log: EmcommLog) -> None:
    got = log.add(ME, "received", {**FULL, "number": 32, "check": 25, "text": "=1+1 żółw"}, HEARD)
    log.mark(ME, got["id"], "passed_on", {"station": "SP9ZZZ", "note": "@by phone"})
    log.update(ME, got["id"], {**got["content"], "text": "=2 żółw", "exercise": True})
    log.add(ME, "sent", FULL)
    results: list[str] = []
    # As the server does it: from another thread, while this one has the log.
    for kind in ("csv", "txt"):
        thread = threading.Thread(target=lambda k=kind: results.append(log.export(k)))
        thread.start()
        thread.join()
    rows = list(csv.DictReader(io.StringIO(results[0])))
    assert [(r["direction"], r["state"]) for r in rows] == [
        ("received", "received"),
        ("received", "passed_on"),
        ("sent", "draft"),
    ]
    # A cell a spreadsheet would run as a formula is kept as text.
    assert rows[0]["text"] == "'=2 żółw"
    assert rows[1]["note"] == "'@by phone"
    # Every sign a formula can start with (data review 2026-12-18, weak tests);
    # a tab or a line break cannot be in the log at all.
    for sign in ("+", "-"):
        log.add(ME, "sent", {**FULL, "text": f"{sign}1+1 cmd"})
    signed = list(csv.DictReader(io.StringIO(log.export("csv"))))[-2:]
    assert [r["text"] for r in signed] == ["'+1+1 cmd", "'-1+1 cmd"]
    assert (rows[0]["freq_khz"], rows[0]["exercise"], rows[0]["versions"]) == ("3760", "yes", "2")
    assert "=1+1 żółw" in results[1]  # every version
    assert "*** EXERCISE ***" in results[1]
    assert "CHECK DOES NOT AGREE: 2 words, check 25" in results[1]


def test_every_request_needs_the_permission_to_write_the_log() -> None:
    assert {REQUEST_PERMISSIONS[r] for r in EMCOMM_REQUESTS | EMCOMM_NET_REQUESTS} == {
        Permission.LOG
    }


def test_the_log_has_no_path_to_transmitting() -> None:
    """AGENTS.md section 10: the module imports nothing of the program."""
    code = (
        "import sys; import remoteg90ctl.server.emcomm;"
        "print(sorted(m for m in sys.modules if m.startswith('remoteg90ctl')))"
    )
    loaded = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], check=True, capture_output=True, text=True
    ).stdout
    assert loaded.strip() == "['remoteg90ctl', 'remoteg90ctl.server', 'remoteg90ctl.server.emcomm']"


def test_the_log_keeps_what_was_sent(log: EmcommLog, clock: Clock) -> None:
    draft = log.add(ME, "sent", {**FULL, "text": "old text"})
    gone_out = draft["content"]
    clock.now += 30
    log.update("SP2XYZ", draft["id"], {**gone_out, "text": "new text never sent"})
    clock.now += 30
    log.mark(ME, draft["id"], "sent", {"station": "DL1ABC", "ago_s": 50}, gone_out)
    kept = log.get(draft["id"])
    assert [(v["n"], v["account"], v["content"]["text"]) for v in kept["history"]] == [
        (1, ME, "old text"),
        (2, "SP2XYZ", "new text never sent"),  # a correction made later
    ]
    assert kept["events"][0]["at"] == clock.now - 50
    # Unchanged: one version. A change that is not complete is no correction.
    same = log.add(ME, "sent", FULL)
    assert log.mark(ME, same["id"], "sent", None, same["content"])["versions"] == 1
    half = log.add(ME, "sent", FULL)
    log.update(ME, half["id"], {**half["content"], "text": ""})
    marked = log.mark(ME, half["id"], "interrupted", None, half["content"])
    assert (marked["versions"], marked["content"]["text"]) == (1, IARU)
    # A message already sent keeps its versions as they are.
    assert log.mark(ME, half["id"], "sent", None, gone_out)["content"]["text"] == IARU
    with pytest.raises(EmcommError):
        log.mark(ME, half["id"], "sent", None, {"text": 5})


def test_an_entry_sent_again_is_kept_once(log: EmcommLog, clock: Clock) -> None:
    draft = log.add(ME, "sent", FULL)["id"]
    cut = {**HEARD, "note": "cut after 4 s"}
    log.mark(ME, draft, "interrupted", {**cut, "ago_s": 1})
    clock.now += 60  # the page was loaded again and did not know
    assert len(log.mark(ME, draft, "interrupted", {**cut, "ago_s": 62})["events"]) == 1
    assert len(log.mark(ME, draft, "interrupted", {**cut, "ago_s": 5})["events"]) == 2  # another
    assert len(log.mark(ME, draft, "sent", {**cut, "ago_s": 5})["events"]) == 3


def test_when_it_happened_by_the_servers_clock(log: EmcommLog, clock: Clock) -> None:
    draft = log.add(ME, "sent", FULL)["id"]
    log.mark(ME, draft, "sent", {"ago_s": 12.5})
    assert log.get(draft)["events"][0]["at"] == clock.now - 12.5
    log.station_in(ME, {"call": "SP1ABC", "ago_s": 60})
    assert log.stations()["stations"][0]["checked_in"] == clock.now - 60
    assert log.stations()["now"] == clock.now
    wrong: object
    for wrong in (-1, "5", True, float("nan"), 31 * 86400):
        with pytest.raises(EmcommError, match="ago_s"):
            log.mark(ME, draft, "sent", {"ago_s": wrong})
    with pytest.raises(EmcommError, match="ago_s"):
        log.mark(ME, draft, "sent", {"ago_s": 5, "at": clock.now})


def test_stations_check_in_are_heard_and_check_out(log: EmcommLog, clock: Clock) -> None:
    start = clock.now
    log.station_in(ME, {"call": "sp1abc", "place": "Łódź", "power": "battery", "mode": "LSB"})
    clock.now += 60
    log.station_in(ME, {"call": "DL1ABC", "mode": "JS8", "at": clock.now - 30})
    first, second = log.stations()["stations"]
    assert (first["call"], first["place"], first["checked_in"]) == ("SP1ABC", "Łódź", start)
    assert (second["last_contact"], second["mode"]) == (clock.now - 30, "JS8")
    clock.now += 60
    log.station_heard(ME, {"call": "SP1ABC", "mode": "CW"})
    heard = log.stations()["stations"][0]
    assert (heard["last_contact"], heard["checked_in"], heard["mode"]) == (clock.now, start, "CW")
    # The same station again: what is known of it changes, it stays checked in.
    log.station_in("SP2XYZ", {"call": "SP1ABC", "place": "Zgierz"})
    assert log.stations()["stations"][0]["last_contact"] == clock.now
    clock.now += 60
    log.station_in("SP2XYZ", {"call": "SP1ABC", "place": "Zgierz"})  # nothing new: it called again
    changed = log.stations()["stations"][0]
    assert changed["last_contact"] == clock.now
    assert (changed["place"], changed["power"], changed["checked_in"]) == ("Zgierz", "", start)
    log.station_out(ME, {"call": "SP1ABC"})
    calls = [(s["call"], s["checked_out"]) for s in log.stations()["stations"]]
    assert calls == [("DL1ABC", None), ("SP1ABC", clock.now)]
    for request in (log.station_out, log.station_heard):
        with pytest.raises(EmcommError, match="not checked in") as refused:
            request(ME, {"call": "SP1ABC"})
        assert refused.value.code == "unknown_station"
    clock.now += 86401
    assert [s["call"] for s in log.stations()["stations"]] == ["DL1ABC"]
    log.station_in(ME, {"call": "SP1ABC"})
    again = log.stations()["stations"][1]
    assert (again["checked_in"], again["checked_out"], again["place"]) == (clock.now, None, "")
    text = log.export("txt")
    for line in ("SP1ABC checked in: Łódź; battery", "SP1ABC details changed: Zgierz", "heard: CW"):
        assert line in text
    assert text.count("details changed") == 1


def test_a_callsign_typed_by_mistake_leaves_the_list(log: EmcommLog) -> None:
    for call in ("SP1ABC", "SP1ABD"):
        log.station_in(ME, {"call": call})
    log.station_remove(ME, {"call": "sp1abd"})
    assert [s["call"] for s in log.stations()["stations"]] == ["SP1ABC"]
    text = log.export("txt")  # what was entered stays
    assert "SP1ABD checked in" in text
    assert "SP1ABD taken off the list, a mistake" in text
    log.station_out(ME, {"call": "SP1ABC"})
    log.station_remove(ME, {"call": "SP1ABC"})  # also one checked out
    assert log.stations()["stations"] == []
    with pytest.raises(EmcommError, match="not in the list"):
        log.station_remove(ME, {"call": "SP1ABC"})


def test_a_message_is_a_contact_with_a_station_in_the_net(log: EmcommLog, clock: Clock) -> None:
    def last() -> float:
        return float(log.stations()["stations"][0]["last_contact"])

    log.station_in(ME, {"call": "DL1ABC"})
    clock.now += 100
    log.add(ME, "received", FULL, {**HEARD, "at": clock.now - 10})
    assert last() == clock.now - 10
    draft = log.add(ME, "sent", FULL)["id"]
    clock.now += 100
    log.mark(ME, draft, "interrupted", HEARD)
    log.mark(ME, draft, "undelivered", HEARD)
    assert last() == clock.now - 110  # no contact
    log.mark(ME, draft, "sent", HEARD)
    assert last() == clock.now
    log.mark(ME, draft, "confirmed", {**HEARD, "at": clock.now - 50})  # written down later
    log.mark(ME, draft, "sent", {"station": "@SPEMCOMM"})
    log.mark(ME, draft, "sent", {"station": "OK1XYZ"})
    assert last() == clock.now
    # A time ahead of the clock is no reason to think it was heard later.
    log.mark(ME, draft, "sent", {**HEARD, "at": clock.now + 3600})
    assert last() == clock.now
    assert [s["call"] for s in log.stations()["stations"]] == ["DL1ABC"]  # nobody is added
    log.station_out(ME, {"call": "DL1ABC"})
    clock.now += 100
    log.mark(ME, draft, "sent", HEARD)
    assert log.stations()["stations"][0]["checked_out"] == clock.now - 100


def test_the_duty_is_handed_over(log: EmcommLog, clock: Clock) -> None:
    log.hand_over(ME, {"operator": "SP2XYZ", "note": "=no traffic", "exercise": True})
    clock.now += 60
    log.hand_over("SP2XYZ", {"operator": "SP1ABC"})
    duty = log.stations()["duty"]
    assert [(d["operator"], d["account"]) for d in duty] == [("SP1ABC", "SP2XYZ"), ("SP2XYZ", ME)]
    assert (duty[1]["note"], duty[1]["exercise"], duty[0]["exercise"]) == (
        "=no traffic",
        True,
        False,
    )
    rows = list(csv.DictReader(io.StringIO(log.export("csv"))))
    assert [(r["direction"], r["state"], r["station"]) for r in rows] == [
        ("net", "hand_over", "SP2XYZ"),
        ("net", "hand_over", "SP1ABC"),
    ]
    assert (rows[0]["note"], rows[0]["exercise"], rows[0]["versions"]) == (
        "'=no traffic",
        "yes",
        "",
    )
    assert "SP2XYZ took over the duty: =no traffic" in log.export("txt")


@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"call": "@SPEMCOMM"},
        {"call": "SP1 ABC"},
        {"call": 5},
        {"call": "SP1ABC", "place": "x" * 61},
        {"call": "SP1ABC", "power": "x" * 41},
        {"call": "SP1ABC", "note": "a\x07"},
        {"call": "SP1ABC", "at": "now"},
        {"call": "SP1ABC", "mode": "L S B"},
        {"call": "SP1ABC", "freq_hz": -1},
        {"call": "SP1ABC", "exercise": "yes"},
    ],
)
def test_stations_that_are_refused(log: EmcommLog, fields: dict[str, Any]) -> None:
    with pytest.raises(EmcommError) as refused:
        log.station_in(ME, fields)
    assert refused.value.code == "invalid_value"
    listed = log.stations()
    assert (listed["stations"], listed["duty"]) == ([], [])  # all of a change or nothing
    with pytest.raises(EmcommError):
        log.hand_over(ME, {"note": "nobody named"})


def test_the_list_of_stations_cannot_fill_the_disk(
    log: EmcommLog, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(emcomm, "MAX_STATIONS", 1)
    monkeypatch.setattr(emcomm, "MAX_NET_EVENTS", 2)
    log.station_in(ME, {"call": "SP1ABC"})
    with pytest.raises(EmcommError, match="at most 1 stations"):
        log.station_in(ME, {"call": "DL1ABC"})
    log.station_heard(ME, {"call": "SP1ABC"})
    with pytest.raises(EmcommError, match="at most 2 entries"):
        log.station_heard(ME, {"call": "SP1ABC"})


def test_a_log_made_before_the_stations_gets_them(tmp_path: Path) -> None:
    old = EmcommLog(tmp_path)
    old.add(ME, "sent", FULL)
    old._db.executescript("DROP TABLE station; DROP TABLE net_event;")
    old.close()
    log = EmcommLog(tmp_path)
    log.station_in(ME, {"call": "SP1ABC"})
    assert log.messages()[1] == 1
    assert len(log.stations()["stations"]) == 1
    log.close()


async def test_the_station_requests(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    written = len(system.harness.port.written)
    answer = await ask(ws, "emcomm_station_in", call="SP1ABC", place="Łódź", exercise=True)
    assert [s["call"] for s in answer["stations"]] == ["SP1ABC"]
    assert (await ask(ws, "emcomm_station_heard", call="OK1XYZ"))["error"] == "unknown_station"
    assert (await ask(ws, "emcomm_station_heard", call="SP1ABC", mode="LSB"))["ok"]
    assert (await ask(ws, "emcomm_hand_over", operator="SP2XYZ", note="quiet"))["duty"]
    assert (await ask(ws, "emcomm_station_out", call="SP1ABC"))["stations"][0]["checked_out"]
    assert (await ask(ws, "emcomm_station_remove", call="SP1ABC"))["stations"] == []
    listed = await ask(ws, "emcomm_stations")
    assert (listed["duty"][0]["operator"], listed["duty"][0]["account"]) == ("SP2XYZ", ME)
    assert not system.ptt_active
    assert system.harness.tx_events("tx_start") == []
    # Nothing of it changes the radio (data review 2026-12-18, weak tests).
    assert radio_changes(system, system.harness.port.written[written:]) == []
    await ws.close()


async def test_the_requests(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    written = len(system.harness.port.written)
    added = await ask(ws, "emcomm_add", direction="sent", content=FULL)
    assert added["ok"], added
    message_id = added["message"]["id"]
    changed = await ask(
        ws, "emcomm_update", message_id=message_id, content={**FULL, "place": "Wrocław"}
    )
    assert changed["message"]["content"]["place"] == "Wrocław"
    marked = await ask(ws, "emcomm_mark", message_id=message_id, state="sent", event=HEARD)
    assert marked["message"]["events"][0]["account"] == ME
    # Saying that it was sent keys nothing.
    assert not system.ptt_active
    assert system.harness.tx_events("tx_start") == []
    assert (await ask(ws, "emcomm_get", message_id=message_id))["message"]["history"]
    listed = await ask(ws, "emcomm_list", search="wrocław")
    assert listed["total"] == 1
    assert abs(listed["now"] - time.time()) < 5
    assert "clock_synchronized" in listed
    assert (await ask(ws, "emcomm_delete", message_id=message_id))["error"] == "invalid_value"
    assert (await ask(ws, "emcomm_get", message_id="1"))["error"] == "invalid_value"
    assert (await ask(ws, "emcomm_get", message_id=99))["error"] == "unknown_message"
    # The longest message fits into one request.
    longest = {**FULL, "text": "ż" * 1000, "address": "ż" * 200, "signature": "ż" * 200}
    event = {**HEARD, "note": "ż" * 200}
    request = {"v": 2, "id": 9001, "type": "emcomm_add", "direction": "received"}
    # As the browser writes it: JSON.stringify leaves letters as they are.
    await ws.send_str(
        json.dumps({**request, "content": longest, "event": event}, ensure_ascii=False)
    )
    while (long := await ws.receive_json(timeout=5)).get("id") != 9001:
        pass
    assert long["ok"], long
    for kind, beginning in (("csv", "id,direction"), ("txt", "EMCOMM MESSAGE LOG")):
        response = await client.get(f"/api/emcomm.{kind}", headers=OURS)
        assert response.status == 200
        assert "attachment" in response.headers["Content-Disposition"]
        assert (await response.text()).startswith(beginning)
    # Nothing of it changes the radio (data review 2026-12-18, weak tests).
    assert radio_changes(system, system.harness.port.written[written:]) == []
    await ws.close()


async def test_the_pages_hear_of_a_change_and_a_stranger_gets_nothing(web: Any) -> None:  # noqa: F811
    _, client, _, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    await ws.send_json(
        {"v": 2, "id": 9000, "type": "emcomm_add", "direction": "sent", "content": FULL}
    )
    events = []
    while (data := await ws.receive_json(timeout=5)).get("id") != 9000:
        events.append(data.get("event"))
    assert "emcomm_changed" in events
    await ws.close()
    client.session.cookie_jar.clear()
    response = await client.get("/api/emcomm.txt", headers=OURS)
    assert response.status == 401


# Emergency frequencies


def test_the_iaru_centres_lie_in_the_bands_of_their_region() -> None:
    assert set(emcomm_freq.CENTRES_HZ) == {1, 2, 3}
    for region, centres in emcomm_freq.CENTRES_HZ.items():
        for hz in centres:
            # The whole voice signal, as "Set radio" sets it: L-D below 10 MHz, U-D above.
            low, high = (hz - 3000, hz) if hz < 10_000_000 else (hz, hz + 3000)
            assert in_band(region, low, high), (region, hz)


ENTRY = {"freq_hz": 3_740_000, "mode": "SSB", "name": "SP EmCom", "source": "exercise 2018"}


def test_the_stations_own_frequencies(tmp_path: Path) -> None:
    own = emcomm_freq.StationFrequencies(tmp_path)
    own.add(ENTRY)
    own.add({**ENTRY, "freq_hz": 3_595_000, "mode": "RTTY"})
    assert [e["freq_hz"] for e in own.entries()] == [3_595_000, 3_740_000]
    with pytest.raises(emcomm_freq.FrequencyError):
        own.add(ENTRY)  # twice
    again = emcomm_freq.StationFrequencies(tmp_path)
    assert again.entries() == own.entries()
    file = tmp_path / emcomm_freq.FREQUENCIES_FILE
    assert stat.S_IMODE(file.stat().st_mode) == 0o600
    again.delete(1)
    assert [e["id"] for e in again.entries()] == [2]
    with pytest.raises(emcomm_freq.FrequencyError):
        again.delete(1)


@pytest.mark.parametrize(
    "wrong",
    [
        {"freq_hz": 3740},
        {"freq_hz": 3_740_000.5},
        {"freq_hz": True},
        {"freq_hz": 145_500_000},  # not a frequency of the G90
        {"mode": "U-D"},
        {"mode": ["SSB"]},
        {"name": " "},
        {"name": "a\nb"},
        {"source": ""},  # never a frequency from nowhere
        {"source": None},
        {"source": "x" * 101},
    ],
)
def test_frequencies_that_are_refused(tmp_path: Path, wrong: dict[str, object]) -> None:
    own = emcomm_freq.StationFrequencies(tmp_path)
    with pytest.raises(emcomm_freq.FrequencyError):
        own.add({**ENTRY, **wrong})
    assert own.entries() == []


def test_a_list_that_cannot_be_read_is_not_written_over(tmp_path: Path) -> None:
    file = tmp_path / emcomm_freq.FREQUENCIES_FILE
    for text in ("{", "[]", '{"frequencies": [{"id": 1}]}', '{"frequencies": {}}'):
        file.write_text(text)
        own = emcomm_freq.StationFrequencies(tmp_path)
        assert own.broken is not None, text
        with pytest.raises(emcomm_freq.FrequencyError):
            own.add(ENTRY)
        assert file.read_text() == text


async def test_the_frequency_requests(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    before = (await ask(ws, "get_frequency"))["hz"]
    listed = await ask(ws, "emcomm_frequencies")
    assert listed["region"] == 1  # the first account's locator
    assert listed["iaru"] == [3_760_000, 7_110_000, 14_300_000, 18_160_000, 21_360_000]
    assert (listed["station"], listed["station_error"]) == ([], None)
    added = await ask(ws, "emcomm_frequency_add", **ENTRY)
    assert [e["name"] for e in added["station"]] == ["SP EmCom"]
    psk = {**ENTRY, "name": "PSK net", "mode": "PSK", "freq_hz": 3_580_000}
    both = await ask(ws, "emcomm_frequency_add", **psk)
    psk_id = next(e["id"] for e in both["station"] if e["mode"] == "PSK")
    await ask(ws, "emcomm_frequency_delete", frequency_id=psk_id)
    entry_id = added["station"][0]["id"]
    refused = await ask(ws, "emcomm_frequency_delete", frequency_id="1")
    assert refused["error"] == "invalid_value"
    assert (await ask(ws, "emcomm_frequency_delete", frequency_id=entry_id))["station"] == []
    # The lists tune nothing.
    assert (await ask(ws, "get_frequency"))["hz"] == before
    assert system.harness.tx_events("tx_start") == []
    await ws.close()


def test_only_the_administrator_changes_the_frequencies() -> None:
    assert REQUEST_PERMISSIONS["emcomm_frequencies"] is Permission.RECEIVE
    for kind in ("emcomm_frequency_add", "emcomm_frequency_delete"):
        assert REQUEST_PERMISSIONS[kind] is Permission.ADMIN
