# SPDX-License-Identifier: GPL-3.0-or-later
"""Persistent guard state: transmit lockout and the "running" marker.

AGENTS.md rule 13 and decisions.md D24.8:

* The lockout survives restarts. It is written atomically (temporary file,
  ``fsync``, ``rename``, ``fsync`` of the directory) and only ``tx_unlock``
  clears it. A file that cannot be read or parsed means *locked*.
* The running marker exists while the guard runs and records whether a
  transmission is active. Finding it at start-up means the previous run ended
  uncleanly; if it says a transmission was active (or cannot be read), the
  guard starts locked.
* The transmission history (decisions.md D31) keeps the recent transmissions
  for the duty cycle across restarts. A file that cannot be read means the
  window is treated as full.
"""

import json
import os
from dataclasses import dataclass
from pathlib import Path

STATE_VERSION = 1
LOCKOUT_FILE = "lockout.json"
RUNNING_FILE = "running.json"
HISTORY_FILE = "tx_history.json"

# Lockout reasons.
HARD_LIMIT = "hard_limit"
# An antenna tuning still emitting after ATU_TUNE_MAX_S (guard/core.py, D43).
ATU_TUNE_OVERRUN = "atu_tune_overrun"
STATE_UNREADABLE = "state_unreadable"
UNCLEAN_SHUTDOWN_DURING_TX = "unclean_shutdown_during_tx"
HISTORY_NOT_SAVED = "history_not_saved"  # what was transmitted is written nowhere


def write_atomic(path: Path, data: bytes) -> None:
    """Replace ``path`` with ``data`` so that a crash leaves the old or the new content."""
    tmp = path.with_name(f".{path.name}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
    try:
        view = memoryview(data)
        while view:  # os.write may write less than asked (audit 2026-12-18, Z9)
            written = os.write(fd, view)
            if written <= 0:
                raise OSError(f"short write to {tmp.name}")
            view = view[written:]
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, path)
    _fsync_dir(path.parent)


def _fsync_dir(directory: Path) -> None:
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@dataclass(frozen=True, slots=True)
class Lockout:
    reason: str
    since: str


class LockoutStore:
    """Reads and writes ``lockout.json`` in the state directory."""

    def __init__(self, state_dir: Path) -> None:
        self.path = state_dir / LOCKOUT_FILE

    def load(self) -> Lockout | None:
        """Return the stored lockout, ``None`` if unlocked; unreadable means locked."""
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            if self.path.parent.is_dir():
                return None
            return Lockout(STATE_UNREADABLE, "state directory is missing")
        except OSError as exc:
            return Lockout(STATE_UNREADABLE, f"cannot read state file: {exc}")
        try:
            data = json.loads(raw)
            if not isinstance(data, dict) or data.get("version") != STATE_VERSION:
                raise ValueError("unsupported state file format")
            locked = data["locked"]
            if locked is False:
                return None
            reason, since = data["reason"], data["since"]
            if locked is not True or not isinstance(reason, str) or not isinstance(since, str):
                raise ValueError("invalid lockout record")
        except (ValueError, KeyError, TypeError) as exc:
            return Lockout(STATE_UNREADABLE, f"corrupt state file: {exc}")
        return Lockout(reason, since)

    def save(self, lockout: Lockout | None) -> None:
        """Persist the lockout (``None`` = unlocked). Raises ``OSError`` on failure."""
        record: dict[str, object] = {"version": STATE_VERSION, "locked": lockout is not None}
        if lockout is not None:
            record |= {"reason": lockout.reason, "since": lockout.since}
        write_atomic(self.path, (json.dumps(record) + "\n").encode())


@dataclass(frozen=True, slots=True)
class PreviousRun:
    """What the running marker says about the previous run.

    ``pending_lockout`` is a lockout that could not be saved to ``lockout.json``
    and was recorded in the marker instead.
    """

    unclean: bool
    tx_active: bool
    detail: str
    pending_lockout: str | None = None
    # The transmission that was active: lease, source, frequency_hz, started.
    lease: dict[str, object] | None = None
    # The antenna tuning whose end was not recorded: source, frequency_hz, started.
    tuning: dict[str, object] | None = None


class RunMarker:
    """``running.json``: present while the guard runs, records active transmission."""

    def __init__(self, state_dir: Path) -> None:
        self.path = state_dir / RUNNING_FILE

    def previous_run(self) -> PreviousRun:
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            return PreviousRun(unclean=False, tx_active=False, detail="clean")
        except OSError as exc:
            # Cannot tell; assume the worst.
            return PreviousRun(unclean=True, tx_active=True, detail=f"marker unreadable: {exc}")
        try:
            data = json.loads(raw)
            tx_active = data["tx_active"]
            pending = data.get("pending_lockout")
            if not isinstance(tx_active, bool):
                raise TypeError("tx_active is not a boolean")
            if pending is not None and not isinstance(pending, str):
                raise TypeError("pending_lockout is not a string")
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            return PreviousRun(unclean=True, tx_active=True, detail=f"marker corrupt: {exc}")
        lease, tuning = data.get("lease"), data.get("tuning")
        return PreviousRun(
            unclean=True,
            tx_active=tx_active,
            detail=f"pid {data.get('pid')}",
            pending_lockout=pending,
            # Informational only (for the TX log); a malformed value is ignored.
            lease=lease if isinstance(lease, dict) else None,
            # Anything but "no tuning" counts as one: the worst case.
            tuning=tuning if isinstance(tuning, dict) or tuning is None else {},
        )

    def write(
        self,
        *,
        tx_active: bool,
        pending_lockout: str | None = None,
        lease: dict[str, object] | None = None,
        tuning: dict[str, object] | None = None,
    ) -> None:
        """Record the current state. Raises ``OSError`` on failure."""
        record = {
            "version": STATE_VERSION,
            "pid": os.getpid(),
            "tx_active": tx_active,
            "pending_lockout": pending_lockout,
            "lease": lease,
            "tuning": tuning,
        }
        write_atomic(self.path, (json.dumps(record) + "\n").encode())

    def remove(self) -> None:
        """Mark a clean exit."""
        self.path.unlink(missing_ok=True)
        _fsync_dir(self.path.parent)


class HistoryUnreadableError(Exception):
    """The transmission history exists but cannot be used; treat the window as full."""


# Intervals in the history file (decisions.md D31, D43).
TX = "tx"  # a lease
TUNE = "tune"  # a tuning whose end was seen: its real duration
TUNE_HOLD = "tune_hold"  # a tuning held for its longest possible end
INTERVAL_KINDS = (TX, TUNE, TUNE_HOLD)

# The history's own format version, apart from STATE_VERSION, so that another
# program version still reads the lockout and the run marker (an older guard
# reads this file as unreadable: a full window once, the safe side).
HISTORY_VERSION = 2


@dataclass(frozen=True, slots=True)
class StoredInterval:
    """One transmission: wall-clock UNIX seconds, and the monotonic clock of the
    boot it was written in (``None`` in a version 1 file)."""

    start: float
    end: float
    kind: str = TX
    mono_start: float | None = None
    mono_end: float | None = None


@dataclass(frozen=True, slots=True)
class StoredHistory:
    boot_id: str | None  # the boot the monotonic times belong to
    intervals: list[StoredInterval]
    version: int = HISTORY_VERSION


def _number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise TypeError("interval bounds must be numbers")
    return float(value)


def _interval(item: object) -> StoredInterval:
    """One interval of a version 2 file."""
    if not isinstance(item, dict):
        raise TypeError("an interval must be an object")
    kind = item["kind"]
    if not isinstance(kind, str) or kind not in INTERVAL_KINDS:
        raise ValueError(f"unknown interval kind {kind!r}")
    mono_start, mono_end = item["mono_start"], item["mono_end"]
    if (mono_start is None) != (mono_end is None):
        raise ValueError("monotonic bounds must come together")
    stored = StoredInterval(
        _number(item["start"]),
        _number(item["end"]),
        kind,
        None if mono_start is None else _number(mono_start),
        None if mono_end is None else _number(mono_end),
    )
    if (
        stored.mono_start is not None
        and stored.mono_end is not None
        and stored.mono_end < stored.mono_start
    ):
        raise ValueError("interval ends before it starts")
    return stored


class TxHistory:
    """``tx_history.json``: recent transmissions for the duty cycle.

    Version 2: each interval in wall-clock UNIX seconds and in the monotonic
    clock of the boot named by ``boot_id``, with its kind. Within the same boot
    the guard uses the monotonic times, which a step of the wall clock does not
    move (guard review 2026-12-18, Z1). Version 1 (``[start, end]`` in wall-clock
    seconds) is still read.
    """

    def __init__(self, state_dir: Path) -> None:
        self.path = state_dir / HISTORY_FILE

    def load(self) -> StoredHistory:
        """Return the stored history; raises :class:`HistoryUnreadableError`."""
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            if self.path.parent.is_dir():
                return StoredHistory(None, [])
            raise HistoryUnreadableError("state directory is missing") from None
        except OSError as exc:
            raise HistoryUnreadableError(f"cannot read {self.path.name}: {exc}") from exc
        try:
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError("unsupported history file format")
            version = data.get("version")
            if version == 1:
                history = StoredHistory(
                    None,
                    [StoredInterval(_number(a), _number(b)) for a, b in data["intervals"]],
                    1,
                )
            elif version == HISTORY_VERSION:
                boot_id = data["boot_id"]
                if boot_id is not None and not isinstance(boot_id, str):
                    raise TypeError("boot_id must be a string")
                history = StoredHistory(boot_id, [_interval(item) for item in data["intervals"]])
            else:
                raise ValueError("unsupported history file format")
            for stored in history.intervals:
                if stored.end < stored.start:
                    raise ValueError("interval ends before it starts")
        except (ValueError, KeyError, TypeError) as exc:
            raise HistoryUnreadableError(f"corrupt {self.path.name}: {exc}") from exc
        return history

    def save(self, boot_id: str | None, intervals: list[StoredInterval]) -> None:
        """Persist the intervals. Raises ``OSError`` on failure."""
        record = {
            "version": HISTORY_VERSION,
            "boot_id": boot_id,
            "intervals": [
                {
                    "start": i.start,
                    "end": i.end,
                    "kind": i.kind,
                    "mono_start": i.mono_start,
                    "mono_end": i.mono_end,
                }
                for i in intervals
            ],
        }
        write_atomic(self.path, (json.dumps(record) + "\n").encode())

    def invalidate(self) -> None:
        """Empty the file after a failed save: it lacks the latest transmissions.

        An empty file is unreadable, and an unreadable history means a full
        window at the next start (AGENTS.md rule 4), so a restart cannot forget
        what was not saved. Truncating needs no free space. Raises ``OSError``.
        """
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
