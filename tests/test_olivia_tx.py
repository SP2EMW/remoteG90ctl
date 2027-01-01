# SPDX-License-Identifier: GPL-3.0-or-later
"""Olivia 8/250 transmission (decisions.md D78): the signal, the server's rules.

The signal is read back by a small demodulator written here, and by the page's
own decoder (static/olivia.js) through ``node``, when it is there (it is on the
CI's runners): that one reads real stations. The failure paths: the lease
ending in the middle (the sound stops, the queue goes), a client that is not a
browser, bad text, tones and settings, a generator error.
"""

import asyncio
import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
import pytest

from remoteg90ctl.audio.source import AUDIO_SAMPLE_RATE
from remoteg90ctl.server import olivia_tx
from remoteg90ctl.server.olivia_tx import QUEUE_MAX, OliviaError, OliviaTransmitter
from server_helpers import async_wait_for
from test_ft8_tx import web  # noqa: F401  (web is a fixture)
from test_web import OURS, ask

STATIC = Path(__file__).parent.parent / "src" / "remoteg90ctl" / "server" / "static"
SYMBOL = 1536  # samples at 48 kHz: 32 ms
BLOCK_S = 2.048
KEY = [(0xE257E6D0291574EC >> i) & 1 for i in range(64)]


def demodulate(pcm: npt.NDArray[np.int16], tone_hz: float, *, reverse: bool = False) -> str:
    """Text from the audio: each symbol's strongest tone, then the best of 128 codes."""
    x = pcm.astype(np.float64)
    shape = np.hanning(2 * SYMBOL)
    t = np.arange(2 * SYMBOL) / AUDIO_SAMPLE_RATE
    waves = [
        shape * np.exp(-2j * np.pi * (tone_hz + (k - 3.5) * 31.25) * t)
        for k in (range(7, -1, -1) if reverse else range(8))
    ]
    symbols = []
    for at in range(0, len(x) - 2 * SYMBOL + 1, SYMBOL):
        tone = int(np.argmax([abs(np.dot(x[at : at + 2 * SYMBOL], wave)) for wave in waves]))
        symbols.append(tone ^ (tone >> 1) ^ (tone >> 2))
    text = ""
    for block in range(len(symbols) // 64):
        for char in range(3):
            bits = [symbols[64 * block + i] >> ((char + i) % 3) & 1 for i in range(64)]
            signs = [1 - 2 * (bit ^ KEY[(13 * char + i) % 64]) for i, bit in enumerate(bits)]
            sums = [
                sum(s * (-1) ** ((n & i).bit_count() + n.bit_count()) for i, s in enumerate(signs))
                for n in range(64)
            ]
            low = int(np.argmax(np.abs(sums)))
            text += chr(low + (64 if sums[low] < 0 else 0))
    return text.replace("\0", "").replace("\r\n", "\n")


def run(signal: OliviaTransmitter, seconds: float) -> npt.NDArray[np.int16]:
    return np.concatenate([signal.frame() for _ in range(round(seconds * 50))])


def whole(signal: OliviaTransmitter) -> npt.NDArray[np.int16]:
    frames = []
    while not signal.done:
        frames.append(signal.frame())
        assert len(frames) < 50 * 200
    return np.concatenate(frames)


@pytest.mark.parametrize("reverse", [False, True])
def test_the_signal_reads_back(reverse: bool) -> None:
    text = "cq cq de SP0TEST pse k\nUR 599 = 73 + {test} ~"
    signal = OliviaTransmitter(1000, reverse, -10)
    signal.add(text)
    signal.end()
    pcm = whole(signal)
    assert signal.sent == len(text)
    assert demodulate(pcm, 1000, reverse=reverse) == text
    # 47 codes (a new line is two) in 16 blocks, and the last tone's fall.
    codes = len(text) + 1
    assert len(pcm) / AUDIO_SAMPLE_RATE == pytest.approx(-(-codes // 3) * BLOCK_S + 0.032, abs=0.02)


@pytest.mark.skipif(shutil.which("node") is None, reason="needs node for the page's decoder")
def test_the_pages_decoder_reads_the_signal(tmp_path: Path) -> None:
    text = "cq de SP0TEST SP0TEST\n{Hello} 599 ~ k"
    signal = OliviaTransmitter(1510, False, -10)
    signal.add(text)
    signal.end()
    silence = np.zeros(AUDIO_SAMPLE_RATE, dtype=np.int16)
    pcm = np.concatenate([silence, whole(signal), silence])
    (tmp_path / "audio.f32").write_bytes((pcm / 32768).astype("<f4").tobytes())
    script = tmp_path / "decode.mjs"
    script.write_text(
        f"""
import {{ readFileSync }} from "node:fs";
import {{ OliviaDecoder }} from {json.dumps((STATIC / "olivia.js").as_uri())};
const raw = readFileSync({json.dumps(str(tmp_path / "audio.f32"))});
const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
const decoder = new OliviaDecoder({AUDIO_SAMPLE_RATE});
let text = "";
decoder.onText = (t) => (text += t);
for (let i = 0; i < samples.length; i += 960) decoder.push(samples.slice(i, i + 960));
console.log(JSON.stringify(text));
"""
    )
    node = shutil.which("node")
    assert node is not None
    done = subprocess.run(  # noqa: S603
        [node, str(script)], capture_output=True, text=True, timeout=120, check=True
    )
    assert json.loads(done.stdout) == text


def test_idle_blocks_print_nothing_until_the_end_is_asked() -> None:
    signal = OliviaTransmitter(1500, False, -10)
    signal.add("ab")
    pcm = run(signal, 3 * BLOCK_S + 0.1)
    assert not signal.done
    assert signal.sent == 2
    assert demodulate(pcm, 1500) == "ab"
    assert np.max(np.abs(pcm[-AUDIO_SAMPLE_RATE // 2 :])) > 1000  # still a signal
    signal.end()
    run(signal, BLOCK_S)
    assert signal.done
    assert not np.any(signal.frame())  # silence after the end


def test_level_and_soft_start_and_end() -> None:
    signal = OliviaTransmitter(1000, False, -20)
    signal.add("x")
    signal.end()
    pcm = whole(signal)
    peak = int(np.max(np.abs(pcm)))
    assert 0.9 * 3276.7 < peak <= 3277  # two tones in turn never add up above the level
    assert abs(int(pcm[0])) < 50  # rises: no click
    assert abs(int(pcm[int(np.flatnonzero(pcm)[-1])])) < 50  # falls: no click


def test_the_whole_signal_stays_within_200_to_2800_hz() -> None:
    for tone in (349, 2651):
        with pytest.raises(OliviaError, match="tone_hz"):
            OliviaTransmitter(tone, False, -10)
    for tone in (350, 2650):
        signal = OliviaTransmitter(tone, False, -10)
        signal.add("the quick brown fox 0123456789")
        signal.end()
        pcm = whole(signal).astype(np.float64)
        spectrum = np.abs(np.fft.rfft(pcm)) ** 2
        hz = np.fft.rfftfreq(len(pcm), 1 / AUDIO_SAMPLE_RATE)
        outside = spectrum[(hz < 200) | (hz > 2800)].sum() / spectrum.sum()
        assert outside < 0.001


@pytest.mark.parametrize(
    ("tone", "reverse", "level", "words"),
    [
        ("1000", False, -10, "tone_hz"),
        (True, False, -10, "tone_hz"),
        (float("nan"), False, -10, "tone_hz"),
        (1000, 1, -10, "reverse"),
        (1000, False, 3, "level_db"),
        (1000, False, float("nan"), "level_db"),
    ],
)
def test_bad_settings_are_refused(tone: Any, reverse: Any, level: Any, words: str) -> None:
    with pytest.raises(OliviaError, match=words):
        OliviaTransmitter(tone, reverse, level)


def test_bad_text_and_overflow_are_refused() -> None:
    signal = OliviaTransmitter(1000, False, -10)
    for bad in ("zażółć", "tab\there", "\x07", 5):
        with pytest.raises(OliviaError):
            signal.add(bad)
    assert signal.add("a\r\nb") == 3  # CR LF is one new line
    with pytest.raises(OliviaError, match=str(QUEUE_MAX)):
        signal.add("x" * QUEUE_MAX)


def test_text_joins_until_the_last_block_is_out() -> None:
    signal = OliviaTransmitter(1000, False, -10)
    signal.add("ABC")
    signal.end()
    run(signal, 1)
    assert signal.sent == 0  # a character is out with its block
    assert signal.add("DE") == 2  # after the end was asked for
    while signal.sent < 5:
        assert not signal.done
        signal.frame()
    with pytest.raises(OliviaError, match="ending"):
        signal.add("F")
    whole(signal)
    assert signal.sent == 5


# ---- The server: only a browser, only within its lease


async def start(ws: Any, **fields: Any) -> tuple[str, dict[str, Any]]:
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    answer = await ask(ws, "olivia_start", lease=lease, tone_hz=1000, **fields)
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
    assert (await ask(ws, "olivia_start", lease=lease, tone_hz=1000))["error"] == "tx_busy"
    assert (await ask(ws, "rtty_start", lease=lease, mark_hz=2125))["error"] == "tx_busy"
    assert (await ask(ws, "rtty_text", lease=lease, text="X"))["error"] == "invalid_value"
    assert (await ask(ws, "olivia_text", lease=lease, text="de SP2EMW"))["ok"]
    assert (await ask(ws, "olivia_text", lease=lease, text="ą"))["error"] == "invalid_value"
    assert (await ask(ws, "olivia_end", lease=lease))["ok"]
    done = await events(ws, "olivia_done")
    assert done["lease"] == lease
    assert done["sent"] == len("cq de SP2EMW")
    pcm = np.concatenate(sink.frames)
    assert demodulate(pcm, 1000) == "cq de SP2EMW"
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
    assert (await ask(ws, "olivia_text", lease=lease, text="more"))["error"] == "unknown_lease"
    await ws.close()


async def test_bad_requests_play_nothing(web: Any) -> None:  # noqa: F811
    _, client, sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    assert (await ask(ws, "olivia_text", lease=lease, text="a"))["error"] == "invalid_value"
    assert (await ask(ws, "olivia_end", lease=lease))["error"] == "invalid_value"
    assert (await ask(ws, "olivia_start", lease="nope", tone_hz=1000))["error"] == "unknown_lease"
    for fields in ({"tone_hz": 2651}, {"tone_hz": 1000, "reverse": 1}, {"tone_hz": 349}):
        assert (await ask(ws, "olivia_start", lease=lease, **fields))["error"] == "invalid_value"
    assert sink.frames == []
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    voice = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="voice"))["lease"]
    refused = await ask(ws, "olivia_start", lease=voice, tone_hz=1000)
    assert refused["error"] == "invalid_value"  # a voice lease carries no server signal
    assert (await ask(ws, "tx_release", lease=voice))["ok"]
    assert sink.frames == []
    await ws.close()


async def test_the_cli_cannot_key_olivia(web: Any) -> None:  # noqa: F811
    system, _, sink, _ = web
    cli = await system.client()
    lease = (await cli.request("tx_request", dummy_load_confirmed=True))["lease"]
    refused = await cli.request("olivia_start", lease=lease, tone_hz=1000)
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
    original = olivia_tx.OliviaTransmitter.frame

    def broken(self: olivia_tx.OliviaTransmitter) -> Any:
        calls[0] += 1
        if calls[0] > 5:
            raise ValueError("a bug in the generator")
        return original(self)

    monkeypatch.setattr(olivia_tx.OliviaTransmitter, "frame", broken)
    ws = await client.ws_connect("/ws", headers=OURS)
    lease, answer = await start(ws, text="cq cq")
    assert answer["ok"], answer
    ended = await events(ws, "tx_ended")
    assert ended["reason"] == "olivia_playback_failed"
    await async_wait_for(lambda: not system.ptt_active)
    assert (await ask(ws, "tx_renew", lease=lease))["error"] == "unknown_lease"
    await ws.close()
