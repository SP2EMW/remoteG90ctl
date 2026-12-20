# SPDX-License-Identifier: GPL-3.0-or-later
"""The link's real bytes in the Resources window (server/wire.py)."""

import asyncio
import socket
from typing import Any

import numpy as np
import pytest
from aiohttp.test_utils import TestClient

import remoteg90ctl.server.web as web_module
from remoteg90ctl.server.wire import Wire, WireMeter
from server_helpers import System
from test_sysmon import next_stats
from test_web import OURS, ask, web  # noqa: F401


def test_the_bytes_of_one_connection() -> None:
    with socket.create_server(("127.0.0.1", 0)) as listener:
        client = socket.create_connection(listener.getsockname())
        server, _ = listener.accept()
        with client, server:
            server.sendall(b"x" * 1000)  # before the meter: another request of a proxy
            client.recv(1000, socket.MSG_WAITALL)
            meter = WireMeter(server)
            assert meter.read() == Wire()
            server.sendall(b"x" * 5000)
            client.recv(5000, socket.MSG_WAITALL)
            client.sendall(b"y" * 70)
            server.recv(70, socket.MSG_WAITALL)
            assert meter.read() == Wire(5000, 70)
        assert meter.read() == Wire(5000, 70)  # closed: the last known


def test_no_count_from_the_system() -> None:
    assert WireMeter(None).read() is None
    a, b = socket.socketpair()  # not TCP
    with a, b:
        assert WireMeter(a).read() is None


async def test_a_coarser_level_step_shows_in_the_wire_bytes(
    web: tuple[System, TestClient[Any, Any]],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The message bytes are the same for every step; the link's are not."""
    monkeypatch.setattr(web_module, "INTERVAL_S", 0.05)
    system, client = web
    hub = system.core.waterfall
    assert hub is not None
    noise = np.random.default_rng(1).normal(-90, 5, (40, 1024)).astype(np.float32)
    used: dict[int, tuple[int, int]] = {}
    before = 0
    for step in (1, 8):
        ws = await client.ws_connect("/ws", headers=OURS, compress=15)
        assert ws.compress
        assert (await ask(ws, "waterfall_subscribe", bins=1024, level_step=step))["ok"]
        for line in noise:
            hub.on_line(line)
            await asyncio.sleep(0.002)
        assert (await ask(ws, "system_subscribe"))["ok"]
        await next_stats(ws)
        network = (await next_stats(ws))["network"]
        used[step] = (network["browser"]["waterfall"], network["wire"]["browser"]["sent"])
        # The whole server keeps the bytes of the page closed before.
        assert network["wire"]["server"]["sent"] >= before + used[step][1]
        before = network["wire"]["server"]["sent"]
        await ws.close()
        await asyncio.sleep(0.05)
    assert used[1][1] < used[1][0]
    assert used[8][1] < 0.75 * used[1][1]
