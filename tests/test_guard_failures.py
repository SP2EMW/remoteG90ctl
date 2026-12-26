# SPDX-License-Identifier: GPL-3.0-or-later
"""The guard's failure matrix: every way to transmit x every way it ends x every
failed write x every way the guard starts again.

Two ways to transmit: a lease and an antenna tuning (D43). The CLI's transmit
tests (D15, D56) are ordinary leases for the guard. Each combination has to
refuse or to lock, never to transmit past a rule of AGENTS.md section 2:

* PTT is down once the transmission has ended, whatever cannot be written,
* the hard limit, a tuning that does not end, and a guard that died while
  transmitting leave transmit locked, also after a restart (rule 13),
* what was transmitted counts, or the window is full (rule 4),
* a tuning whose end was not seen holds the radio (rule 4, D43).

With no failure the guard must also go on working, so a guard that refuses
everything does not pass.
"""

import errno
import itertools
import os
from collections.abc import Callable, Iterable, Iterator
from pathlib import Path
from typing import Any, NamedTuple

import pytest

from guard_helpers import CTRL, RADIO, Harness, make_config
from remoteg90ctl.civ import POWER_METER_SUBCOMMAND, Command, Frame, atu_tune_request
from remoteg90ctl.guard.core import ATU_TUNE_MAX_S
from remoteg90ctl.guard.state import LockoutStore, RunMarker, TxHistory
from remoteg90ctl.guard.txlog import TxLog
from remoteg90ctl.serial_port import INACTIVE, LineState, PortLostError
from remoteg90ctl.sim import DEFAULT_IDENTITY

TUNE_FRAME = atu_tune_request(RADIO, CTRL)
HARD_LIMIT_S = 180.0
LEASE_TIMEOUT_S = 2.0
SENT_S = 30.0  # how long the lease transmits before it ends
STEP_S = 0.5
KINDS = ("lease", "tuning")

# Which writes fail. "history_stuck": the history file cannot even be emptied, so
# it hides what was transmitted; "disk": every write (a file system gone
# read-only). A full disk still lets a file be emptied.
_WRITES: dict[str, tuple[tuple[type, str], ...]] = {
    "none": (),
    "tx_log": ((TxLog, "write_at"),),
    "history": ((TxHistory, "save"),),
    "history_stuck": ((TxHistory, "save"), (TxHistory, "invalidate")),
    "lockout": ((LockoutStore, "save"),),
    "marker": ((RunMarker, "write"),),
    "disk": (
        (TxLog, "write_at"),
        (TxHistory, "save"),
        (TxHistory, "invalidate"),
        (LockoutStore, "save"),
        (RunMarker, "write"),
        (RunMarker, "remove"),
    ),
}
FAILURES = tuple(_WRITES)


class Disk:
    """The guard's files, of which the writes named by ``failing`` fail."""

    failing = "none"


@pytest.fixture
def disk(monkeypatch: pytest.MonkeyPatch) -> Iterator[Disk]:
    state = Disk()

    def failing(write: tuple[type, str], original: Callable[..., Any]) -> Callable[..., Any]:
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            if write in _WRITES[state.failing]:
                raise OSError(errno.EIO, "simulated write failure")
            return original(*args, **kwargs)

        return wrapper

    monkeypatch.setattr(os, "fsync", lambda _fd: None)  # 1000 tests need no real disk
    for write in _WRITES["disk"]:
        monkeypatch.setattr(*write, failing(write, getattr(*write)))
    yield state
    state.failing = "none"


def _harness(tmp_path: Path) -> Harness:
    h = Harness(make_config(tmp_path, duty_max_tx_s=420.0, hard_limit_s=HARD_LIMIT_S))
    h.core.start()
    return h


def _request(h: Harness, kind: str) -> dict[str, Any]:
    if kind == "lease":
        return h.tx_request()
    return h.send("atu_tune", source="test", frequency_hz=7_100_000)


def _start(h: Harness, kind: str) -> str | None:
    response = _request(h, kind)
    assert response["ok"], response
    lease = response.get("lease")
    _pass(h, SENT_S if kind == "lease" else 1.0, lease)
    return lease


def _pass(h: Harness, seconds: float, lease: str | None = None) -> None:
    """Time passes on the safety loop, with renewals while the lease lasts."""
    for _ in range(round(seconds / STEP_S)):
        h.clock.advance(STEP_S)
        h.core.poll()
        if lease is not None:
            h.send("tx_renew", lease=lease)


def _meter_zero_twice(h: Harness) -> None:
    body = bytes([POWER_METER_SUBCOMMAND]) + b"\x00\x00"
    for _ in range(2):
        h.port.inject_rx(Frame(CTRL, RADIO, Command.READ_METER, body).to_bytes())
        h.core.poll()


# How a transmission ends


def _port_lost(h: Harness, _lease: str | None) -> None:
    h.port.disconnect()
    h.core.poll()


def _line_changed(h: Harness, _lease: str | None) -> None:
    h.port.set_lines(INACTIVE)  # not by the guard
    h.core.poll()


def _stop_signal(h: Harness, _lease: str | None) -> None:
    h.core.emergency_lower()
    assert not h.ptt_active  # at once, in the handler
    h.core.poll()


def _seen_end(h: Harness, _lease: str | None) -> None:
    _pass(h, 5)
    _meter_zero_twice(h)


End = Callable[[Harness, str | None], None]
ENDS: dict[str, dict[str, End]] = {
    "lease": {
        "released": lambda h, lease: _ignore(h.send("tx_release", lease=lease)),
        "not_renewed": lambda h, _lease: _pass(h, LEASE_TIMEOUT_S),
        "client_gone": lambda h, _lease: h.core.client_disconnected(),
        "hard_limit": lambda h, lease: _pass(h, HARD_LIMIT_S - SENT_S, lease),
        "port_lost": _port_lost,
        "line_changed": _line_changed,
        "stop_signal": _stop_signal,
        "loop_error": lambda h, _lease: h.core.shutdown(clean=False),
        "killed": lambda h, _lease: h.port.close(),  # HUPCL: the kernel drops the lines
    },
    "tuning": {
        "seen_end": _seen_end,
        "no_end": lambda h, _lease: _pass(h, ATU_TUNE_MAX_S),
        "client_gone": lambda h, _lease: h.core.client_disconnected(),
        "port_lost": _port_lost,
        "stop_signal": _stop_signal,
        "loop_error": lambda h, _lease: h.core.shutdown(clean=False),
        "killed": lambda h, _lease: h.port.close(),
    },
}
GUARD_DEAD = ("loop_error", "killed")  # these leave no guard to ask or to stop
MUST_LOCK = {("lease", "hard_limit"), ("tuning", "no_end")} | {("lease", end) for end in GUARD_DEAD}


def _ignore(_response: object) -> None:
    pass


# How the guard starts again: whether the old one stops cleanly, and whether
# the writes work again before the stop, before the start, or not at all.
RESTARTS = {
    "clean": (True, "stop"),
    "clean_repaired_after": (True, "start"),  # a reboot repairs the file system
    "clean_not_repaired": (True, "never"),
    "crash": (False, "start"),
    "crash_not_repaired": (False, "never"),
}


def _restart(h: Harness, disk: Disk, how: str, *, dead: bool) -> None:
    clean, repaired = RESTARTS[how]
    if repaired == "stop":
        disk.failing = "none"
    if clean and not dead:
        h.core.shutdown(clean=True)
    h.port.close()
    h.port.reconnect()
    if repaired == "start":
        disk.failing = "none"
    h.core = h.new_core()
    h.core.start()


class Case(NamedTuple):
    """One cell of the matrix."""

    kind: str  # what transmitted
    end: str
    failure: str
    next_kind: str  # what is asked for afterwards
    restart: str = ""

    @property
    def id(self) -> str:
        return "-".join(part for part in self if part)


def _cells(restarts: Iterable[str] = ("",)) -> list[Any]:
    cells = []
    for kind, ends in ENDS.items():
        for cell in itertools.product((kind,), ends, FAILURES, KINDS, restarts):
            case = Case(*cell)
            if case.end not in GUARD_DEAD or case.restart.startswith("crash"):
                cells.append(pytest.param(case, id=case.id))
    return cells


def _ended(h: Harness, disk: Disk, kind: str, end: str, failure: str) -> None:
    """A transmission of ``kind`` during which ``failure`` begins, ended by ``end``."""
    lease = _start(h, kind)
    disk.failing = failure
    ENDS[kind][end](h, lease)


def _refused(h: Harness, kind: str) -> str | None:
    """The error code of a request to transmit, None when it is granted; a
    refusal reaches neither the line nor the radio."""
    before = len(h.port.written), len(h.port.history)
    response = _request(h, kind)
    if response["ok"]:
        return None
    assert not h.ptt_active
    assert (len(h.port.written), len(h.port.history)) == before
    return str(response["error"])


@pytest.mark.parametrize("failure", FAILURES)
@pytest.mark.parametrize(
    ("kind", "end"), [(kind, end) for kind, ends in ENDS.items() for end in ends]
)
def test_ptt_is_down_after_every_end(
    tmp_path: Path, disk: Disk, kind: str, end: str, failure: str
) -> None:
    h = _harness(tmp_path)
    _ended(h, disk, kind, end, failure)
    assert not h.ptt_active
    keyed = [(stop or h.clock.now) - start for start, stop in h.port.active_intervals("rts")]
    if kind == "tuning":
        assert keyed == []  # the radio tunes by itself
        return
    longest = {"hard_limit": HARD_LIMIT_S, "not_renewed": SENT_S + LEASE_TIMEOUT_S}
    assert keyed == [longest.get(end, SENT_S)]


@pytest.mark.parametrize("case", _cells(RESTARTS))
def test_after_every_end_failure_and_restart(tmp_path: Path, disk: Disk, case: Case) -> None:
    kind, end, failure, next_kind, restart = case
    h = _harness(tmp_path)
    _ended(h, disk, kind, end, failure)
    _restart(h, disk, restart, dead=end in GUARD_DEAD)
    assert not h.ptt_active  # a restart restores no transmission (rule 13)
    assert not h.core.tx_active
    h.clock.advance(12)  # past the pause between tunings (10 s)
    h.core.poll()
    held = kind == "tuning" and end not in ("seen_end", "no_end")
    refused = _refused(h, next_kind)
    if (kind, end) in MUST_LOCK:
        assert refused == "tx_locked"
    elif held:
        assert refused == "tx_busy"  # the radio may still be tuning
    elif failure == "none":
        assert refused is None
    elif disk.failing in ("tx_log", "disk"):
        assert refused is not None  # nothing transmits without a TX log
    if refused is None:  # then what was transmitted counts, whatever failed
        used = h.core.status()["duty"]["used_s"]  # type: ignore[index]
        assert used >= (SENT_S if kind == "lease" else 1.0)


@pytest.mark.parametrize("case", _cells())
def test_the_same_guard_after_every_end_and_failure(tmp_path: Path, disk: Disk, case: Case) -> None:
    """The writes still fail and nothing was restarted."""
    kind, end, failure, next_kind, _ = case
    h = _harness(tmp_path)
    _ended(h, disk, kind, end, failure)
    h.clock.advance(12)
    h.core.poll()
    refused = _refused(h, next_kind)
    if (kind, end) in MUST_LOCK:
        assert refused == "tx_locked"
    elif kind == "tuning" and end != "seen_end":
        assert refused == "tx_busy"
    elif end in ("port_lost", "line_changed", "stop_signal"):
        assert refused == "tx_blocked"
    else:
        expected = {
            "tx_log": "tx_log_failed",
            "history": "tx_blocked",
            "history_stuck": "tx_blocked",
            "disk": "tx_blocked",
            "marker": "state_write_failed",
        }
        assert refused == expected.get(failure)
    if failure in ("history", "history_stuck", "disk") and refused is not None:
        # Not only until the window has passed: until a save succeeds (rule 4).
        h.clock.advance(700)
        h.core.poll()
        assert _refused(h, next_kind) is not None


# What is wrong when the transmission is asked for: the refusal of a lease and
# of a tuning; None: it may start (what fails then matters at its end, above).
BEFORE: dict[str, tuple[str | None, str | None]] = {
    "none": (None, None),
    "tx_log": ("tx_log_failed", "tx_log_failed"),
    "history": (None, "tx_blocked"),
    "history_stuck": (None, "tx_blocked"),
    "lockout": (None, None),
    "marker": ("state_write_failed", "state_write_failed"),
    "disk": ("state_write_failed", "state_write_failed"),
    "port_lost": ("tx_blocked", "tx_blocked"),
    "line_fault": ("tx_blocked", "tx_blocked"),
    "stop_signal": ("tx_blocked", "tx_blocked"),
    "other_radio": ("tx_blocked", "tx_blocked"),
}


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("failure", BEFORE)
def test_what_fails_before_the_start(tmp_path: Path, disk: Disk, failure: str, kind: str) -> None:
    identity = b"\x00\x01" if failure == "other_radio" else DEFAULT_IDENTITY
    config = make_config(tmp_path, identity=identity)
    h = Harness(config)
    h.core.start()
    h.core.poll()
    if failure in FAILURES:
        disk.failing = failure
    elif failure == "port_lost":
        h.port.disconnect()
        h.core.poll()
    elif failure == "line_fault":
        h.port.set_lines(LineState(dtr=False, rts=True))
        h.core.poll()
    elif failure == "stop_signal":
        h.core.emergency_lower()
    sent = h.port.written.count(TUNE_FRAME)
    assert _refused(h, kind) == BEFORE[failure][KINDS.index(kind)]
    if BEFORE[failure][KINDS.index(kind)] is not None:
        assert h.port.written.count(TUNE_FRAME) == sent
        assert not h.core.tx_active
        assert h.core.status()["tuning"] is False


@pytest.mark.parametrize("kind", KINDS)
def test_the_port_lost_while_keying(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    """The port goes at the very request: a lease ends, a tuning counts as started
    (the frame may have reached the radio)."""
    h = _harness(tmp_path)

    def gone(_argument: object) -> None:
        h.port.disconnect()
        raise PortLostError("simulated device was disconnected")

    monkeypatch.setattr(h.port, "set_lines" if kind == "lease" else "write", gone)
    assert _request(h, kind)["error"] == "port_unavailable"
    monkeypatch.undo()
    assert not h.ptt_active
    assert not h.core.tx_active
    h.port.reconnect()
    assert h.send("port_open")["ok"]
    h.core.poll()
    assert _refused(h, "lease") == (None if kind == "lease" else "tx_busy")


def test_lines_that_do_not_follow(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """PTT that cannot be confirmed is no transmission: down again at once, port closed."""
    h = _harness(tmp_path)
    monkeypatch.setattr(h.port, "read_lines", lambda: INACTIVE)
    assert h.tx_request()["error"] == "port_unavailable"
    monkeypatch.undo()
    assert not h.ptt_active
    assert all(stop == start for start, stop in h.port.active_intervals("rts"))
    assert _refused(h, "lease") == "tx_blocked"


def test_a_frame_that_cannot_be_written_ends_the_lease(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    h = _harness(tmp_path)
    _start(h, "lease")

    def broken(_data: bytes) -> None:
        raise PortLostError("simulated write failure")

    monkeypatch.setattr(h.port, "write", broken)
    read_meter = Frame(RADIO, CTRL, Command.READ_METER, bytes([POWER_METER_SUBCOMMAND]))
    assert h.send("civ", frame=read_meter.to_bytes().hex())["error"] == "port_unavailable"
    assert not h.ptt_active
    assert not h.core.tx_active


@pytest.mark.parametrize("kind", KINDS)
def test_every_start_in_the_tx_log_has_its_end(tmp_path: Path, disk: Disk, kind: str) -> None:
    """Rule 7, for every end, also with the other writes failing."""
    names = ("tx_start", "tx_end") if kind == "lease" else ("atu_tune", "atu_tune_end")
    for end in ENDS[kind]:
        for failure in ("none", "history", "lockout"):
            directory = tmp_path / f"{end}-{failure}"
            directory.mkdir()
            h = _harness(directory)
            _ended(h, disk, kind, end, failure)
            _restart(h, disk, "clean", dead=end in GUARD_DEAD)
            counts = [len(h.tx_events(name)) for name in names]
            # After an error of the loop the next start adds a second end, of an
            # unknown time: the run marker was left as it was, to lock transmit.
            twice = end == "loop_error"
            assert counts == [1, 2 if twice else 1], (end, failure)


@pytest.mark.parametrize("next_kind", KINDS)
@pytest.mark.parametrize("clean", [True, False], ids=["clean", "crash"])
def test_a_start_long_after_a_tuning_nobody_saw_end(
    tmp_path: Path, clean: bool, next_kind: str
) -> None:
    """After a crash nobody can tell whether the radio stopped: locked, as when no
    end is seen for 30 s. A guard stopped cleanly holds the radio only until then."""
    h = _harness(tmp_path)
    _start(h, "tuning")
    if clean:
        h.core.shutdown(clean=True)
    h.port.close()
    h.port.reconnect()
    h.clock.advance(60)
    h.core = h.new_core()
    h.core.start()
    h.core.poll()
    assert [e["reason"] for e in h.tx_events("atu_tune_end")] == [
        "shutdown" if clean else "unclean_shutdown"
    ]
    assert _refused(h, next_kind) == (None if clean else "tx_locked")
    if not clean:
        assert h.send("tx_unlock")["ok"]
        h.port.close()
        h.core = h.new_core()  # the lockout does not come back after the unlock
        h.core.start()
        h.core.poll()
        assert _refused(h, next_kind) is None


def test_a_lockout_carried_for_the_history_goes_once_it_is_saved(
    tmp_path: Path, disk: Disk
) -> None:
    h = _harness(tmp_path)
    _ended(h, disk, "lease", "released", "history_stuck")
    assert h.core.lockout is None  # this guard remembers; only a restart would forget
    disk.failing = "none"
    h.clock.advance(700)
    assert _refused(h, "lease") is None
    h.core.client_disconnected()
    _restart(h, disk, "crash", dead=False)
    assert h.core.lockout is None


def test_a_refused_tuning_leaves_nothing_to_lock_for(tmp_path: Path, disk: Disk) -> None:
    h = _harness(tmp_path)
    for failure in ("tx_log", "history"):
        disk.failing = failure
        assert _refused(h, "tuning") is not None
    disk.failing = "none"
    h.clock.advance(60)
    _restart(h, disk, "crash", dead=False)
    assert h.core.lockout is None
