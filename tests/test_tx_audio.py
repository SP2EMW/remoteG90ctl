# SPDX-License-Identifier: GPL-3.0-or-later
"""Voice from the browser to the radio (stage 4): only during a lease, always limited.

AGENTS.md section 3: no sound reaches the radio outside an active lease. The
sink is a fake; no test opens a sound card (rule 9).
"""

import asyncio
import logging
import threading
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import replace
from pathlib import Path
from typing import Any, ClassVar

import numpy as np
import numpy.typing as npt
import pytest
import pytest_asyncio
from aiohttp.test_utils import TestClient

from remoteg90ctl.audio.opus import OpusEncoder
from remoteg90ctl.config import AudioConfig, AudioSourceKind
from remoteg90ctl.server import tx_audio
from remoteg90ctl.server.audio_service import FRAME_SAMPLES, FRAME_TX_AUDIO, HEADER
from remoteg90ctl.server.tx_audio import CODEC_OPUS, CODEC_RAW, Limiter, NullSink, TxAudio
from server_helpers import System, async_wait_for, running_system
from test_web import OURS, ask, start_logged_in, web_config

CONFIG = AudioConfig(AudioSourceKind.SYNTHETIC, None, tx_peak_dbfs=-6.0)


class FakeSink:
    def __init__(self) -> None:
        self.open_count = 0
        self.is_open = False
        self.frames: list[npt.NDArray[np.int16]] = []

    def open(self) -> None:
        self.open_count += 1
        self.is_open = True

    def write(self, pcm: npt.NDArray[np.int16]) -> None:
        assert self.is_open, "audio written to a closed card"
        self.frames.append(pcm)

    def close(self) -> None:
        self.is_open = False


def wait_for(condition: Callable[[], bool], timeout: float = 2.0) -> None:
    end = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < end, "timed out"
        time.sleep(0.005)


def loud_frame() -> npt.NDArray[np.int16]:
    t = np.arange(FRAME_SAMPLES) / 48_000
    return (32000 * np.sin(2 * np.pi * 1000 * t)).astype(np.int16)


def test_limiter_keeps_the_ceiling() -> None:
    limiter = Limiter(-6.0)
    out = limiter.apply(loud_frame())
    assert np.max(np.abs(out)) <= 32767 * 10 ** (-6 / 20) + 1


def test_nothing_reaches_the_card_outside_a_lease() -> None:
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner, stranger = object(), object()
    assert not tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    assert sink.open_count == 0
    tx.start(owner)
    assert sink.is_open
    assert not tx.feed(stranger, CODEC_RAW, loud_frame().tobytes())
    encoder = OpusEncoder(48_000, 24_000)
    assert tx.feed(owner, CODEC_OPUS, encoder.encode(loud_frame()))
    assert tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    tx.stop(play_tail=True)
    assert not sink.is_open
    assert len(sink.frames) == 2
    assert all(np.max(np.abs(f)) <= 32767 * 10 ** (-6 / 20) + 1 for f in sink.frames)
    assert not tx.feed(owner, CODEC_RAW, loud_frame().tobytes())


@pytest_asyncio.fixture
async def web(tmp_path: Path) -> AsyncIterator[tuple[System, TestClient[Any, Any], FakeSink]]:
    config = replace(web_config(tmp_path), audio=CONFIG)
    async with running_system(config) as system:
        sink = FakeSink()
        assert system.core.tx_audio is not None
        system.core.tx_audio._sink_factory = lambda _c: sink
        client = await start_logged_in(system)
        try:
            yield system, client, sink
        finally:
            await client.close()


def tx_frame(seq: int) -> bytes:
    return HEADER.pack(FRAME_TX_AUDIO, CODEC_RAW, FRAME_SAMPLES, seq) + loud_frame().tobytes()


async def test_browser_audio_plays_during_its_lease_only(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    _, client, sink = web
    ws = await client.ws_connect("/ws", headers=OURS)
    await ws.send_bytes(tx_frame(0))  # before any lease: dropped
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", purpose="voice"))["lease"]
    assert sink.is_open
    for seq in range(10):  # more than the first margin (8), less than margin + slack
        await ws.send_bytes(tx_frame(seq))
    await async_wait_for(lambda: len(sink.frames) == 10)
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    assert not sink.is_open
    await ws.send_bytes(tx_frame(99))  # after the lease: dropped
    assert (await ask(ws, "status"))["ok"]
    assert len(sink.frames) == 10
    await ws.close()


async def test_closing_the_browser_closes_the_card(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    system, client, sink = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="L-D"))["ok"]
    assert (await ask(ws, "tx_request", purpose="voice"))["ok"]
    assert sink.is_open
    await ws.close()
    await async_wait_for(lambda: not sink.is_open and not system.ptt_active)


# Stopping must not hold up the radio's return to receive (code review 2026-11-10, point 4)


class PacedSink(FakeSink):
    """A card that plays a frame in 20 ms."""

    def write(self, pcm: npt.NDArray[np.int16]) -> None:
        time.sleep(0.02)
        super().write(pcm)


class SlowSink(FakeSink):
    """A card that takes a frame in 10 ms, as a real one does."""

    def write(self, pcm: npt.NDArray[np.int16]) -> None:
        time.sleep(0.01)
        super().write(pcm)


def test_stopping_with_a_full_queue_is_quick_and_leaves_no_thread() -> None:
    sink = SlowSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    thread = tx._thread
    assert thread is not None
    for _ in range(40):  # more than the queue holds: it is full when we stop
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    began = time.monotonic()
    tx.stop()
    assert time.monotonic() - began < 0.5  # was a whole second of the event loop's time
    assert not thread.is_alive()  # was left waiting for ever
    assert not sink.is_open
    assert not tx.active


def test_what_was_queued_is_played_before_the_card_closes() -> None:
    """The tail of the last word is not cut off by the end of the lease."""
    sink = SlowSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(5):
        assert tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    tx.stop(play_tail=True)
    assert len(sink.frames) == 5


def test_when_the_guard_ended_the_lease_the_queue_is_thrown_away() -> None:
    """Note #189 (18.11): PTT is already released, so nothing more to the card
    (AGENTS.md section 3) — at most the frame being written."""
    sink = SlowSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(8):
        assert tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    tx.stop()
    assert len(sink.frames) <= 1
    assert not sink.is_open


async def test_only_the_servers_own_release_plays_the_tail(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    system, client, _ = web
    assert system.core.tx_audio is not None
    calls: list[bool] = []
    original = system.core.tx_audio.end

    def record(*, play_tail: bool = False) -> None:
        calls.append(play_tail)
        original(play_tail=play_tail)

    system.core.tx_audio.end = record  # type: ignore[method-assign]
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", purpose="voice"))["lease"]
    calls.clear()  # opening the card ends whatever played before
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    assert calls[0] is True  # the server released: the guard still held PTT
    lease = (await ask(ws, "tx_request", purpose="voice"))["lease"]
    calls.clear()  # opening the card ends whatever played before
    tx = system.core._tx
    assert tx is not None
    await system.core._end_tx(tx, notify_reason="client_silent")
    assert calls == [False] * len(calls)  # a reason: may race the guard's expiry, no tail
    await ws.receive(timeout=5)  # the tx_ended event
    assert (await ask(ws, "tx_request", purpose="voice"))["ok"]
    calls.clear()
    # The guard ends it on its own (as on expiry, the hard limit or a lost port).
    tx = system.core._tx
    assert tx is not None
    system.core._on_guard_event(
        {"event": "tx_ended", "lease": tx.guard_lease, "reason": "lease_expired"}
    )
    assert calls[-1] is False
    await ws.close()


class StuckSink(FakeSink):
    """A card that stops answering in the middle of a write."""

    def __init__(self) -> None:
        super().__init__()
        self.release = threading.Event()
        self.after_close = 0

    def write(self, pcm: npt.NDArray[np.int16]) -> None:
        self.release.wait(5)
        if not self.is_open:
            self.after_close += 1
            return
        super().write(pcm)


def test_a_card_that_does_not_answer_gets_nothing_after_the_lease() -> None:
    """AGENTS.md section 3: no sound reaches the radio outside a lease, also when the
    playing thread is stuck in the card past the stop's wait (review of 2026-11-10)."""
    from remoteg90ctl.server.tx_audio import JOIN_S  # noqa: PLC0415

    sink = StuckSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(5):
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    began = time.monotonic()
    tx.stop()
    assert time.monotonic() - began < JOIN_S + 0.5
    wait_for(lambda: not sink.is_open)  # closed for the thread, which is stuck
    sink.release.set()  # the card answers again, after the lease
    time.sleep(0.3)
    assert sink.frames == []  # nothing queued was played after the lease ended
    assert sink.after_close <= 1  # at most the frame it was stuck on, refused as closed


# The jitter margin (note #189, 2026-11-18): late frames over LTE left gaps.


def test_the_margin_starts_small_and_grows_after_running_dry() -> None:
    """Latency budget (2026-11-21): 160 ms (8 frames) first (2026-12-21), a
    frame more after each time the voice ran dry, up to tx_jitter_ms."""
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    assert tx.margin_ms == 160
    for _ in range(7):
        assert tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    time.sleep(0.1)
    assert sink.frames == []  # still collecting
    assert tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: len(sink.frames) == 8)
    wait_for(lambda: tx.margin_ms == 180)  # ran dry
    for _ in range(8):
        assert tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    time.sleep(0.1)
    assert len(sink.frames) == 8  # collecting the larger margin
    tx.stop(play_tail=True)  # a release: what is queued is played
    assert len(sink.frames) == 16


def test_a_gap_in_the_voice_is_logged_with_its_length(caplog: pytest.LogCaptureFixture) -> None:
    """How long the radio got no voice, and what came after (owner's request
    2026-12-20: gaps over LTE, to choose the margin)."""
    caplog.set_level(logging.INFO, logger="remoteg90ctl.server.tx_audio")
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(8):
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: tx.margin_ms == 180)  # played, then ran dry
    time.sleep(0.2)  # the network holds the voice back
    for _ in range(20):  # then it comes at once
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: len(sink.frames) + tx.dropped == 28)
    tx.stop(play_tail=True)
    record = next(r for r in caplog.records if r.msg == "tx_audio_resumed")
    fields = record.kv_fields  # type: ignore[attr-defined]
    assert 200 <= fields["late_ms"] <= fields["silent_ms"] < 1000
    assert fields["arrived"] == 20
    assert fields["trimmed"] == tx.dropped
    assert fields["margin_ms"] == 180
    tx.stop()
    assert [r.msg for r in caplog.records].count("tx_audio_resumed") == 1


def _entries(caplog: pytest.LogCaptureFixture, name: str) -> list[dict[str, Any]]:
    return [r.kv_fields for r in caplog.records if r.msg == name]  # type: ignore[attr-defined]


def test_the_log_counts_all_the_voice_that_came_after_a_gap(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Audio review 2026-12-23: a burst is still coming in when the voice goes on,
    and the entry had only what was there at that moment. The voice after it
    stays near the margin."""
    caplog.set_level(logging.INFO, logger="remoteg90ctl.server.tx_audio")
    sink = PacedSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(8):
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: tx.margin_ms == 180)
    before = len(sink.frames)
    for _ in range(9):
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: len(sink.frames) > before)  # plays again
    for _ in range(41):
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: bool(_entries(caplog, "tx_audio_resumed")))
    (fields,) = _entries(caplog, "tx_audio_resumed")
    assert fields["arrived"] == 50
    assert fields["trimmed"] == tx.dropped >= 50 - (9 + 3) - 6
    assert tx._queue.qsize() <= 9 + 3
    tx.stop()


def test_a_gap_in_the_servers_own_signal_is_logged(caplog: pytest.LogCaptureFixture) -> None:
    """RTTY, PSK, FT8/FT4, JS8, SSTV (audio review 2026-12-23): they left no trace."""
    caplog.set_level(logging.INFO, logger="remoteg90ctl.server.tx_audio")
    tx = TxAudio(CONFIG, sink_factory=lambda _c: NullSink())
    owner = object()
    tx.start(owner)
    for _ in range(3):
        tx.feed_pcm(owner, loud_frame())
    wait_for(lambda: tx.played == 3)
    time.sleep(0.25)  # the event loop is held up
    tx.feed_pcm(owner, loud_frame())
    wait_for(lambda: tx.played == 4)
    time.sleep(0.1)  # the end of the signal: no sound comes after it
    tx.stop(play_tail=True)
    (fields,) = _entries(caplog, "tx_signal_gap")
    assert 150 <= fields["silent_ms"] < 400  # less the 40 ms in the card
    assert not _entries(caplog, "tx_audio_ran_dry")


def test_a_signal_the_card_covers_logs_no_gap(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="remoteg90ctl.server.tx_audio")

    class Deep(NullSink):
        latency_ms = 400.0

    tx = TxAudio(CONFIG, sink_factory=lambda _c: Deep())
    owner = object()
    tx.start(owner)
    tx.feed_pcm(owner, loud_frame())
    time.sleep(0.1)
    tx.feed_pcm(owner, loud_frame())
    wait_for(lambda: tx.played == 2)
    tx.stop(play_tail=True)
    assert not _entries(caplog, "tx_signal_gap")


def test_the_simulated_card_takes_sound_at_its_pace(caplog: pytest.LogCaptureFixture) -> None:
    """It took the margin at once, so every transmission on the simulator had
    gaps (audio review 2026-12-23)."""
    caplog.set_level(logging.INFO, logger="remoteg90ctl.server.tx_audio")
    tx = TxAudio(CONFIG, sink_factory=lambda _c: NullSink())
    owner = object()
    tx.start(owner)
    began = time.monotonic()
    for i in range(40):
        time.sleep(max(0.0, began + i * 0.02 - time.monotonic()))
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    assert tx.ran_dry == 0
    assert 20 <= tx.played <= 34  # 160 ms of margin behind
    tx.stop(play_tail=True)
    (fields,) = _entries(caplog, "tx_audio_stopped")
    assert fields["card_underruns"] == 0


def test_a_card_that_ran_out_of_sound_is_counted(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="remoteg90ctl.server.tx_audio")

    class Starved(FakeSink):
        def write(self, pcm: npt.NDArray[np.int16]) -> bool:  # type: ignore[override]
            super().write(pcm)
            return len(self.frames) in {1, 4}  # the first is the start, no fault

    tx = TxAudio(CONFIG, sink_factory=lambda _c: Starved())
    owner = object()
    tx.start(owner)
    for _ in range(8):
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    tx.stop(play_tail=True)
    (fields,) = _entries(caplog, "tx_audio_stopped")
    assert fields["card_underruns"] == 1


def test_the_margin_shrinks_when_the_voice_comes_in_time(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tx_audio, "MARGIN_SHRINK_S", 0.2)
    sink = PacedSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(8):
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: tx.margin_ms == 180)  # ran dry
    end = time.monotonic() + 3.0
    while tx.margin_ms != 160:
        assert time.monotonic() < end, "the margin does not shrink"
        if tx._queue.qsize() < 9:
            tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
        time.sleep(0.005)
    tx.stop()


def level_frame() -> npt.NDArray[np.int16]:
    return np.full(FRAME_SAMPLES, 10_000, dtype=np.int16)


def test_the_voice_fades_at_the_edges_of_a_gap() -> None:
    """Cut within a wave it clicked, on the air too (audio review 2026-12-23)."""
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for count in (8, 9):  # the first margin, and the one after a gap
        played = len(sink.frames)
        for _ in range(count):
            tx.feed(owner, CODEC_RAW, level_frame().tobytes())
        wait_for(lambda played=played, count=count: len(sink.frames) == played + count)  # type: ignore[misc]
        wait_for(lambda count=count: tx.margin_ms == 20 * (count + 1))  # type: ignore[misc]
    tx.stop()
    for first, last in ((0, 7), (8, 16)):
        voice = np.concatenate(sink.frames[first : last + 1]).astype(int)
        assert voice[0] == voice[-1] == 0
        assert np.max(voice) == 10_000
        assert np.max(np.abs(np.diff(voice))) < 100  # was 10,000 at once
        assert np.all(voice[240:-FRAME_SAMPLES] == 10_000)


def test_the_servers_own_signal_is_not_faded() -> None:
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(3):
        tx.feed_pcm(owner, level_frame())
    tx.stop(play_tail=True)
    assert np.all(np.concatenate(sink.frames) == 10_000)


def test_the_delay_goes_back_to_the_margin_after_a_burst() -> None:
    """Up to 60 ms above the margin stayed to the end of the transmission
    (audio review 2026-12-23). What is left out leaves no step in the voice."""
    sink = PacedSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    ramp = np.arange(FRAME_SAMPLES * 400, dtype=np.int64) // 40  # a slow rise
    frames = ramp.astype(np.int16).reshape(-1, FRAME_SAMPLES)
    sent = 0
    for _ in range(8 + 3):
        tx.feed(owner, CODEC_RAW, frames[sent].tobytes())
        sent += 1
    end = time.monotonic() + 6.0
    seen: list[int] = []
    while len(seen) < 60 or max(seen[-60:]) > 8:
        assert time.monotonic() < end, f"still {seen[-5:]} frames waiting"
        # A frame in for every one played: what waits is 11 less what was left out.
        if tx.played + 11 > sent:
            tx.feed(owner, CODEC_RAW, frames[sent].tobytes())
            sent += 1
        seen.append(tx._queue.qsize())
        time.sleep(0.005)
    assert 2 <= tx.dropped <= 4
    assert tx.ran_dry == 0
    tx.stop()
    voice = np.concatenate(sink.frames[1:]).astype(int)
    assert np.max(np.abs(np.diff(voice))) <= 5


def test_time_between_transmissions_shrinks_the_margin_too() -> None:
    """It counted from the start of each one: under a minute long, never."""
    tx = TxAudio(replace(CONFIG, tx_jitter_ms=300.0), sink_factory=lambda _c: FakeSink())
    tx._margin = 13  # 260 ms, grown before
    tx._calm_since = time.monotonic() - 125
    tx.start(object())
    assert tx.margin_ms == 220  # two whole minutes
    tx.start(object())
    assert tx.margin_ms == 220  # the same time does not count twice
    tx._calm_since = time.monotonic() - 3600
    tx.start(object())
    assert tx.margin_ms == 160
    tx.stop()


def test_no_voice_reaches_the_card_past_the_guards_lease() -> None:
    """Audio review 2026-12-23: a burst right after the lease ran out reached the
    card before the server heard that the guard had released PTT."""
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    tx.lease_until(time.monotonic() - 0.001)
    for _ in range(12):
        tx.feed(owner, CODEC_RAW, level_frame().tobytes())
    wait_for(lambda: tx.dropped == 12)
    assert sink.frames == []
    tx.lease_until(time.monotonic() + 2.0)  # renewed after all
    for _ in range(12):
        tx.feed(owner, CODEC_RAW, level_frame().tobytes())
    wait_for(lambda: len(sink.frames) >= 8)
    tx.stop()


def test_no_signal_of_the_server_reaches_the_card_past_the_guards_lease() -> None:
    """FT8, JS8, RTTY, PSK and SSTV as the voice (review 2026-12-28)."""
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    tx.lease_until(time.monotonic() + 60.0)
    for _ in range(3):
        assert tx.feed_pcm(owner, level_frame())
    wait_for(lambda: len(sink.frames) == 3)  # within the lease: every frame
    assert tx.dropped == 0
    tx.lease_until(time.monotonic() - 0.001)
    for _ in range(5):
        tx.feed_pcm(owner, level_frame())
    wait_for(lambda: tx.dropped == 5)
    assert len(sink.frames) == 3
    tx.stop()


async def test_the_voice_may_play_as_long_as_the_guard_renewed_the_lease(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    system, client, _ = web
    audio = system.core.tx_audio
    assert audio is not None
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    before = time.monotonic()
    granted = await ask(ws, "tx_request", purpose="voice")
    timeout_s = granted["lease_timeout_s"]
    first = audio._lease_until
    assert before + timeout_s <= first <= time.monotonic() + timeout_s
    await asyncio.sleep(0.1)
    assert audio._lease_until == first  # only a renewal moves it
    before = time.monotonic()
    assert (await ask(ws, "tx_renew", lease=granted["lease"]))["ok"]
    assert before + timeout_s <= audio._lease_until <= time.monotonic() + timeout_s
    assert (await ask(ws, "tx_renew", lease="wrong"))["error"] == "unknown_lease"
    assert audio._lease_until < time.monotonic() + timeout_s
    await ws.close()


def test_a_lease_ending_in_a_gap_logs_no_resumption(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="remoteg90ctl.server.tx_audio")
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(8):
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: tx.margin_ms == 180)
    tx.stop(play_tail=True)
    assert "tx_audio_resumed" not in [r.msg for r in caplog.records]


def test_a_burst_after_a_stall_keeps_the_delay_small() -> None:
    """The oldest frames beyond the margin go: the voice stays about 160 ms late."""
    sink = SlowSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(22):  # a stall's worth arriving at once
        tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: tx._queue.qsize() == 0)
    assert len(sink.frames) <= 8 + 3 + 1  # margin + slack (+ one being written)
    assert tx.dropped >= 6
    tx.stop()


def test_the_margin_never_exceeds_the_configured_limit() -> None:
    sink = FakeSink()
    tx = TxAudio(replace(CONFIG, tx_jitter_ms=200.0), sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    for _ in range(4):
        for _ in range(tx.margin_ms // 20):  # just the margin: it plays, then runs dry
            tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
        wait_for(lambda: tx._queue.qsize() == 0)
        time.sleep(0.06)
    assert tx.margin_ms == 200  # 160, 180, 200, then no more
    tx.stop()


def test_a_limit_below_the_first_margin_is_the_margin() -> None:
    tx = TxAudio(replace(CONFIG, tx_jitter_ms=100.0), sink_factory=lambda _c: FakeSink())
    tx.start(object())
    assert tx.margin_ms == 100
    tx.stop()


def test_the_pages_buffer_sets_the_margin_for_its_lease() -> None:
    """Owner's decision 2026-12-21: the operator sets the start and the most."""
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner, (60, 80))
    assert tx.margin_ms == 60
    for _ in range(3):
        for _ in range(tx.margin_ms // 20):  # just the margin: it plays, then runs dry
            tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
        wait_for(lambda: tx._queue.qsize() == 0)
        time.sleep(0.06)
    assert tx.margin_ms == 80  # no more than the page's most
    tx.start(owner, (300, 500))
    assert tx.margin_ms == 300  # the next lease, a larger start
    tx.start(owner)
    assert tx.margin_ms == 160  # without one: 160 up to tx_jitter_ms
    tx.start(owner, (0, 0))
    assert tx.margin_ms == 0
    tx.stop()


def test_server_audio_is_not_delayed() -> None:
    """FT8/FT4 is paced on the server: a margin would move its timing."""
    sink = FakeSink()
    tx = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    assert tx.feed_pcm(owner, loud_frame())
    wait_for(lambda: len(sink.frames) == 1)
    tx.stop()


def test_no_margin_when_it_is_off() -> None:
    sink = FakeSink()
    tx = TxAudio(replace(CONFIG, tx_jitter_ms=0.0), sink_factory=lambda _c: sink)
    owner = object()
    tx.start(owner)
    assert tx.feed(owner, CODEC_RAW, loud_frame().tobytes())
    wait_for(lambda: len(sink.frames) == 1)
    tx.stop()


async def test_a_renewal_tells_the_page_about_its_voice_path(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    """Shown next to PTT (2026-11-21): margin, queue, gaps, per lease."""
    _, client, sink = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", purpose="voice"))["lease"]
    for seq in range(9):
        await ws.send_bytes(tx_frame(seq))
    await async_wait_for(lambda: len(sink.frames) == 9)
    answer = await ask(ws, "tx_renew", lease=lease)
    audio = answer["audio"]
    assert audio["margin_ms"] >= 160
    assert audio["played"] == 9
    assert set(audio) == {"margin_ms", "queued_ms", "card_ms", "ran_dry", "dropped", "played"}
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    lease = (await ask(ws, "tx_request", purpose="voice"))["lease"]
    assert (await ask(ws, "tx_renew", lease=lease))["audio"]["played"] == 0  # a new lease
    await ws.close()


class AbortingSink(FakeSink):
    """A card that can drop its own buffer, as PortAudio's abort()."""

    def __init__(self) -> None:
        super().__init__()
        self.closed_by: str | None = None

    def close(self) -> None:
        self.closed_by = self.closed_by or "close"
        super().close()

    def abort(self) -> None:
        self.closed_by = "abort"
        super().close()


@pytest.mark.parametrize(("tail", "closed_by"), [(False, "abort"), (True, "close")])
def test_a_lease_the_guard_ended_drops_the_cards_buffer(tail: bool, closed_by: str) -> None:
    """When the guard has released PTT, what the card still buffers must not
    play on (server review 2026-12-18, S11); a tail the server keeps PTT for does."""
    sink = AbortingSink()
    audio = TxAudio(CONFIG, sink_factory=lambda _c: sink)
    owner = object()
    audio.start(owner)
    audio.stop(play_tail=tail)
    assert sink.closed_by == closed_by


async def _longest_gap(until: asyncio.Event) -> float:
    loop = asyncio.get_running_loop()
    longest, last = 0.0, loop.time()
    while not until.is_set():
        await asyncio.sleep(0.01)
        longest, last = max(longest, loop.time() - last), loop.time()
    return longest


async def test_a_card_that_does_not_answer_does_not_hold_the_server_up(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    """Final review 2026-12-19, R7: the end of a lease waited for the card in
    the event loop, a second in which nothing else was renewed or heard."""
    system, client, _ = web
    assert system.core.tx_audio is not None
    sink = StuckSink()
    system.core.tx_audio._sink_factory = lambda _c: sink
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", purpose="voice"))["lease"]
    for seq in range(6):
        await ws.send_bytes(tx_frame(seq))
    assert (await ask(ws, "tx_renew", lease=lease))["ok"]
    done = asyncio.Event()
    gap = asyncio.create_task(_longest_gap(done))
    began = time.monotonic()
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    assert time.monotonic() - began < 2.0  # no later than before
    assert not system.ptt_active
    done.set()
    assert await gap < 0.5
    assert sink.frames == []
    sink.release.set()
    await ws.close()


async def test_ptt_stays_until_the_tail_is_played_and_what_follows_waits(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    system, client, _ = web
    assert system.core.tx_audio is not None

    class Slow(FakeSink):
        ptt: ClassVar[list[bool]] = []

        def write(self, pcm: npt.NDArray[np.int16]) -> None:
            time.sleep(0.05)
            self.ptt.append(system.ptt_active)
            super().write(pcm)

    sink = Slow()
    system.core.tx_audio._sink_factory = lambda _c: sink
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", purpose="voice"))["lease"]
    for seq in range(8):
        await ws.send_bytes(tx_frame(seq))
    assert (await ask(ws, "get_mode"))["ok"]  # the frames have arrived
    release = asyncio.create_task(
        system.core._end_tx(system.core._tx, notify_reason=None)  # type: ignore[arg-type]
    )
    await asyncio.sleep(0)
    # Sent while the tail plays: neither refused as busy nor lost.
    assert (await ask(ws, "tx_renew", lease=lease))["error"] == "unknown_lease"
    assert (await ask(ws, "set_frequency", hz=7_100_000))["ok"]
    await release
    assert len(sink.frames) >= 4  # the tail was played
    assert all(sink.ptt)  # all of it with PTT held
    assert not system.ptt_active
    assert (await ask(ws, "tx_request", purpose="voice"))["ok"]
    await ws.close()


async def test_the_guard_ending_the_lease_cuts_the_tail(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    system, client, _ = web
    assert system.core.tx_audio is not None
    sink = SlowSink()
    system.core.tx_audio._sink_factory = lambda _c: sink
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    assert (await ask(ws, "tx_request", purpose="voice"))["ok"]
    for seq in range(10):
        await ws.send_bytes(tx_frame(seq))
    assert (await ask(ws, "get_mode"))["ok"]
    tx = system.core._tx
    assert tx is not None
    release = asyncio.create_task(system.core._end_tx(tx, notify_reason=None))
    await asyncio.sleep(0)
    system.core._on_guard_event(
        {"event": "tx_ended", "lease": tx.guard_lease, "reason": "hard_limit"}
    )
    played = len(sink.frames)
    await release
    assert len(sink.frames) <= played + 1  # at most the frame being written
    await ws.close()


async def test_a_cancelled_release_still_tells_the_guard(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    system, client, _ = web
    assert system.core.tx_audio is not None
    system.core.tx_audio._sink_factory = lambda _c: StuckSink()
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    assert (await ask(ws, "tx_request", purpose="voice"))["ok"]
    for seq in range(6):
        await ws.send_bytes(tx_frame(seq))
    assert (await ask(ws, "get_mode"))["ok"]
    tx = system.core._tx
    assert tx is not None
    release = asyncio.create_task(system.core._end_tx(tx, notify_reason=None))
    await asyncio.sleep(0.05)
    release.cancel()
    with pytest.raises(asyncio.CancelledError):
        await release
    await async_wait_for(lambda: not system.ptt_active)
    await ws.close()


async def test_the_page_sends_its_buffer_and_the_next_lease_uses_it(
    web: tuple[System, TestClient[Any, Any], FakeSink],
) -> None:
    system, client, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    answer = await ask(ws, "tx_buffer", start_ms=240, max_ms=400)
    assert (answer["start_ms"], answer["max_ms"]) == (240, 400)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", purpose="voice"))["lease"]
    assert system.core.tx_audio is not None
    assert system.core.tx_audio.margin_ms == 240
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


@pytest.mark.parametrize(
    "fields",
    [
        {"start_ms": 100},
        {"start_ms": 300, "max_ms": 200},
        {"start_ms": -20, "max_ms": 200},
        {"start_ms": 100, "max_ms": 520},
        {"start_ms": 100.0, "max_ms": 200},
        {"start_ms": True, "max_ms": 200},
    ],
)
async def test_a_wrong_buffer_is_refused(
    web: tuple[System, TestClient[Any, Any], FakeSink], fields: dict[str, object]
) -> None:
    _, client, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "tx_buffer", **fields))["error"] == "invalid_value"
    await ws.close()
