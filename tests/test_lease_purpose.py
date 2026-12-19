# SPDX-License-Identifier: GPL-3.0-or-later
"""What a browser's lease is for (server review 2026-12-18, S9; owner's decision).

A voice lease takes the page's audio and nothing the server makes; a digital
lease takes only the signals the server makes (FT8/FT4, JS8, RTTY, SSTV), so
the voice path cannot carry a ready-made FT8 signal past the clock and tone
checks of D53.
"""

import asyncio
from typing import Any

import numpy as np

from remoteg90ctl.server.audio_service import FRAME_TX_AUDIO
from remoteg90ctl.server.audio_service import HEADER as TX_HEADER
from server_helpers import async_wait_for
from test_ft8_tx import FT4, web  # noqa: F401  (pytest fixture)
from test_web import OURS, ask


def _loud_frames(count: int) -> list[bytes]:
    tone = (np.sin(np.arange(960) * 2 * np.pi * 1500 / 48000) * 20000).astype("<i2")
    header = TX_HEADER.pack(FRAME_TX_AUDIO, 0, 960, 1)
    return [header + tone.tobytes()] * count


async def test_a_browser_lease_needs_a_purpose(web: Any) -> None:  # noqa: F811
    _system, client, _sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    for purpose in (None, "", "data", 1):
        fields = {} if purpose is None else {"purpose": purpose}
        answer = await ask(ws, "tx_request", antenna_confirmed=True, **fields)
        assert answer["error"] in ("invalid_value", "bad_request"), (purpose, answer)
    await ws.close()


async def test_a_digital_lease_does_not_take_the_pages_audio(web: Any) -> None:  # noqa: F811
    _system, client, sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    for frame in _loud_frames(20):
        await ws.send_bytes(frame)
    # As long as the voice below needs to reach the card and more (final review
    # 2026-12-19, R4: checked at once, the card was empty with any lease).
    for _ in range(4):
        await asyncio.sleep(0.2)
        assert (await ask(ws, "tx_renew", lease=lease))["ok"]
    assert sink.frames == []
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


async def test_a_voice_lease_takes_the_pages_audio(web: Any) -> None:  # noqa: F811
    _system, client, sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="voice"))["lease"]
    for frame in _loud_frames(20):
        await ws.send_bytes(frame)
    assert (await ask(ws, "tx_renew", lease=lease))["ok"]
    await async_wait_for(lambda: len(sink.frames) > 0)
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


async def test_a_voice_lease_does_not_take_the_servers_signals(web: Any) -> None:  # noqa: F811
    _system, client, sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="voice"))["lease"]
    refused = await ask(ws, "ft8_transmit", lease=lease, **FT4)
    assert refused["error"] == "invalid_value"
    assert "for voice" in refused["message"]
    rtty = await ask(ws, "rtty_start", lease=lease, mark_hz=2125, text="CQ")
    assert rtty["error"] == "invalid_value"
    assert sink.frames == []
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()
