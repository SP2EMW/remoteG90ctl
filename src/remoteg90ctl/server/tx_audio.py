# SPDX-License-Identifier: GPL-3.0-or-later
"""Audio from the browser to the radio (stage 4), only during a transmit lease.

AGENTS.md section 3: no sound reaches the radio's audio input outside an
active lease, not even silence. The playback stream of the DE-19 card is
opened when a lease starts and closed when it ends, whatever ends it; frames
arriving outside a lease, or from a session that does not hold it, are
dropped. Every frame passes a limiter here, on the server, whatever the
browser did (D39): the peak never exceeds ``audio.tx_peak_dbfs``.
"""

import asyncio
import contextlib
import logging
import queue
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

import numpy as np
import numpy.typing as npt

from remoteg90ctl.audio.opus import OpusDecoder, OpusUnavailableError
from remoteg90ctl.audio.source import AUDIO_SAMPLE_RATE
from remoteg90ctl.config import AudioConfig, AudioSourceKind
from remoteg90ctl.iq.source import _ALSA_NAME, SourceError, alsa_card_index
from remoteg90ctl.logging_setup import kv

logger = logging.getLogger(__name__)

CODEC_RAW = 0
CODEC_OPUS = 1
FRAME_MS = 20
FRAME_SAMPLES = AUDIO_SAMPLE_RATE * FRAME_MS // 1000
# Browser voice: an adaptive margin (latency budget, 2026-11-21). It starts at
# MARGIN_MIN_MS, grows by a frame after each time the queue ran dry, up to
# [audio] tx_jitter_ms, and shrinks by a frame after MARGIN_SHRINK_S without
# one. Frames beyond the margin plus TRIM_SLACK are dropped, the oldest first,
# so a burst after a stall does not add delay. 160 ms (owner's decision
# 2026-12-21, was 80): over LTE the voice was held back 100-160 ms at a time.
MARGIN_MIN_MS = 160
MARGIN_SHRINK_S = 60.0
TRIM_SLACK = 3
# What a burst left above the margin (up to TRIM_SLACK) goes a frame at a time,
# when all this time more than the margin was waiting.
SURPLUS_S = 0.5
# The voice does not start or stop within a wave, which clicks, also on the air
# (audio review 2026-12-23). A margin below FADE_MARGIN frames is too small to
# tell a gap coming from a frame a little late: then only the start is faded.
FADE_IN = AUDIO_SAMPLE_RATE * 5 // 1000
FADE_OUT = AUDIO_SAMPLE_RATE * 15 // 1000
FADE_MARGIN = 3
QUEUE_FRAMES = 10  # room above the largest margin
# The page's "buffer" of the transmit audio (owner's decision 2026-12-21): its
# start and its most, ms, each 0 to this; the start not above the most.
MAX_BUFFER_MS = 500
RELEASE = 0.05  # limiter gain recovery per frame (attack is immediate)
POLL_S = 0.02  # how often the playing thread looks for the stop event
JOIN_S = 1.0  # at most this long the end of a lease waits for a card that does not answer
GAP_SETTLE_S = 0.1  # a gap is logged this long after it, with all that came at once then
CLOSED_SLACK_S = 0.2
CLOSED_POLL_S = 0.005


class PlaybackSink(Protocol):
    def open(self) -> None: ...
    def write(self, pcm: npt.NDArray[np.int16]) -> bool | None:
        """True: the card had run out of sound before this frame."""

    def close(self) -> None: ...


SinkFactory = Callable[[AudioConfig], PlaybackSink]
FrameQueue = queue.Queue[npt.NDArray[np.int16]]


class AlsaSink:
    """The DE-19 card's playback side through PortAudio, blocking writes."""

    def __init__(self, device: str) -> None:
        match = _ALSA_NAME.fullmatch(device)
        if match is None:
            raise SourceError(f"not an ALSA device by card name: {device!r}")
        self._card_id = match.group("card")
        self._dev = int(match.group("dev"))
        self._stream: object = None
        self.latency_ms: float | None = None  # the card's, once open

    def open(self) -> None:
        # The card first: PortAudio lists the cards once, when it is loaded.
        wanted = f"(hw:{alsa_card_index(self._card_id)},{self._dev})"
        import sounddevice  # type: ignore[import-untyped]  # noqa: PLC0415

        devices = [
            i
            for i, d in enumerate(sounddevice.query_devices())
            if wanted in d["name"] and d["max_output_channels"] >= 1
        ]
        if not devices:
            raise SourceError(f"PortAudio does not list {wanted} for playback")
        # Blocks of one 20 ms frame and PortAudio's low latency: the card adds
        # tens of ms less to the voice (latency budget, 2026-11-21).
        stream = sounddevice.RawOutputStream(
            device=devices[0],
            channels=1,
            samplerate=AUDIO_SAMPLE_RATE,
            dtype="int16",
            blocksize=FRAME_SAMPLES,
            latency="low",
        )
        stream.start()
        self._stream = stream
        self.latency_ms = round(float(stream.latency) * 1000, 1)
        logger.info(
            "alsa_output_opened",
            extra=kv(card=self._card_id, latency_ms=round(float(stream.latency) * 1000, 1)),
        )

    def write(self, pcm: npt.NDArray[np.int16]) -> bool:
        if self._stream is None:
            return False
        return bool(self._stream.write(pcm.tobytes()))  # type: ignore[attr-defined]

    def close(self) -> None:
        stream, self._stream = self._stream, None
        if stream is not None:
            stream.stop()  # type: ignore[attr-defined]
            stream.close()  # type: ignore[attr-defined]

    def abort(self) -> None:
        """Close without playing what PortAudio still buffers (server review S11)."""
        stream, self._stream = self._stream, None
        if stream is not None:
            stream.abort()  # type: ignore[attr-defined]
            stream.close()  # type: ignore[attr-defined]


class NullSink:
    """For the synthetic audio source: nothing is played, but the frames are taken
    at a card's pace, so that the margin and the gaps are as with one."""

    latency_ms = 40.0

    def __init__(self) -> None:
        self.frames = 0
        self._played_to = 0.0  # when what was written will have been played

    def open(self) -> None:
        self.frames = 0
        self._played_to = 0.0

    def write(self, pcm: npt.NDArray[np.int16]) -> bool:
        now = time.monotonic()
        ran_out = now > self._played_to
        self._played_to = max(now, self._played_to) + len(pcm) / AUDIO_SAMPLE_RATE
        self.frames += 1
        time.sleep(max(0.0, self._played_to - now - self.latency_ms / 1000))
        return ran_out

    def close(self) -> None:
        pass


def make_sink(config: AudioConfig) -> PlaybackSink:
    if config.source is AudioSourceKind.ALSA and config.device is not None:
        return AlsaSink(config.device)
    return NullSink()


class Limiter:
    """Peak limiter: the gain drops at once to keep the ceiling and recovers slowly."""

    def __init__(self, ceiling_dbfs: float) -> None:
        self.ceiling = 32767.0 * 10 ** (ceiling_dbfs / 20)
        self.gain = 1.0

    def apply(self, pcm: npt.NDArray[np.int16]) -> npt.NDArray[np.int16]:
        peak = float(np.max(np.abs(pcm.astype(np.float64)))) if len(pcm) else 0.0
        target = min(1.0, self.ceiling / peak) if peak > 0 else 1.0
        if target < self.gain:
            self.gain = target
        else:
            self.gain += (target - self.gain) * RELEASE
        out: npt.NDArray[np.int16] = np.clip(pcm * self.gain, -self.ceiling, self.ceiling).astype(
            np.int16
        )
        return out


@dataclass
class _Gap:
    """The card got no sound during a lease: since when, and what came after."""

    since: float  # the last frame before it was given to the card
    received: int  # frames received and dropped in this lease until then
    dropped: int
    back_at: float | None = None  # a frame came again
    ended_at: float | None = None  # and the card got one


def _fade_in(frame: npt.NDArray[np.int16]) -> npt.NDArray[np.int16]:
    out = frame.copy()
    n = min(FADE_IN, len(out))
    out[:n] = (out[:n] * np.linspace(0.0, 1.0, n)).astype(np.int16)
    return out


def _fade_out(frame: npt.NDArray[np.int16]) -> npt.NDArray[np.int16]:
    out = frame.copy()
    n = min(FADE_OUT, len(out))
    out[-n:] = (out[-n:] * np.linspace(1.0, 0.0, n)).astype(np.int16)
    return out


def _cross(old: npt.NDArray[np.int16], new: npt.NDArray[np.int16]) -> npt.NDArray[np.int16]:
    """From ``old`` into ``new``: what was between them is left out without a click."""
    n = min(len(old), len(new))
    k = np.linspace(0.0, 1.0, n)
    out = new.copy()
    out[:n] = (old[:n] * (1.0 - k) + new[:n] * k).astype(np.int16)
    return out


def _drain(frames: FrameQueue) -> None:
    with contextlib.suppress(queue.Empty):
        while True:
            frames.get_nowait()


class TxAudio:
    """Plays browser audio to the radio while, and only while, a lease is active."""

    def __init__(self, config: AudioConfig, sink_factory: SinkFactory = make_sink) -> None:
        self.config = config
        self._sink_factory = sink_factory
        self._owner: object | None = None
        self._sink: PlaybackSink | None = None
        # Browser audio waits for `_margin` frames before it plays, and again
        # after the queue ran dry (note #189): late frames leave no gaps.
        self._default_margins = self._margins(None)
        self._margin_min, self._margin_max = self._default_margins
        self._margin = self._margin_min
        self._calm_since = time.monotonic()  # the last time the voice ran dry
        self._surplus_since: float | None = None  # more than the margin waiting since
        # Audio, the page's or the server's, reaches the card only while the
        # guard's lease is known to last (``lease_until``); the event that it
        # ended comes a little later.
        self._lease_until = float("inf")
        self._server_audio = False
        self._queue: FrameQueue = queue.Queue(QUEUE_FRAMES + self._margin_max)
        self._stop_event = threading.Event()
        self._discard = threading.Event()
        self._closed = threading.Event()  # this lease's card is closed, or given up
        self._closed.set()
        self._thread: threading.Thread | None = None
        self._decoder: OpusDecoder | None = None
        self._limiter = Limiter(config.tx_peak_dbfs)
        self.dropped = 0
        self.played = 0
        self.ran_dry = 0
        self.received = 0
        self.underruns = 0
        self._card_ms: float | None = None

    @property
    def active(self) -> bool:
        return self._owner is not None

    def _margins(self, buffer_ms: tuple[int, int] | None) -> tuple[int, int]:
        """The margin's start and most in frames: the page's, else the defaults."""
        if buffer_ms is None:
            most = round(self.config.tx_jitter_ms / FRAME_MS)
            return min(most, MARGIN_MIN_MS // FRAME_MS), most
        start_ms, most_ms = buffer_ms
        most = round(most_ms / FRAME_MS)
        return min(most, round(start_ms / FRAME_MS)), most

    def start(self, owner: object, buffer_ms: tuple[int, int] | None = None) -> None:
        """A lease started for ``owner`` (a session): open the card for playback.
        ``buffer_ms``: the page's margin, start and most (MAX_BUFFER_MS)."""
        self.stop()
        try:
            sink = self._sink_factory(self.config)
            sink.open()
            decoder = OpusDecoder(AUDIO_SAMPLE_RATE)
        except Exception as exc:
            # Any failure to open, not only OSError: sounddevice's PortAudioError
            # is a plain Exception. The lease is then ended as audio_unavailable
            # (server review 2026-12-18, S4).
            logger.error("tx_audio_unavailable", extra=kv(error=exc))
            return
        # Counted per lease (the page shows them while transmitting).
        self.played = self.dropped = self.ran_dry = self.received = self.underruns = 0
        self._sink, self._decoder, self._owner = sink, decoder, owner
        latency = getattr(sink, "latency_ms", None)
        self._card_ms = latency if isinstance(latency, int | float) else None
        self._limiter = Limiter(self.config.tx_peak_dbfs)
        # The margin learnt in earlier leases stays; other margins start anew.
        margins = self._margins(buffer_ms) if buffer_ms is not None else self._default_margins
        if margins != (self._margin_min, self._margin_max):
            self._margin_min, self._margin_max = margins
            self._margin = self._margin_min
            self._calm_since = time.monotonic()
        self._shrink_margin()  # the time between two transmissions is calm too
        self._surplus_since = None
        self._lease_until = float("inf")
        self._queue = queue.Queue(QUEUE_FRAMES + self._margin_max)
        self._server_audio = False
        self._stop_event = threading.Event()
        self._discard = threading.Event()
        self._closed = threading.Event()
        self._thread = threading.Thread(
            target=self._play,
            args=(sink, self._queue, self._stop_event, self._discard),
            daemon=True,
        )
        self._thread.start()
        logger.info("tx_audio_started")

    def lease_until(self, until: float) -> None:
        """The guard has confirmed the lease up to ``until`` (time.monotonic)."""
        self._lease_until = until

    def end(self, *, play_tail: bool = False) -> None:
        """The lease ended (any reason): nothing more reaches the radio. Returns
        at once; the playing thread closes the card (``wait_closed``).

        ``play_tail``: play what is queued (the tail of the last word) first —
        only when the server ends the lease itself and the guard still holds
        PTT until it is told. When the guard has already released PTT (expiry,
        hard limit, lost port, lost guard), the queue is thrown away: no sound
        to the radio outside a lease (AGENTS.md section 3; note #189, 18.11).
        Called again without it, a tail still playing is cut off.
        """
        owner, self._owner = self._owner, None
        if self._thread is None:
            return
        if not play_tail:
            # The card's own buffer too: the guard has released PTT, so
            # those few tens of ms must not reach the radio (S11).
            self._discard.set()
            _drain(self._queue)
        # An event, not a marker in the queue: a full queue (a card that is
        # slow) has no room for a marker (code review 2026-11-10, point 4). The
        # thread plays what is still queued, then closes the card itself.
        self._stop_event.set()
        if self._decoder is not None:
            self._decoder.close()
            self._decoder = None
        if owner is not None:
            # Waiting for the card is not the event loop's work: it renews the
            # leases and carries the receive audio (final review 2026-12-19, R7).
            threading.Thread(
                target=self._see_closed,
                args=(self._thread, self._sink, self._queue, self._closed),
                daemon=True,
            ).start()

    def _see_closed(
        self,
        thread: threading.Thread,
        sink: PlaybackSink | None,
        frames: FrameQueue,
        closed: threading.Event,
    ) -> None:
        thread.join(JOIN_S)
        stuck = thread.is_alive()
        if stuck:
            # The card does not answer: what is still queued must not reach
            # the radio after the lease (AGENTS.md section 3).
            logger.error("tx_audio_stuck", extra=kv(queued=frames.qsize()))
            _drain(frames)
        logger.info(
            "tx_audio_stopped",
            extra=kv(
                played=self.played,
                dropped=self.dropped,
                margin_ms=self.margin_ms,
                card_underruns=self.underruns,
            ),
        )
        closed.set()  # before closing a stuck card, which may never return
        if stuck and sink is not None:
            with contextlib.suppress(Exception):
                getattr(sink, "abort", sink.close)()

    async def wait_closed(self) -> None:
        """After ``end``: until the tail is played and the card closed, or the
        card has not answered for JOIN_S. The event loop goes on meanwhile."""
        deadline = time.monotonic() + JOIN_S + CLOSED_SLACK_S
        while not self._closed.is_set() and time.monotonic() < deadline:
            await asyncio.sleep(CLOSED_POLL_S)

    def stop(self, *, play_tail: bool = False) -> None:
        """``end``, and wait here (not for the event loop)."""
        self.end(play_tail=play_tail)
        self._closed.wait(JOIN_S + CLOSED_SLACK_S)

    def feed(self, owner: object, codec: int, payload: bytes) -> bool:
        """A frame from a browser; played only if ``owner`` holds the active lease."""
        if self._owner is None or owner is not self._owner:
            self.dropped += 1
            return False
        try:
            if codec == CODEC_OPUS and self._decoder is not None:
                pcm = self._decoder.decode(payload)
            elif codec == CODEC_RAW and len(payload) % 2 == 0:
                pcm = np.frombuffer(payload, dtype="<i2").astype(np.int16)
            else:
                self.dropped += 1
                return False
        except OpusUnavailableError:
            self.dropped += 1
            return False
        return self._queue_frame(pcm)

    def feed_pcm(self, owner: object, pcm: npt.NDArray[np.int16]) -> bool:
        """Audio made on the server (FT8/FT4, stage 7): the same lease check and limiter."""
        if self._owner is None or owner is not self._owner:
            self.dropped += 1
            return False
        self._server_audio = True  # paced here, no network jitter: no margin (FT8 timing)
        return self._queue_frame(pcm)

    def _queue_frame(self, pcm: npt.NDArray[np.int16]) -> bool:
        frame = self._limiter.apply(pcm)
        self.received += 1
        try:
            self._queue.put_nowait(frame)
        except queue.Full:
            if self._server_audio:
                # FT8/FT4 is paced here: a full queue is a card that does not
                # take audio, which ends the playback (ft8_playback_failed).
                self.dropped += 1
                return False
            # Browser voice, full after a burst: the oldest goes, so the delay
            # does not grow.
            with contextlib.suppress(queue.Empty):
                self._queue.get_nowait()
                self.dropped += 1
            try:
                self._queue.put_nowait(frame)
            except queue.Full:
                self.dropped += 1
                return False
        return True

    @property
    def margin_ms(self) -> int:
        return self._margin * FRAME_MS

    def stats(self) -> dict[str, object]:
        """This lease's voice path on the server, for the page (tx_renew)."""
        return {
            "margin_ms": self.margin_ms,
            "queued_ms": self._queue.qsize() * FRAME_MS,
            "card_ms": self._card_ms,
            "ran_dry": self.ran_dry,
            "dropped": self.dropped,
            "played": self.played,
        }

    def _ran_dry(self) -> None:
        """No voice to play: a larger margin from now on, collected again. The
        server's own signals have no margin."""
        if self._server_audio:
            return
        self._margin = min(self._margin_max, self._margin + 1)
        self._calm_since = time.monotonic()
        self.ran_dry += 1
        logger.info("tx_audio_ran_dry", extra=kv(margin_ms=self.margin_ms))

    def _surplus(self, waiting: int, margin: int) -> int:
        """How many of ``waiting`` frames to leave out, the oldest first: all over
        the margin and its slack (a burst); of the slack one at a time, once it
        has not been needed for SURPLUS_S. So the delay goes back to the margin."""
        if waiting <= margin:
            self._surplus_since = None
            return 0
        now = time.monotonic()
        if waiting > margin + TRIM_SLACK:
            self._surplus_since = now
            return waiting - margin - TRIM_SLACK
        if self._surplus_since is None:
            self._surplus_since = now
        elif now - self._surplus_since >= SURPLUS_S:
            self._surplus_since = now
            return 1
        return 0

    def _shrink_margin(self) -> None:
        """A frame less for every MARGIN_SHRINK_S since the voice last ran dry."""
        steps = int((time.monotonic() - self._calm_since) / MARGIN_SHRINK_S)
        if steps > 0:
            self._margin = max(self._margin_min, self._margin - steps)
            self._calm_since += steps * MARGIN_SHRINK_S

    def _voice(
        self,
        frames: FrameQueue,
        frame: npt.NDArray[np.int16],
        margin: int,
        *,
        starts: bool,
        ending: bool,
    ) -> tuple[npt.NDArray[np.int16], bool]:
        """A voice frame as it goes to the card: without what is too much of a
        delay by now (not at the end of the lease: all of the tail plays), and
        without a click where the voice starts or stops. True: it was faded out."""
        newest = frame
        for _ in range(0 if ending else self._surplus(frames.qsize() + 1, margin)):
            with contextlib.suppress(queue.Empty):
                newest = frames.get_nowait()
                self.dropped += 1
        if starts:
            frame = _fade_in(newest)
        elif newest is not frame:
            frame = _cross(frame, newest)
        if margin >= FADE_MARGIN and frames.empty():
            return _fade_out(frame), True  # nothing after it: a gap, or the end
        return frame, False

    def _log_gap(self, gap: _Gap) -> None:
        """The sound goes on after a gap (owner's request 2026-12-20): how long the
        radio got none (less what the card still held), how long the network held
        the voice back, how many frames came until just after it and how many of
        them were dropped. The server's own signals wait for no network: a gap in
        one is the server's fault, and the receiving station loses that part."""
        ended_at = gap.ended_at or time.monotonic()
        silent_ms = round((ended_at - gap.since) * 1000 - (self._card_ms or 0.0))
        if self._server_audio:
            if silent_ms > 0:
                logger.warning("tx_signal_gap", extra=kv(silent_ms=silent_ms))
            return
        logger.info(
            "tx_audio_resumed",
            extra=kv(
                silent_ms=max(0, silent_ms),
                late_ms=round(((gap.back_at or ended_at) - gap.since) * 1000),
                arrived=self.received - gap.received,
                trimmed=self.dropped - gap.dropped,
                margin_ms=self.margin_ms,
            ),
        )

    def _play(  # noqa: PLR0912, PLR0915  (one loop: the margin, the gap and the card in their order)
        self,
        sink: PlaybackSink,
        frames: FrameQueue,
        stop: threading.Event,
        discard: threading.Event | None = None,
    ) -> None:
        primed = False
        written_at: float | None = None  # the last frame given to the card
        gap: _Gap | None = None
        starts = True  # the voice starts, or goes on after a gap
        try:
            while True:
                margin = 0 if self._server_audio else self._margin
                if not primed and frames.qsize() < margin and not stop.is_set():
                    if gap is not None and gap.back_at is None and frames.qsize():
                        gap.back_at = time.monotonic()
                    stop.wait(POLL_S)  # collecting the margin; wakes at once on stop
                    continue
                primed = True
                self._shrink_margin()
                try:
                    frame = frames.get(timeout=POLL_S)
                except queue.Empty:
                    if stop.is_set():
                        return  # everything queued has been played
                    primed = False
                    starts = True
                    if gap is not None and gap.ended_at is not None:
                        self._log_gap(gap)  # the next one before its entry
                        gap = None
                    if gap is None and written_at is not None:
                        gap = _Gap(written_at, self.received, self.dropped)
                        self._ran_dry()
                    continue
                if time.monotonic() >= self._lease_until:
                    self.dropped += 1  # PTT may be off already (section 3)
                    starts = True
                    continue
                if not self._server_audio:
                    frame, starts = self._voice(
                        frames, frame, margin, starts=starts, ending=stop.is_set()
                    )
                continuous = written_at is not None
                if gap is not None and gap.ended_at is None:
                    if stop.is_set():
                        gap = None  # the lease ended in the gap: nothing went on
                    else:
                        gap.ended_at = time.monotonic()
                    continuous = False
                try:
                    if sink.write(frame) and continuous:
                        self.underruns += 1  # not the start, nor a gap logged anyway
                    self.played += 1
                except Exception:
                    logger.exception("tx_audio_write_failed")
                    return
                written_at = time.monotonic()
                if (
                    gap is not None
                    and gap.ended_at is not None
                    and written_at - gap.ended_at >= GAP_SETTLE_S
                ):
                    self._log_gap(gap)
                    gap = None
        finally:
            if gap is not None and gap.ended_at is not None:
                self._log_gap(gap)
            self._close_card(sink, discard)

    @staticmethod
    def _close_card(sink: PlaybackSink, discard: threading.Event | None) -> None:
        abort = getattr(sink, "abort", None)
        with contextlib.suppress(Exception):
            if discard is not None and discard.is_set() and callable(abort):
                abort()
            else:
                sink.close()
