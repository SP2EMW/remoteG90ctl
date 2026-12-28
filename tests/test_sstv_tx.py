# SPDX-License-Identifier: GPL-3.0-or-later
"""SSTV transmission (decisions.md D66): the signal, and the server around it.

The signal is checked by the page's own decoder (the robot36 port in
src/remoteg90ctl/server/static/sstv.js) through ``node``, when it is there
(it is on the CI's runners); the rest needs no browser.
"""

import asyncio
import dataclasses
import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
import pytest

from remoteg90ctl.server.power import watts_to_setting
from remoteg90ctl.server.sstv_tx import (
    MARTIN1,
    MARTIN2,
    MAX_STALL_S,
    MODES,
    PAUSE_S,
    ROBOT36,
    SCOTTIE1,
    SCOTTIE2,
    SstvError,
    SstvMode,
    SstvTransmitter,
    _segments,
    _vis,
    duration_s,
    parse_picture,
    send,
)
from server_helpers import async_wait_for
from test_ft8_tx import FakeTime, web  # noqa: F401  (web is a fixture)
from test_web import OURS, ask

STATIC = Path(__file__).parent.parent / "src" / "remoteg90ctl" / "server" / "static"
BARS = [(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 255)]


def bars(mode: SstvMode) -> npt.NDArray[np.uint8]:
    picture = np.zeros((mode.height, mode.width, 3), np.uint8)
    for x in range(mode.width):
        picture[:, x] = BARS[min(3, 4 * x // mode.width)]
    return picture


def signal_of(mode: SstvMode, lines: int | None = None, rate: int = 48000) -> npt.NDArray[np.int16]:
    signal = SstvTransmitter(mode, bars(mode), -6, sample_rate=rate, lines=lines)
    frames = []
    while not signal.done:
        frames.append(signal.frame(rate // 50))
    return np.concatenate(frames)


# ---- The signal


def test_vis_header_bits_and_even_parity() -> None:
    header = _vis(44)  # Martin 1: 0101100
    assert header[:4] == [(1900.0, 0.3), (1200.0, 0.01), (1900.0, 0.3), (1200.0, 0.03)]
    bits = [1 if f == 1100.0 else 0 for f, _ in header[4:11]]
    assert bits == [0, 0, 1, 1, 0, 1, 0]  # lowest bit first
    assert header[11] == (1100.0, 0.03)  # three ones: the parity bit makes them even
    assert header[-1] == (1200.0, 0.03)
    parity_of_8 = _vis(8)[11][0]  # Robot 36: 0001000, one one
    assert parity_of_8 == 1100.0


@pytest.mark.parametrize(
    ("mode", "seconds"),
    [
        (MARTIN1, 114.3 + 0.91),
        (MARTIN2, 58.1 + 0.91),
        (SCOTTIE1, 109.6 + 0.91),
        (SCOTTIE2, 71.1 + 0.91),
        (ROBOT36, 36.0 + 0.91),
    ],
)
def test_each_mode_lasts_as_its_specification(mode: SstvMode, seconds: float) -> None:
    assert duration_s(mode) == pytest.approx(seconds, abs=0.2)
    assert duration_s(mode) < 180  # the guard's hard limit (AGENTS.md rule 4)


def test_all_tones_lie_within_the_sstv_band() -> None:
    for mode in MODES.values():
        freqs = {f for f, _ in _segments(mode, bars(mode))}
        assert min(freqs) >= 1100
        assert max(freqs) <= 2300


def test_the_signal_has_the_exact_length_and_level() -> None:
    pcm = signal_of(ROBOT36, lines=10)
    expected = sum(s for _, s in _segments(ROBOT36, None, 10)) + 0.05
    nonzero = np.nonzero(pcm)[0]
    assert (nonzero[-1] + 1) / 48000 == pytest.approx(expected, abs=0.001)
    assert np.max(np.abs(pcm)) <= 32767 * 10 ** (-6 / 20) + 1
    assert abs(int(pcm[0])) < 200  # soft start, no click


@pytest.mark.parametrize(
    ("mode", "size", "words"),
    [
        ("PD 120", 320 * 256 * 3, "must be one of"),
        ("Martin 1", 320 * 240 * 3, "320x256"),
        ("Robot 36", 320 * 256 * 3, "320x240"),
        (None, 10, "must be one of"),
    ],
)
def test_bad_pictures_are_refused(mode: Any, size: int, words: str) -> None:
    with pytest.raises(SstvError, match=words):
        parse_picture(mode, bytes(size))


def test_bad_levels_are_refused() -> None:
    for level in (-41, 1, "x", True, float("nan")):
        with pytest.raises(SstvError, match="level_db"):
            SstvTransmitter(ROBOT36, bars(ROBOT36), level)


@pytest.mark.skipif(shutil.which("node") is None, reason="needs node for the page's decoder")
@pytest.mark.parametrize("mode", [MARTIN1, MARTIN2, SCOTTIE1, SCOTTIE2, ROBOT36])
def test_the_pages_decoder_reads_the_picture(mode: SstvMode, tmp_path: Path) -> None:
    pcm = signal_of(mode, lines=16)
    raw = tmp_path / "signal.raw"
    pcm.astype("<i2").tofile(raw)
    script = tmp_path / "decode.mjs"
    script.write_text(
        f"""
import {{ readFileSync }} from "node:fs";
import {{ SstvDecoder }} from "{(STATIC / "sstv.js").as_posix()}";
const b = readFileSync("{raw.as_posix()}");
const pcm = new Int16Array(b.buffer, b.byteOffset, b.length / 2);
const f = new Float32Array(pcm.length + 96000);
for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
const d = new SstvDecoder(48000);
const out = [];
d.onPicture = (p) => out.push({{ mode: p.mode, vis: p.vis, rows: [] }});
d.onLines = (first, rows, w, rgba) => {{
  for (let r = 0; r < rows; r++) out[out.length - 1].rows[first + r] =
    [40, 120, 200, 280].map((x) => Array.from(rgba.slice((r * w + x) * 4, (r * w + x) * 4 + 3)));
}};
d.onEnd = () => {{}};
for (let i = 0; i < f.length; i += 960) d.push(f.subarray(i, i + 960));
console.log(JSON.stringify(out.map((p) => ({{ mode: p.mode, vis: p.vis, row: p.rows[8] }}))));
"""
    )
    node = shutil.which("node")
    assert node is not None
    # Our own script and file, written above: no untrusted input.
    result = subprocess.run(  # noqa: S603
        [node, str(script)], capture_output=True, text=True, timeout=120, check=True
    )
    pictures = json.loads(result.stdout)
    assert len(pictures) == 1
    assert pictures[0]["mode"] == mode.name
    assert pictures[0]["vis"] is True
    for got, want in zip(pictures[0]["row"], BARS, strict=True):
        assert all(abs(g - w) <= 12 for g, w in zip(got, want, strict=True)), (got, want)


# ---- Sending at the card's pace


async def test_send_reports_progress_and_ends() -> None:
    signal = SstvTransmitter(ROBOT36, bars(ROBOT36), -10, lines=20)
    clock = FakeTime(0)
    seconds: list[float] = []
    done = await send(
        signal,
        lambda _pcm: True,
        alive=lambda: True,
        on_progress=seconds.append,
        monotonic=clock,
        sleep=clock.sleep,
    )
    assert done
    assert [int(s) for s in seconds] == [1, 2, 3]


async def test_a_gone_lease_or_a_stuck_card_ends_the_sending() -> None:
    signal = SstvTransmitter(ROBOT36, bars(ROBOT36), -10)
    clock = FakeTime(0)
    fed: list[int] = []

    def feed(pcm: npt.NDArray[np.int16]) -> bool:
        fed.append(len(pcm))
        return len(fed) < 10

    assert not await send(
        signal, feed, alive=lambda: len(fed) < 10, monotonic=clock, sleep=clock.sleep
    )
    assert len(fed) == 10
    stuck = SstvTransmitter(ROBOT36, bars(ROBOT36), -10)
    clock = FakeTime(0)
    assert not await send(
        stuck, lambda _pcm: False, alive=lambda: True, monotonic=clock, sleep=clock.sleep
    )
    assert clock.now == pytest.approx(MAX_STALL_S, abs=0.05)


# ---- The server: only a browser, only within its lease, power and pauses


async def upload(client: Any, mode: SstvMode) -> dict[str, Any]:
    response = await client.post(
        f"/api/sstv/picture?mode={mode.name}", data=bars(mode).tobytes(), headers=OURS
    )
    return await response.json()  # type: ignore[no-any-return]


async def lease_of(ws: Any) -> str:
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    return (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]  # type: ignore[no-any-return]


async def events(ws: Any, name: str) -> dict[str, Any]:
    while True:
        message = await ws.receive_json(timeout=10)
        if message.get("event") == name:
            return message  # type: ignore[no-any-return]


async def renewing(ws: Any, lease: str) -> None:
    """Renews the lease as the page does while a picture goes out (rule 5)."""
    while True:
        await ws.send_json({"v": 2, "id": "renew", "type": "tx_renew", "lease": lease})
        await asyncio.sleep(0.4)


def set_watts(system: Any, watts: int) -> None:
    system.harness.port.radio.rf_power = watts_to_setting(watts)


async def test_the_page_sends_a_picture_within_its_lease(web: Any) -> None:  # noqa: F811
    system, client, sink, _ = web
    set_watts(system, 10)
    picture = await upload(client, ROBOT36)
    assert picture["ok"], picture
    ws = await client.ws_connect("/ws", headers=OURS)
    lease = await lease_of(ws)
    answer = await ask(ws, "sstv_start", lease=lease, picture=picture["picture"])
    assert answer["ok"], answer
    assert answer["mode"] == "Robot 36"
    assert answer["duration_s"] == pytest.approx(36.96, abs=0.1)
    busy = await ask(ws, "sstv_start", lease=lease, picture=picture["picture"])
    assert busy["error"] == "tx_busy"
    renewer = asyncio.create_task(renewing(ws, lease))
    done = await events(ws, "sstv_done")
    renewer.cancel()
    assert done["lease"] == lease
    pcm = np.concatenate(sink.frames)
    assert len(pcm) / 48000 == pytest.approx(36.96, abs=0.2)
    assert int(np.max(np.abs(pcm))) <= 32767 * 10 ** (-6 / 20) + 1  # the server's limiter
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    assert not system.ptt_active
    # The pause: 2 minutes plus the picture's length, from its end (D66).
    again = await upload(client, ROBOT36)
    lease = await lease_of(ws)
    refused = await ask(ws, "sstv_start", lease=lease, picture=again["picture"])
    assert refused["error"] == "too_soon"
    assert refused["wait_s"] == pytest.approx(PAUSE_S + 36.96, abs=2)
    system.core.ft8_monotonic.now += refused["wait_s"]
    assert (await ask(ws, "sstv_start", lease=lease, picture=again["picture"]))["ok"]
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


async def test_power_above_the_installations_limit_is_refused(web: Any) -> None:  # noqa: F811
    """Owner's decision 2026-12-06: safety.max_rf_power_w, else the G90's 20 W."""
    system, client, _, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    # No limit in the configuration: full power (20 W) is allowed.
    set_watts(system, 20)
    picture = await upload(client, ROBOT36)
    lease = await lease_of(ws)
    assert (await ask(ws, "sstv_start", lease=lease, picture=picture["picture"]))["ok"]
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await async_wait_for(lambda: not system.core._sstv_busy())
    system.core._sstv_next_at = 0.0
    config = system.core._config
    system.core._config = dataclasses.replace(
        config, safety=dataclasses.replace(config.safety, max_rf_power_w=12.0)
    )
    set_watts(system, 12)
    picture = await upload(client, ROBOT36)
    lease = await lease_of(ws)
    set_watts(system, 13)  # turned up on the radio after the lease was granted (D44)
    refused = await ask(ws, "sstv_start", lease=lease, picture=picture["picture"])
    assert refused["error"] == "power_too_high"
    assert "at most 12 W" in refused["message"]
    assert "10 W recommended" in refused["message"]
    set_watts(system, 12)
    assert (await ask(ws, "sstv_start", lease=lease, picture=picture["picture"]))["ok"]
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


async def test_releasing_the_lease_stops_the_picture(web: Any) -> None:  # noqa: F811
    system, client, sink, _ = web
    set_watts(system, 10)
    system.core.ft8_sleep = lambda s: asyncio.sleep(0.05)  # the card's real pace
    picture = await upload(client, MARTIN1)
    ws = await client.ws_connect("/ws", headers=OURS)
    lease = await lease_of(ws)
    assert (await ask(ws, "sstv_start", lease=lease, picture=picture["picture"]))["ok"]
    await async_wait_for(lambda: len(sink.frames) > 0)
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    played = len(sink.frames)
    await asyncio.sleep(0.3)
    assert len(sink.frames) == played < 200
    assert not sink.is_open
    await async_wait_for(lambda: not system.core._sstv_busy())
    # The pause counts from the end, also of a cut picture.
    assert system.core._sstv_next_at > system.core.ft8_monotonic() + PAUSE_S - 1
    await ws.close()


async def test_a_picture_only_once_only_from_a_page(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    set_watts(system, 10)
    ws = await client.ws_connect("/ws", headers=OURS)
    lease = await lease_of(ws)
    assert (await ask(ws, "sstv_start", lease=lease, picture="nope"))["error"] == "invalid_value"
    bad = await client.post("/api/sstv/picture?mode=Robot 36", data=b"x" * 10, headers=OURS)
    assert (await bad.json())["error"] == "invalid_value"
    big = await client.post("/api/sstv/picture?mode=Martin 1", data=b"x" * 300_000, headers=OURS)
    assert (await big.json())["error"] == "invalid_value"
    picture = await upload(client, ROBOT36)
    assert (await ask(ws, "sstv_start", lease="nope", picture=picture["picture"]))[
        "error"
    ] == "unknown_lease"
    ft8 = {"mode": "FT4", "message": "CQ SP1ABC JO82", "tone_hz": 1000, "start_ms": 0}
    assert (await ask(ws, "sstv_start", lease=lease, picture=picture["picture"]))["ok"]
    assert (await ask(ws, "ft8_transmit", lease=lease, **ft8))["error"] == "tx_busy"
    assert (await ask(ws, "psk_start", lease=lease, tone_hz=1000))["error"] == "tx_busy"
    assert (await ask(ws, "rtty_start", lease=lease, mark_hz=2125))["error"] == "tx_busy"
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await async_wait_for(lambda: not system.core._sstv_busy())
    lease = await lease_of(ws)
    again = await ask(ws, "sstv_start", lease=lease, picture=picture["picture"])
    assert again["error"] == "invalid_value"  # taken by the first start
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    cli = await system.client()
    cli_lease = (await cli.request("tx_request", dummy_load_confirmed=True))["lease"]
    refused = await cli.request("sstv_start", lease=cli_lease, picture=picture["picture"])
    assert refused["error"] == "forbidden"
    assert (await cli.request("tx_release", lease=cli_lease))["ok"]
    await cli.close()
    await ws.close()


async def test_the_server_stamps_the_callsign_on_every_picture(web: Any) -> None:  # noqa: F811
    """Whatever the page drew (D66; server review 2026-12-18, S8)."""
    system, client, _sink, _ = web
    await upload(client, ROBOT36)
    ((_, _, picture),) = (system.core._sstv_pictures or {}).values()
    assert picture[2, ROBOT36.width - 3].tolist() == [0, 0, 0]  # the stamp's box
    assert (picture[:30, ROBOT36.width - 100 :] == 255).all(axis=2).any()
