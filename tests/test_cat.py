# SPDX-License-Identifier: GPL-3.0-or-later
"""CAT transactions against a fake guard: reply matching and late replies."""

import asyncio
from typing import Any, cast

import pytest

from remoteg90ctl.civ import REPLY_OK, Command, Frame, Mode, encode_frequency
from remoteg90ctl.server.cat import SILENT_AFTER, STALE_DRAIN_S, Cat, CatError
from remoteg90ctl.server.guard_client import GuardClient

RADIO = 0x88
CTRL = 0xE0


class FakeGuard:
    """Accepts every frame; the test decides what the radio answers and when."""

    def __init__(self) -> None:
        self.sent: list[str] = []

    async def request(self, kind: str, **fields: Any) -> dict[str, Any]:
        self.sent.append(str(fields["frame"]))
        return {"ok": True}


def reply(hz: int) -> str:
    frame = Frame(CTRL, RADIO, Command.READ_FREQUENCY, encode_frequency(hz))
    return frame.to_bytes().hex()


def make_cat(guard: FakeGuard) -> Cat:
    return Cat(
        cast(GuardClient, guard),
        radio_address=RADIO,
        controller_address=CTRL,
        reply_timeout_s=0.2,
    )


async def test_reply_is_matched() -> None:
    guard = FakeGuard()
    cat = make_cat(guard)
    task = asyncio.create_task(cat.get_frequency())
    await asyncio.sleep(0.05)
    cat.on_civ_rx(Frame(0x00, RADIO, Command.TRANSCEIVE_FREQUENCY, b"\x00" * 5).to_bytes().hex())
    cat.on_civ_rx(reply(7_074_000))
    assert await task == 7_074_000


async def test_late_reply_is_not_taken_for_the_next_answer() -> None:
    guard = FakeGuard()
    cat = make_cat(guard)
    with pytest.raises(CatError) as info:
        await cat.get_frequency()
    assert info.value.code == "radio_timeout"

    task = asyncio.create_task(cat.get_frequency())
    await asyncio.sleep(0.05)
    cat.on_civ_rx(reply(3_500_000))  # the late answer to the first question
    await asyncio.sleep(STALE_DRAIN_S)
    cat.on_civ_rx(reply(14_074_000))  # the real answer
    assert await task == 14_074_000
    assert len(guard.sent) == 2


async def test_ng_reply() -> None:
    guard = FakeGuard()
    cat = make_cat(guard)
    task = asyncio.create_task(cat.set_frequency(7_074_000))
    await asyncio.sleep(0.05)
    cat.on_civ_rx(Frame(CTRL, RADIO, 0xFA).to_bytes().hex())
    with pytest.raises(CatError) as info:
        await task
    assert info.value.code == "radio_rejected"


async def test_set_mode_keeps_the_filter_reported_by_the_radio() -> None:
    """The G90 refuses a mode without the filter byte (firmware 1.81)."""
    guard = FakeGuard()
    cat = make_cat(guard)
    task = asyncio.create_task(cat.set_mode(Mode.LSB))
    await asyncio.sleep(0.05)
    cat.on_civ_rx(Frame(CTRL, RADIO, Command.READ_MODE, b"\x01\x02").to_bytes().hex())
    await asyncio.sleep(0.05)
    cat.on_civ_rx(Frame(CTRL, RADIO, REPLY_OK).to_bytes().hex())
    await task
    assert guard.sent == ["fefe88e004fd", "fefe88e0060002fd"]


def counting_cat(guard: FakeGuard) -> tuple[Cat, list[bool]]:
    cat = Cat(
        cast(GuardClient, guard),
        radio_address=RADIO,
        controller_address=CTRL,
        reply_timeout_s=0.01,
    )
    told: list[bool] = []
    cat.on_silent = told.append
    return cat, told


async def unanswered(cat: Cat, times: int) -> None:
    for _ in range(times):
        with pytest.raises(CatError) as info:
            await cat.get_frequency()
        assert info.value.code == "radio_timeout"


async def test_a_silent_radio_is_not_asked_until_the_operator_says_so() -> None:
    """D74: CI-V traffic while the G90 boots can hang it."""
    guard = FakeGuard()
    cat, told = counting_cat(guard)
    await unanswered(cat, SILENT_AFTER)
    assert cat.silent
    for question in (cat.get_frequency(), cat.set_frequency(7_074_000)):
        with pytest.raises(CatError) as info:
            await question
        assert info.value.code == "radio_silent"
    assert len(guard.sent) == SILENT_AFTER  # nothing more went to the radio
    cat.resume()
    cat.resume()
    assert told == [True, False]
    await unanswered(cat, SILENT_AFTER - 1)  # counted from the start again
    assert not cat.silent
    await unanswered(cat, 1)
    assert cat.silent


async def test_those_waiting_for_the_bus_do_not_ask_a_silent_radio() -> None:
    guard = FakeGuard()
    cat, _ = counting_cat(guard)
    answers = await asyncio.gather(
        *(cat.get_frequency() for _ in range(SILENT_AFTER + 10)), return_exceptions=True
    )
    codes = [a.code for a in answers if isinstance(a, CatError)]
    assert codes.count("radio_timeout") == SILENT_AFTER
    assert codes.count("radio_silent") == 10
    assert len(guard.sent) == SILENT_AFTER


async def test_one_answer_starts_the_count_again() -> None:
    guard = FakeGuard()
    cat, _ = counting_cat(guard)
    await unanswered(cat, SILENT_AFTER - 1)
    cat._drain_before_next = False
    task = asyncio.create_task(cat.get_frequency())
    await asyncio.sleep(0)
    while cat._replies is None or len(guard.sent) < SILENT_AFTER:
        await asyncio.sleep(0)
    cat.on_civ_rx(reply(7_074_000))
    assert await task == 7_074_000
    await unanswered(cat, SILENT_AFTER - 1)
    assert not cat.silent


async def test_not_silent_while_it_may_not_be() -> None:
    """During a lease or a tuning the questions go on; after it one more is enough."""
    guard = FakeGuard()
    cat, told = counting_cat(guard)
    allowed = False
    cat.may_fall_silent = lambda: allowed
    await unanswered(cat, SILENT_AFTER + 3)
    assert not cat.silent
    allowed = True
    await unanswered(cat, 1)
    assert cat.silent
    assert told == [True]
