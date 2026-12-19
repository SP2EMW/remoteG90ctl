# SPDX-License-Identifier: GPL-3.0-or-later
"""The root helper that applies a config.toml uploaded from the page (D72)."""

from __future__ import annotations

import json
import os
import stat
import time
from collections.abc import Sequence
from pathlib import Path

import pytest

from remoteg90ctl import config_apply
from remoteg90ctl.config_apply import KEEP, Outcome, System, apply, main, validate

EXAMPLE = (Path(__file__).resolve().parent.parent / "config" / "example.toml").read_text()
CHANGED = EXAMPLE.replace("duty_max_tx_s = 420", "duty_max_tx_s = 300")


class FakeSystem(System):
    """systemctl recorded; after each of the first ``down`` restarts the
    services do not come up; ``flapping``: active, but restarted between the
    two looks."""

    def __init__(self, down: int = 0, *, flapping: bool = False) -> None:
        super().__init__(run=self._run, sleep=lambda s: None, clock=time.time)
        self.calls: list[list[str]] = []
        self.down = down
        self.flapping = flapping
        self.looks = 0

    def _run(self, args: Sequence[str]) -> str:
        self.calls.append(list(args))
        if args[1] != "show":
            return ""
        self.looks += 1
        if self.restarts <= self.down:
            return "NRestarts=3\nActiveState=activating\n"
        restarts = self.looks // len(config_apply.UNITS) if self.flapping else 0
        return f"NRestarts={restarts}\nActiveState=active\n"

    @property
    def restarts(self) -> int:
        return sum(1 for c in self.calls if c[1] == "restart")


@pytest.fixture
def files(tmp_path: Path) -> tuple[Path, Path]:
    etc = tmp_path / "etc"
    run = tmp_path / "run"
    etc.mkdir()
    run.mkdir()
    config = etc / "config.toml"
    config.write_text(EXAMPLE)
    config.chmod(0o640)
    return run / "config-upload.toml", config


def test_the_example_is_valid_and_limits_are_checked() -> None:
    assert validate(EXAMPLE) == []
    assert any("duty_max_tx_s" in p for p in validate(EXAMPLE.replace("= 420", "= 421")))
    assert validate("[radio")[0].startswith("not valid TOML")
    unix = EXAMPLE.replace('listen = ["127.0.0.1:8078"]', 'listen = ["unix:/run/x.sock"]')
    assert validate(unix) != []


def test_a_valid_file_replaces_the_config_and_restarts(files: tuple[Path, Path]) -> None:
    staged, config = files
    staged.write_text(CHANGED)
    system = FakeSystem()
    outcome = apply(staged, config, system)
    assert outcome is not None
    assert outcome.status == "applied"
    assert config.read_text() == CHANGED
    assert stat.S_IMODE(config.stat().st_mode) == 0o640
    assert Path(outcome.backup).read_text() == EXAMPLE
    assert not staged.exists()
    assert system.calls[0] == ["systemctl", "restart", *config_apply.UNITS]
    assert system.restarts == 1


def test_an_invalid_file_changes_nothing(files: tuple[Path, Path]) -> None:
    staged, config = files
    staged.write_text(EXAMPLE.replace("= 420", "= 999"))
    system = FakeSystem()
    outcome = apply(staged, config, system)
    assert outcome is not None
    assert outcome.status == "refused"
    assert outcome.problems
    assert config.read_text() == EXAMPLE
    assert system.calls == []
    assert not staged.exists()
    assert list(config.parent.glob("*.bak")) == []


def test_the_same_file_restarts_nothing(files: tuple[Path, Path]) -> None:
    staged, config = files
    staged.write_text(EXAMPLE)
    system = FakeSystem()
    outcome = apply(staged, config, system)
    assert outcome is not None
    assert outcome.status == "unchanged"
    assert system.calls == []


def test_services_not_up_bring_the_earlier_file_back(files: tuple[Path, Path]) -> None:
    staged, config = files
    staged.write_text(CHANGED)
    system = FakeSystem(down=1)
    outcome = apply(staged, config, system)
    assert outcome is not None
    assert outcome.status == "rolled_back"
    assert config.read_text() == EXAMPLE
    assert system.restarts == 2


def test_still_not_up_after_the_roll_back_says_so(files: tuple[Path, Path]) -> None:
    staged, config = files
    staged.write_text(CHANGED)
    outcome = apply(staged, config, FakeSystem(down=100))
    assert outcome is not None
    assert outcome.status == "failed"
    assert config.read_text() == EXAMPLE
    assert "journal" in outcome.message


def test_only_the_newest_copies_stay(files: tuple[Path, Path]) -> None:
    staged, config = files
    for day in range(1, 13):
        (config.parent / f"config.toml.202601{day:02d}T000000Z.bak").write_text("old")
    staged.write_text(CHANGED)
    outcome = apply(staged, config, FakeSystem())
    assert outcome is not None
    copies = sorted(config.parent.glob("config.toml.*.bak"))
    assert len(copies) == KEEP
    assert Path(outcome.backup) in copies
    assert config.parent / "config.toml.20260101T000000Z.bak" not in copies


def test_a_link_is_refused_and_not_read(files: tuple[Path, Path], tmp_path: Path) -> None:
    staged, config = files
    secret = tmp_path / "secret"
    secret.write_text(CHANGED)
    staged.symlink_to(secret)
    system = FakeSystem()
    outcome = apply(staged, config, system)
    assert outcome is not None
    assert outcome.status == "refused"
    assert config.read_text() == EXAMPLE
    assert not staged.is_symlink()
    assert system.calls == []


def test_a_large_file_is_refused(files: tuple[Path, Path]) -> None:
    staged, config = files
    staged.write_text(EXAMPLE + "#" * config_apply.MAX_CONFIG_BYTES)
    outcome = apply(staged, config, FakeSystem())
    assert outcome is not None
    assert outcome.status == "refused"
    assert config.read_text() == EXAMPLE


def test_nothing_staged_does_nothing(files: tuple[Path, Path]) -> None:
    staged, config = files
    assert apply(staged, config, FakeSystem()) is None


def test_main_writes_the_outcome_for_the_page(
    files: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    staged, config = files
    result = staged.with_name("config-result.json")
    staged.write_text("[radio")
    monkeypatch.setattr(config_apply, "System", FakeSystem)
    code = main(["--staged", str(staged), "--config", str(config), "--result", str(result)])
    assert code == 1
    data = json.loads(result.read_text())
    assert data["status"] == "refused"
    assert data["sha256"] == config_apply.digest(b"[radio")
    assert stat.S_IMODE(result.stat().st_mode) == 0o640


def test_outcome_has_every_field() -> None:
    assert set(Outcome("applied").as_dict(0.0)) == {
        "status",
        "sha256",
        "message",
        "problems",
        "backup",
        "at",
    }


def test_a_server_restarting_by_itself_is_not_up(files: tuple[Path, Path]) -> None:
    """Active at both looks but restarted in between: rolled back (review W3)."""
    staged, config = files
    staged.write_text(CHANGED)
    system = FakeSystem(flapping=True)
    outcome = apply(staged, config, system)
    assert outcome is not None
    assert outcome.status == "failed"  # it keeps flapping after the roll back too
    assert config.read_text() == EXAMPLE
    assert system.restarts == 2


def test_a_staged_file_left_behind_is_not_applied(files: tuple[Path, Path]) -> None:
    """Older than the server's hold on TX: refused and removed (review W2)."""
    staged, config = files
    staged.write_text(CHANGED)
    old = time.time() - config_apply.MAX_AGE_S - 10
    os.utime(staged, (old, old))
    system = FakeSystem()
    outcome = apply(staged, config, system)
    assert outcome is not None
    assert outcome.status == "refused"
    assert "older" in outcome.message
    assert config.read_text() == EXAMPLE
    assert not staged.exists()
    assert system.calls == []


# What a file from the page may not change (data review 2026-12-18, Z1, Z3;
# owner's decision): the guard's and the server's state and logs, the radio's
# port and backend, the tailnet identity check; transmitting only off.

ON = EXAMPLE.replace("allow_transmit = false", "allow_transmit = true")


@pytest.mark.parametrize(
    ("old", "new", "key"),
    [
        ('state_dir = "/var/lib/remoteg90ctl"', 'state_dir = "/tmp"', "guard.state_dir"),
        (
            'tx_log_path = "/var/lib/remoteg90ctl/tx.jsonl"',
            'tx_log_path = "/run/tx.jsonl"',
            "guard.tx_log_path",
        ),
        (
            '# state_dir = "/var/lib/remoteg90ctl-server"',
            'state_dir = "/run/fresh"',
            "server.state_dir",
        ),
        (
            "# require_tailnet_identity = true",
            "require_tailnet_identity = false",
            "server.require_tailnet_identity",
        ),
        # The guard serves one connection (final review 2026-12-19, R5).
        (
            "[logging]",
            '[cluster]\nsocket_path = "/run/other.sock"\n\n[logging]',
            "cluster.socket_path",
        ),
        ("allow_transmit = false", "allow_transmit = true", "safety.allow_transmit"),
        ("allow_atu_tune = false", "allow_atu_tune = true", "safety.allow_atu_tune"),
    ],
)
def test_a_file_from_the_page_cannot_change_the_locked_keys(old: str, new: str, key: str) -> None:
    changed = EXAMPLE.replace(old, new)
    assert changed != EXAMPLE
    assert validate(changed) == []  # valid as such: a change by hand may do it
    problems = validate(changed, EXAMPLE)
    assert any(p.startswith(key) for p in problems), problems


def test_transmitting_can_be_turned_off_from_the_page() -> None:
    assert validate(EXAMPLE, ON) == []
    assert validate(CHANGED, EXAMPLE) == []  # other keys as before


def test_an_unreadable_current_file_refuses_changes_from_the_page() -> None:
    assert any("by hand" in p for p in validate(CHANGED, "not = [toml"))


def test_the_helper_refuses_a_locked_change(files: tuple[Path, Path]) -> None:
    staged, config = files
    staged.write_text(EXAMPLE.replace('state_dir = "/var/lib/remoteg90ctl"', 'state_dir = "/tmp"'))
    system = FakeSystem()
    outcome = apply(staged, config, system)
    assert outcome is not None
    assert outcome.status == "refused"
    assert any("guard.state_dir" in p for p in outcome.problems)
    assert config.read_text() == EXAMPLE
    assert system.restarts == 0


def test_a_short_write_replaces_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """os.write may write less on a full disk: write_like goes on to the end,
    and nothing replaces the file unless all of it is there (data review Z2)."""
    target = tmp_path / "config.toml"
    target.write_text(EXAMPLE)
    like = target.stat()
    real = os.write

    def short(fd: int, data: bytes | memoryview) -> int:
        return real(fd, bytes(data[:100]))

    monkeypatch.setattr(os, "write", short)
    config_apply.write_like(target, CHANGED.encode(), like)
    assert target.read_text() == CHANGED  # written in parts, but whole

    monkeypatch.setattr(os, "write", lambda fd, data: 0)  # the disk is full
    with pytest.raises(OSError, match="short write"):
        config_apply.write_like(target, EXAMPLE.encode(), like)
    assert target.read_text() == CHANGED  # untouched
    assert not (tmp_path / ".config.toml.new").exists()


def test_a_file_that_differs_on_the_disk_replaces_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    target = tmp_path / "config.toml"
    target.write_text(EXAMPLE)
    real = os.write
    monkeypatch.setattr(os, "write", lambda fd, data: real(fd, bytes(data).replace(b"420", b"999")))
    with pytest.raises(OSError, match="differs"):
        config_apply.write_like(target, EXAMPLE.encode(), target.stat())
    assert target.read_text() == EXAMPLE


# Who may stage a file, and what else it may not change (deployment review
# 2026-12-19, W9, D3; decisions.md D73).


@pytest.mark.parametrize(
    ("old", "new", "key"),
    [
        ('ptt_line = "rts"', 'ptt_line = "dtr"', "radio.ptt_line"),
        ("127.0.0.1:8078", "127.0.0.1:9000", "server.listen"),
        ('# allowed_hosts = ["host', 'allowed_hosts = ["host', "server.allowed_hosts"),
    ],
)
def test_a_file_from_the_page_cannot_cut_the_station_off(old: str, new: str, key: str) -> None:
    changed = EXAMPLE.replace(old, new)
    assert changed != EXAMPLE
    assert validate(changed) == []
    assert any(p.startswith(key) for p in validate(changed, EXAMPLE))


def test_a_file_the_server_did_not_stage_is_refused(
    files: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    staged, config = files
    staged.write_text(CHANGED)
    real = os.fstat

    def anothers(fd: int) -> os.stat_result:
        info = list(real(fd))
        info[stat.ST_UID] += 1
        return os.stat_result(info)

    monkeypatch.setattr(config_apply.os, "fstat", anothers)
    system = FakeSystem()
    outcome = apply(staged, config, system)
    assert outcome is not None
    assert (outcome.status, system.restarts) == ("refused", 0)
    assert "not put there by the server" in outcome.message
    assert config.read_text() == EXAMPLE
    assert not staged.exists()


def test_a_directory_in_the_files_place_does_not_stay_there(files: tuple[Path, Path]) -> None:
    """The path unit would start the helper over and over."""
    staged, config = files
    staged.mkdir()
    (staged / "inside").write_text("x")
    outcome = apply(staged, config, FakeSystem())
    assert outcome is not None
    assert outcome.status == "refused"
    assert not staged.exists()
    assert apply(staged, config, FakeSystem()) is None


def test_no_two_sockets_are_the_same() -> None:
    for socket in ("/run/remoteg90ctl-guard/guard.sock", "/run/remoteg90ctl/server.sock"):
        assert f'socket_path = "{socket}"' in EXAMPLE
        changed = EXAMPLE.replace("[logging]", f'[cluster]\nsocket_path = "{socket}"\n\n[logging]')
        assert any(p.startswith("cluster.socket_path") for p in validate(changed)), socket
