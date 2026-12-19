# SPDX-License-Identifier: GPL-3.0-or-later
"""The server's side of the DX cluster (decisions.md D63).

The server never reaches the network itself (it stays on loopback): it
connects to the ``remoteg90ctl-cluster`` process over a Unix socket
(docs/cluster-protocol.md), tells it the cluster the administrator set
(address, port, callsign; nothing else can be passed) and receives the spots.
They are kept for SPOT_KEEP_S and sent to the pages that subscribed.

Spots carry no path to the radio or to transmitting: a page that tunes to a
spot does it with an ordinary ``set_frequency``/``set_mode`` (control
permission).
"""

import asyncio
import contextlib
import json
import logging
import math
import os
import re
import time
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import Any, TypeGuard

from remoteg90ctl.cluster.spots import MAX_COMMENT_CHARS, check_call, check_host, check_port
from remoteg90ctl.logging_setup import kv
from remoteg90ctl.server.protocol import event

logger = logging.getLogger(__name__)

PROTOCOL_VERSION = 1
CONFIG_FILE = "cluster.json"
SOLAR_FILE = "cluster-solar.json"
SPOTS_FILE = "cluster-spots.json"
# The spots are written this often when new ones came, and when the server
# stops, so a restart keeps them (owner's request 2026-11-27); not on every
# spot, to spare the station's disk.
SPOTS_SAVE_S = 300.0
# The last solar report is kept this long, also across restarts, unless a newer
# one comes (owner's decision 2026-11-27).
SOLAR_KEEP_S = 6 * 3600.0
SOLAR_REPORTS_KEPT = 24
# Written at most this often, when something changed, and when the server
# stops: a cluster that floods reports must not hold the server's loop, which
# also renews the lease, with disk writes (network review 2026-12-19, S1).
SOLAR_SAVE_S = 60.0
RECONNECT_DELAY_S = 2.0
MAX_LINE_BYTES = 4096
SPOT_KEEP_S = 3600.0  # spots older than this are forgotten
SPOTS_KEPT = 2000

Message = dict[str, Any]
CLUSTER_REQUESTS = frozenset(
    {
        "cluster_subscribe",
        "cluster_unsubscribe",
        "cluster_config",
        "cluster_set",
        "cluster_query_solar",
    }
)
Target = tuple[str, int, str]

_CALL_TEXT = re.compile(r"[A-Z0-9/#-]{2,20}")
_UTC = re.compile(r"[0-2]\d[0-5]\d")
_LOCATOR = re.compile(r"[A-R]{2}\d{2}(?:[A-X]{2})?")


MAX_FREQ_KHZ = 1e9
# A time in ms that a page can show (JavaScript's safe integers).
_MAX_MS = 2**53 - 1


def _valid_ms(value: object) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value <= _MAX_MS


def valid_spot(message: Message) -> Message | None:
    """The spot fields of a message from the cluster process, checked again
    (it is the one process with network access), or None."""
    spotter, dx, freq = message.get("spotter"), message.get("dx"), message.get("freq_khz")
    comment, utc, locator = message.get("comment"), message.get("utc"), message.get("locator")
    received = message.get("received_ms")
    if not (isinstance(spotter, str) and _CALL_TEXT.fullmatch(spotter)):
        return None
    if not (isinstance(dx, str) and _CALL_TEXT.fullmatch(dx)):
        return None
    # The range first: a huge integer cannot be turned into a float (review
    # 2026-11-30, A2); comparing it with a float is exact and never fails.
    if (
        isinstance(freq, bool)
        or not isinstance(freq, int | float)
        or not 0 < freq < MAX_FREQ_KHZ
        or not math.isfinite(freq)
    ):
        return None
    if not isinstance(comment, str) or len(comment) > MAX_COMMENT_CHARS:
        return None
    if any(not " " <= c <= "~" for c in comment):
        return None
    if not (isinstance(utc, str) and _UTC.fullmatch(utc)):
        return None
    if locator is not None and not (isinstance(locator, str) and _LOCATOR.fullmatch(locator)):
        return None
    if not _valid_ms(received):
        return None
    return {
        "spotter": spotter,
        "dx": dx,
        "freq_khz": float(freq),
        "comment": comment,
        "utc": utc,
        "locator": locator,
        "received_ms": received,
    }


def valid_solar(message: Message) -> Message | None:
    """A solar report (WWV/WCY) from the cluster process, checked again, or None."""
    kind, source, hour = message.get("kind"), message.get("source"), message.get("hour")
    received = message.get("received_ms")
    if kind not in ("WWV", "WCY") or not (isinstance(source, str) and _CALL_TEXT.fullmatch(source)):
        return None
    if isinstance(hour, bool) or not isinstance(hour, int) or not 0 <= hour <= 23:
        return None
    if not _valid_ms(received):
        return None
    figures: dict[str, int | None] = {}
    for name, high in (("sfi", 999), ("a", 400), ("k", 9)):
        value = message.get(name)
        if value is not None and (
            isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= high
        ):
            return None
        figures[name] = value
    if all(v is None for v in figures.values()):
        return None
    # WCY only: the expected K, the solar activity word, aurora (owner's request 2026-11-28).
    exp_k, sa, au = message.get("exp_k"), message.get("sa"), message.get("au")
    if exp_k is not None and (
        isinstance(exp_k, bool) or not isinstance(exp_k, int) or not 0 <= exp_k <= 9
    ):
        return None
    if sa is not None and not (isinstance(sa, str) and re.fullmatch(r"[a-z]{2,4}", sa)):
        return None
    if au is not None and not isinstance(au, bool):
        return None
    report = message.get("report_ms", received)  # the time the report is for
    if report is None:
        report = received
    if not _valid_ms(report):
        return None
    # A row of an old sh/wwv or sh/wcy answer is not a report for now (review
    # 2026-11-30, B7): only those for the last SOLAR_KEEP_S, or up to an hour
    # ahead (a clock a little off).
    if not received - SOLAR_KEEP_S * 1000 <= report <= received + 3_600_000:
        return None
    return {
        "kind": kind,
        "source": source,
        "hour": hour,
        **figures,
        "report_ms": report,
        "exp_k": exp_k,
        "sa": sa,
        "au": au,
        "received_ms": received,
    }


def check_target(host: object, port: object, call: object) -> Target | str:
    """The cluster to connect to, or why it is refused."""
    checked_host = check_host(host)
    if checked_host is None:
        return "'host' must be a host name or an IP address"
    checked_port = check_port(port)
    if checked_port is None:
        return "'port' must be 1-65535"
    checked_call = check_call(call)
    if checked_call is None:
        return "'call' must be a callsign (optionally with -N)"
    return checked_host, checked_port, checked_call


class ClusterHub:
    def __init__(
        self,
        socket_path: Path,
        state_dir: Path,
        *,
        reconnect_delay_s: float = RECONNECT_DELAY_S,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._socket_path = socket_path
        self._config_path = state_dir / CONFIG_FILE
        self._reconnect_delay_s = reconnect_delay_s
        self._clock = clock
        self._writer: asyncio.StreamWriter | None = None
        self._process_status: Message = {"state": "off", "message": "no cluster set"}
        self._spots: deque[Message] = deque(maxlen=SPOTS_KEPT)
        self._spots_path = state_dir / SPOTS_FILE
        self._spots_changed = False
        self._load_spots()
        # The last solar report (WWV/WCY) the cluster sent by itself.
        self._solar_path = state_dir / SOLAR_FILE
        # The reports of the last SOLAR_KEEP_S, oldest first: the newest is
        # shown, the one before gives the trend (owner's request 2026-11-28).
        self._solar_reports: list[Message] = self._load_solar()
        self._solar_changed = False
        # Subscribers: a callable sending one message to the page.
        self._subscribers: dict[object, Callable[[Message], None]] = {}
        self.target: Target | None = self._load()

    # ---- Spots kept across restarts (at most SPOT_KEEP_S old)

    def _load_spots(self) -> None:
        try:
            data = json.loads(self._spots_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return
        except (OSError, ValueError) as exc:
            logger.warning("cluster_spots_unreadable", extra=kv(path=self._spots_path, error=exc))
            return
        if not isinstance(data, list):
            return
        for item in data[-SPOTS_KEPT:]:
            spot = valid_spot(item) if isinstance(item, dict) else None
            if spot is not None:
                self._spots.append(spot)
        self._forget_old()

    def save_spots(self) -> None:
        """Write the spots kept (when changed); a failure is only logged."""
        if not self._spots_changed:
            return
        self._forget_old()
        tmp = self._spots_path.with_name(SPOTS_FILE + ".tmp")
        try:
            self._spots_path.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(json.dumps(list(self._spots)), encoding="utf-8")
            tmp.replace(self._spots_path)
            self._spots_changed = False
        except OSError as exc:
            logger.warning("cluster_spots_not_saved", extra=kv(error=exc))

    async def keep_spots(self) -> None:
        """Save the spots every SPOTS_SAVE_S until cancelled, and once more then."""
        try:
            while True:
                await asyncio.sleep(SPOTS_SAVE_S)
                self.save_spots()
        finally:
            self.save_spots()

    # ---- The last solar report

    @property
    def solar_history(self) -> list[Message]:
        """The reports received in the last SOLAR_KEEP_S, oldest first (by the
        time they are for)."""
        oldest = self._clock() * 1000 - SOLAR_KEEP_S * 1000
        return [
            r
            for r in self._solar_reports
            if r["received_ms"] >= oldest and (r.get("report_ms") or r["received_ms"]) >= oldest
        ]

    @property
    def solar(self) -> Message | None:
        """The newest report, or None when none came in the last SOLAR_KEEP_S."""
        history = self.solar_history
        return history[-1] if history else None

    def _load_solar(self) -> list[Message]:
        try:
            data = json.loads(self._solar_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return []
        except (OSError, ValueError) as exc:
            logger.warning("cluster_solar_unreadable", extra=kv(path=self._solar_path, error=exc))
            return []
        items = data if isinstance(data, list) else [data]  # one report: the file before 28.11
        reports = [
            r for r in (valid_solar(i) for i in items if isinstance(i, dict)) if r is not None
        ]
        return sorted(reports, key=lambda r: r["report_ms"])[-SOLAR_REPORTS_KEPT:]

    def _keep_solar(self, solar: Message) -> bool:
        """Keep a report; False when the same one is kept already."""
        same = {**solar, "received_ms": None}
        if any({**r, "received_ms": None} == same for r in self._solar_reports):
            return False
        # One report per kind and time; an answer to sh/wwv repeats older ones.
        reports = [
            r
            for r in self._solar_reports
            if (r["kind"], r["report_ms"]) != (solar["kind"], solar["report_ms"])
        ]
        reports.append(solar)
        self._solar_reports = sorted(reports, key=lambda r: r["report_ms"])[-SOLAR_REPORTS_KEPT:]
        self._solar_changed = True
        return True

    def save_solar(self) -> None:
        """Write the reports kept (when changed); a failure is only logged."""
        if not self._solar_changed:
            return
        tmp = self._solar_path.with_name(SOLAR_FILE + ".tmp")
        try:
            self._solar_path.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(json.dumps(self._solar_reports), encoding="utf-8")
            tmp.replace(self._solar_path)
            self._solar_changed = False
        except OSError as exc:  # shown anyway; only a restart forgets it
            logger.warning("cluster_solar_not_saved", extra=kv(error=exc))

    async def keep_solar(self) -> None:
        """Save the reports every SOLAR_SAVE_S until cancelled, and once more then."""
        try:
            while True:
                await asyncio.sleep(SOLAR_SAVE_S)
                self.save_solar()
        finally:
            self.save_solar()

    def query_solar(self) -> None:
        """Ask the cluster process to query the solar figures now; it decides
        whether it may (at most hourly for the station, D63)."""
        writer = self._writer
        if writer is not None:
            writer.write(
                json.dumps({"v": PROTOCOL_VERSION, "type": "query_solar"}).encode() + b"\n"
            )

    # ---- Configuration (the administrator's)

    def _load(self) -> Target | None:
        try:
            data = json.loads(self._config_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as exc:
            logger.warning("cluster_config_unreadable", extra=kv(path=self._config_path, error=exc))
            return None
        if not isinstance(data, dict) or data.get("host") is None:
            return None
        target = check_target(data.get("host"), data.get("port"), data.get("call"))
        if isinstance(target, str):
            logger.warning(
                "cluster_config_invalid", extra=kv(path=self._config_path, problem=target)
            )
            return None
        return target

    def configure(self, target: Target | None) -> None:
        """Keep the cluster to use (None: none) and tell the process."""
        data = (
            {"host": None}
            if target is None
            else {"host": target[0], "port": target[1], "call": target[2]}
        )
        self._config_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._config_path.with_name(CONFIG_FILE + ".tmp")
        with tmp.open("w", encoding="utf-8") as f:
            json.dump(data, f)
            f.flush()
            os.fsync(f.fileno())
        tmp.replace(self._config_path)
        self.target = target
        logger.info(
            "cluster_configured",
            extra=kv(host=data.get("host"), port=data.get("port"), call=data.get("call")),
        )
        self._send_target()

    # ---- Pages

    @property
    def status(self) -> Message:
        if self._writer is None:
            return {
                "state": "unavailable",
                "message": "the DX cluster service (remoteg90ctl-cluster) is not running",
            }
        return dict(self._process_status)

    def subscribe(self, key: object, send: Callable[[Message], None]) -> list[Message]:
        """Recent spots, oldest first; then each new one goes to ``send``."""
        self._subscribers[key] = send
        self._forget_old()
        return list(self._spots)

    def unsubscribe(self, key: object) -> None:
        self._subscribers.pop(key, None)

    def _publish(self, message: Message) -> None:
        for send in list(self._subscribers.values()):
            send(message)

    def _forget_old(self) -> None:
        oldest = (self._clock() - SPOT_KEEP_S) * 1000
        while self._spots and self._spots[0]["received_ms"] < oldest:
            self._spots.popleft()

    # ---- The cluster process

    async def run(self) -> None:
        """Keep a connection to the cluster process until cancelled."""
        while True:
            try:
                reader, writer = await asyncio.open_unix_connection(
                    str(self._socket_path), limit=MAX_LINE_BYTES
                )
            except OSError as exc:
                logger.debug("cluster_process_connect_failed", extra=kv(error=exc))
                await asyncio.sleep(self._reconnect_delay_s)
                continue
            self._writer = writer
            logger.info("cluster_process_connected", extra=kv(socket=self._socket_path))
            self._send_target()
            try:
                await self._read(reader)
            finally:
                self._writer = None
                writer.close()
                with contextlib.suppress(OSError):
                    await writer.wait_closed()
                self._publish(self._status_event())
            await asyncio.sleep(self._reconnect_delay_s)

    def _send_target(self) -> None:
        writer = self._writer
        if writer is None:
            return
        target = self.target
        message: Message = {"v": PROTOCOL_VERSION, "type": "configure", "host": None}
        if target is not None:
            message.update(host=target[0], port=target[1], call=target[2])
        writer.write(json.dumps(message).encode() + b"\n")

    async def _read(self, reader: asyncio.StreamReader) -> None:
        while True:
            try:
                line = await reader.readline()
            except (ValueError, ConnectionError, OSError) as exc:
                logger.warning("cluster_process_read_failed", extra=kv(error=exc))
                return
            if not line:
                return
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if isinstance(message, dict) and message.get("v") == PROTOCOL_VERSION:
                # The process passes on data from the internet: nothing in a
                # message may end the server (review 2026-11-30, A2).
                try:
                    self._on_message(message)
                except Exception as exc:
                    logger.warning(
                        "cluster_message_failed",
                        extra=kv(error=f"{type(exc).__name__}: {exc}"[:200]),
                    )

    def _on_message(self, message: Message) -> None:
        kind = message.get("event")
        if kind == "spot":
            spot = valid_spot(message)
            if spot is None:
                logger.debug("cluster_spot_rejected")
                return
            self._spots.append(spot)
            self._spots_changed = True
            self._forget_old()
            self._publish(event("cluster_spot", spot=spot))
        elif kind == "solar":
            solar = valid_solar(message)
            if solar is not None and self._keep_solar(solar):
                self._publish(event("cluster_solar", solar=self.solar, history=self.solar_history))
        elif kind == "status":
            state, text = message.get("state"), message.get("message")
            if isinstance(state, str) and isinstance(text, str):
                self._process_status = {"state": state[:20], "message": text[:200]}
                self._publish(self._status_event())
        elif kind == "error":
            logger.warning(
                "cluster_process_error", extra=kv(message=str(message.get("message"))[:200])
            )

    def _status_event(self) -> Message:
        return event("cluster_status", **self.status)
