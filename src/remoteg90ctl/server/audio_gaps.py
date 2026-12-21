# SPDX-License-Identifier: GPL-3.0-or-later
"""Gaps in the receive audio, as the page heard them (``audio_gaps``).

The server sends the audio to tailscaled over loopback, which takes it at once
and holds it while the link stalls: the server cannot see such a stall. The
page's player can, so the page reports its gaps and the server logs them
(``rx_audio_gap``) beside ``tx_audio_resumed``.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

# One report per this many seconds of a page; more are answered and not logged.
REPORT_EVERY_S = 5.0
# A page reports at most every REPORT_EVERY_S; these bounds are far above
# anything real and keep a wrong page out of the log.
MAX_GAPS = 1000
MAX_SILENT_MS = 600_000
MAX_BUFFER_MS = 2000
MAX_DELAY_MS = 60_000


class GapReportError(ValueError):
    """A report with a missing or impossible value."""


@dataclass(frozen=True)
class GapReport:
    gaps: int
    silent_ms: int
    longest_ms: int
    buffer_ms: int
    delay_ms: int | None


def _whole(fields: Mapping[str, object], name: str, low: int, high: int) -> int:
    value = fields.get(name)
    if type(value) is not int or not low <= value <= high:
        raise GapReportError(f"'{name}' must be an integer {low} to {high}")
    return value


def parse_gap_report(fields: Mapping[str, object]) -> GapReport:
    """The report's values, checked; GapReportError for anything else."""
    gaps = _whole(fields, "gaps", 1, MAX_GAPS)
    silent_ms = _whole(fields, "silent_ms", 0, MAX_SILENT_MS)
    longest_ms = _whole(fields, "longest_ms", 0, silent_ms)
    buffer_ms = _whole(fields, "buffer_ms", 0, MAX_BUFFER_MS)
    delay_ms = None
    if fields.get("delay_ms") is not None:
        delay_ms = _whole(fields, "delay_ms", -MAX_DELAY_MS, MAX_DELAY_MS)
    return GapReport(gaps, silent_ms, longest_ms, buffer_ms, delay_ms)
