# SPDX-License-Identifier: GPL-3.0-or-later
"""The duty history across restarts: the boot's monotonic clock and interval kinds.

Within one boot the guard reads the history in the monotonic clock it was
written in, so a step of the wall clock cannot age it out of the window; in
another boot it reads the wall-clock times (guard review 2026-12-18, Z1). Each
interval says what it was, so a held tuning is not recognised by its length
(Z8) and a finished one spaces the next tuning after a restart (Z6).
"""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from guard_helpers import FakeClock, Harness, make_config
from remoteg90ctl.guard import core as guard_core
from remoteg90ctl.guard.core import ATU_TUNE_INTERVAL_S, ATU_TUNE_MAX_S, ATU_TUNE_MIN_S, GuardCore
from remoteg90ctl.guard.state import HISTORY_FILE, HISTORY_VERSION
from remoteg90ctl.guard.txlog import TxLog
from test_guard_atu import ZERO, meter, tune

WINDOW_S = 600.0
MAX_TX_S = 420.0


class SteppedWallClock:
    """The fake run clock plus a step that the test can change (NTP)."""

    def __init__(self, clock: FakeClock) -> None:
        self._clock = clock
        self.step = 0.0

    def __call__(self) -> datetime:
        return datetime(2026, 10, 31, tzinfo=UTC) + timedelta(seconds=self._clock.now + self.step)


class Station:
    """A harness whose restarts may change the wall clock and the boot."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, **limits: float) -> None:
        self.monkeypatch = monkeypatch
        self.h = Harness(make_config(tmp_path, **limits))
        self.wall = SteppedWallClock(self.h.clock)
        self.boot(f"boot-{id(self)}")
        self.h.core = self.new_core()
        self.h.core.start()

    def boot(self, boot_id: str | None) -> None:
        self.monkeypatch.setattr(guard_core, "read_boot_id", lambda: boot_id)

    def new_core(self) -> GuardCore:
        txlog = TxLog(self.h.config.guard.tx_log_path, self.wall)
        return GuardCore(self.h.config, lambda: self.h.port, clock=self.h.clock, txlog=txlog)

    def restart(self) -> None:
        self.h.core.shutdown(clean=True)
        self.h.core = self.new_core()
        self.h.core.start()

    def transmit(self, seconds: int) -> None:
        lease = self.h.start_tx()
        for _ in range(seconds):
            self.h.clock.advance(1)
            self.h.send("tx_renew", lease=lease)
            self.h.core.poll()
        self.h.send("tx_release", lease=lease)

    def used(self) -> float:
        return float(self.h.send("status")["duty"]["used_s"])

    def history(self) -> dict[str, object]:
        path = self.h.config.guard.state_dir / HISTORY_FILE
        return dict(json.loads(path.read_text()))


@pytest.fixture
def station(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Station:
    return Station(tmp_path, monkeypatch, duty_window_s=WINDOW_S, duty_max_tx_s=MAX_TX_S)


def test_a_forward_step_of_the_wall_clock_does_not_forget_the_window(station: Station) -> None:
    """Z1: 420 s used, the wall clock jumps an hour ahead, the guard restarts."""
    for _ in range(3):
        station.transmit(140)
    assert station.used() == pytest.approx(420.0)
    station.wall.step = 3600.0
    station.restart()
    station.h.clock.advance(1)
    assert station.used() == pytest.approx(420.0)
    assert station.h.tx_request()["error"] == "tx_blocked"


def test_another_boot_reads_the_wall_clock(station: Station) -> None:
    station.transmit(100)
    station.boot("another-boot")
    station.h.clock.advance(10)
    station.restart()
    assert station.used() == pytest.approx(100.0)


def test_another_boot_with_the_clock_gone_back_means_a_full_window(station: Station) -> None:
    station.transmit(10)
    station.boot("another-boot")
    station.wall.step = -3600.0
    station.restart()
    assert "clock went back" in station.h.tx_request()["message"]


def test_no_boot_id_reads_the_wall_clock(station: Station) -> None:
    station.transmit(100)
    station.boot(None)
    station.restart()
    assert station.used() == pytest.approx(100.0)
    assert station.history()["boot_id"] is None


def test_the_history_ahead_of_the_same_boot_means_a_full_window(station: Station) -> None:
    """The monotonic clock of one boot does not go back: such a file is wrong."""
    station.transmit(10)
    data = station.history()
    intervals = data["intervals"]
    assert isinstance(intervals, list)
    intervals[0]["mono_start"] += 3600
    intervals[0]["mono_end"] += 3600
    (station.h.config.guard.state_dir / HISTORY_FILE).write_text(json.dumps(data))
    station.h.port.close()
    station.h.core = station.new_core()
    station.h.core.start()
    assert "ahead of this boot's clock" in station.h.tx_request()["message"]


def test_the_file_names_the_boot_and_each_interval_kind(station: Station) -> None:
    station.transmit(5)
    station.h.clock.advance(ATU_TUNE_INTERVAL_S)
    assert tune(station.h)["ok"]
    data = station.history()
    assert data["version"] == HISTORY_VERSION
    assert data["boot_id"] == f"boot-{id(station)}"
    intervals = data["intervals"]
    assert isinstance(intervals, list)
    assert [i["kind"] for i in intervals] == ["tx", "tune_hold"]
    station.h.clock.advance(ATU_TUNE_MIN_S)
    meter(station.h, ZERO)
    meter(station.h, ZERO)
    intervals = station.history()["intervals"]
    assert isinstance(intervals, list)
    assert [i["kind"] for i in intervals] == ["tx", "tune"]


def test_a_finished_tuning_spaces_the_next_one_after_a_restart(station: Station) -> None:
    """Z6: the 10 s from the end of the previous tuning survive a restart."""
    assert tune(station.h)["ok"]
    station.h.clock.advance(ATU_TUNE_MIN_S)
    meter(station.h, ZERO)
    meter(station.h, ZERO)
    station.restart()
    assert "next tuning allowed" in str(tune(station.h)["message"])
    station.h.clock.advance(ATU_TUNE_INTERVAL_S)
    assert tune(station.h)["ok"]


def test_a_transmission_of_exactly_30_s_is_not_taken_for_a_held_tuning(
    station: Station,
) -> None:
    """Z8: with the clock gone back it still means a full window."""
    station.transmit(int(ATU_TUNE_MAX_S))
    station.boot("another-boot")
    station.wall.step = -10.0  # less than the transmission's length
    station.restart()
    assert "clock went back" in station.h.tx_request()["message"]


def test_a_version_1_file_is_still_read(station: Station) -> None:
    """An installation updated from an older release keeps its window."""
    now = station.h.core._txlog.now().timestamp()
    path = station.h.config.guard.state_dir / HISTORY_FILE
    path.write_text(json.dumps({"version": 1, "intervals": [[now - 300, now - 100]]}))
    station.restart()
    assert station.used() == pytest.approx(200.0)
    assert station.history()["version"] == HISTORY_VERSION


def test_a_version_1_file_still_holds_a_tuning(station: Station) -> None:
    now = station.h.core._txlog.now().timestamp()
    path = station.h.config.guard.state_dir / HISTORY_FILE
    path.write_text(json.dumps({"version": 1, "intervals": [[now - 5, now - 5 + ATU_TUNE_MAX_S]]}))
    station.h.port.close()
    station.h.core = station.new_core()
    station.h.core.start()
    assert station.h.send("status")["tuning"] is True


@pytest.mark.parametrize(
    "content",
    [
        {"version": 3, "boot_id": None, "intervals": []},
        {
            "version": 2,
            "boot_id": None,
            "intervals": [
                {"start": 1, "end": 2, "kind": "x", "mono_start": None, "mono_end": None}
            ],
        },
        {
            "version": 2,
            "boot_id": None,
            "intervals": [{"start": 1, "end": 2, "kind": "tx", "mono_start": 1, "mono_end": None}],
        },
        {"version": 2, "boot_id": 7, "intervals": []},
        {"version": 2, "intervals": []},
    ],
)
def test_a_history_it_cannot_read_means_a_full_window(
    station: Station, content: dict[str, object]
) -> None:
    path = station.h.config.guard.state_dir / HISTORY_FILE
    path.write_text(json.dumps(content))
    station.restart()
    assert "history unreadable" in station.h.tx_request()["message"]
