# SPDX-License-Identifier: GPL-3.0-or-later
"""PSK31 and PSK63 transmission (decisions.md D75; AGENTS.md section 10).

BPSK at 31.25 or 62.5 baud with the Varicode alphabet, as its author Peter
Martinez G3PLX described the mode: a 0 bit reverses the phase, the amplitude
following a cosine through zero across the symbol; a 1 bit keeps it; each
character's code is followed by two 0 bits. The page holds an ordinary lease
and renews it (AGENTS.md rules 4-7) and sends the text as the operator types
it; the server keys it out. A transmission begins with about a second of
reversals, while the text runs out and the lease lives reversals keep the
others' receivers in step (idle), and it ends with a short unmodulated tone.
The audio reaches the radio only through ``TxAudio`` during the lease and
through its limiter, and stops the moment the lease ends; the queue goes
with it (``rtty_tx.key``).

Our own code (AGENTS.md section 6: transmit paths are never copied). The
Varicode table is the mode's definition, the same as the page's decoder
(web/src/psk.ts); a test compares the two.
"""

import math
from collections import deque

import numpy as np
import numpy.typing as npt

from remoteg90ctl.audio.source import AUDIO_SAMPLE_RATE
from remoteg90ctl.server.rtty_tx import FRAME_SAMPLES, LEVEL_MIN_DB, RttyError

BAUD = {31: 31.25, 63: 62.5}
# The signal reaches this far each side of the tone; the whole of it inside
# the radio's transmit audio band, 200-2800 Hz (AGENTS.md section 10, D75).
HALF_WIDTH_HZ = {31: 50.0, 63: 100.0}
BAND_LOW_HZ = 200.0
BAND_HIGH_HZ = 2800.0
QUEUE_MAX = 1000  # characters waiting to be sent
LEAD_S = 1.0  # reversals before the first character
# Unmodulated tone after the last character: so many 1 bits that they are no
# Varicode code (the longest has 10 bits), so a receiver prints nothing for
# them (with 8, the tail and the fall read as "!").
TAIL_SYMBOLS = 16
# Before the reversals and at the very end, one symbol of unmodulated tone
# with its level rising (or falling) along a cosine: no click.

# Varicode by ASCII code 0-127.
VARICODE = tuple(
    """
    1010101011 1011011011 1011101101 1101110111 1011101011 1101011111 1011101111 1011111101
    1011111111 11101111 11101 1101101111 1011011101 11111 1101110101 1110101011
    1011110111 1011110101 1110101101 1110101111 1101011011 1101101011 1101101101 1101010111
    1101111011 1101111101 1110110111 1101010101 1101011101 1110111011 1011111011 1101111111
    1 111111111 101011111 111110101 111011011 1011010101 1010111011 101111111
    11111011 11110111 101101111 111011111 1110101 110101 1010111 110101111
    10110111 10111101 11101101 11111111 101110111 101011011 101101011 110101101
    110101011 110110111 11110101 110111101 111101101 1010101 111010111 1010101111
    1010111101 1111101 11101011 10101101 10110101 1110111 11011011 11111101
    101010101 1111111 111111101 101111101 11010111 10111011 11011101 10101011
    11010101 111011101 10101111 1101111 1101101 101010111 110110101 101011101
    101110101 101111011 1010101101 111110111 111101111 111111011 1010111111 101101101
    1011011111 1011 1011111 101111 101101 11 111101 1011011
    101011 1101 111101011 10111111 11011 111011 1111 111
    111111 110111111 10101 10111 101 110111 1111011 1101011
    11011111 1011101 111010101 1010110111 110111011 1010110101 1011010111 1110110101
    """.split()  # noqa: SIM905  (a table of 128 codes reads better in rows)
)


class PskError(RttyError):
    """A refused request: the code is a server protocol error code."""


def clean_text(text: object) -> str:
    """Printable ASCII and new lines; PskError("invalid_value") for anything else."""
    if not isinstance(text, str):
        raise PskError("invalid_value", "'text' must be a string")
    clean = text.replace("\r\n", "\n").replace("\r", "\n")
    bad = sorted({c for c in clean if c != "\n" and not " " <= c <= "~"})
    if bad:
        shown = " ".join(repr(c) for c in bad[:5])
        raise PskError("invalid_value", f"'text': not carried by PSK: {shown} (ASCII only)")
    return clean


def char_bits(char: str) -> str:
    """The bits of one character with the two 0 bits after it; a new line is CR LF."""
    if char == "\n":
        return VARICODE[13] + "00" + VARICODE[10] + "00"
    return VARICODE[ord(char)] + "00"


# One symbol to key: True for a 0 bit (a reversal); None marks a character sent.
_Symbol = bool | None


class PskTransmitter:
    """The signal of one transmission, made 20 ms at a time as it is played."""

    def __init__(self, tone_hz: object, speed: object, level_db: object) -> None:
        if isinstance(speed, bool) or speed not in BAUD:
            raise PskError("invalid_value", "'speed' must be 31 or 63")
        speed = int(speed)
        half = HALF_WIDTH_HZ[speed]
        tone = _number(tone_hz)
        low, high = BAND_LOW_HZ + half, BAND_HIGH_HZ - half
        if tone is None or not low <= tone <= high:
            raise PskError(
                "invalid_value", f"'tone_hz' must be {low:.0f}-{high:.0f} Hz for PSK{speed}"
            )
        level = _number(level_db)
        if level is None or not LEVEL_MIN_DB <= level <= 0:
            raise PskError("invalid_value", f"'level_db' must be {LEVEL_MIN_DB:.0f} to 0")
        self.tone_hz = tone
        self.speed = speed
        self.level_db = level
        self._amplitude = 32767 * 10 ** (level / 20)
        self._per_symbol = AUDIO_SAMPLE_RATE / BAUD[speed]
        self._text: deque[str] = deque()
        lead = round(LEAD_S * BAUD[speed])
        self._symbols: deque[_Symbol] = deque([True] * lead)
        self._ending = False
        self._tail_queued = False
        self._symbol_index = -2  # the first symbol (-1) is the rise
        self._symbol: bool = False
        self._symbol_left = 0.0  # samples of the current symbol still to make
        self._symbol_length = 0.0
        self._sign = 1.0
        self._phase = 0.0
        self._last_symbol: int | None = None  # the index of the fall, once known
        self.sent = 0  # characters of the text keyed out completely
        self.done = False

    @property
    def waiting(self) -> int:
        return len(self._text)

    def add(self, text: object) -> int:
        """Queues text; the number waiting. PskError for bad text or overflow.

        Also after ``end``, until the last character is out and the tail begins.
        """
        if self._tail_queued:
            raise PskError("invalid_value", "the transmission is ending")
        clean = clean_text(text)
        if len(self._text) + len(clean) > QUEUE_MAX:
            raise PskError("invalid_value", f"at most {QUEUE_MAX} characters may wait")
        self._text.extend(clean)
        return len(self._text)

    def end(self) -> None:
        """Send what waits, then the tail; ``done`` after that."""
        self._ending = True

    def frame(self, samples: int = FRAME_SAMPLES) -> npt.NDArray[np.int16]:
        """The next ``samples`` of the signal (silence once done)."""
        out = np.zeros(samples, dtype=np.float64)
        step = 2 * math.pi * self.tone_hz / AUDIO_SAMPLE_RATE
        i = 0
        while i < samples and not self.done:
            if self._symbol_left <= 0:
                if self._last_symbol is not None and self._symbol_index >= self._last_symbol:
                    self.done = True
                    break
                self._begin_symbol()
            n = min(samples - i, math.ceil(self._symbol_left))
            made = self._symbol_length - self._symbol_left  # samples of this symbol so far
            # 0..1 across the symbol
            t = ((made + np.arange(n) + 0.5) / self._symbol_length).astype(np.float64)
            envelope = self._envelope(t)
            phases = self._phase + step * np.arange(1, n + 1)
            out[i : i + n] = envelope * np.sin(phases)
            self._phase = float(phases[-1] % (2 * math.pi))
            self._symbol_left -= n
            i += n
            if self._symbol_left <= 0 and self._symbol and self._symbol_index >= 0:
                self._sign = -self._sign  # the reversal is complete
        return np.round(out * self._amplitude).astype(np.int16)

    def _envelope(self, t: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
        if self._symbol_index < 0:  # the rise
            return 0.5 - 0.5 * np.cos(np.pi * t)
        if self._last_symbol is not None and self._symbol_index == self._last_symbol:  # the fall
            return self._sign * (0.5 + 0.5 * np.cos(np.pi * t))
        if self._symbol:
            return self._sign * np.cos(np.pi * t)
        return np.full_like(t, self._sign)

    def _begin_symbol(self) -> None:
        self._symbol_index += 1
        # The fraction of a symbol carries over, so the timing stays exact.
        self._symbol_length = self._per_symbol
        self._symbol_left += self._per_symbol
        rise = self._symbol_index < 0
        fall = self._last_symbol is not None and self._symbol_index == self._last_symbol
        self._symbol = False if rise or fall else self._next_symbol()

    def _next_symbol(self) -> bool:
        """The next symbol: the text, then idle reversals or the tail."""
        while True:
            if self._symbols:
                symbol = self._symbols.popleft()
                if symbol is None:
                    self.sent += 1
                    continue
                return symbol
            if self._text:
                char = self._text.popleft()
                self._symbols.extend(bit == "0" for bit in char_bits(char))
                self._symbols.append(None)
            elif self._ending and not self._tail_queued:
                self._tail_queued = True
                self._symbols.extend([False] * TAIL_SYMBOLS)
                # After the tail, one symbol in which the level falls.
                self._last_symbol = self._symbol_index + TAIL_SYMBOLS
            elif self._ending:
                return False
            else:
                self._symbols.append(True)  # idle: a reversal


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    number = float(value)
    return number if np.isfinite(number) else None
