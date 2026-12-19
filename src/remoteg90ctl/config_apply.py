# SPDX-License-Identifier: GPL-3.0-or-later
"""Apply a config.toml uploaded from the page (decisions.md D72).

Runs as root, started by ``remoteg90ctl-config.path`` when the server has put
a checked file at ``/run/remoteg90ctl/config-upload.toml``. The server runs
without privileges and cannot write ``/etc``; this helper does the rest:

1. reads the staged file (a regular file, not a link, at most
   ``MAX_CONFIG_BYTES``) and removes it,
2. validates it again by the rules the guard and the server apply at start,
3. keeps a copy of the current file (the ``KEEP`` newest copies stay),
4. replaces the file atomically with the same owner and mode,
5. restarts the guard and the server, and
6. if either is not active ``WAIT_S`` seconds later, puts the copy back and
   restarts them again (owner's decision 2026-12-15).

The outcome goes to ``/run/remoteg90ctl/config-result.json`` for the page and
to the journal. Nothing here transmits: a guard restart ends any lease and
never restores one (AGENTS.md rule 13); the server refuses new transmissions
from the upload to the restart.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import stat
import subprocess
import sys
import time
import tomllib
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path

from remoteg90ctl.config import UNIX_LISTEN_PREFIX, Config, ConfigError, parse_config
from remoteg90ctl.logging_setup import kv, setup_logging
from remoteg90ctl.replace_file import replace_file

logger = logging.getLogger("remoteg90ctl.config_apply")

STAGED = Path("/run/remoteg90ctl/config-upload.toml")
RESULT = Path("/run/remoteg90ctl/config-result.json")
CONFIG = Path("/etc/remoteg90ctl/config.toml")
HELPER_UNIT = Path("/etc/systemd/system/remoteg90ctl-config.path")
UNITS = ("remoteg90ctl-guard.service", "remoteg90ctl-server.service")
MAX_CONFIG_BYTES = 64 * 1024
KEEP = 10  # copies of earlier files (owner's decision 2026-12-15)
WAIT_S = 20.0  # for the guard and the server to be active after a restart
STEADY_S = 5.0  # then still active, and not restarted again, this much later
MAX_AGE_S = 90.0  # a staged file older than the server's hold on TX is stale


def validate(text: str, current: str | None = None) -> list[str]:
    """The problems the guard and the server would refuse to start with; [] if none.

    With ``current`` (the file in place), also what a file from the page may
    not change (data review 2026-12-18, Z1, Z3; owner's decision)."""
    try:
        config = parse_config(tomllib.loads(text), "config.toml")
    except tomllib.TOMLDecodeError as exc:
        return [f"not valid TOML: {exc}"]
    except ConfigError as exc:
        return list(exc.problems)
    # As the server's check_startup (server/main.py).
    problems = [
        f"server.listen: {entry!r}: the web server listens on TCP loopback addresses only"
        for entry in config.server.listen
        if entry.startswith(UNIX_LISTEN_PREFIX)
    ]
    if current is not None:
        problems += locked_changes(config, current)
    return problems


# Keys a file from the page may not change: where the guard and the server
# keep their state and logs (a path in memory or an empty directory would
# start the duty history, the lockout, the TX log and the accounts afresh),
# the radio's port and backend, and the tailnet identity check. Changed only
# by hand over SSH (data review 2026-12-18, Z1, Z3; owner's decision).
LOCKED: tuple[tuple[str, Callable[[Config], object]], ...] = (
    ("guard.socket_path", lambda c: c.guard.socket_path),
    ("guard.tx_log_path", lambda c: c.guard.tx_log_path),
    ("guard.state_dir", lambda c: c.guard.state_dir),
    ("server.socket_path", lambda c: c.server.socket_path),
    # The guard serves one connection, the server's own: the cluster's link
    # pointed at its socket would take that place (final review, R5).
    ("cluster.socket_path", lambda c: c.cluster.socket_path),
    ("server.state_dir", lambda c: c.server.state_dir),
    ("server.require_tailnet_identity", lambda c: c.server.require_tailnet_identity),
    ("radio.backend", lambda c: c.radio.backend),
    ("radio.port", lambda c: c.radio.port),
    # What keys the radio and how it is recognised, and the addresses of the
    # page: a mistake there keys on the wrong line, or cuts remote access off
    # while the services run, which no roll-back sees (deployment review
    # 2026-12-19, W9; owner's decision).
    ("radio.ptt_line", lambda c: c.radio.ptt_line),
    ("radio.identity", lambda c: c.radio.identity),
    ("server.listen", lambda c: c.server.listen),
    ("server.allowed_hosts", lambda c: c.server.allowed_hosts),
)
# Switches a file from the page may turn off but not on.
ONLY_OFF: tuple[tuple[str, Callable[[Config], bool]], ...] = (
    ("safety.allow_transmit", lambda c: c.safety.allow_transmit),
    ("safety.allow_atu_tune", lambda c: c.safety.allow_atu_tune),
)


def locked_changes(config: Config, current: str) -> list[str]:
    """What the new configuration changes that only a change by hand may."""
    try:
        before = parse_config(tomllib.loads(current), "config.toml")
    except (tomllib.TOMLDecodeError, ConfigError):
        return ["the current config.toml cannot be read: change it by hand over SSH"]
    problems = [
        f"{key}: cannot be changed from the page (now {get(before)!s}); change it by hand over SSH"
        for key, get in LOCKED
        if get(config) != get(before)
    ]
    problems += [
        f"{key}: can be turned off from the page, not on; turn it on by hand over SSH"
        for key, get in ONLY_OFF
        if get(config) and not get(before)
    ]
    return problems


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@dataclass
class Outcome:
    status: str  # applied, unchanged, refused, rolled_back, failed
    sha256: str = ""
    message: str = ""
    problems: list[str] = field(default_factory=list)
    backup: str = ""

    def as_dict(self, at: float) -> dict[str, object]:
        return {
            "status": self.status,
            "sha256": self.sha256,
            "message": self.message,
            "problems": self.problems,
            "backup": self.backup,
            "at": at,
        }


def read_staged(path: Path, now: float) -> bytes | None:
    """The staged file's bytes, then the file is gone; None if there is none.

    A file older than MAX_AGE_S is refused: the server held transmissions for
    that long only, and a file left behind (the path unit not running) must
    not be applied later by surprise (review 2026-12-16, W2).
    """
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    except OSError as exc:  # a link (ELOOP) or anything else: refused, and removed
        _out_of_the_way(path)
        raise ValueError(f"the staged file cannot be read: {exc.strerror or exc}") from exc
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("the staged file is not a regular file")
        # Only the server stages a file, after the administrator's login: the
        # directory is its own (RuntimeDirectory=), so must the file be
        # (deployment review 2026-12-19, W9; decisions.md D73).
        if info.st_uid != path.parent.stat().st_uid:
            raise ValueError("the staged file was not put there by the server")
        if now - info.st_mtime > MAX_AGE_S:
            raise ValueError(f"the staged file is older than {MAX_AGE_S:.0f} s; upload it again")
        if info.st_size > MAX_CONFIG_BYTES:
            raise ValueError(f"the staged file is larger than {MAX_CONFIG_BYTES} bytes")
        data = os.read(fd, MAX_CONFIG_BYTES + 1)
        if len(data) > MAX_CONFIG_BYTES:
            raise ValueError(f"the staged file is larger than {MAX_CONFIG_BYTES} bytes")
        return data
    finally:
        os.close(fd)
        _out_of_the_way(path)


def _out_of_the_way(path: Path) -> None:
    """The name free again, whatever is there: the path unit starts the helper
    for as long as it exists (deployment review 2026-12-19, D3)."""
    try:
        path.unlink(missing_ok=True)
    except OSError:  # a directory
        path.rename(path.with_name(f".{path.name}.refused-{time.time_ns()}"))


def write_all(fd: int, data: bytes) -> None:
    """All of ``data``, or OSError: os.write may write less, e.g. on a nearly
    full disk (data review 2026-12-18, Z2)."""
    view = memoryview(data)
    while view:
        written = os.write(fd, view)
        if written <= 0:
            raise OSError("short write: the disk may be full")
        view = view[written:]


def check_written(path: Path, data: bytes) -> None:
    """What reached the disk is ``data``; else the file is removed and OSError."""
    if path.read_bytes() != data:
        path.unlink(missing_ok=True)
        raise OSError(f"{path.name}: what was written differs from the file; nothing replaced")


def write_like(target: Path, data: bytes, like: os.stat_result) -> None:
    """Replace ``target`` atomically, with the owner, group and mode of ``like``.

    Nothing is replaced unless the whole of ``data`` is on the disk."""
    tmp = target.with_name(f".{target.name}.new")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    try:
        if os.geteuid() == 0:
            os.fchown(fd, like.st_uid, like.st_gid)
        os.fchmod(fd, stat.S_IMODE(like.st_mode))
        try:
            write_all(fd, data)
            os.fsync(fd)
        except OSError:
            tmp.unlink(missing_ok=True)
            raise
    finally:
        os.close(fd)
    check_written(tmp, data)
    os.replace(tmp, target)
    dir_fd = os.open(target.parent, os.O_RDONLY)
    try:
        os.fsync(dir_fd)
    finally:
        os.close(dir_fd)


def keep_backup(config: Path, data: bytes, like: os.stat_result, now: float) -> Path:
    """A copy of the current file next to it; only the KEEP newest copies stay."""
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime(now))
    backup = config.with_name(f"{config.name}.{stamp}.bak")
    write_like(backup, data, like)
    copies = sorted(config.parent.glob(f"{config.name}.*.bak"))
    for old in copies[:-KEEP]:
        old.unlink(missing_ok=True)
    return backup


@dataclass
class System:
    """What the helper does outside its files; replaced in tests."""

    run: Callable[[Sequence[str]], str] = lambda args: (
        subprocess.run(  # noqa: S603
            list(args), check=False, capture_output=True, text=True
        ).stdout
    )
    sleep: Callable[[float], None] = time.sleep
    clock: Callable[[], float] = time.time

    def restart(self) -> None:
        self.run(["systemctl", "restart", *UNITS])

    def states(self) -> list[str]:
        """ActiveState and NRestarts of each unit, e.g. "active 0"."""
        states: list[str] = []
        for unit in UNITS:
            text = self.run(["systemctl", "show", "-p", "ActiveState", "-p", "NRestarts", unit])
            shown = dict(line.partition("=")[::2] for line in text.splitlines())
            states.append(f"{shown.get('ActiveState', '?')} {shown.get('NRestarts', '?')}")
        return states

    def came_up(self) -> bool:
        """Active WAIT_S after the restart, and STEADY_S later still active and
        not restarted meanwhile: a server failing at start (Type=simple,
        Restart=on-failure) may look active for a moment (review 2026-12-16, W3)."""
        self.sleep(WAIT_S)
        first = self.states()
        self.sleep(STEADY_S)
        return first == self.states() and all(s.startswith("active ") for s in first)


def apply(staged: Path, config: Path, system: System) -> Outcome | None:
    """The whole change; None when there was nothing staged."""
    try:
        data = read_staged(staged, system.clock())
    except ValueError as exc:
        return Outcome("refused", message=str(exc))
    if data is None:
        return None
    sha = digest(data)
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return Outcome("refused", sha, "the file is not UTF-8 text")
    like = config.stat()
    current = config.read_bytes()
    problems = validate(text, current.decode("utf-8", errors="replace"))
    if problems:
        return Outcome("refused", sha, "the configuration is not valid", problems)
    if current == data:
        return Outcome("unchanged", sha, "the same as the current file; nothing restarted")
    backup = keep_backup(config, current, like, system.clock())
    write_like(config, data, like)
    logger.warning("config_replaced", extra=kv(sha256=sha, backup=backup))
    system.restart()
    if system.came_up():
        logger.warning("config_applied", extra=kv(sha256=sha))
        message = "applied; the guard and the server restarted"
        return Outcome("applied", sha, message, [], str(backup))
    # Not up: the earlier file back (owner's decision 2026-12-15).
    write_like(config, current, like)
    system.restart()
    back = system.came_up()
    logger.error("config_rolled_back", extra=kv(sha256=sha, services_active=back))
    message = (
        f"the guard or the server was not active {WAIT_S:.0f} s after the restart; "
        "the earlier file is back"
        + ("" if back else ", but the services are still not active: see the journal")
    )
    return Outcome("rolled_back" if back else "failed", sha, message, [], str(backup))


def write_result(path: Path, outcome: Outcome, now: float) -> None:
    """For the page: readable by the group of the directory (the server's)."""
    owner = (0, path.parent.stat().st_gid) if os.geteuid() == 0 else None
    replace_file(path, json.dumps(outcome.as_dict(now)).encode(), 0o640, owner=owner)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="remoteg90ctl-config-apply",
        description="apply a config.toml uploaded from the page (run by systemd as root)",
    )
    parser.add_argument("--staged", type=Path, default=STAGED)
    parser.add_argument("--config", type=Path, default=CONFIG)
    parser.add_argument("--result", type=Path, default=RESULT)
    args = parser.parse_args(argv)
    setup_logging("INFO")
    system = System()
    try:
        outcome = apply(args.staged, args.config, system)
    except OSError as exc:
        outcome = Outcome("failed", message=f"{exc.filename or ''}: {exc.strerror or exc}")
    if outcome is None:
        return 0
    logger.warning(
        "config_upload_done",
        extra=kv(status=outcome.status, sha256=outcome.sha256, message=outcome.message),
    )
    try:
        write_result(args.result, outcome, system.clock())
    except OSError as exc:
        logger.error("config_result_unwritten", extra=kv(error=exc))
    return 0 if outcome.status in ("applied", "unchanged") else 1


if __name__ == "__main__":
    sys.exit(main())
