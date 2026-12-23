# SPDX-License-Identifier: GPL-3.0-or-later
"""Emergency frequencies of the EmComm view (decisions.md D69; AGENTS.md section 10).

Built in: only the IARU's emergency centres of activity for each ITU region,
with their source. They are centres, not exact frequencies: traffic may be
within +-20 kHz of them. The IARU gives none for RTTY or JS8, so there is none
here. The administrator keeps the station's own list (national nets, a local
group), every entry with its mode and its source.

Lists only: nothing here tunes the radio or scans. "Set radio" is the operator's
click on the page (D64 point 12).
"""

import contextlib
import json
import logging
import os
from pathlib import Path
from typing import Any

from remoteg90ctl.logging_setup import kv

logger = logging.getLogger(__name__)

FREQUENCIES_FILE = "emcomm-frequencies.json"
SOURCE = (
    "https://www.iaru-r1.org/about-us/committees-and-working-groups/emcomm/"
    "emergency-communications-frequencies/"
)
SOURCE_DATE = "2026-09-19"  # the page's own date; read 2026-12-13
SPAN_HZ = 20_000
CENTRES_HZ: dict[int, tuple[int, ...]] = {
    1: (3_760_000, 7_110_000, 14_300_000, 18_160_000, 21_360_000),
    2: (
        3_750_000,
        3_985_000,
        7_060_000,
        7_240_000,
        7_275_000,
        14_300_000,
        18_160_000,
        21_360_000,
    ),
    3: (3_600_000, 7_110_000, 14_300_000, 18_160_000, 21_360_000),
}
# SSB: the sideband is the band's usual one, chosen when the radio is tuned.
MODES = ("SSB", "CW", "RTTY", "PSK", "JS8")
LOWEST_HZ = 500_000  # what the G90 receives
HIGHEST_HZ = 30_000_000
MAX_NAME = 40
MAX_SOURCE = 100
MAX_ENTRIES = 50


class FrequencyError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _text(value: object, name: str, limit: int) -> str:
    text = value.strip() if isinstance(value, str) else ""
    if not text or len(text) > limit or not text.isprintable():
        raise FrequencyError("invalid_value", f"{name}: 1 to {limit} characters expected")
    return text


def clean_entry(entry: dict[str, Any]) -> dict[str, Any]:
    """An entry of the station's list, checked; FrequencyError otherwise."""
    hz = entry.get("freq_hz")
    if isinstance(hz, bool) or not isinstance(hz, int) or not LOWEST_HZ <= hz <= HIGHEST_HZ:
        raise FrequencyError("invalid_value", "freq_hz: from 500 kHz to 30 MHz")
    mode = entry.get("mode")
    if not isinstance(mode, str) or mode not in MODES:
        raise FrequencyError("invalid_value", f"mode: one of {', '.join(MODES)}")
    return {
        "freq_hz": hz,
        "mode": mode,
        "name": _text(entry.get("name"), "name", MAX_NAME),
        # Never a frequency from nowhere (AGENTS.md section 10).
        "source": _text(entry.get("source"), "source", MAX_SOURCE),
    }


class StationFrequencies:
    """The station's own list, kept in ``state_dir``."""

    def __init__(self, state_dir: Path) -> None:
        self._path = state_dir / FREQUENCIES_FILE
        self._entries: list[dict[str, Any]] = []
        self.broken: str | None = None
        self._load()

    def _load(self) -> None:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            entries = data["frequencies"]
            if not isinstance(entries, list):
                raise TypeError("'frequencies' is not a list")
            self._entries = [{"id": int(e["id"]), **clean_entry(e)} for e in entries]
        except FileNotFoundError:
            return
        except (OSError, ValueError, KeyError, TypeError, AttributeError, FrequencyError) as exc:
            # Shown on the page, and not written over: the list may be mended by hand.
            self.broken = f"the station's list cannot be read: {exc}"
            logger.warning("emcomm_frequencies_unreadable", extra=kv(path=self._path, error=exc))

    def entries(self) -> list[dict[str, Any]]:
        return sorted(self._entries, key=lambda e: (e["freq_hz"], e["id"]))

    def add(self, entry: dict[str, Any]) -> None:
        new = clean_entry(entry)
        if any(all(e[k] == new[k] for k in ("freq_hz", "mode", "name")) for e in self._entries):
            raise FrequencyError("invalid_value", "this frequency is in the list already")
        if len(self._entries) >= MAX_ENTRIES:
            raise FrequencyError("invalid_value", f"at most {MAX_ENTRIES} frequencies")
        last = max((e["id"] for e in self._entries), default=0)
        self._save([*self._entries, {"id": last + 1, **new}])

    def delete(self, entry_id: int) -> None:
        kept = [e for e in self._entries if e["id"] != entry_id]
        if len(kept) == len(self._entries):
            raise FrequencyError("invalid_value", f"no frequency {entry_id} in the list")
        self._save(kept)

    def _save(self, entries: list[dict[str, Any]]) -> None:
        if self.broken is not None:
            raise FrequencyError("invalid_value", self.broken)
        tmp = self._path.with_name(FREQUENCIES_FILE + ".tmp")
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            with tmp.open("w", encoding="utf-8") as f:
                json.dump({"frequencies": entries}, f, ensure_ascii=False, indent=1)
                f.flush()
                os.fsync(f.fileno())
            tmp.replace(self._path)
        except OSError as exc:
            raise FrequencyError("invalid_value", f"not saved: {exc}") from exc
        with contextlib.suppress(OSError):
            self._path.chmod(0o600)
        self._entries = entries
