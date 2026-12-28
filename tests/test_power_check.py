# SPDX-License-Identifier: GPL-3.0-or-later
"""The power set on the radio itself against safety.max_rf_power_w (decisions.md D44).

On the simulator: a browser's transmission and an antenna tuning are refused
above the limit or without a reading, and a transmission ends when the power is
turned up.
"""

import asyncio
import contextlib
import dataclasses
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest

from guard_helpers import make_config
from remoteg90ctl.server import core
from remoteg90ctl.server.cat import CatError
from remoteg90ctl.server.power import watts_to_setting
from server_helpers import async_wait_for, running_system
from test_ft8_tx import web  # noqa: F401  (web is a fixture)
from test_sstv_tx import events, lease_of, set_watts
from test_web import OURS, ask

LIMIT_W = 5.0


@pytest.fixture(autouse=True)
def no_watch(monkeypatch: pytest.MonkeyPatch) -> None:
    """The one-second watch sleeps through a test; the tests that need it start it."""
    monkeypatch.setattr(core, "POWER_INTERVAL_S", 3600.0)


@contextlib.asynccontextmanager
async def watching(system: Any) -> AsyncIterator[None]:
    system.core.power_interval_s = 0.05
    watch = asyncio.create_task(system.core._watch_power())
    try:
        yield
    finally:
        watch.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await watch


def limit(system: Any, watts: float | None = LIMIT_W) -> None:
    config = system.core._config
    system.core._config = dataclasses.replace(
        config, safety=dataclasses.replace(config.safety, max_rf_power_w=watts)
    )


def known(system: Any, watts: int, age_s: float = 0.0) -> None:
    """The last reading of the power setting, as the one-second watch leaves it."""
    system.core._power_setting_read = (watts_to_setting(watts), time.monotonic() - age_s)


def count_reads(system: Any, monkeypatch: pytest.MonkeyPatch, *, fail: bool = False) -> list[int]:
    reads: list[int] = []
    real = system.core.cat.get_rf_power

    async def get() -> tuple[int, str]:
        reads.append(1)
        if fail:
            raise CatError("radio_timeout", "no answer from the radio")
        return await real()  # type: ignore[no-any-return]

    monkeypatch.setattr(system.core.cat, "get_rf_power", get)
    return reads


async def page(client: Any) -> Any:
    """A page in U-D."""
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    return ws


async def request_tx(ws: Any) -> dict[str, Any]:
    answer: dict[str, Any] = await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital")
    return answer


async def test_above_the_limit_nothing_is_keyed(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    limit(system)
    set_watts(system, 6)
    ws = await page(client)
    refused = await request_tx(ws)
    assert refused["error"] == "power_too_high"
    assert "set to 6 W" in refused["message"]
    assert "is 5 W" in refused["message"]
    assert not system.ptt_active
    assert system.harness.tx_events("tx_start") == []
    # Rule 18: refused, not turned down.
    assert system.harness.port.radio.rf_power == watts_to_setting(6)
    # Turned down on the radio: at the limit it transmits, although the last
    # reading was above it.
    set_watts(system, 5)
    granted = await request_tx(ws)
    assert granted["ok"], granted
    assert (await ask(ws, "tx_release", lease=granted["lease"]))["ok"]
    await ws.close()


async def test_without_a_limit_nothing_is_checked(web: Any, monkeypatch: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    set_watts(system, 20)
    ws = await page(client)
    reads = count_reads(system, monkeypatch, fail=True)
    granted = await request_tx(ws)
    assert granted["ok"], granted
    assert reads == []
    assert (await ask(ws, "tx_release", lease=granted["lease"]))["ok"]
    await ws.close()


@pytest.mark.parametrize(("age_s", "expected"), [(0.0, 0), (2.0, 0), (4.0, 1), (None, 1)])
async def test_a_fresh_reading_is_enough_and_an_old_one_is_read_again(
    web: Any,  # noqa: F811
    monkeypatch: Any,
    age_s: float | None,
    expected: int,
) -> None:
    """Nothing delays PTT while the one-second watch works."""
    system, client, _, _ = web
    limit(system)
    set_watts(system, 5)
    ws = await page(client)
    reads = count_reads(system, monkeypatch)
    if age_s is None:
        system.core._power_setting_read = None
    else:
        known(system, 5, age_s)
    granted = await request_tx(ws)
    assert granted["ok"], granted
    assert len(reads) == expected
    assert (await ask(ws, "tx_release", lease=granted["lease"]))["ok"]
    await ws.close()


@pytest.mark.parametrize("request_type", ["tx_request", "atu_tune"])
async def test_a_power_that_cannot_be_read_is_not_transmitted_with(
    web: Any,  # noqa: F811
    monkeypatch: Any,
    request_type: str,
) -> None:
    system, client, _, _ = web
    limit(system)
    set_watts(system, 5)
    ws = await page(client)
    count_reads(system, monkeypatch, fail=True)
    known(system, 5, age_s=10.0)
    refused = await (request_tx(ws) if request_type == "tx_request" else ask(ws, "atu_tune"))
    assert refused["error"] == "radio_timeout"
    assert "could not be read" in refused["message"]
    assert not system.ptt_active
    assert system.harness.port.radio.tunings == 0
    assert not system.core.transmitting
    await ws.close()


async def test_no_antenna_tuning_above_the_limit(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    limit(system)
    set_watts(system, 6)
    ws = await page(client)
    assert (await ask(ws, "atu_tune"))["error"] == "power_too_high"
    assert system.harness.port.radio.tunings == 0
    assert not system.core.transmitting
    set_watts(system, 5)
    assert (await ask(ws, "atu_tune"))["ok"]
    assert system.harness.port.radio.tunings == 1
    await ws.close()


async def test_turning_the_power_up_ends_the_transmission(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    limit(system)
    set_watts(system, 5)
    ws = await client.ws_connect("/ws", headers=OURS)
    lease = await lease_of(ws)
    assert system.ptt_active
    async with watching(system):
        set_watts(system, 8)
        ended = await events(ws, "tx_ended")
    assert ended["lease"] == lease
    assert ended["reason"] == "power_too_high"
    assert "set to 8 W" in ended["message"]
    await async_wait_for(lambda: not system.ptt_active)
    assert (await request_tx(ws))["error"] == "power_too_high"
    await ws.close()


async def test_at_the_limit_the_transmission_goes_on(
    web: Any,  # noqa: F811
    monkeypatch: Any,
) -> None:
    system, client, _, _ = web
    limit(system)
    set_watts(system, 5)
    ws = await client.ws_connect("/ws", headers=OURS)
    lease = await lease_of(ws)
    reads = count_reads(system, monkeypatch)
    async with watching(system):
        while len(reads) < 5:
            assert (await ask(ws, "tx_renew", lease=lease))["ok"]
            await asyncio.sleep(0.02)
    assert system.ptt_active
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


async def test_the_watch_spares_the_reading_before_ptt(
    web: Any,  # noqa: F811
    monkeypatch: Any,
) -> None:
    system, client, _, _ = web
    limit(system)
    set_watts(system, 5)
    ws = await page(client)
    reads = count_reads(system, monkeypatch)
    async with watching(system):
        await async_wait_for(lambda: len(reads) >= 2)  # so the first one is done
    reads.clear()
    granted = await request_tx(ws)
    assert granted["ok"], granted
    assert reads == []
    assert (await ask(ws, "tx_release", lease=granted["lease"]))["ok"]
    await ws.close()


async def test_turned_up_while_starting_the_refusal_says_why(
    web: Any,  # noqa: F811
    monkeypatch: Any,
) -> None:
    """The watch reads the higher power between the guard's grant and the answer."""
    system, client, _, _ = web
    limit(system)
    set_watts(system, 5)
    ws = await page(client)
    real = system.core._web_target_check

    async def check(session: Any, request: Any) -> Any:
        if system.core._tx is not None:  # the check after the grant
            await system.core._end_above_the_limit(watts_to_setting(8))
        return await real(session, request)

    monkeypatch.setattr(system.core, "_web_target_check", check)
    refused = await request_tx(ws)
    assert refused["error"] == "power_too_high"
    assert "set to 8 W" in refused["message"]
    assert not system.ptt_active
    await ws.close()


async def test_the_cli_test_into_a_dummy_load_is_not_covered(tmp_path: Path) -> None:
    async with running_system(make_config(tmp_path, max_rf_power_w=5)) as system:
        client = await system.client()
        lease = (await client.request("tx_request", dummy_load_confirmed=True))["lease"]
        async with watching(system):
            await async_wait_for(lambda: system.core.rf_active)
        assert system.ptt_active
        assert (await client.request("atu_tune"))["error"] == "tx_busy"
        assert (await client.request("tx_release", lease=lease))["ok"]
        # A tuning is refused from every client.
        assert (await client.request("atu_tune"))["error"] == "power_too_high"
        await client.close()
