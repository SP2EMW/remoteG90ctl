# SPDX-License-Identifier: GPL-3.0-or-later
"""PSK31 and PSK63 transmission (decisions.md D75): the signal, the server's rules.

The signal is decoded back by a small demodulator written here (the phase
between symbols, then Varicode), independent of the page's decoder; the
Varicode table is compared with the page's. The failure paths: the lease
ending in the middle (the sound stops, the queue goes), a client that is not
a browser, bad text, tones and speeds, a generator error.
"""

import asyncio
import itertools
import re
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
import pytest

from remoteg90ctl.audio.source import AUDIO_SAMPLE_RATE
from remoteg90ctl.server import psk_tx
from remoteg90ctl.server.psk_tx import QUEUE_MAX, VARICODE, PskError, PskTransmitter
from server_helpers import async_wait_for
from test_ft8_tx import web  # noqa: F401  (web is a fixture)
from test_web import OURS, ask

# From Recommendation ITU-R M.2034, not from our code: a wrong speed or code
# there must not pass here (review 2026-12-23).
BAUD = {31: 31.25, 63: 62.5}
STANDARD = """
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
PAGE = Path(__file__).resolve().parents[1] / "web" / "src" / "psk.ts"


def demodulate(pcm: npt.NDArray[np.int16], tone_hz: float, speed: int) -> str:
    """Text from the audio: the phase at each symbol's peak, a reversal is a 0."""
    x = pcm.astype(np.float64)
    t = np.arange(len(x)) / AUDIO_SAMPLE_RATE
    mixed = x * np.exp(-2j * np.pi * tone_hz * t)
    per = AUDIO_SAMPLE_RATE / BAUD[speed]
    quarter = round(per / 4)
    points = []
    m = 1
    while m * per + quarter < len(x):
        at = round(m * per)
        points.append(mixed[at - quarter : at + quarter].sum())
        m += 1
    bits = "".join("1" if (b * np.conj(a)).real > 0 else "0" for a, b in itertools.pairwise(points))
    by_code = {code: chr(i) for i, code in enumerate(STANDARD)}
    text = ""
    for code in re.split("00+", bits):
        char = by_code.get(code, "")
        if char == "\n" or " " <= char <= "~":
            text += char
    return text


def run(signal: PskTransmitter, seconds: float) -> npt.NDArray[np.int16]:
    return np.concatenate([signal.frame() for _ in range(round(seconds * 50))])


def test_varicode_is_the_standard_and_the_pages() -> None:
    assert list(VARICODE) == STANDARD
    page = re.search(r"VARICODE: readonly string\[\] = \[(.*?)\];", PAGE.read_text(), re.S)
    assert page is not None
    assert tuple(re.findall(r'"([01]+)"', page.group(1))) == VARICODE
    assert len(set(VARICODE)) == 128
    assert all(re.fullmatch(r"1(?:0?1)*", code) for code in VARICODE)


@pytest.mark.parametrize("speed", [31, 63])
def test_the_signal_decodes_back(speed: int) -> None:
    text = "cq cq de SP2EMW SP2EMW pse k\nUR 599 = 73 + {test} ~"
    signal = PskTransmitter(1000, speed, -10)
    signal.add(text)
    signal.end()
    pcm = run(signal, 30 if speed == 31 else 15)
    assert signal.done
    assert signal.sent == len(text)
    assert demodulate(pcm, 1000, speed) == text


def test_idle_reversals_keep_going_until_the_end_is_asked() -> None:
    signal = PskTransmitter(1500, 31, -10)
    signal.add("ab")
    pcm = run(signal, 5)
    assert not signal.done
    assert demodulate(pcm, 1500, 31) == "ab"
    assert np.max(np.abs(pcm[-AUDIO_SAMPLE_RATE // 2 :])) > 1000  # still a signal
    signal.end()
    run(signal, 1)
    assert signal.done
    assert not np.any(signal.frame())  # silence after the end


def test_it_begins_with_reversals_and_ends_with_a_plain_tone() -> None:
    signal = PskTransmitter(1000, 31, -10)
    signal.add("e")
    signal.end()
    pcm = run(signal, 3).astype(np.float64)
    # The lead: reversals are two tones 15.6 Hz each side of the tone, nothing on it.
    lead = np.abs(np.fft.rfft(pcm[AUDIO_SAMPLE_RATE // 10 : AUDIO_SAMPLE_RATE // 10 + 24000]))
    hz = np.fft.rfftfreq(24000, 1 / AUDIO_SAMPLE_RATE)
    on_tone = lead[np.argmin(np.abs(hz - 1000))]
    beside = lead[np.argmin(np.abs(hz - 1015.625))]
    assert beside > 10 * on_tone
    # The tail: the tone itself, at full level, before it falls.
    end = int(np.flatnonzero(pcm)[-1])
    per = round(AUDIO_SAMPLE_RATE / 31.25)
    tail = pcm[end - 5 * per : end - 2 * per]
    spectrum = np.abs(np.fft.rfft(tail))
    peak_hz = np.argmax(spectrum) * AUDIO_SAMPLE_RATE / len(tail)
    assert peak_hz == pytest.approx(1000, abs=12)


def test_level_and_soft_start_and_end() -> None:
    signal = PskTransmitter(1000, 63, -20)
    signal.add("x")
    signal.end()
    pcm = run(signal, 3)
    peak = int(np.max(np.abs(pcm)))
    assert peak == pytest.approx(32767 * 10 ** (-20 / 20), rel=0.01)
    assert abs(int(pcm[0])) < 50  # rises: no click
    last = int(np.flatnonzero(pcm)[-1])
    assert abs(int(pcm[last])) < 100  # falls: no click


def test_the_whole_signal_stays_within_200_to_2800_hz() -> None:
    for speed, low, high in ((31, 250, 2750), (63, 300, 2700)):
        PskTransmitter(low, speed, -10)
        PskTransmitter(high, speed, -10)
        for tone in (low - 1, high + 1):
            with pytest.raises(PskError, match="tone_hz"):
                PskTransmitter(tone, speed, -10)
    signal = PskTransmitter(2700, 63, -10)
    signal.add("the quick brown fox 0123456789")
    signal.end()
    pcm = run(signal, 6).astype(np.float64)
    spectrum = np.abs(np.fft.rfft(pcm)) ** 2
    hz = np.fft.rfftfreq(len(pcm), 1 / AUDIO_SAMPLE_RATE)
    outside = spectrum[hz > 2800].sum() / spectrum.sum()
    assert outside < 0.001


@pytest.mark.parametrize(
    ("tone", "speed", "level", "words"),
    [
        ("1000", 31, -10, "tone_hz"),
        (1000, 45, -10, "speed"),
        (1000, True, -10, "speed"),
        (1000, "31", -10, "speed"),
        (1000, 31, 3, "level_db"),
        (1000, 31, float("nan"), "level_db"),
    ],
)
def test_bad_settings_are_refused(tone: Any, speed: Any, level: Any, words: str) -> None:
    with pytest.raises(PskError, match=words):
        PskTransmitter(tone, speed, level)


def test_bad_text_and_overflow_are_refused() -> None:
    signal = PskTransmitter(1000, 31, -10)
    for bad in ("zażółć", "tab\there", "\x07", 5):
        with pytest.raises(PskError):
            signal.add(bad)
    assert signal.add("a\r\nb") == 3  # CR LF is one new line
    with pytest.raises(PskError, match=str(QUEUE_MAX)):
        signal.add("x" * QUEUE_MAX)


def test_text_joins_until_the_tail_begins() -> None:
    signal = PskTransmitter(1000, 31, -10)
    signal.add("AB")
    signal.end()
    while signal.sent < 1:
        signal.frame()
    waited = signal.waiting
    assert signal.add("CD") == waited + 2  # after the end was asked for
    while signal.sent < 4:
        assert not signal.done
        signal.frame()
    with pytest.raises(PskError, match="ending"):
        signal.add("E")  # the tail is being keyed
    while not signal.done:
        signal.frame()
    assert signal.sent == 4


# ---- The server: only a browser, only within its lease


async def start(ws: Any, **fields: Any) -> tuple[str, dict[str, Any]]:
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    answer = await ask(ws, "psk_start", lease=lease, tone_hz=1000, speed=31, **fields)
    return lease, answer


async def events(ws: Any, name: str) -> dict[str, Any]:
    while True:
        message = await ws.receive_json(timeout=30)
        if message.get("event") == name:
            return message  # type: ignore[no-any-return]


async def test_the_page_keys_text_within_its_lease(web: Any) -> None:  # noqa: F811
    system, client, sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    lease, answer = await start(ws, text="cq ")
    assert answer["ok"], answer
    assert (await ask(ws, "psk_start", lease=lease, tone_hz=1000))["error"] == "tx_busy"
    assert (await ask(ws, "rtty_start", lease=lease, mark_hz=2125))["error"] == "tx_busy"
    assert (await ask(ws, "rtty_text", lease=lease, text="X"))["error"] == "invalid_value"
    assert (await ask(ws, "psk_text", lease=lease, text="de SP2EMW"))["ok"]
    assert (await ask(ws, "psk_text", lease=lease, text="ą"))["error"] == "invalid_value"
    assert (await ask(ws, "psk_end", lease=lease))["ok"]
    done = await events(ws, "psk_done")
    assert done["lease"] == lease
    assert done["sent"] == len("cq de SP2EMW")
    pcm = np.concatenate(sink.frames)
    assert demodulate(pcm, 1000, 31) == "cq de SP2EMW"
    assert int(np.max(np.abs(pcm))) <= 32767 * 10 ** (-6 / 20) + 1  # the server's limiter
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    assert not system.ptt_active
    await ws.close()


async def test_releasing_the_lease_stops_the_sound_and_drops_the_queue(web: Any) -> None:  # noqa: F811
    system, client, sink, _ = web
    system.core.ft8_sleep = lambda s: asyncio.sleep(0.05)  # the card's real pace
    ws = await client.ws_connect("/ws", headers=OURS)
    lease, answer = await start(ws, text="a text long enough to be cut off in the middle")
    assert answer["ok"], answer
    await async_wait_for(lambda: len(sink.frames) > 0)
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    played = len(sink.frames)
    await asyncio.sleep(0.3)
    assert len(sink.frames) == played < 100
    assert not sink.is_open
    assert system.core._typed is None
    assert (await ask(ws, "psk_text", lease=lease, text="more"))["error"] == "unknown_lease"
    await ws.close()


async def test_bad_requests_play_nothing(web: Any) -> None:  # noqa: F811
    _, client, sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    assert (await ask(ws, "psk_text", lease=lease, text="a"))["error"] == "invalid_value"
    assert (await ask(ws, "psk_end", lease=lease))["error"] == "invalid_value"
    assert (await ask(ws, "psk_start", lease="nope", tone_hz=1000))["error"] == "unknown_lease"
    for fields in ({"tone_hz": 2790}, {"tone_hz": 1000, "speed": 125}, {"tone_hz": 150}):
        assert (await ask(ws, "psk_start", lease=lease, **fields))["error"] == "invalid_value"
    assert sink.frames == []
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    voice = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="voice"))["lease"]
    refused = await ask(ws, "psk_start", lease=voice, tone_hz=1000)
    assert refused["error"] == "invalid_value"  # a voice lease carries no server signal
    assert (await ask(ws, "tx_release", lease=voice))["ok"]
    assert sink.frames == []
    await ws.close()


async def test_the_cli_cannot_key_psk(web: Any) -> None:  # noqa: F811
    system, _, sink, _ = web
    cli = await system.client()
    lease = (await cli.request("tx_request", dummy_load_confirmed=True))["lease"]
    refused = await cli.request("psk_start", lease=lease, tone_hz=1000)
    assert refused["error"] == "forbidden"
    assert (await cli.request("tx_release", lease=lease))["ok"]
    assert sink.frames == []
    await cli.close()


async def test_a_page_that_goes_silent_ends_the_keying(web: Any) -> None:  # noqa: F811
    system, client, sink, _ = web
    system.core.ft8_sleep = lambda s: asyncio.sleep(0.02)
    ws = await client.ws_connect("/ws", headers=OURS)
    _lease, answer = await start(ws, text="no renewals come")
    assert answer["ok"], answer
    ended = await events(ws, "tx_ended")
    assert ended["reason"] in ("lease_expired", "client_silent")
    await async_wait_for(lambda: not system.ptt_active)
    played = len(sink.frames)
    await asyncio.sleep(0.2)
    assert len(sink.frames) == played
    assert system.core._typed is None
    await ws.close()


async def test_a_generator_error_ends_the_lease(
    web: Any,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    system, client, _sink, _ = web
    calls = [0]
    original = psk_tx.PskTransmitter.frame

    def broken(self: psk_tx.PskTransmitter) -> Any:
        calls[0] += 1
        if calls[0] > 5:
            raise ValueError("a bug in the generator")
        return original(self)

    monkeypatch.setattr(psk_tx.PskTransmitter, "frame", broken)
    ws = await client.ws_connect("/ws", headers=OURS)
    lease, answer = await start(ws, text="cq cq")
    assert answer["ok"], answer
    ended = await events(ws, "tx_ended")
    assert ended["reason"] == "psk_playback_failed"
    await async_wait_for(lambda: not system.ptt_active)
    assert (await ask(ws, "tx_renew", lease=lease))["error"] == "unknown_lease"
    await ws.close()
