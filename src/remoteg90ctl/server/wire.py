# SPDX-License-Identifier: GPL-3.0-or-later
"""Bytes a browser's connection really carried, as the kernel counted them.

The WebSocket compresses its messages, so their lengths say little about the
link (a waterfall line of any level step has the same length before it). Linux
counts each TCP connection's bytes in ``TCP_INFO``: after the compression, with
the WebSocket's own headers, without what TLS, TCP/IP and the VPN add.
"""

import socket
import struct
from dataclasses import dataclass
from typing import Any

# struct tcp_info (linux/tcp.h): tcpi_bytes_acked, tcpi_bytes_received (4.1+).
_COUNTERS = struct.Struct("=QQ")
_OFFSET = 120


@dataclass(frozen=True, slots=True)
class Wire:
    sent: int = 0
    received: int = 0

    def __add__(self, other: "Wire") -> "Wire":
        return Wire(self.sent + other.sent, self.received + other.received)

    def as_dict(self) -> dict[str, int]:
        return {"sent": self.sent, "received": self.received}


def _read(sock: Any) -> Wire | None:
    try:
        info = sock.getsockopt(socket.IPPROTO_TCP, socket.TCP_INFO, 256)
        return Wire(*_COUNTERS.unpack_from(info, _OFFSET))
    except (OSError, AttributeError, struct.error):
        return None  # closed, not TCP, or a kernel without the counters


class WireMeter:
    """One connection's bytes since the meter was made (a proxy reuses connections)."""

    def __init__(self, sock: Any) -> None:
        self._sock = sock
        self._start = _read(sock)
        self._last = Wire()

    def read(self) -> Wire | None:
        """The bytes so far; after the connection closed, the last known."""
        if self._start is None:
            return None
        now = _read(self._sock)
        if now is not None:
            self._last = Wire(now.sent - self._start.sent, now.received - self._start.received)
        return self._last
