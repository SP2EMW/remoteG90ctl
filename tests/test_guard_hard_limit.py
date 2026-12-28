# SPDX-License-Identifier: GPL-3.0-or-later
"""The end of a transmission at the hard limit (AGENTS.md rules 4 and 13).

PTT goes down first, so that no write can hold it up, and a guard that dies at
any point after that starts locked.
"""

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from guard_helpers import Harness, make_config
from remoteg90ctl.guard import state
from remoteg90ctl.guard.state import LOCKOUT_FILE, RUNNING_FILE
from remoteg90ctl.guard.txlog import TxLog

LIMIT_S = 180.0


class Crash(BaseException):
    """The guard dies here: nothing after it runs, no cleanup."""


@pytest.fixture
def h(tmp_path: Path) -> Harness:
    harness = Harness(make_config(tmp_path, hard_limit_s=LIMIT_S))
    harness.core.start()
    return harness


def at_the_limit(h: Harness) -> None:
    h.start_tx()
    h.clock.advance(LIMIT_S)


def on_writes(monkeypatch: pytest.MonkeyPatch, wrap: Callable[[Callable[..., Any]], Any]) -> None:
    """Every write of the guard to the disk: the state files and the TX log."""
    monkeypatch.setattr(state, "write_atomic", wrap(state.write_atomic))
    monkeypatch.setattr(TxLog, "write_at", wrap(TxLog.write_at))


def test_no_write_comes_before_the_release(h: Harness, monkeypatch: pytest.MonkeyPatch) -> None:
    at_the_limit(h)
    ptt_during_writes: list[bool] = []

    def wrap(original: Callable[..., Any]) -> Callable[..., Any]:
        def write(*args: Any, **kwargs: Any) -> Any:
            ptt_during_writes.append(h.ptt_active)
            h.clock.advance(3)  # a disk that takes its time
            return original(*args, **kwargs)

        return write

    on_writes(monkeypatch, wrap)
    h.core.poll()
    assert len(ptt_during_writes) >= 4  # the history, the TX log, the marker, the lockout
    assert not any(ptt_during_writes)
    (end,) = h.tx_events("tx_end")
    assert end["reason"] == "hard_limit"
    assert end["duration_s"] == LIMIT_S


def test_the_lockout_is_on_the_disk_when_the_pass_ends(h: Harness) -> None:
    at_the_limit(h)
    h.core.poll()
    directory = h.config.guard.state_dir
    lockout = json.loads((directory / LOCKOUT_FILE).read_text())
    assert (lockout["locked"], lockout["reason"]) == (True, "hard_limit")
    marker = json.loads((directory / RUNNING_FILE).read_text())
    # The marker carries nothing any more: an unlock must not come back as a lockout.
    assert (marker["tx_active"], marker["pending_lockout"]) == (False, None)
    assert h.send("tx_unlock")["ok"]
    h.core = h.new_core()  # an unclean end, after the unlock
    h.core.start()
    assert h.core.lockout is None


@pytest.mark.parametrize("history_stale", [False, True])
@pytest.mark.parametrize("after", [False, True], ids=["before_the_write", "after_the_write"])
def test_a_guard_that_dies_at_any_write_starts_locked(
    tmp_path: Path, *, after: bool, history_stale: bool
) -> None:
    """``history_stale``: a save of the history that works again writes the run
    marker too, before the lockout is on the disk."""
    crashes = 0
    for number in range(20):
        directory = tmp_path / str(number)
        directory.mkdir()
        h = Harness(make_config(directory, hard_limit_s=LIMIT_S))
        h.core.start()
        at_the_limit(h)
        h.core._history_stale = history_stale
        writes = 0

        def wrap(original: Callable[..., Any], number: int = number) -> Callable[..., Any]:
            def write(*args: Any, **kwargs: Any) -> Any:
                nonlocal writes
                writes += 1
                if writes - 1 != number:
                    return original(*args, **kwargs)
                if after:
                    original(*args, **kwargs)
                raise Crash

            return write

        crashed = False
        with pytest.MonkeyPatch.context() as patch:
            on_writes(patch, wrap)
            try:
                h.core.poll()
            except Crash:
                crashed = True
        assert not h.ptt_active
        crashes += crashed
        h.core = h.new_core()
        h.core.start()
        assert h.core.lockout is not None, f"unlocked after a crash at write {number}"
        assert h.tx_request()["error"] == "tx_locked"
        assert h.send("tx_unlock")["ok"]
        if not crashed:
            break
    assert crashes >= 5
    assert not crashed, "the loop must reach a pass with no crash"
