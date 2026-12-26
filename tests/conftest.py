# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared fixtures."""

import os
import shutil
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

DURABLE_ROOT = Path(__file__).resolve().parent.parent / ".pytest-durable"


@pytest.fixture(autouse=True)
def _no_disk_waits(monkeypatch: pytest.MonkeyPatch) -> None:
    """No waiting for the disk in the tests' own process.

    The guard syncs its files before and after a transmission; on a busy disk
    one ``fsync`` can take longer than the short leases used here, and the lease
    then ends by itself. Processes started by a test still sync for real, and a
    test of a failing ``fsync`` puts its own in place of this one.
    """
    monkeypatch.setattr(os, "fsync", lambda _fd: None)


@pytest.fixture
def durable_path() -> Iterator[Path]:
    """A fresh directory outside /tmp, for a guard or server process started as
    in production: they refuse state kept in memory or under /tmp (data review
    2026-12-18, Z1). Sockets can stay in tmp_path."""
    DURABLE_ROOT.mkdir(exist_ok=True)
    path = Path(tempfile.mkdtemp(dir=DURABLE_ROOT))
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)
