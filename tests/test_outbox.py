# SPDX-License-Identifier: GPL-3.0-or-later
"""What waits for a client, and in which order (server/outbox.py; network
review 2026-12-19, S2)."""

import asyncio
from typing import Any

from remoteg90ctl.server.outbox import LIMITED, Outbox


async def drain(outbox: Outbox) -> list[dict[str, Any]]:
    outbox.put_nowait(None)  # goes with the first: everything before it, then the rest
    got: list[dict[str, Any]] = []
    while True:
        try:
            message = await asyncio.wait_for(outbox.get(), 0.02)
        except TimeoutError:
            return got
        if message is not None:
            got.append(message)


async def test_a_lease_never_waits_behind_spots_or_log_lines() -> None:
    outbox = Outbox()
    for i in range(5000):
        outbox.put_nowait({"event": "cluster_spot", "spot": i})
        outbox.put_nowait({"event": "log_line", "line": str(i)})
    outbox.put_nowait({"id": 1, "ok": True})
    outbox.put_nowait({"event": "tx_ended"})
    assert await outbox.get() == {"id": 1, "ok": True}
    assert await outbox.get() == {"event": "tx_ended"}


async def test_spots_and_log_lines_have_a_limit_and_the_oldest_go() -> None:
    outbox = Outbox()
    for i in range(5000):
        outbox.put_nowait({"event": "cluster_spot", "n": i})
        outbox.put_nowait({"event": "log_line", "n": i})
    got = await drain(outbox)
    for kind, most in LIMITED.items():
        assert [m["n"] for m in got if m["event"] == kind] == list(range(5000 - most, 5000))


async def test_of_a_state_only_the_newest_waits() -> None:
    outbox = Outbox()
    for i in range(10):
        outbox.put_nowait({"event": "cluster_solar", "n": i})
        outbox.put_nowait({"event": "system_stats", "n": i})
    assert [(m["event"], m["n"]) for m in await drain(outbox)] == [
        ("cluster_solar", 9),
        ("system_stats", 9),
    ]


async def test_other_messages_are_all_sent_in_their_order() -> None:
    outbox = Outbox()
    messages = [{"event": "state", "n": i} for i in range(5000)]
    for message in messages:
        outbox.put_nowait(message)
    assert await drain(outbox) == messages


async def test_a_new_subscription_forgets_what_waited_for_the_old_one() -> None:
    outbox = Outbox()
    for event in ("cluster_spot", "cluster_status", "log_line", "tx_ended"):
        outbox.put_nowait({"event": event})
    outbox.forget("cluster_")
    assert [m["event"] for m in await drain(outbox)] == ["tx_ended", "log_line"]


async def test_a_waiting_reader_gets_each_kind() -> None:
    outbox = Outbox()
    for event in ("tx_ended", "cluster_status", "cluster_spot"):
        reader = asyncio.create_task(outbox.get())
        await asyncio.sleep(0)
        outbox.put_nowait({"event": event})
        assert await asyncio.wait_for(reader, 1) == {"event": event}
