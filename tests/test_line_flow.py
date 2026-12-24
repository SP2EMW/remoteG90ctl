# SPDX-License-Identifier: GPL-3.0-or-later
"""The waterfall does not hold the audio back on a slow link (server/line_flow.py).

A link is simulated: a fixed rate, everything in one queue, audio beside the lines.
"""

import heapq
import random
from collections.abc import Callable
from dataclasses import dataclass, field
from itertools import count

import pytest

from remoteg90ctl.server.line_flow import ACK, FRAME_LINE_ACK, MAX_LINES, LineFlow

PROPAGATION_S = 0.025
LINE_BYTES = 810  # a compressed line of 2048 bins, with the packet around it
AUDIO_BYTES, AUDIO_S = 310, 0.06  # three Opus frames in one packet


@dataclass
class Link:
    kbit_s: float
    jitter_s: float = 0.0
    propagation_s: float = PROPAGATION_S
    stall: tuple[float, float] = (0.0, 0.0)  # from, how long
    now: float = 0.0
    free_at: float = 0.0
    last_at: float = 0.0
    audio_delays: list[tuple[float, float]] = field(default_factory=list)
    lines: list[float] = field(default_factory=list)

    def run(self, seconds: float) -> "Link":
        rng = random.Random(1)  # noqa: S311  (a simulated link)
        events: list[tuple[float, int, Callable[[], None]]] = []
        order = count()
        flow = LineFlow(lambda: self.now)
        waiting: list[int] = []
        made = count(1)

        def at(when: float, what: Callable[[], None]) -> None:
            heapq.heappush(events, (when, next(order), what))

        def carry(size: int) -> float:
            start = max(self.now, self.free_at)
            begin, length = self.stall
            if begin <= start < begin + length:
                start = begin + length
            self.free_at = start + size * 8 / (self.kbit_s * 1000)
            arrives = self.free_at + self.propagation_s + rng.random() * self.jitter_s
            self.last_at = max(self.last_at, arrives)
            return self.last_at

        def send() -> None:
            while waiting:
                wait_s = flow.wait_s()
                if wait_s is None:
                    return
                if wait_s > 0:
                    at(self.now + wait_s + 1e-6, send)
                    return
                seq = waiting.pop(0)
                flow.sent(seq)
                at(carry(LINE_BYTES), lambda seq=seq: came(seq))  # type: ignore[misc]

        def came(seq: int) -> None:
            self.lines.append(self.now)
            ack = ACK.pack(FRAME_LINE_ACK, 0, 0, seq)
            back = self.now + self.propagation_s + rng.random() * self.jitter_s
            at(back, lambda: (flow.acknowledged(ack), send()))  # type: ignore[arg-type, func-returns-value]

        def line() -> None:
            waiting.append(next(made))
            del waiting[:-8]
            send()
            at(self.now + 0.05, line)

        def audio() -> None:
            sent = self.now
            at(carry(AUDIO_BYTES), lambda: self.audio_delays.append((sent, self.now - sent)))
            at(self.now + AUDIO_S, audio)

        at(0.0, line)
        at(0.0, audio)
        while events and events[0][0] < seconds:
            self.now, _, what = heapq.heappop(events)
            what()
        return self

    def worst_audio_s(self, start: float = 5.0) -> float:
        return max(d for t, d in self.audio_delays if t > start)

    def rate(self, seconds: float, start: float = 5.0) -> float:
        return sum(t > start for t in self.lines) / (seconds - start)


@pytest.mark.parametrize(
    "link",
    [Link(10_000), Link(10_000, propagation_s=0.15), Link(10_000, jitter_s=0.06), Link(256)],
    ids=["fast", "far", "jitter", "256 kbit/s"],
)
def test_a_link_that_carries_every_line_gets_every_line(link: Link) -> None:
    link.run(30)
    assert link.rate(30) >= 19.0


@pytest.mark.parametrize(
    ("kbit_s", "least", "worst_s"), [(128, 6.0, 0.35), (64, 2.0, 0.7), (48, 0.4, 1.0)]
)
def test_on_a_slow_link_the_lines_give_way_to_the_audio(
    kbit_s: float, least: float, worst_s: float
) -> None:
    """The delay grew to over 20 s."""
    link = Link(kbit_s).run(60)
    assert link.worst_audio_s() < worst_s
    assert link.rate(60) >= least


def test_after_a_stall_few_lines_are_in_the_way() -> None:
    link = Link(256, stall=(20.0, 1.0)).run(40)
    assert link.worst_audio_s(21.5) < 0.2
    assert sum(t > 25 for t in link.lines) / 15 >= 18  # and the rate is back


def test_a_changed_link_is_taken_as_it_is() -> None:
    """Wi-Fi to LTE: 200 ms more delay is no queue; full speed again within a minute."""
    now = 0.0
    flow = LineFlow(lambda: now)
    rate = {"before": 0, "after": 0}
    under_way: list[tuple[float, int]] = []
    for tick in range(20 * 120):
        now = tick * 0.05
        delay = 0.05 if now < 30 else 0.25
        while under_way and under_way[0][0] <= now:
            flow.acknowledged(ACK.pack(FRAME_LINE_ACK, 0, 0, under_way.pop(0)[1]))
        if flow.wait_s() == 0:
            flow.sent(tick)
            under_way.append((now + delay, tick))
            if 20 <= now < 30:
                rate["before"] += 1
            elif now >= 110:
                rate["after"] += 1
    assert rate["before"] >= 195
    assert rate["after"] >= 180


def test_the_time_a_page_held_the_acknowledgement_is_no_delay() -> None:
    now = 0.0
    flow = LineFlow(lambda: now)
    for seq in range(200):
        while flow.wait_s() != 0:
            now += 0.01
        flow.sent(seq)
        held = 0 if seq % 2 else 400
        now += 0.05 + held / 1000
        flow.acknowledged(ACK.pack(FRAME_LINE_ACK, 0, held, seq))
        assert flow.under_way == 0
        assert flow.wait_s() == 0


def test_never_more_than_the_most_under_way() -> None:
    now = 0.0
    flow = LineFlow(lambda: now)
    seq = 0
    for _ in range(3000):
        while flow.wait_s() == 0:
            seq += 1
            flow.sent(seq)
        now += 0.001
        flow.acknowledged(ACK.pack(FRAME_LINE_ACK, 0, 0, seq - flow.under_way + 1))
    assert flow.under_way < MAX_LINES
