# SPDX-License-Identifier: GPL-3.0-or-later
"""JS8 relay for the whole station (decisions.md D68; owner's decisions
2026-12-10 and 2026-12-11).

The administrator chooses it in the JS8 window: ``off`` (requests to pass a
message on are only shown), ``ask`` (they wait for the operator's Forward)
or ``auto`` (passed on by themselves with AUTO ticked). The choice is kept in
the server's state directory and never goes above the configuration's
``[js8] relay`` key: with ``relay = "ask"`` there the window cannot choose
``auto``. The same setting governs handing out kept mailbox messages by
themselves. Nothing here transmits.
"""

import contextlib
import json
import logging
import os
from pathlib import Path

from remoteg90ctl.logging_setup import kv

logger = logging.getLogger(__name__)

RELAY_FILE = "js8-relay.json"
LEVELS = ("off", "ask", "auto")
DEFAULT = "ask"


def effective(key: str, chosen: str) -> str:
    """The window's choice, never above the configuration's key."""
    return min(chosen, key, key=lambda level: LEVELS.index(level) if level in LEVELS else 0)


def load(state_dir: Path) -> str:
    """The choice kept; ``ask`` when none was made, ``off`` when the file
    cannot be read (the behaviour that sends nothing of others' text)."""
    path = state_dir / RELAY_FILE
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return DEFAULT
    except (OSError, ValueError) as exc:
        logger.warning("js8_relay_unreadable", extra=kv(path=path, error=exc))
        return "off"
    relay = data.get("relay") if isinstance(data, dict) else None
    if relay not in LEVELS:
        logger.warning("js8_relay_invalid", extra=kv(path=path))
        return "off"
    return str(relay)


def save(state_dir: Path, relay: str) -> None:
    if relay not in LEVELS:
        raise ValueError(f"relay: one of {', '.join(LEVELS)}")
    state_dir.mkdir(parents=True, exist_ok=True)
    path = state_dir / RELAY_FILE
    tmp = path.with_name(RELAY_FILE + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump({"relay": relay}, f)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)
    with contextlib.suppress(OSError):
        path.chmod(0o600)
