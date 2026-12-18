# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared fixtures."""

import shutil
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

DURABLE_ROOT = Path(__file__).resolve().parent.parent / ".pytest-durable"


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
