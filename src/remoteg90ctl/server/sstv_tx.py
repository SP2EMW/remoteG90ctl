# SPDX-License-Identifier: GPL-3.0-or-later
"""SSTV transmission (decisions.md D66; AGENTS.md section 10): the signal is made here.

Martin 1 and 2, Scottie 1 and 2, Robot 36: the VIS header, then the picture line by
line, as continuous-phase FM between 1100 and 2300 Hz (sync 1200 Hz, black
1500 Hz, white 2300 Hz). The page sends the picture (RGB, the mode's size)
and holds an ordinary lease (AGENTS.md rules 4-7); the server makes the
signal 20 ms at a time as it is played, and it reaches the radio only through
``TxAudio`` during the lease and through its limiter. The timing is that of
the mode's specification, as the page's decoder (web/src/sstv.ts) expects it.

Our own code (AGENTS.md section 6: transmit paths are never copied); the
page's decoder, a port of robot36, checks it in the tests.
"""

import asyncio
import logging
import math
import time
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass

import numpy as np
import numpy.typing as npt

from remoteg90ctl.audio.source import AUDIO_SAMPLE_RATE
from remoteg90ctl.logging_setup import kv

logger = logging.getLogger(__name__)

SYNC_HZ = 1200.0
BLACK_HZ = 1500.0
WHITE_HZ = 2300.0
LEADER_HZ = 1900.0
VIS_ONE_HZ = 1100.0
VIS_ZERO_HZ = 1300.0
LEVEL_MIN_DB = -40.0
RAMP_S = 0.005  # level up at the start and down at the end: no click
TAIL_S = 0.05  # black after the last line, so it is not cut by the ramp
FRAME_SAMPLES = AUDIO_SAMPLE_RATE // 50  # 20 ms, as the voice path
# Pacing, as the RTTY keying (rtty_tx.key).
FRAMES_AHEAD = 4
DRAIN_S = 0.15
MAX_STALL_S = 1.0
STALL_STEP_S = 0.02
# From this the page warns and recommends it (D66); the server refuses SSTV
# above the installation's limit (safety.max_rf_power_w, else the G90's 20 W;
# owner's decision 2026-12-06).
WARN_POWER_W = 10
# The next picture at the earliest this long plus the last one's length
# after its end (owner's decision 2026-12-05).
PAUSE_S = 120.0

# (frequency in Hz, seconds); a picture is a run of these.
Segment = tuple[float, float]
Rgb = npt.NDArray[np.uint8]  # (height, width, 3)


class SstvError(ValueError):
    """A refused request: the code is a server protocol error code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class SstvMode:
    name: str
    vis: int
    width: int
    height: int
    family: str  # "martin", "scottie" or "robot36": the layout of a line
    scan_s: float = 0.0  # one colour of a line (Martin, Scottie)


# The "2" modes have the layout of the "1" ones, with shorter colour scans.
MARTIN1 = SstvMode("Martin 1", 44, 320, 256, "martin", 0.146432)
MARTIN2 = SstvMode("Martin 2", 40, 320, 256, "martin", 0.073216)
SCOTTIE1 = SstvMode("Scottie 1", 60, 320, 256, "scottie", 0.13824)
SCOTTIE2 = SstvMode("Scottie 2", 56, 320, 256, "scottie", 0.088064)
ROBOT36 = SstvMode("Robot 36", 8, 320, 240, "robot36")
MODES = {mode.name: mode for mode in (MARTIN1, MARTIN2, SCOTTIE1, SCOTTIE2, ROBOT36)}

# Martin: per line sync 4.862 ms, then green, blue, red (146.432 ms each in
# Martin 1, 73.216 ms in Martin 2), each after a 0.572 ms porch. Scottie: a
# sync once before the first line, then per line green and blue (138.24 ms in
# Scottie 1, 88.064 ms in Scottie 2, after 1.5 ms porches), a 9 ms sync and red.
# Robot 36: per line a 9 ms sync, 3 ms porch, 88 ms Y, 4.5 ms separator (black
# on even lines, white on odd ones), 1.5 ms porch, 44 ms of one colour
# difference: V (R-Y) on even lines, U (B-Y) on odd ones.
_MARTIN_SYNC_S = 0.004862
_MARTIN_PORCH_S = 0.000572
_SCOTTIE_SYNC_S = 0.009
_SCOTTIE_PORCH_S = 0.0015
_ROBOT36_SYNC_S = 0.009
_ROBOT36_PORCH_S = 0.003
_ROBOT36_Y_S = 0.088
_ROBOT36_SEPARATOR_S = 0.0045
_ROBOT36_GAP_S = 0.0015
_ROBOT36_CHROMA_S = 0.044


def duration_s(mode: SstvMode) -> float:
    """Length of the whole transmission: header, lines and the tail."""
    return sum(seconds for _, seconds in _segments(mode, None)) + TAIL_S


def _hz(values: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
    """Pixel values 0..255 as frequencies, black to white."""
    return BLACK_HZ + (WHITE_HZ - BLACK_HZ) * np.clip(values, 0, 255) / 255


def _yuv(rgb: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
    """RGB rows to Y, U, V (BT.601, studio range), as the decoder takes them back."""
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    y = 16 + (65.481 * r + 128.553 * g + 24.966 * b) / 255
    u = 128 + (-37.797 * r - 74.203 * g + 112.0 * b) / 255
    v = 128 + (112.0 * r - 93.786 * g - 18.214 * b) / 255
    return np.stack((y, u, v), axis=-1)


def _vis(code: int) -> list[Segment]:
    """Leader, break, leader, start bit, 7 bits (lowest first), even parity, stop."""
    bits = [(code >> i) & 1 for i in range(7)]
    parity = sum(bits) % 2
    out: list[Segment] = [(LEADER_HZ, 0.3), (SYNC_HZ, 0.01), (LEADER_HZ, 0.3), (SYNC_HZ, 0.03)]
    out += [(VIS_ONE_HZ if bit else VIS_ZERO_HZ, 0.03) for bit in [*bits, parity]]
    out.append((SYNC_HZ, 0.03))
    return out


def _channel(values: npt.NDArray[np.float64], seconds: float) -> list[Segment]:
    """One colour of a line: a tone per pixel, ``seconds`` for the whole line."""
    each = seconds / len(values)
    return [(float(f), each) for f in _hz(values)]


def _line(mode: SstvMode, row: npt.NDArray[np.float64] | None, y: int) -> list[Segment]:
    """The segments of line ``y``; with no picture (``row`` None) only the timing."""
    if row is None:
        row = np.zeros((mode.width, 3))
    if mode.family == "martin":
        out: list[Segment] = [(SYNC_HZ, _MARTIN_SYNC_S), (BLACK_HZ, _MARTIN_PORCH_S)]
        for c in (1, 2, 0):  # green, blue, red
            out += _channel(row[:, c], mode.scan_s)
            out.append((BLACK_HZ, _MARTIN_PORCH_S))
        return out
    if mode.family == "scottie":
        out = [(BLACK_HZ, _SCOTTIE_PORCH_S)]
        out += _channel(row[:, 1], mode.scan_s)
        out.append((BLACK_HZ, _SCOTTIE_PORCH_S))
        out += _channel(row[:, 2], mode.scan_s)
        out += [(SYNC_HZ, _SCOTTIE_SYNC_S), (BLACK_HZ, _SCOTTIE_PORCH_S)]
        out += _channel(row[:, 0], mode.scan_s)
        return out
    # Robot 36
    yuv = _yuv(row)
    even = y % 2 == 0
    out = [(SYNC_HZ, _ROBOT36_SYNC_S), (BLACK_HZ, _ROBOT36_PORCH_S)]
    out += _channel(yuv[:, 0], _ROBOT36_Y_S)
    out += [(BLACK_HZ if even else WHITE_HZ, _ROBOT36_SEPARATOR_S), (LEADER_HZ, _ROBOT36_GAP_S)]
    out += _channel(yuv[:, 2] if even else yuv[:, 1], _ROBOT36_CHROMA_S)
    return out


def _segments(mode: SstvMode, picture: Rgb | None, lines: int | None = None) -> Iterator[Segment]:
    """The whole transmission as segments, a line at a time."""
    yield from _vis(mode.vis)
    if mode.family == "scottie":
        yield (SYNC_HZ, _SCOTTIE_SYNC_S)  # the sync before the first line
    rows = mode.height if lines is None else lines
    for y in range(rows):
        row = None if picture is None else picture[y].astype(np.float64)
        yield from _line(mode, row, y)


def parse_picture(mode_name: object, data: bytes) -> tuple[SstvMode, Rgb]:
    """The mode and the picture from its raw RGB bytes; SstvError when they do not fit."""
    if not isinstance(mode_name, str) or mode_name not in MODES:
        raise SstvError("invalid_value", f"'mode' must be one of {', '.join(MODES)}")
    mode = MODES[mode_name]
    size = mode.width * mode.height * 3
    if len(data) != size:
        raise SstvError(
            "invalid_value",
            f"a {mode.name} picture is {mode.width}x{mode.height} RGB, {size} bytes",
        )
    picture = np.frombuffer(data, dtype=np.uint8).reshape(mode.height, mode.width, 3)
    return mode, picture


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


class SstvTransmitter:
    """The signal of one picture, made 20 ms at a time as it is played."""

    def __init__(
        self,
        mode: SstvMode,
        picture: Rgb,
        level_db: object,
        *,
        sample_rate: int = AUDIO_SAMPLE_RATE,
        lines: int | None = None,
    ) -> None:
        level = _number(level_db)
        if level is None or not LEVEL_MIN_DB <= level <= 0:
            raise SstvError("invalid_value", f"'level_db' must be {LEVEL_MIN_DB:.0f} to 0")
        self.mode = mode
        self.level_db = level
        self.sample_rate = sample_rate
        self._amplitude = 32767 * 10 ** (level / 20)
        self._segments = _segments(mode, picture, lines)
        self._tail_given = False
        self._pending = np.zeros(0, dtype=np.float64)  # frequencies made, not yet played
        self._carry = 0.0  # fraction of a sample the segments so far ran over
        self._phase = 0.0
        self._made = 0
        self._total: int | None = None  # samples in all, once the end is known
        self.done = False

    def _more(self) -> bool:
        """Adds the frequencies of the next line (or the tail) to the pending ones."""
        chunk: list[Segment] = []
        for segment in self._segments:
            chunk.append(segment)
            if sum(s for _, s in chunk) >= 0.1:
                break
        if not chunk:
            if self._tail_given:
                return False
            self._tail_given = True
            chunk = [(BLACK_HZ, TAIL_S)]
        # Exact timing over any length: each segment's samples by its end time.
        freqs = np.array([f for f, _ in chunk])
        ends = np.cumsum([s * self.sample_rate for _, s in chunk]) + self._carry
        counts = np.diff(np.concatenate(([0], np.floor(ends).astype(np.int64))))
        self._carry = float(ends[-1] - math.floor(ends[-1]))
        made = np.repeat(freqs, counts)
        self._pending = np.concatenate((self._pending, made))
        if self._tail_given:
            self._total = self._made + len(self._pending)
        return True

    def frame(self, samples: int = FRAME_SAMPLES) -> npt.NDArray[np.int16]:
        """The next ``samples`` of the signal (silence once done)."""
        while len(self._pending) < samples and self._more():
            pass
        freqs, self._pending = self._pending[:samples], self._pending[samples:]
        n = len(freqs)
        out = np.zeros(samples, dtype=np.float64)
        if n:
            phases = self._phase + np.cumsum(2 * math.pi * freqs / self.sample_rate)
            index = self._made + np.arange(n)
            ramp = RAMP_S * self.sample_rate
            gain = np.minimum(1.0, (index + 1) / ramp)
            if self._total is not None:
                gain = np.minimum(gain, np.maximum(0.0, (self._total - index) / ramp))
            out[:n] = gain * np.sin(phases)
            self._phase = float(phases[-1] % (2 * math.pi))
            self._made += n
        if self._total is not None and self._made >= self._total:
            self.done = True
        return np.round(out * self._amplitude).astype(np.int16)

    @property
    def seconds_sent(self) -> float:
        return self._made / self.sample_rate


Pcm = npt.NDArray[np.int16]
# Offers a frame to the radio's audio path; False when it was not taken: the
# lease is gone, or the card's queue is full for the moment.
Feed = Callable[[Pcm], bool]


async def send(  # noqa: PLR0913  (the clocks and the sleep are injected for the tests)
    signal: SstvTransmitter,
    feed: Feed,
    *,
    alive: Callable[[], bool],
    on_progress: Callable[[float], None] = lambda _seconds: None,
    monotonic: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> bool:
    """Feeds the picture 20 ms at a time at its pace until it is done.

    True when all went out. False when the lease is gone (``alive()`` false)
    or the card took nothing for MAX_STALL_S: then nothing more is made.
    ``on_progress(seconds)`` is called about once a second.
    """
    frame_s = FRAME_SAMPLES / signal.sample_rate
    began = monotonic()
    made = 0
    reported = 0
    while not signal.done:
        frame = signal.frame()
        stalled = 0.0
        while not feed(frame):
            if not alive() or stalled >= MAX_STALL_S:
                logger.warning(
                    "sstv_stopped",
                    extra=kv(mode=signal.mode.name, sent_s=round(signal.seconds_sent, 1)),
                )
                return False
            await sleep(STALL_STEP_S)
            stalled += STALL_STEP_S
        made += len(frame)
        if int(signal.seconds_sent) != reported:
            reported = int(signal.seconds_sent)
            on_progress(signal.seconds_sent)
        ahead = made / signal.sample_rate - (monotonic() - began)
        if ahead > FRAMES_AHEAD * frame_s:
            await sleep(ahead - FRAMES_AHEAD * frame_s / 2)
    # Let the card play what is queued before the page gives the lease back.
    await sleep(max(0.0, made / signal.sample_rate - (monotonic() - began)) + DRAIN_S)
    return True
