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
