# SPDX-License-Identifier: GPL-3.0-or-later
"""Calibration of the waterfall's frequency scale on a carrier (decisions.md D76).

The receive audio and the I/Q output come from the same reception, so one
steady carrier heard in SSB must lie at the same frequency in both. Measured
at the same time in each, second by second, the difference is the error of
``[iq.center_offset_hz]``; the carrier's own frequency need not be known, and
its drift and Doppler shift cancel. One correction holds for every band and
mode: it is added to the configured offsets, which differ between the modes by
known amounts.

It is kept in the server's state directory with the offsets it was measured
against; when the configuration has other offsets, it no longer applies.
Nothing here changes the radio or transmits.
"""

import contextlib
import json
import logging
import math
import os
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

from remoteg90ctl.audio.source import AUDIO_SAMPLE_RATE
from remoteg90ctl.iq.dsp import Iq
from remoteg90ctl.logging_setup import kv

logger = logging.getLogger(__name__)

CALIBRATION_FILE = "waterfall-calibration.json"
MAX_CORRECTION_HZ = 100.0  # more is a wrong signal or a wrong configuration
MEASURE_S = 10.0
AUDIO_LOW_HZ, AUDIO_HIGH_HZ = 200, 2800  # where the carrier is looked for in the audio
SEARCH_HZ = 150  # and in the I/Q, around where the present offset puts it
FOLLOW_HZ = 30  # its place in one second, around the whole measurement's
CLEAR_DB = 15.0  # the carrier over the noise in 1 Hz
OTHER_DB = 6.0  # another signal must be this much weaker
OWN_HZ = 12  # this near the peak is the carrier itself (it may drift)
GOOD_PART = 0.6  # of the seconds must have the carrier
MAX_SPREAD_HZ = 3.0

Power = NDArray[np.float64]


class CalibrationError(Exception):
    """No result, with the reason for the operator."""


@dataclass(frozen=True, slots=True)
class Measured:
    correction_hz: float  # to add to the configured offsets
    tone_hz: float  # the carrier in the audio
    spread_hz: float


def _peak(power: Power) -> float:
    """The place of the highest bin, between the bins by a parabola in dB."""
    k = int(np.argmax(power))
    if not 0 < k < power.size - 1:
        return float(k)
    a, b, c = (math.log(float(p) + 1e-30) for p in power[k - 1 : k + 2])
    bend = a - 2 * b + c
    return k + (0.5 * (a - c) / bend if bend < 0 else 0.0)


def _db_over(power: Power, noise: float) -> float:
    return 10 * math.log10((float(np.max(power)) + 1e-30) / (noise + 1e-30))


def _carrier(seconds: Power, where: str) -> tuple[float, list[float | None]]:
    """The one steady carrier in spectra of 1 Hz bins, one row a second: its
    place in the whole and in each second (None: not clear in it)."""
    mean: Power = seconds.mean(axis=0)
    noise = float(np.median(mean))
    if _db_over(mean, noise) < CLEAR_DB:
        raise CalibrationError(f"no clear carrier {where}")
    at = round(_peak(mean))
    others = np.concatenate((mean[: max(0, at - OWN_HZ)], mean[at + OWN_HZ + 1 :]))
    if _db_over(mean, float(np.max(others))) < OTHER_DB:
        raise CalibrationError(f"more than one strong signal {where}")
    low = max(0, at - FOLLOW_HZ)
    places: list[float | None] = []
    for row in seconds:
        part = row[low : at + FOLLOW_HZ + 1]
        clear = _db_over(part, float(np.median(row))) >= CLEAR_DB
        places.append(low + _peak(part) if clear else None)
    return float(at), places


def measure(
    audio: NDArray[np.float32], iq: Iq, iq_rate: int, *, side: int, offset_hz: float
) -> Measured:
    """``side``: 1 when audio frequencies lie above the dial (USB), -1 below;
    ``offset_hz``: the configured I/Q centre minus the dial in this mode."""
    audio_rate = AUDIO_SAMPLE_RATE
    count = min(audio.size // audio_rate, iq.size // iq_rate)
    if count < 1:
        raise CalibrationError("too little sound to measure")
    heard = audio[: count * audio_rate].reshape(count, audio_rate) * np.hanning(audio_rate)
    heard_power: Power = np.abs(np.fft.rfft(heard, axis=1)[:, AUDIO_LOW_HZ:AUDIO_HIGH_HZ]) ** 2
    tone, tones = _carrier(heard_power, "in the audio (200-2800 Hz)")
    tone += AUDIO_LOW_HZ

    first = round(side * tone - offset_hz) - SEARCH_HZ
    bins = np.arange(first, first + 2 * SEARCH_HZ + 1) % iq_rate
    window = np.hanning(iq_rate)
    seen_power: Power = np.stack(
        [
            np.abs(np.fft.fft(iq[k * iq_rate : (k + 1) * iq_rate] * window)[bins]) ** 2
            for k in range(count)
        ]
    )
    _, places = _carrier(seen_power, "at its place on the waterfall")

    differences = [
        side * (AUDIO_LOW_HZ + a) - (first + q)
        for a, q in zip(tones, places, strict=True)
        if a is not None and q is not None
    ]
    if len(differences) < GOOD_PART * count:
        raise CalibrationError("the carrier fades too much")
    centre = float(np.median(differences))
    spread = 1.48 * float(np.median(np.abs(np.asarray(differences) - centre)))
    if spread > MAX_SPREAD_HZ:
        raise CalibrationError("the signal is not a steady carrier")
    correction = centre - offset_hz
    if abs(correction) > MAX_CORRECTION_HZ:
        raise CalibrationError(
            f"the difference is {correction:+.0f} Hz, more than {MAX_CORRECTION_HZ:g} Hz: "
            "check [iq.center_offset_hz] in the configuration"
        )
    return Measured(round(correction, 1), round(tone, 1), round(spread, 1))


def load(state_dir: Path, offsets: dict[str, float]) -> float | None:
    """The correction kept for these configured offsets, or None."""
    path = state_dir / CALIBRATION_FILE
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        correction = float(data["correction_hz"])
        measured_with = {str(k): float(v) for k, v in data["center_offset_hz"].items()}
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        logger.warning("waterfall_calibration_unreadable", extra=kv(path=path, error=repr(exc)))
        return None
    if not abs(correction) <= MAX_CORRECTION_HZ:  # also NaN
        logger.warning("waterfall_calibration_invalid", extra=kv(path=path))
        return None
    if measured_with != offsets:
        logger.warning(
            "waterfall_calibration_dropped",
            extra=kv(reason="[iq.center_offset_hz] changed", correction_hz=correction),
        )
        return None
    return correction


def save(state_dir: Path, correction_hz: float | None, offsets: dict[str, float]) -> None:
    """Keep the correction; None: forget it."""
    path = state_dir / CALIBRATION_FILE
    if correction_hz is None:
        path.unlink(missing_ok=True)
        return
    state_dir.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(CALIBRATION_FILE + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump({"correction_hz": correction_hz, "center_offset_hz": offsets}, f)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)
    with contextlib.suppress(OSError):
        path.chmod(0o600)
