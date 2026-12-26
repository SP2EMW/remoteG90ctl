# SPDX-License-Identifier: GPL-3.0-or-later
"""The radio's speaker, muted for the whole station (decisions.md D64 point 7).

The "mute speaker" checkbox of the page (owner's decision 2026-12-26) chooses
it; until somebody uses it, ``radio.mute_speaker`` of the configuration does.
While it is on, the speaker volume (AF, CI-V 14 01) is set to 0 when the server
connects to the guard, and again when somebody turned it up. Switched off, the
volume from before the muting comes back. The choice and that volume are kept
in the server's state directory. Nothing here transmits.
"""

import asyncio
import contextlib
import json
import logging
import os
from pathlib import Path
from typing import Protocol

from remoteg90ctl.logging_setup import kv

logger = logging.getLogger(__name__)

SPEAKER_FILE = "speaker.json"
AF_MAX = 255


class Volume(Protocol):
    """The part of ``Cat`` used here."""

    async def get_af(self) -> int: ...
    async def set_af(self, level: int) -> None: ...


class SpeakerMute:
    def __init__(self, state_dir: Path, default: bool) -> None:
        self._path = state_dir / SPEAKER_FILE
        chosen, self._level = self._load()
        self.muted = default if chosen is None else chosen
        self._chosen = chosen
        # One at a time: a check that has just read the volume must not mute
        # the speaker after the operator switched the muting off.
        self._lock = asyncio.Lock()

    def _load(self) -> tuple[bool | None, int | None]:
        """The choice and the volume from before the muting; ``None``: not known."""
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None, None
        except (OSError, ValueError) as exc:
            logger.warning("speaker_unreadable", extra=kv(path=self._path, error=exc))
            return None, None
        if not isinstance(data, dict):
            logger.warning("speaker_invalid", extra=kv(path=self._path))
            return None, None
        muted, level = data.get("muted"), data.get("level")
        known = isinstance(level, int) and not isinstance(level, bool) and 0 < level <= AF_MAX
        return muted if isinstance(muted, bool) else None, level if known else None

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_name(SPEAKER_FILE + ".tmp")
        with tmp.open("w", encoding="utf-8") as f:
            json.dump({"muted": self._chosen, "level": self._level}, f)
            f.flush()
            os.fsync(f.fileno())
        tmp.replace(self._path)
        with contextlib.suppress(OSError):
            self._path.chmod(0o600)

    async def keep_muted(self, volume: Volume) -> bool:
        """Mute the speaker if the muting is on and it is not at 0; True: it was."""
        async with self._lock:
            if not self.muted:
                return False
            level = await volume.get_af()
            if level == 0:
                return False
            await volume.set_af(0)
            # Only while no volume is known: a knob turned up at a muted radio
            # is not the volume the operator had before.
            if self._level is None:
                self._level = level
                try:
                    self._save()
                except OSError as exc:
                    logger.warning("speaker_not_saved", extra=kv(error=exc))
            logger.info("speaker_muted", extra=kv(level=level))
            return True

    async def choose(self, on: bool, volume: Volume) -> None:
        """The operator's choice. The radio first: when it refuses, nothing has
        changed. ``OSError``: in force, but not kept for the next start."""
        async with self._lock:
            level = await volume.get_af()
            before = self._level
            if on:
                if level != 0:
                    await volume.set_af(0)
                    if not self.muted or before is None:
                        self._level = level
            elif self.muted and level == 0 and before is not None:
                await volume.set_af(before)
            self.muted = self._chosen = on
            logger.info("speaker_mute_set", extra=kv(on=on))
            self._save()
