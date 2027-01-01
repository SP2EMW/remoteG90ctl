# SPDX-License-Identifier: GPL-3.0-or-later
"""The station log (stage 9, decisions.md D30, D50): one log per account, ADIF,
and no path to the radio."""

import sqlite3
import threading
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
from aiohttp.test_utils import TestClient

from remoteg90ctl.server.logbook import Logbook, LogbookError, Station, band_of, parse_adif
from server_helpers import System, radio_changes, running_system
from test_web import FIRST, OURS, ask, start_logged_in, web_config

NOON = 1_762_689_600.0  # 2025-11-09 12:00:00 UTC
QSO = {"call": "dl1abc", "freq_hz": 14_205_000, "mode": "USB", "rst_sent": "59", "rst_rcvd": "57"}


@pytest.fixture
def log(tmp_path: Path) -> Logbook:
    return Logbook(tmp_path, clock=lambda: NOON)


def test_a_qso_gets_band_and_the_save_time(log: Logbook) -> None:
    qso = log.add("SP1ABC", QSO)
    assert (qso["call"], qso["band"], qso["qso_date"], qso["time_on"]) == (
        "DL1ABC",
        "20m",
        "20251109",
        "120000",
    )
    assert qso["dupe"] is False


def test_long_special_event_calls_are_logged(log: Logbook) -> None:
    for call in ("PH40EUDXF", "PA75LIBERATION", "DL/PH40EUDXF/P"):
        assert log.add("SP1ABC", {**QSO, "call": call})["call"] == call


@pytest.mark.parametrize(
    "change",
    [
        {"call": ""},
        {"call": "DL1 ABC"},
        {"call": "X" * 21},
        {"freq_hz": 50},
        {"freq_hz": "14205000"},
        {"mode": "WSPR"},
        {"qso_date": "20251399"},
        {"time_on": "2561"},
        {"gridsquare": "ZZ99"},
        {"rst_sent": "fine"},
        {"comment": "x" * 301},
    ],
)
def test_invalid_qsos_are_refused(log: Logbook, change: dict[str, Any]) -> None:
    with pytest.raises(LogbookError):
        log.add("SP1ABC", {**QSO, **change})


def test_each_account_has_its_own_log(log: Logbook) -> None:
    mine = log.add("SP1ABC", QSO)
    log.add("SP2XYZ", {**QSO, "call": "F5AAA"})
    qsos, total = log.qsos("SP1ABC")
    assert [q["call"] for q in qsos] == ["DL1ABC"]
    assert total == 1
    with pytest.raises(LogbookError):
        log.delete("SP2XYZ", mine["id"])
    with pytest.raises(LogbookError):
        log.update("SP2XYZ", mine["id"], QSO)


def test_dupes_and_worked_before(log: Logbook) -> None:
    log.add("SP1ABC", QSO)
    second = log.add("SP1ABC", QSO)
    other_band = log.add("SP1ABC", {**QSO, "freq_hz": 7_100_000})
    assert second["dupe"] is True
    assert other_band["dupe"] is False
    assert len(log.worked_before("SP1ABC", "dl1abc")) == 3


def test_the_export_for_a_worker_thread_is_the_same(log: Logbook) -> None:
    log.add("SP1ABC", QSO)
    station = Station("SP1ABC", "JO82lj")
    with ThreadPoolExecutor(1) as worker:
        assert worker.submit(log.export_adif_apart, station).result() == log.export_adif(station)


def test_adif_round_trip(log: Logbook, tmp_path: Path) -> None:
    log.add("SP1ABC", {**QSO, "name": "Hans", "gridsquare": "jo62QM", "comment": "ąę test"})
    log.add("SP1ABC", {**QSO, "call": "JA1XYZ", "mode": "FT4", "freq_hz": 14_080_000})
    log.add("SP1ABC", {**QSO, "call": "EB5DZC", "mode": "SSTV", "rst_sent": "595"})
    log.add("SP1ABC", {**QSO, "call": "F4NMM", "mode": "JS8", "rst_sent": "-05", "rst_rcvd": "-12"})
    log.add("SP1ABC", {**QSO, "call": "OK1ABC", "mode": "PSK63"})
    log.add("SP1ABC", {**QSO, "call": "LY1ABC", "mode": "OLIVIA 8/250"})
    text = log.export_adif(Station("SP1ABC", "JO82lj"))
    assert "<MODE:3>PSK <SUBMODE:5>PSK63" in text  # ADIF: PSK with its submode
    assert "<MODE:6>OLIVIA <SUBMODE:12>OLIVIA 8/250" in text
    assert "<MODE:4>MFSK <SUBMODE:3>JS8" in text  # as JS8Call-improved
    assert "<MODE:4>SSTV" in text
    assert "<ADIF_VER:5>3.1.5" in text
    assert "<MODE:3>SSB <SUBMODE:3>USB" in text
    assert "<MODE:4>MFSK <SUBMODE:3>FT4" in text  # LoTW logs a bare FT4 as DATA
    assert "<STATION_CALLSIGN:6>SP1ABC" in text
    assert "<MY_GRIDSQUARE:6>JO82lj" in text
    assert "<COMMENT:7>ae test" in text  # ASCII only in an .adi (data review Z8)
    other = Logbook(tmp_path / "other", clock=lambda: NOON)
    assert other.import_adif("SP1ABC", text) == {"added": 6, "skipped": 0, "failed": 0}
    assert other.import_adif("SP1ABC", text) == {"added": 0, "skipped": 6, "failed": 0}
    qsos, _ = other.qsos("SP1ABC")
    assert {(q["call"], q["mode"], q["gridsquare"]) for q in qsos} == {
        ("DL1ABC", "USB", "JO62qm"),
        ("JA1XYZ", "FT4", ""),
        ("EB5DZC", "SSTV", ""),
        ("F4NMM", "JS8", ""),
        ("OK1ABC", "PSK63", ""),
        ("LY1ABC", "OLIVIA 8/250", ""),
    }


def test_adif_from_another_program() -> None:
    text = (
        "Exported by somebody\n<ADIF_VER:5>3.1.4 <EOH>\n"
        "<call:5>K1ABC<qso_date:8>20240101<time_on:4>0930<band:3>40m<mode:2>CW<eor>\n"
        "<CALL:4>G0XX <QSO_DATE:8>20240102 <TIME_ON:6>101500 <FREQ:9>21.074000 "
        "<MODE:3>FT8 <EOR>\n"
    )
    records = parse_adif(text)
    assert records[0]["CALL"] == "K1ABC"
    assert records[1]["FREQ"] == "21.074000"


def test_band_edges() -> None:
    assert band_of(1_810_000) == "160m"
    assert band_of(29_700_000) == "10m"
    assert band_of(13_000_000) == ""


@pytest_asyncio.fixture
async def site(tmp_path: Path) -> AsyncIterator[tuple[System, TestClient[Any, Any]]]:
    async with running_system(web_config(tmp_path)) as system:
        client = await start_logged_in(system)
        try:
            yield system, client
        finally:
            await client.close()


async def test_the_page_logs_without_touching_the_radio(
    site: tuple[System, TestClient[Any, Any]],
) -> None:
    """AGENTS.md stage 9: the log has no path to the radio."""
    system, client = site
    ws = await client.ws_connect("/ws", headers=OURS)
    await ask(ws, "get_frequency")
    written = len(system.harness.port.written)
    added = await ask(ws, "log_add", **QSO)
    assert added["ok"], added
    qso_id = added["qso"]["id"]
    assert (await ask(ws, "log_update", qso_id=qso_id, **{**QSO, "name": "Hans"}))["qso"][
        "name"
    ] == "Hans"
    listed = await ask(ws, "log_list", search="DL1")
    assert listed["total"] == 1
    assert listed["qsos"][0]["call"] == "DL1ABC"
    assert (await ask(ws, "log_worked", call="dl1abc"))["worked"][0]["id"] == qso_id
    assert (await ask(ws, "log_delete", qso_id=qso_id))["ok"]
    assert (await ask(ws, "log_delete", qso_id=qso_id))["error"] == "unknown_qso"
    # The follow loop may read the radio meanwhile; nothing may change it.
    assert radio_changes(system, system.harness.port.written[written:]) == []
    assert not system.ptt_active
    await ws.close()


async def test_adif_export_and_import_over_http(
    site: tuple[System, TestClient[Any, Any]],
) -> None:
    _, client = site
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "log_add", **QSO))["ok"]
    response = await client.get("/api/logbook.adi", headers=OURS)
    assert response.status == 200
    assert 'filename="SP1ABC.adi"' in response.headers["Content-Disposition"]
    text = await response.text()
    assert "<CALL:6>DL1ABC" in text
    assert f"<STATION_CALLSIGN:6>{FIRST['callsign']}" in text
    imported = await client.post(
        "/api/logbook/import", data=text.replace("DL1ABC", "OK1XYZ"), headers=OURS
    )
    assert await imported.json() == {"ok": True, "added": 1, "skipped": 0, "failed": 0}
    assert (await ask(ws, "log_list"))["total"] == 2
    await ws.close()


async def test_the_export_runs_beside_the_event_loop(
    site: tuple[System, TestClient[Any, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Audio review 2026-12-23: a large log held up the audio and the lease renewals."""
    _, client = site
    threads: list[threading.Thread] = []
    export = Logbook.export_adif

    def watched(self: Logbook, *args: Any) -> str:
        threads.append(threading.current_thread())
        return export(self, *args)

    monkeypatch.setattr(Logbook, "export_adif", watched)
    assert (await client.get("/api/logbook.adi", headers=OURS)).status == 200
    assert threads
    assert threading.current_thread() not in threads


async def test_the_cli_has_no_log(site: tuple[System, TestClient[Any, Any]]) -> None:
    system, _ = site
    cli = await system.client()
    assert (await cli.request("log_list"))["error"] == "no_log"
    await cli.close()


def test_the_log_files_are_private(log: Logbook, tmp_path: Path) -> None:
    import stat  # noqa: PLC0415

    log.add("SP1ABC", QSO)
    for name in ("logbook.sqlite", "logbook.sqlite-wal"):
        assert stat.S_IMODE((tmp_path / name).stat().st_mode) == 0o600


async def test_a_large_adif_file_imports_and_a_larger_one_is_refused(
    site: tuple[System, TestClient[Any, Any]],
) -> None:
    """Code review 2026-11-10, point 7: the limit is 5 MB, not aiohttp's default 1 MiB."""
    _, client = site
    note = "x" * 100
    records = "".join(
        f"<CALL:7>T{i:06d}<QSO_DATE:8>20240101<TIME_ON:6>120000<BAND:3>20m<MODE:3>SSB"
        f"<COMMENT:100>{note}<EOR>\n"
        for i in range(12_000)
    )
    assert 1_500_000 < len(records) < 5_000_000
    imported = await client.post("/api/logbook/import", data=records, headers=OURS)
    assert imported.status == 200, await imported.text()
    assert (await imported.json())["added"] == 12_000
    too_big = await client.post("/api/logbook/import", data="x" * 5_300_000, headers=OURS)
    body = await too_big.json()
    assert (too_big.status, body["error"]) == (400, "invalid_value")


# Security review 2026-11-14, Z3: a hostile ADIF file neither breaks the import
# nor fills the disk.


def test_hostile_adif_values_are_bad_records_not_errors(log: Logbook) -> None:
    huge_length = "<CALL:" + "9" * 5000 + ">X<EOR>\n"
    assert parse_adif(huge_length) == []  # not a tag, so no record and no error
    infinite = (
        "<CALL:6>DL1ABC<QSO_DATE:8>20240101<TIME_ON:4>1200<FREQ:3>inf<BAND:3>20m<MODE:3>SSB<EOR>\n"
    )
    result = log.import_adif("SP1ABC", huge_length + infinite)
    assert result == {"added": 1, "skipped": 0, "failed": 0}  # the band gives the frequency


def test_an_import_is_limited_by_records_and_by_the_log_size(
    log: Logbook, monkeypatch: pytest.MonkeyPatch
) -> None:
    from remoteg90ctl.server import logbook as module  # noqa: PLC0415

    record = "<CALL:6>DL{:04d}<QSO_DATE:8>20240101<TIME_ON:4>1200<BAND:3>20m<MODE:3>SSB<EOR>\n"
    monkeypatch.setattr(module, "MAX_IMPORT_RECORDS", 3)
    with pytest.raises(LogbookError, match="more than 3 records"):
        log.import_adif("SP1ABC", "".join(record.format(i) for i in range(4)))
    monkeypatch.setattr(module, "MAX_IMPORT_RECORDS", 100)
    monkeypatch.setattr(module, "MAX_QSOS_PER_ACCOUNT", 5)
    assert log.import_adif("SP1ABC", "".join(record.format(i) for i in range(4)))["added"] == 4
    with pytest.raises(LogbookError, match="more than 5 QSOs"):
        log.import_adif("SP1ABC", "".join(record.format(i) for i in range(10, 12)))
    # Another account's log is its own.
    assert log.import_adif("SP2XYZ", "".join(record.format(i) for i in range(2)))["added"] == 2


async def test_an_import_does_not_hold_the_server_up(
    site: tuple[System, TestClient[Any, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """A large file takes seconds: it runs in a thread with its own connection,
    while the event loop answers the page (lease renewals pass through it;
    data review 2026-12-18, Z4)."""
    import asyncio  # noqa: PLC0415
    import threading  # noqa: PLC0415
    import time  # noqa: PLC0415

    _, client = site
    loop_thread = threading.get_ident()
    seen: list[int] = []
    real = Logbook.import_adif

    def slow(self: Logbook, account: str, text: str) -> dict[str, int]:
        seen.append(threading.get_ident())
        time.sleep(1.0)
        return real(self, account, text)

    monkeypatch.setattr(Logbook, "import_adif", slow)
    record = "<CALL:6>DL1ABC<QSO_DATE:8>20240101<TIME_ON:4>1200<BAND:3>20m<MODE:3>SSB<EOR>"
    importing = asyncio.create_task(client.post("/api/logbook/import", data=record, headers=OURS))
    await asyncio.sleep(0.2)
    started = time.monotonic()
    session = await client.get("/api/session", headers=OURS)
    assert session.status == 200
    assert time.monotonic() - started < 0.5  # answered while the import runs
    imported = await importing
    assert (await imported.json())["added"] == 1
    assert seen
    assert seen[0] != loop_thread


def test_a_qso_saved_during_an_import_does_not_wait_for_its_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The save runs in the server's event loop: waiting for the whole import
    ended a transmission (final review 2026-12-19, R2)."""
    import threading  # noqa: PLC0415

    log = Logbook(tmp_path)
    began = threading.Event()
    real = Logbook.add

    def add(self: Logbook, account: str, fields: dict[str, Any]) -> dict[str, Any]:
        result = real(self, account, fields)
        began.set()
        return result

    monkeypatch.setattr(Logbook, "add", add)
    count = 4000
    text = "".join(
        f"<CALL:6>DL1ABC<QSO_DATE:8>2024{1 + i // 1440 // 28:02}{1 + i // 1440 % 28:02}"
        f"<TIME_ON:4>{i // 60 % 24:02}{i % 60:02}<BAND:3>20m<MODE:3>SSB<EOR>"
        for i in range(count)
    )
    results: list[dict[str, int]] = []
    thread = threading.Thread(target=lambda: results.append(log.import_adif_apart("SP1ABC", text)))
    thread.start()
    assert began.wait(10)
    real(log, "SP1ABC", QSO)
    _, so_far = log.qsos("SP1ABC")
    assert so_far < count  # saved in the middle of the import
    thread.join(60)
    assert results == [{"added": count, "skipped": 0, "failed": 0}]
    assert log.qsos("SP1ABC")[1] == count + 1
    log.close()


def test_a_save_between_an_imports_read_and_write_does_not_break_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A transaction that began with a read could not write any more once
    another connection had written: "database is locked", and the import broke
    off. Now the import holds the database from the start of each part."""
    log = Logbook(tmp_path, clock=lambda: NOON)
    record = "<CALL:6>DL1ABC<QSO_DATE:8>20240101<TIME_ON:4>{}<BAND:3>20m<MODE:3>SSB<EOR>"
    log.import_adif("SP1ABC", record.format("1200"))
    other = sqlite3.connect(tmp_path / "logbook.sqlite", isolation_level=None, timeout=0)
    real = Logbook.add
    refused: list[str] = []

    def add(self: Logbook, account: str, fields: dict[str, Any]) -> dict[str, Any]:
        # After the import's read, before its write.
        try:
            other.execute("UPDATE qso SET comment='x'")
        except sqlite3.OperationalError as e:
            refused.append(str(e))
        return real(self, account, fields)

    monkeypatch.setattr(Logbook, "add", add)
    text = record.format("1200") + record.format("1201")
    assert log.import_adif("SP1ABC", text) == {"added": 1, "skipped": 1, "failed": 0}
    assert refused == ["database is locked"]  # a real save waits here for the pause
    other.close()
    log.close()


def test_an_import_that_cannot_begin_again_says_why(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Another program holds the log in the import's pause: the error is that
    one, not "no transaction is active"; what was added stays."""
    log = Logbook(tmp_path, clock=lambda: NOON)
    log._db.execute("PRAGMA busy_timeout=0")
    other = sqlite3.connect(tmp_path / "logbook.sqlite", isolation_level=None, timeout=0)
    monkeypatch.setattr("remoteg90ctl.server.logbook.IMPORT_BATCH_S", -1.0)
    pauses: list[float] = []

    def pause(seconds: float) -> None:
        pauses.append(seconds)
        if len(pauses) == 2:
            other.execute("BEGIN IMMEDIATE")

    monkeypatch.setattr("remoteg90ctl.server.logbook.time.sleep", pause)
    record = "<CALL:6>DL1ABC<QSO_DATE:8>20240101<TIME_ON:4>{}<BAND:3>20m<MODE:3>SSB<EOR>"
    with pytest.raises(sqlite3.OperationalError, match="locked"):
        log.import_adif("SP1ABC", record.format("1200") + record.format("1201"))
    other.execute("ROLLBACK")
    assert log.qsos("SP1ABC")[1] == 1
    other.close()
    log.close()


def test_the_export_holds_ascii_only(log: Logbook) -> None:
    """An .adi String holds ASCII 32-126: Polish and other letters lose their
    marks, field lengths count them (data review 2026-12-18, Z8)."""
    log.add("SP1ABC", {**QSO, "name": "Łukasz", "qth": "Łódź", "comment": "73 Zürich\nnext"})
    text = log.export_adif(Station("SP1ABC", "JO82lj"))
    assert text.isascii()
    assert "<NAME:6>Lukasz " in text
    assert "<QTH:4>Lodz " in text
    assert "<COMMENT:14>73 Zurich next " in text
    (record,) = parse_adif(text)
    assert (record["NAME"], record["QTH"]) == ("Lukasz", "Lodz")


def test_an_import_reads_utf8_and_else_cp1250() -> None:
    """Field by field: UTF-8, else CP1250 (Polish programs), with the ADIF
    lengths counted in the file's bytes (data review 2026-12-18, Z9)."""
    (latin,) = parse_adif(b"<NAME:4>J\xf6rg <QTH:6>K\xf6ln X<EOR>")
    assert (latin["NAME"], latin["QTH"]) == ("Jörg", "Köln X")
    (polish,) = parse_adif("<NAME:5>Paweł <QTH:6>Kraków<EOR>".encode("cp1250"))
    assert (polish["NAME"], polish["QTH"]) == ("Paweł", "Kraków")
    (utf8,) = parse_adif("<QTH:7>Łódź<EOR>".encode())
    assert utf8["QTH"] == "Łódź"
