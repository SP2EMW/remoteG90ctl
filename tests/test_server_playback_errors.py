# SPDX-License-Identifier: GPL-3.0-or-later
"""Failures while the server makes or plays a signal (server review 2026-12-18).

S3: an exception in a playback task ends the lease at once, rather than leave
the radio keyed without sound until the operator watchdog or the hard limit.
S4: a sound card that fails to open with any exception refuses the lease as
audio_unavailable, and the page keeps getting answers.
"""

import asyncio
import threading
from collections.abc import Callable
from typing import Any

import numpy as np
import pytest
from aiohttp.test_utils import TestClient

from remoteg90ctl.server import rtty_tx
from server_helpers import System, async_wait_for
from test_ft8_tx import CYCLE, FakeSink, web  # noqa: F401  (pytest fixture)
from test_web import OURS, ask

Web = tuple[System, TestClient[Any, Any], FakeSink, Callable[[bool | None], None]]


async def _next_event(ws: Any, name: str, timeout: float = 5) -> dict[str, Any]:
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while True:
        message = await ws.receive(timeout=max(0.01, end - loop.time()))
        if message.type.name == "TEXT":
            data: dict[str, Any] = message.json()
            if data.get("event") == name:
                return data


async def test_an_rtty_generator_error_ends_the_lease(
    web: Web,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    system, client, _sink, _ = web
    calls = [0]
    original = rtty_tx.RttyTransmitter.frame

    def broken(self: rtty_tx.RttyTransmitter) -> Any:
        calls[0] += 1
        if calls[0] > 5:
            raise ValueError("a bug in the generator")
        return original(self)

    monkeypatch.setattr(rtty_tx.RttyTransmitter, "frame", broken)
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="L-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    assert (await ask(ws, "rtty_start", lease=lease, mark_hz=2125, text="CQ CQ"))["ok"]
    ended = await _next_event(ws, "tx_ended")
    assert ended["reason"] == "rtty_playback_failed"
    await async_wait_for(lambda: not system.ptt_active)
    assert (await ask(ws, "tx_renew", lease=lease))["error"] == "unknown_lease"
    await ws.close()


@pytest.mark.parametrize("kind", ["ft8", "js8"])
async def test_an_ft8_or_js8_playback_error_ends_the_lease(
    web: Web,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
) -> None:
    system, client, _sink, _ = web

    async def broken(*_a: Any, **_k: Any) -> bool:
        raise ValueError("a bug in the generator")

    monkeypatch.setattr("remoteg90ctl.server.core.play", broken)
    fields: dict[str, Any] = {"tone_hz": 1000, "level_db": -10, "start_ms": CYCLE}
    if kind == "ft8":
        fields |= {"mode": "FT8", "message": "CQ SP1ABC JO82"}
    else:
        fields |= {"submode": "Normal", "frame": "SP2EMWjo93ab", "flags": 3}
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    await ws.send_json({"v": 2, "id": 7000, "type": f"{kind}_transmit", "lease": lease, **fields})
    ended = await _next_event(ws, "tx_ended")
    assert ended["reason"] == f"{kind}_playback_failed"
    await async_wait_for(lambda: not system.ptt_active)
    await ws.close()


@pytest.mark.parametrize("name", ["make_signal", "js8_make_signal"])
async def test_a_signal_is_made_off_the_event_loop(
    web: Web,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    name: str,
) -> None:
    """Server review S10: it takes long enough to hold renewals back."""
    from remoteg90ctl.server import core  # noqa: PLC0415

    _system, client, _sink, _ = web
    original = getattr(core, name)
    threads: list[bool] = []

    def noted(*args: Any) -> Any:
        threads.append(threading.current_thread() is threading.main_thread())
        return original(*args)

    monkeypatch.setattr(core, name, noted)
    fields: dict[str, Any] = {"tone_hz": 1000, "level_db": -10, "start_ms": CYCLE}
    if name == "make_signal":
        fields |= {"mode": "FT8", "message": "CQ SP1ABC JO82"}
    else:
        fields |= {"submode": "Normal", "frame": "SP2EMWjo93ab", "flags": 3}
    kind = "ft8_transmit" if name == "make_signal" else "js8_transmit"
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    assert (await ask(ws, kind, lease=lease, **fields))["ok"]
    assert threads == [False]
    await ws.close()


async def test_an_sstv_generator_error_ends_the_lease(
    web: Web,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from test_sstv_tx import ROBOT36, upload  # noqa: PLC0415

    system, client, _sink, _ = web

    async def broken(*_a: Any, **_k: Any) -> bool:
        raise ValueError("a bug in the generator")

    monkeypatch.setattr("remoteg90ctl.server.core.send", broken)
    picture = await upload(client, ROBOT36)
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    assert (await ask(ws, "sstv_start", lease=lease, picture=picture["picture"]))["ok"]
    ended = await _next_event(ws, "tx_ended")
    assert ended["reason"] == "sstv_playback_failed"
    await async_wait_for(lambda: not system.ptt_active)
    await ws.close()


async def test_a_card_that_fails_with_any_error_refuses_the_lease(web: Web) -> None:  # noqa: F811
    system, client, _sink, _ = web

    class FakePortAudioError(Exception):
        """sounddevice.PortAudioError is a plain Exception, not an OSError."""

    class BadSink:
        def open(self) -> None:
            raise FakePortAudioError("device unavailable")

        def write(self, pcm: np.ndarray[Any, Any]) -> None: ...

        def close(self) -> None: ...

    assert system.core.tx_audio is not None
    system.core.tx_audio._sink_factory = lambda _c: BadSink()
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    answer = await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital")
    assert answer["error"] == "audio_unavailable", answer
    await async_wait_for(lambda: not system.ptt_active)
    assert (await ask(ws, "get_frequency"))["ok"]  # the page still gets answers
    await ws.close()
