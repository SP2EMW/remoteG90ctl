# SPDX-License-Identifier: GPL-3.0-or-later
"""What waits to be sent to one client, in the order that matters.

Answers and the events of a lease go before everything that can come in great
numbers: the DX cluster's spots and the System log's lines. A page on a slow
link and a cluster that floods it would otherwise hold back the answer to a
``tx_request`` or the news that a transmission has ended by many seconds, and
the waiting spots would fill the server's memory (network review 2026-12-19,
S2). Those two have a limit, and the oldest go first; of a state that only
the newest message describes, one waits.
"""

import asyncio
from collections import deque
from typing import Any

from remoteg90ctl.server.cluster import SPOTS_KEPT

Message = dict[str, Any]

LOG_LINES_WAITING = 500
# In great numbers: at most this many wait, the oldest are dropped.
LIMITED = {"log_line": LOG_LINES_WAITING, "cluster_spot": SPOTS_KEPT}
# Each describes the whole state: only the newest waits.
NEWEST_ONLY = frozenset({"cluster_status", "cluster_solar", "system_stats"})


class Outbox:
    """The part of ``asyncio.Queue`` the transports use, with the rules above.

    ``None`` is the end, as the transports put it; what is limited and still
    waits then is not sent.
    """

    def __init__(self) -> None:
        self._first: deque[Message | None] = deque()
        self._newest: dict[str, Message] = {}
        self._limited = {kind: deque[Message](maxlen=most) for kind, most in LIMITED.items()}
        self._something = asyncio.Event()

    def put_nowait(self, message: Message | None) -> None:
        kind = None if message is None else message.get("event")
        if message is not None and kind in self._limited:
            self._limited[kind].append(message)
        elif message is not None and kind in NEWEST_ONLY:
            self._newest[kind] = message
        else:
            self._first.append(message)
        self._something.set()

    def forget(self, prefix: str) -> None:
        """Drop the waiting limited and newest-only events whose name starts so:
        a new subscription's answer, which goes first, brings them or newer ones."""
        for kind, waiting in self._limited.items():
            if kind.startswith(prefix):
                waiting.clear()
        for kind in [k for k in self._newest if k.startswith(prefix)]:
            del self._newest[kind]

    async def get(self) -> Message | None:
        while True:
            if self._first:
                return self._first.popleft()
            if self._newest:
                return self._newest.pop(next(iter(self._newest)))
            for waiting in self._limited.values():
                if waiting:
                    return waiting.popleft()
            self._something.clear()
            await self._something.wait()
