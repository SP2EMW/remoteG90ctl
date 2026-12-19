# SPDX-License-Identifier: GPL-3.0-or-later
"""Paths that would not survive a restart (data review 2026-12-18, Z1)."""

from pathlib import Path

import pytest

from guard_helpers import make_config
from remoteg90ctl.guard import main as guard_main
from remoteg90ctl.server.main import StartupError, check_state_dir
from remoteg90ctl.volatile import volatile

MOUNTINFO = "\n".join(
    (
        "22 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw",
        "30 22 0:25 / /var/lib/ram rw shared:7 - tmpfs tmpfs rw",
        "31 22 0:26 / /mnt/my\\040disk rw shared:8 - ext4 /dev/sdb1 rw",
    )
)


def test_places_emptied_at_a_restart() -> None:
    places = ("/tmp", "/tmp/state", "/var/tmp/x", "/run/remoteg90ctl/fresh", "/dev/shm/a")  # noqa: S108
    for path in places:
        assert volatile(Path(path), MOUNTINFO) is not None, path


def test_a_file_system_in_memory() -> None:
    why = volatile(Path("/var/lib/ram/remoteg90ctl"), MOUNTINFO)
    assert why is not None
    assert "tmpfs" in why


def test_a_disk_is_fine() -> None:
    assert volatile(Path("/var/lib/remoteg90ctl"), MOUNTINFO) is None
    assert volatile(Path("/mnt/my disk/state"), MOUNTINFO) is None  # escaped space
    assert volatile(Path("/var/lib/rammed"), MOUNTINFO) is None  # a prefix is not a parent


def test_the_guard_refuses_to_start_with_its_state_in_memory(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    config = make_config(tmp_path)  # state under /tmp (pytest's tmp_path)
    path = tmp_path / "config.toml"
    path.write_text(
        "\n".join(
            (
                "[radio]",
                'backend = "simulator"',
                "radio_address = 0x88",
                "controller_address = 0xE0",
                'ptt_line = "rts"',
                "[safety]",
                "lease_renew_interval_s = 0.5",
                "lease_timeout_s = 2.0",
                "hard_limit_s = 180.0",
                "duty_window_s = 600.0",
                "duty_max_tx_s = 420.0",
                "[guard]",
                f'socket_path = "{config.guard.socket_path}"',
                f'tx_log_path = "{config.guard.tx_log_path}"',
                f'state_dir = "{config.guard.state_dir}"',
                "[server]",
                f'socket_path = "{tmp_path / "server.sock"}"',
                'listen = ["127.0.0.1:8078"]',
            )
        )
    )
    assert guard_main.main(["--config", str(path)]) == 2
    assert "refusing to start" in capsys.readouterr().err


def test_the_server_refuses_to_start_with_its_state_in_memory(tmp_path: Path) -> None:
    with pytest.raises(StartupError, match=r"server\.state_dir"):
        check_state_dir(make_config(tmp_path))


def test_a_link_or_dots_into_a_place_emptied_at_a_restart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Final review 2026-12-19, R8: only the path as written was compared."""
    emptied, disk = tmp_path / "emptied", tmp_path / "disk"
    emptied.mkdir()
    disk.mkdir()
    monkeypatch.setattr("remoteg90ctl.volatile.VOLATILE_DIRS", (emptied,))
    (disk / "link").symlink_to(emptied)
    for path in (disk / "link", disk / "link" / "new", disk / ".." / "emptied" / "x"):
        assert volatile(path, MOUNTINFO) is not None, path
    assert volatile(disk / "none" / ".." / ".." / "emptied", MOUNTINFO) is not None
    assert volatile(disk / "state", MOUNTINFO) is None
