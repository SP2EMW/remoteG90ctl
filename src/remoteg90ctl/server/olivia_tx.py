# SPDX-License-Identifier: GPL-3.0-or-later
"""Olivia 8/250 transmission (decisions.md D78; AGENTS.md section 10).

8 tones 31.25 Hz apart, 31.25 symbols a second, a block of 64 symbols (2.048 s)
for 3 characters, as the mode's author Pawel Jalocha SP9VRC described it (the
ARRL publishes the description: https://www.arrl.org/olivia): each character of
a block is one Walsh function of 64 points, scrambled with one sequence turned
by 13 bits from character to character; every symbol takes one bit of each
function in turn and gives a tone in the Gray code; a tone rises and falls over
two symbols, its phase a quarter of a turn off the one before, at random to
either side.

The page holds an ordinary lease and renews it (AGENTS.md rules 4-7) and sends
the text; the server keys it out. While the text runs out and the lease lives,
empty blocks go out (idle). The audio reaches the radio only through
``TxAudio`` during the lease and through its limiter, and stops the moment the
lease ends; the queue goes with it (``rtty_tx.key``).

Our own code (AGENTS.md section 6: transmit paths are never copied), written
from the description. A test reads the signal with the page's decoder.
"""

import math
from collections import deque

import numpy as np
import numpy.typing as npt

from remoteg90ctl.audio.source import AUDIO_SAMPLE_RATE
from remoteg90ctl.server.rtty_tx import FRAME_SAMPLES, LEVEL_MIN_DB, RttyError

TONES = 8
SPACING_HZ = 31.25
CHARS = 3  # in a block; also the bits of a symbol
BLOCK = 64  # symbols
SCRAMBLE = 0xE257E6D0291574EC
SCRAMBLE_TURN = 13
SYMBOL_SAMPLES = round(AUDIO_SAMPLE_RATE / SPACING_HZ)  # 1536, exactly
# The outer tones lie 109.4 Hz from the middle, and the rise and fall spread
# each by 31 Hz; the whole of it inside the radio's transmit audio band,
# 200-2800 Hz (AGENTS.md section 10, D78).
HALF_WIDTH_HZ = 150.0
BAND_LOW_HZ = 200.0
BAND_HIGH_HZ = 2800.0
TONE_LOW_HZ = BAND_LOW_HZ + HALF_WIDTH_HZ
TONE_HIGH_HZ = BAND_HIGH_HZ - HALF_WIDTH_HZ
QUEUE_MAX = 1000  # characters waiting to be sent
IDLE = 0  # the code that prints nothing


class OliviaError(RttyError):
    """A refused request: the code is a server protocol error code."""


def clean_text(text: object) -> str:
    """Printable ASCII and new lines; OliviaError("invalid_value") for anything else."""
    if not isinstance(text, str):
        raise OliviaError("invalid_value", "'text' must be a string")
    clean = text.replace("\r\n", "\n").replace("\r", "\n")
    bad = sorted({c for c in clean if c != "\n" and not " " <= c <= "~"})
    if bad:
        shown = " ".join(repr(c) for c in bad[:5])
        raise OliviaError("invalid_value", f"'text': not carried by Olivia: {shown} (ASCII only)")
    return clean


def char_codes(char: str) -> tuple[int, ...]:
    """The 7-bit codes of one character; a new line is CR LF, as in PSK."""
    return (13, 10) if char == "\n" else (ord(char),)


def block_tones(codes: list[int]) -> list[int]:
    """The 64 tones (0 the lowest) of one block of 3 codes of 7 bits."""
    symbols = [0] * BLOCK
    for place, code in enumerate(codes):
        function = code & 63
        for i in range(BLOCK):
            # The function's sign at i; the seventh bit turns the whole over.
            ones = (function & i).bit_count() + function.bit_count() + (code >> 6)
            scramble = SCRAMBLE >> ((place * SCRAMBLE_TURN + i) % BLOCK) & 1
            if (ones + scramble) % 2:
                symbols[i] |= 1 << ((place + i) % CHARS)
    return [symbol ^ (symbol >> 1) for symbol in symbols]  # the Gray code


class OliviaTransmitter:
    """The signal of one transmission, made 20 ms at a time as it is played."""

    def __init__(self, tone_hz: object, reverse: object, level_db: object) -> None:
        tone = _number(tone_hz)
        if tone is None or not TONE_LOW_HZ <= tone <= TONE_HIGH_HZ:
            raise OliviaError(
                "invalid_value",
                f"'tone_hz' must be {TONE_LOW_HZ:.0f}-{TONE_HIGH_HZ:.0f} Hz for Olivia 8/250",
            )
        if not isinstance(reverse, bool):
            raise OliviaError("invalid_value", "'reverse' must be a boolean")
        level = _number(level_db)
        if level is None or not LEVEL_MIN_DB <= level <= 0:
            raise OliviaError("invalid_value", f"'level_db' must be {LEVEL_MIN_DB:.0f} to 0")
        self.tone_hz = tone  # the middle of the signal
        self.reverse = reverse  # for the lower sideband: the tones the other way round
        self.level_db = level
        self._amplitude = 32767 * 10 ** (level / 20)
        ramp = np.pi * (np.arange(2 * SYMBOL_SAMPLES) + 0.5) / SYMBOL_SAMPLES
        self._shape = 0.5 - 0.5 * np.cos(ramp)
        self._text: deque[str] = deque()
        self._codes: deque[tuple[int, bool]] = deque()  # and whether a character ends with it
        self._tones: deque[int] = deque()  # of the block under way
        self._in_block = 0  # characters that are out when the block is
        self._falling = np.zeros(SYMBOL_SAMPLES)  # the second half of the last tone
        self._ready = np.zeros(0)  # made, not yet played
        self._phase = 0.0
        self._turns = np.random.default_rng()
        self._ending = False
        self._closing = False  # the last tone falls: no text joins any more
        self._closed = False
        self.sent = 0  # characters of the text keyed out completely
        self.done = False

    @property
    def waiting(self) -> int:
        return len(self._text)

    def add(self, text: object) -> int:
        """Queues text; the number waiting. OliviaError for bad text or overflow.

        Also after ``end``, until the last block is out.
        """
        if self._closing:
            raise OliviaError("invalid_value", "the transmission is ending")
        clean = clean_text(text)
        if len(self._text) + len(clean) > QUEUE_MAX:
            raise OliviaError("invalid_value", f"at most {QUEUE_MAX} characters may wait")
        self._text.extend(clean)
        return len(self._text)

    def end(self) -> None:
        """Send what waits, to the end of its block; ``done`` after that."""
        self._ending = True

    def frame(self, samples: int = FRAME_SAMPLES) -> npt.NDArray[np.int16]:
        """The next ``samples`` of the signal (silence once done)."""
        while len(self._ready) < samples and not self._closed:
            self._ready = np.concatenate([self._ready, self._next_symbol()])
        out = self._ready[:samples]
        self._ready = self._ready[samples:]
        if self._closed and not len(self._ready):
            self.done = True
        if len(out) < samples:
            out = np.concatenate([out, np.zeros(samples - len(out))])
        return np.round(out * self._amplitude).astype(np.int16)

    def _next_symbol(self) -> npt.NDArray[np.float64]:
        """One symbol's time: the last tone falling while the next one rises."""
        if not self._tones:
            self.sent += self._in_block
            self._in_block = 0
            if self._ending and not self._text and not self._codes:
                self._closing = self._closed = True
                return self._falling
            self._tones.extend(block_tones(self._next_codes()))
        tone = self._tones.popleft()
        if self.reverse:
            tone = TONES - 1 - tone
        hz = self.tone_hz + (tone - (TONES - 1) / 2) * SPACING_HZ
        # The phase counts from where this tone and the one before are equal.
        step = 2 * math.pi * hz / AUDIO_SAMPLE_RATE
        half = SYMBOL_SAMPLES / 2
        self._phase += (0.5 if self._turns.integers(2) else -0.5) * math.pi
        made = self._shape * np.sin(self._phase + step * (np.arange(2 * SYMBOL_SAMPLES) - half))
        self._phase = (self._phase + step * SYMBOL_SAMPLES) % (2 * math.pi)
        symbol = self._falling + made[:SYMBOL_SAMPLES]
        self._falling = made[SYMBOL_SAMPLES:]
        return symbol

    def _next_codes(self) -> list[int]:
        """The codes of the next block: the text, and nothing where there is none."""
        while len(self._codes) < CHARS and self._text:
            codes = char_codes(self._text.popleft())
            self._codes.extend((code, i == len(codes) - 1) for i, code in enumerate(codes))
        taken = [self._codes.popleft() for _ in range(min(CHARS, len(self._codes)))]
        self._in_block = sum(last for _, last in taken)
        return [code for code, _ in taken] + [IDLE] * (CHARS - len(taken))


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    number = float(value)
    return number if np.isfinite(number) else None
