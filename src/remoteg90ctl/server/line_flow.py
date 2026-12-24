# SPDX-License-Identifier: GPL-3.0-or-later
"""How many waterfall lines may be on their way to a page (audio review 2026-12-23).

Everything a page gets goes over one connection, in order. The server hands it
to the kernel or to tailscaled, which take megabytes, so it does not notice a
link that is too slow: at 64 kbit/s the lines piled up, and the audio and the
answers waited behind them for up to 20 s, the answer to ``tx_request`` too.

So the page acknowledges the lines it got. How much later than usual that
happens is the time everything waits on the link: while it is short, more
lines may be under way; when it grows, fewer, and at one line the next waits
longer the longer the queue is. The waterfall slows down, the audio does not
wait for it. The idea of keeping a delay low this way is that of LEDBAT
(RFC 6817); the code and the numbers are our own.
"""

import struct
import time
from collections import deque
from collections.abc import Callable

FRAME_LINE_ACK = 0x06  # browser -> server
ACK = struct.Struct("<BBHI")  # type, 0, ms since that line came, line sequence number

START_LINES = 4.0
MAX_LINES = 40.0  # 2 s at 20 lines per second
# Extra delay on the link: below the first more lines, above the second fewer.
SHORT_S = 0.06
LONG_S = 0.15
BACK_OFF = 0.6
MAX_PAUSE_S = 2.0
# The least extra delay of so many acknowledgements counts: a link with jitter
# (LTE) delays single ones, a queue delays all.
RECENT = 3
FEW_LINES = 1.5
# The usual delay is the least of the last one to two of these: a changed link
# (Wi-Fi to LTE) is taken as it is after that.
USUAL_S = 30.0


class LineFlow:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._under_way: deque[tuple[int, float]] = deque()  # (sequence number, sent at)
        self._window = START_LINES
        self._limited = False  # lines waited since the last acknowledgement
        self._not_before = 0.0
        self._least: tuple[float, float | None] = (float("inf"), None)  # this period, the last
        self._period_from = clock()
        self._backed_off_at = float("-inf")
        self._recent: deque[float] = deque(maxlen=RECENT)

    @property
    def under_way(self) -> int:
        return len(self._under_way)

    def wait_s(self) -> float | None:
        """0: a line may go now; otherwise look again after this long, or (None)
        after the next acknowledgement."""
        if len(self._under_way) >= int(self._window):
            self._limited = True
            return None
        return max(0.0, self._not_before - self._clock())

    def sent(self, seq: int) -> None:
        self._under_way.append((seq, self._clock()))

    def acknowledged(self, frame: bytes) -> None:
        """An ACK frame of the page: that line and all before it are there."""
        if len(frame) != ACK.size:
            return
        kind, _, held_ms, seq = ACK.unpack(frame)
        if kind != FRAME_LINE_ACK or all(s != seq for s, _ in self._under_way):
            return
        sent_at = 0.0
        while self._under_way:
            line, sent_at = self._under_way.popleft()
            if line == seq:
                break
        now = self._clock()
        self._adjust(now, sent_at, max(0.0, now - sent_at - held_ms / 1000))

    def _adjust(self, now: float, sent_at: float, delay: float) -> None:
        this, last = self._least
        if now - self._period_from > USUAL_S:
            this, last, self._period_from = delay, this, now
        self._least = (min(this, delay), last)
        self._recent.append(delay)
        # At one line under way the next is a whole line later: no time to ask twice.
        if self._window >= FEW_LINES:
            delay = min(self._recent)
        extra = max(0.0, delay - min(least for least in self._least if least is not None))
        if extra < SHORT_S:
            if self._limited:
                self._window = min(MAX_LINES, self._window + 1.0 / self._window)
        elif extra > LONG_S and sent_at > self._backed_off_at:
            # Once for the lines sent before the last time: they waited in the
            # same queue.
            self._window = max(1.0, self._window * BACK_OFF)
            self._backed_off_at = now
        self._limited = False
        if self._window < 2.0:
            self._not_before = now + min(MAX_PAUSE_S, 2 * extra)
