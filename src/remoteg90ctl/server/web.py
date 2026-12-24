# SPDX-License-Identifier: GPL-3.0-or-later
"""HTTP and WebSocket transport for browsers (stage 2b).

Loopback only (AGENTS.md rule 15; ``server.listen`` is
validated at start-up). Every request must carry our own ``Host``; a WebSocket
must also carry our own ``Origin`` (decisions.md D34): any page open in the
browser could otherwise drive the radio through ``ws://127.0.0.1``, and a
foreign ``Host`` is the mark of DNS rebinding.

A loopback HTTPS proxy (``tailscale serve``) may present the page under a name
from ``server.allowed_hosts`` (D38): such a name is accepted as ``Host`` only
with an ``https://`` ``Origin``, and only with Tailscale's identity header
(D57): ``tailscale serve`` adds ``Tailscale-User-Login`` for tailnet users and
removes any copy a client sends, while Tailscale Funnel serves the same name to
the public internet without it.

Browsers log in to an account (decisions.md D48, :mod:`.accounts`): the
``/api`` routes create the first account, log in and out, change the password
and, for the first account, add and delete accounts. ``/ws`` needs a valid
session cookie and gets :data:`ACCOUNT_PERMISSIONS`; without one a browser
gets nothing but the page itself and the login (AGENTS.md rule 16). One
account at a time may have pages open; an ended session closes its pages,
which ends their transmit lease.

Text messages on ``/ws`` are the requests and responses of the server protocol
(docs/server-protocol.md); waterfall lines are binary frames
(:mod:`remoteg90ctl.server.waterfall`).
"""

import asyncio
import contextlib
import functools
import json
import logging
import mimetypes
import os
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass
from importlib.resources import files
from pathlib import Path

from aiohttp import WSMsgType, web
from aiohttp.typedefs import Handler

from remoteg90ctl import config_apply
from remoteg90ctl.audio.opus import OpusUnavailableError
from remoteg90ctl.audio.source import AUDIO_SAMPLE_RATE
from remoteg90ctl.logging_setup import kv
from remoteg90ctl.server.accounts import (
    CALLSIGN,
    SESSION_LIFETIME_S,
    Account,
    AccountsError,
    AccountStore,
)
from remoteg90ctl.server.audio_gaps import REPORT_EVERY_S, GapReportError, parse_gap_report
from remoteg90ctl.server.audio_service import (
    BUNDLE_FRAMES,
    FRAME_AUDIO,
    AudioBusyError,
    Listener,
    encode_bundle,
)
from remoteg90ctl.server.core import ClientContext, Message, ServerCore, Session
from remoteg90ctl.server.emcomm import EmcommLog
from remoteg90ctl.server.js8_mailbox import Mailbox
from remoteg90ctl.server.line_flow import FRAME_LINE_ACK, LineFlow
from remoteg90ctl.server.logbook import MAX_IMPORT_BYTES, Logbook, LogbookError, Station
from remoteg90ctl.server.logbuffer import LOG_BUFFER
from remoteg90ctl.server.outbox import Outbox
from remoteg90ctl.server.protocol import (
    ACCOUNT_PERMISSIONS,
    ADMIN_PERMISSIONS,
    AUDIO_BUSY,
    AUDIO_UNAVAILABLE,
    FORBIDDEN,
    INTERNAL_ERROR,
    INVALID_VALUE,
    IQ_OFF,
    IQ_UNAVAILABLE,
    MAX_LINE_BYTES,
    Request,
    RequestError,
    error,
    event,
    ok,
    parse_request,
)
from remoteg90ctl.server.sstv_tx import SstvError, parse_picture
from remoteg90ctl.server.sysmon import INTERVAL_S, SystemMonitor, find_process
from remoteg90ctl.server.tx_audio import MAX_BUFFER_MS as TX_MAX_BUFFER_MS
from remoteg90ctl.server.waterfall import (
    DEFAULT_LEVEL_STEP,
    DEFAULT_SPEED,
    LEVEL_STEPS,
    MAX_BINS,
    MIN_BINS,
    SPEEDS,
    Subscriber,
    line_seq,
)
from remoteg90ctl.server.wire import Wire, WireMeter

logger = logging.getLogger(__name__)

STATIC_DIR = Path(str(files("remoteg90ctl.server") / "static"))
# The app manifest (installing the page as an app): not every system's
# mime.types knows the extension, and browsers want this type.
mimetypes.add_type("application/manifest+json", ".webmanifest")
SEND_TIMEOUT_S = 2.0
# A bundle of receive audio waits at most this long for its next frames: when
# the card stops, what came is sent.
BUNDLE_WAIT_S = 0.1
HEARTBEAT_S = 10.0
COOKIE = "remoteg90ctl_session"
# Added by `tailscale serve` for tailnet users, removed from what clients send.
IDENTITY_HEADER = "Tailscale-User-Login"
# Set by `tailscale serve` on every request it proxies (overwriting a client's
# copy), while it passes the client's Host on unchanged: so this header, not
# Host, tells a proxied request (security review 2026-11-14, Z1).
PROXY_HEADER = "X-Forwarded-Host"
# Set by `tailscale serve` on requests that came through Funnel; a client's copy
# is removed.
FUNNEL_HEADER = "Tailscale-Funnel-Request"
NO_IDENTITY_TEXT = (
    "refused: this page is for your tailnet only, and the request has no "
    "Tailscale identity.\nIt came through Tailscale Funnel (the public internet), "
    "a tagged device or another proxy.\nSwitch Funnel off; `tailscale funnel status` shows it.\n"
)
# Requests a page sends to transmit: each checks that its login session lives.
TRANSMIT_REQUESTS = frozenset({"tx_request", "tx_renew", "atu_tune"})
# Content Security Policy (front-end review 2026-12-18, D1): only our own
# scripts, workers, styles and connections; the one exception is the browser's
# own connection to PSK Reporter's feed for "Heard by" (decisions.md D70).
# Pictures and sounds the page makes itself come as blob: (and data:) URLs.
# No page may put this one in a frame.
CONTENT_SECURITY_POLICY = "; ".join(
    (
        "default-src 'self'",
        "script-src 'self'",
        "worker-src 'self'",
        "style-src 'self'",
        "connect-src 'self' wss://mqtt.pskreporter.info:1886",
        "img-src 'self' blob: data:",
        "media-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    )
)
SECURITY_HEADERS = {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}
# Requests of one page waiting for their turn. Opening a page sends about 30 at
# once; a page that asked again after every failed read sent tens of thousands
# (seen 2026-12-19), each kept in memory.
MAX_WAITING_REQUESTS = 300
# How often open pages are checked against their session (expired, revoked).
SESSION_CHECK_S = 30.0
MAX_API_BODY = 4096
# The page's own settings on the account (D48 part C): string keys and values.
MAX_SETTINGS_BODY = 32 * 1024
# The largest SSTV picture: 320x256 RGB (Martin 1 and 2, Scottie 1 and 2; D66).
MAX_SSTV_PICTURE = 320 * 256 * 3
MAX_SETTINGS = 200  # one per band for the mode and the frequency (2026-12-05)
MAX_SETTING_VALUE = 8 * 1024
# All the page settings of an account together, as JSON: they must fit one
# request again when a settings file is imported (data review 2026-12-18, Z13).
MAX_SETTINGS_TOTAL = MAX_SETTINGS_BODY - 1024
# API error codes and their HTTP status.
_API_STATUS = {
    "invalid_value": 400,
    "login_failed": 401,
    "not_logged_in": 401,
    "forbidden": 403,
    "unknown_account": 404,
    "account_exists": 409,
    "account_busy": 409,
    "tx_busy": 409,
    "config_unavailable": 503,
    "no_log": 404,
    "login_throttled": 429,
    "accounts_unavailable": 503,
}


def parse_listen(entry: str) -> tuple[str, int]:
    """``127.0.0.1:8078`` or ``[::1]:8078`` (already validated) to host and port."""
    host, _, port = entry.rpartition(":")
    return host.strip("[]"), int(port)


def allowed_hosts(listen: tuple[str, ...]) -> frozenset[str]:
    """``Host`` values that address this server: its loopback addresses and ``localhost``."""
    hosts: set[str] = set()
    for entry in listen:
        _, port = parse_listen(entry)
        hosts.update({f"127.0.0.1:{port}", f"[::1]:{port}", f"localhost:{port}"})
    return frozenset(hosts)


def browser_of(user_agent: str) -> str:
    """A short name of the browser and its system, e.g. "Chrome, Android"."""
    ua = user_agent
    names = (
        ("Edg/", "Edge"),
        ("OPR/", "Opera"),
        ("Firefox/", "Firefox"),
        ("Chrome/", "Chrome"),
        ("Safari/", "Safari"),
    )
    name = next((n for key, n in names if key in ua), "")
    systems = (
        ("Android", "Android"),
        ("iPhone", "iOS"),
        ("iPad", "iOS"),
        ("Windows", "Windows"),
        ("Mac OS X", "macOS"),
        ("CrOS", "ChromeOS"),
        ("Linux", "Linux"),
    )
    system = next((n for key, n in systems if key in ua), "")
    return ", ".join(x for x in (name, system) if x) or "unknown"


@dataclass(frozen=True)
class ConfigFiles:
    """config.toml and the files shared with remoteg90ctl-config-apply (D72)."""

    path: Path  # the server's own configuration
    staged: Path = config_apply.STAGED
    result: Path = config_apply.RESULT
    helper_unit: Path = config_apply.HELPER_UNIT


@dataclass
class Traffic:
    """Bytes over browser WebSockets before the compression, by kind."""

    waterfall: int = 0
    audio: int = 0
    messages: int = 0
    received: int = 0

    def as_dict(self) -> dict[str, int]:
        return {
            "waterfall": self.waterfall,
            "audio": self.audio,
            "messages": self.messages,
            "received": self.received,
        }


class WebTransport:
    def __init__(  # noqa: PLR0913  (keyword-only options after the two transport inputs)
        self,
        core: ServerCore,
        listen: tuple[str, ...],
        proxy_hosts: tuple[str, ...] = (),
        *,
        accounts: AccountStore,
        logbook: Logbook | None = None,
        js8_mailbox: Mailbox | None = None,
        emcomm: EmcommLog | None = None,
        require_tailnet_identity: bool = True,
        config_files: ConfigFiles | None = None,
    ) -> None:
        self._core = core
        self._config_files = config_files  # downloading and uploading config.toml (D72)
        self._config_sha: str | None = None  # the upload the helper has not answered yet
        self._accounts = accounts
        core.accounts = accounts
        core.logbook = logbook
        core.js8_mailbox = js8_mailbox
        core.emcomm = emcomm
        core.close_pages = self._close_pages
        # Open pages: their callsign and session (token hash).
        self._pages: dict[web.WebSocketResponse, tuple[str, str]] = {}
        # The open pages for the administrator's Resources window: account,
        # browser and the connection's own traffic (owner's request 2026-12-15).
        self._page_clients: dict[web.WebSocketResponse, tuple[str, str, _WebClient]] = {}
        # When the active account opened its first page now open (UTC seconds).
        self._active_since: float | None = None
        self._session_check: asyncio.Task[None] | None = None
        self._listen = listen
        self._hosts = allowed_hosts(listen)
        self._proxy_hosts = frozenset(proxy_hosts)
        self._require_identity = require_tailnet_identity
        self._runner: web.AppRunner | None = None
        self._sockets: set[web.WebSocketResponse] = set()
        self.traffic = Traffic()  # all browsers since the server started
        self._closed_wire = Wire()  # the link's bytes of the pages closed since

    def make_app(self) -> web.Application:
        app = web.Application(middlewares=[self._same_origin_only])
        app.router.add_get("/", self._index)
        app.router.add_get("/ws", self._websocket)
        app.router.add_get("/api/session", self._api_session)
        app.router.add_post("/api/first-account", self._api_first_account)
        app.router.add_post("/api/login", self._api_login)
        app.router.add_post("/api/logout", self._api_logout)
        app.router.add_post("/api/take-over", self._api_take_over)
        app.router.add_post("/api/password", self._api_password)
        app.router.add_get("/api/accounts", self._api_accounts)
        app.router.add_post("/api/accounts", self._api_add_account)
        app.router.add_delete("/api/accounts/{callsign}", self._api_delete_account)
        app.router.add_get("/api/settings", self._api_settings)
        app.router.add_put("/api/settings", self._api_save_settings)
        app.router.add_put("/api/locator", self._api_set_locator)
        app.router.add_get("/api/config", self._api_config)
        app.router.add_post("/api/config", self._api_upload_config)
        app.router.add_get("/api/config/result", self._api_config_result)
        app.router.add_get("/api/logbook.adi", self._api_export_log)
        app.router.add_post("/api/logbook/import", self._api_import_log)
        app.router.add_get("/api/emcomm.{format:txt|csv}", self._api_export_emcomm)
        app.router.add_post("/api/sstv/picture", self._api_sstv_picture)
        app.router.add_static("/static/", STATIC_DIR, follow_symlinks=False)
        return app

    async def start(self) -> None:
        self._runner = web.AppRunner(self.make_app(), access_log=None)
        await self._runner.setup()
        for entry in self._listen:
            host, port = parse_listen(entry)
            await web.TCPSite(self._runner, host, port).start()
            logger.info("web_listening", extra=kv(address=entry))
        self._session_check = asyncio.create_task(self._check_sessions())
        self.drop_stale_upload()
        if self._accounts.broken is not None:
            logger.error("accounts_unusable", extra=kv(detail=self._accounts.broken))

    async def close(self) -> None:
        if self._session_check is not None:
            self._session_check.cancel()
        for ws in list(self._sockets):
            await ws.close()
        if self._runner is not None:
            await self._runner.cleanup()
            self._runner = None

    # D34: our own Host, and our own Origin for WebSockets

    @web.middleware
    async def _same_origin_only(self, request: web.Request, handler: Handler) -> web.StreamResponse:
        host = request.headers.get("Host", "").lower()
        origin = request.headers.get("Origin")
        # Loopback names come over plain HTTP; proxy names only over HTTPS (D38).
        scheme = "https" if host in self._proxy_hosts else "http"
        problem = None
        if host not in self._hosts and host not in self._proxy_hosts:
            problem = "foreign Host"
        elif PROXY_HEADER in request.headers and host not in self._proxy_hosts:
            # A proxied request under a loopback name: not a browser's (Z1).
            problem = "proxied request without the tailnet name"
        elif origin is not None and origin.lower() != f"{scheme}://{host}":
            problem = "foreign Origin"
        elif request.path == "/ws" and origin is None:
            problem = "WebSocket without Origin"
        elif request.method not in ("GET", "HEAD") and origin is None:
            problem = f"{request.method} without Origin"  # no cross-site form posts
        elif FUNNEL_HEADER in request.headers or (
            (host in self._proxy_hosts or PROXY_HEADER in request.headers)
            and self._require_identity
            and not request.headers.get(IDENTITY_HEADER)
        ):
            # D57: Funnel (public internet), a tagged device or another proxy,
            # also with a loopback Host put in by a client that is not a browser.
            problem = "no Tailscale identity"
            logger.warning(
                "web_request_refused",
                extra=kv(reason=problem, host=host, path=request.path),
            )
            raise web.HTTPForbidden(text=NO_IDENTITY_TEXT)
        if problem is not None:
            logger.warning(
                "web_request_refused",
                extra=kv(reason=problem, host=host, origin=origin, path=request.path),
            )
            raise web.HTTPForbidden(text=f"refused: {problem}\n")
        response = await handler(request)
        # A second line of defence (front-end review 2026-12-18, D1): no script,
        # style or frame but our own, nothing sniffed, no referrer sent out.
        response.headers.update(SECURITY_HEADERS)
        if request.path == "/" or request.path.startswith("/static/"):
            # Ask the server every time (a cheap 304 when unchanged): without
            # it the browser kept old scripts for hours after an update, e.g.
            # the audio worklet (owner's report 2026-11-18).
            response.headers["Cache-Control"] = "no-cache"
        return response

    # Routes

    async def _index(self, _request: web.Request) -> web.StreamResponse:
        return web.FileResponse(STATIC_DIR / "index.html")

    async def _websocket(self, request: web.Request) -> web.StreamResponse:
        token = request.cookies.get(COOKIE)
        account = self._accounts.session_account(token)
        if account is None or token is None:
            raise web.HTTPUnauthorized(text="log in first\n")
        busy = self._active_callsign()
        if busy is not None and busy != account.callsign:
            raise web.HTTPConflict(text=f"{busy} is logged in\n")
        ws = web.WebSocketResponse(heartbeat=HEARTBEAT_S, max_msg_size=MAX_LINE_BYTES)
        await ws.prepare(request)
        self._sockets.add(ws)
        if not self._pages:
            self._active_since = time.time()
        session_id = self._accounts.session_id(token)
        self._pages[ws] = (account.callsign, session_id)
        context = ClientContext(
            "web",
            secrets.token_hex(4),
            permissions=ADMIN_PERMISSIONS if account.admin else ACCOUNT_PERMISSIONS,
            account=account.callsign,
        )
        outgoing = Outbox()
        session = self._core.open_session(context, outgoing.put_nowait)
        client = _WebClient(
            self._core,
            ws,
            session,
            outgoing,
            self.traffic,
            wire=WireMeter(
                None if request.transport is None else request.transport.get_extra_info("socket")
            ),
            all_wire=self._all_wire,
            pages=self._open_pages if account.admin else None,
            session_live=lambda: session_id in self._accounts.session_ids(account.callsign),
        )
        self._page_clients[ws] = (
            account.callsign,
            browser_of(request.headers.get("User-Agent", "")),
            client,
        )
        try:
            await client.serve()
        finally:
            # Each step on its own: whatever fails, the page's subscriptions and
            # its account must be released (code review 2026-11-10, point 5).
            try:
                await self._core.close_session(session)
            except Exception:
                logger.exception("close_session_failed")
            finally:
                client.stop()
                self._sockets.discard(ws)
                self._pages.pop(ws, None)
                self._page_clients.pop(ws, None)
                self._closed_wire += client.wire.read() or Wire()
                await ws.close()
                # Why the page went, for the System log window (owner's request
                # 2026-12-02: a phone's page dropping in the background).
                logger.info("page_closed", extra=kv(account=account.callsign, **client.end()))
        return ws

    # Accounts and sessions (D48)

    def _all_wire(self) -> Wire:
        """The link's bytes of every browser since the server started."""
        total = self._closed_wire
        for _, _, client in self._page_clients.values():
            total += client.wire.read() or Wire()
        return total

    def _open_pages(self) -> list[dict[str, object]]:
        """The open browser pages, longest connected first (Resources, admin only)."""
        pages = [
            {"account": callsign, "browser": browser, **client.summary()}
            for callsign, browser, client in self._page_clients.values()
        ]
        return sorted(pages, key=lambda p: -float(p["connected_s"]))  # type: ignore[arg-type]

    def _active_callsign(self) -> str | None:
        """The account with a page open now: only it may open more (one at a time)."""
        return next((callsign for callsign, _ in self._pages.values()), None)

    def _close_pages(self, callsign: str | None = None, session: str | None = None) -> None:
        """Close the open pages of an account, or of one session; their leases end."""
        for ws, (page_callsign, page_session) in list(self._pages.items()):
            if callsign in (None, page_callsign) and session in (None, page_session):
                # No longer the active account from now on: another one may open
                # its page before this one has finished closing.
                self._pages.pop(ws, None)
                asyncio.get_running_loop().create_task(ws.close())

    async def _check_sessions(self) -> None:
        while True:
            await asyncio.sleep(SESSION_CHECK_S)
            self._all_wire()  # a connection lost later keeps about its last count
            for ws, (callsign, session) in list(self._pages.items()):
                if session not in self._accounts.session_ids(callsign):
                    logger.info("session_ended", extra=kv(account=callsign))
                    await ws.close()

    def _account_of(self, request: web.Request) -> Account | None:
        return self._accounts.session_account(request.cookies.get(COOKIE))

    def _set_cookie(self, request: web.Request, response: web.Response, token: str) -> None:
        response.set_cookie(
            COOKIE,
            token,
            max_age=int(SESSION_LIFETIME_S),
            path="/",
            httponly=True,
            samesite="Strict",
            # The proxy names come over HTTPS (D38); loopback over plain HTTP.
            secure=request.headers.get("Host", "").lower() in self._proxy_hosts,
        )

    @staticmethod
    def _api_error(code: str, message: str) -> web.Response:
        return web.json_response(
            {"ok": False, "error": code, "message": message}, status=_API_STATUS.get(code, 400)
        )

    @staticmethod
    async def _body(request: web.Request, limit: int = MAX_API_BODY) -> dict[str, object]:
        if request.content_length is not None and request.content_length > limit:
            raise AccountsError("invalid_value", "request too large")
        try:
            data = json.loads(await request.text())
        except ValueError:
            raise AccountsError("invalid_value", "expected a JSON object") from None
        if not isinstance(data, dict):
            raise AccountsError("invalid_value", "expected a JSON object")
        return data

    async def _api_session(self, request: web.Request) -> web.Response:
        account = self._account_of(request)
        active = self._active_callsign()
        return web.json_response(
            {
                "ok": True,
                "first_account_needed": self._accounts.needs_first_account,
                "accounts_unusable": self._accounts.broken is not None,
                "account": account.public() if account is not None else None,
                # Who uses the station is told to logged-in accounts only (Z11).
                "busy": (active if account is not None else "another account")
                if active is not None and (account is None or active != account.callsign)
                else None,
                # Who uses the station, for the administrator's take-over window.
                "busy_since": self._active_since
                if active is not None and account is not None and account.admin
                else None,
                "busy_transmitting": self._core.tx_account() == active
                if active is not None and account is not None and account.admin
                else None,
            }
        )

    async def _api_first_account(self, request: web.Request) -> web.Response:
        try:
            body = await self._body(request)
            if not self._accounts.needs_first_account:
                raise AccountsError("forbidden", "the administrator account already exists")
            account = await asyncio.to_thread(
                functools.partial(self._accounts.create, only_first=True),
                body.get("callsign"),
                body.get("locator"),
                body.get("password"),
            )
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        logger.warning("account_created", extra=kv(account=account.callsign, first=True))
        return self._logged_in(request, account)

    def _logged_in(self, request: web.Request, account: Account) -> web.Response:
        response = web.json_response({"ok": True, "account": account.public()})
        self._set_cookie(request, response, self._accounts.new_session(account.callsign))
        return response

    async def _api_login(self, request: web.Request) -> web.Response:
        try:
            body = await self._body(request)
            account = await asyncio.to_thread(
                self._accounts.check_login, body.get("callsign"), body.get("password")
            )
            busy = self._active_callsign()
            # The administrator logs in even then: its page shows who works and
            # offers to take the station over (/api/take-over).
            if busy is not None and busy != account.callsign and not account.admin:
                raise AccountsError("account_busy", f"{busy} is logged in")
        except AccountsError as exc:
            if exc.code == "login_failed":
                # What was typed as the callsign is logged only if it looks like
                # one: a password typed into the wrong field must not (Z9).
                typed = str(body.get("callsign", "")).strip().upper()
                shown = typed if CALLSIGN.fullmatch(typed) else "(not a callsign)"
                logger.warning("login_failed", extra=kv(callsign=shown))
            return self._api_error(exc.code, exc.message)
        logger.info("logged_in", extra=kv(account=account.callsign))
        return self._logged_in(request, account)

    async def _api_take_over(self, request: web.Request) -> web.Response:
        """The administrator closes the pages of the account using the station and
        logs it out (owner's decision 2026-11-13): only on this explicit request,
        after the page has shown who it is; never on login or reconnecting."""
        try:
            admin = self._admin(request)
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        # Only the account using the station, the one the page has shown; other
        # accounts' remembered logins stay (audit 2026-11-15, A2).
        busy = self._active_callsign()
        if busy is not None and busy != admin.callsign:
            self._accounts.revoke_account(busy)
            self._close_pages(callsign=busy)
            logger.warning("logged_out_by_administrator", extra=kv(account=busy, by=admin.callsign))
        return web.json_response({"ok": True})

    async def _api_logout(self, request: web.Request) -> web.Response:
        token = request.cookies.get(COOKIE)
        account = self._accounts.session_account(token)
        if token is not None:
            self._accounts.revoke(token)
            self._close_pages(session=self._accounts.session_id(token))
        if account is not None:
            logger.info("logged_out", extra=kv(account=account.callsign))
        response = web.json_response({"ok": True})
        response.del_cookie(COOKIE, path="/")
        return response

    async def _api_password(self, request: web.Request) -> web.Response:
        account = self._account_of(request)
        if account is None:
            return self._api_error("not_logged_in", "log in first")
        try:
            body = await self._body(request)
            await asyncio.to_thread(
                self._accounts.check_login, account.callsign, body.get("old_password")
            )
            await asyncio.to_thread(
                self._accounts.set_password, account.callsign, body.get("new_password")
            )
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        logger.warning("password_changed", extra=kv(account=account.callsign))
        self._close_pages(callsign=account.callsign)  # they reconnect with the new cookie
        return self._logged_in(request, account)

    async def _api_settings(self, request: web.Request) -> web.Response:
        account = self._account_of(request)
        if account is None:
            return self._api_error("not_logged_in", "log in first")
        page = account.settings.get("page", {})
        return web.json_response({"ok": True, "page": page if isinstance(page, dict) else {}})

    async def _api_save_settings(self, request: web.Request) -> web.Response:
        account = self._account_of(request)
        if account is None:
            return self._api_error("not_logged_in", "log in first")
        try:
            page = (await self._body(request, MAX_SETTINGS_BODY)).get("page")
            if (
                not isinstance(page, dict)
                or len(page) > MAX_SETTINGS
                or not all(
                    isinstance(k, str) and isinstance(v, str) and len(v) <= MAX_SETTING_VALUE
                    for k, v in page.items()
                )
            ):
                raise AccountsError("invalid_value", "page: an object of strings")
            # The settings sent are added to the account's (owner's request
            # 2026-12-05): a page sends only those it changed, so two devices of
            # one account do not overwrite each other's.
            kept = account.settings.get("page", {})
            merged = {**(kept if isinstance(kept, dict) else {}), **page}
            if len(merged) > MAX_SETTINGS:
                raise AccountsError("invalid_value", f"at most {MAX_SETTINGS} settings")
            if len(json.dumps({"page": merged})) > MAX_SETTINGS_TOTAL:
                raise AccountsError(
                    "invalid_value", f"the settings together: at most {MAX_SETTINGS_TOTAL} bytes"
                )
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        self._accounts.save_settings(account.callsign, {**account.settings, "page": merged})
        return web.json_response({"ok": True})

    async def _api_set_locator(self, request: web.Request) -> web.Response:
        """An account's QTH locator: the administrator's only, for any account
        (D54; owner's decision 2026-12-18, data review Z10).

        Its ITU region decides where the account may transmit (rule 17), so it
        is never changed while that account transmits.
        """
        try:
            admin = self._admin(request)
            body = await self._body(request)
            target = body.get("callsign", admin.callsign)
            callsign = str(target).strip().upper() if isinstance(target, str) else ""
            if self._core.tx_account() == callsign:
                raise AccountsError("account_busy", "not while this account transmits")
            old, new = self._accounts.set_locator(callsign, body.get("locator"))
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        if old != new:
            logger.warning(
                "account_locator_changed",
                extra=kv(account=callsign, old=old, new=new, by=admin.callsign),
            )
        return web.json_response({"ok": True, "callsign": callsign, "locator": new})

    # config.toml from and to the page (D72): administrator only.

    def drop_stale_upload(self) -> None:
        """A config.toml staged before this start was not applied: it never is
        later (review 2026-12-16, W2). The helper reads and removes the file
        before it restarts this server."""
        if self._config_files is not None:
            with contextlib.suppress(OSError):
                self._config_files.staged.unlink(missing_ok=True)

    def _config_files_or_error(self) -> ConfigFiles:
        if self._config_files is None:
            raise AccountsError("config_unavailable", "this server was started without a file")
        return self._config_files

    async def _api_config(self, request: web.Request) -> web.Response:
        try:
            self._admin(request)
            where = self._config_files_or_error()
            text = await asyncio.to_thread(where.path.read_text, encoding="utf-8")
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        except (OSError, UnicodeDecodeError) as exc:
            return self._api_error("config_unavailable", f"cannot read the file: {exc}")
        return web.json_response(
            {
                "ok": True,
                "path": str(where.path),
                "text": text,
                "helper": where.helper_unit.exists(),
            }
        )

    async def _api_upload_config(self, request: web.Request) -> web.Response:
        """Checked, staged for the helper; new transmissions wait for the restart."""
        try:
            admin = self._admin(request)
            where = self._config_files_or_error()
            text = (await self._body(request, config_apply.MAX_CONFIG_BYTES * 2)).get("text")
            if not isinstance(text, str) or len(_utf8(text)) > config_apply.MAX_CONFIG_BYTES:
                raise AccountsError(
                    "invalid_value", f"text: at most {config_apply.MAX_CONFIG_BYTES} bytes"
                )
            current = await asyncio.to_thread(where.path.read_text, encoding="utf-8")
            problems = config_apply.validate(text, current)
            if problems:
                return web.json_response(
                    {
                        "ok": False,
                        "error": "invalid_value",
                        "message": "the configuration is not valid",
                        "problems": problems,
                    },
                    status=400,
                )
            if not where.helper_unit.exists():
                raise AccountsError(
                    "config_unavailable",
                    "this installation cannot replace the file: run the installer again",
                )
            if text == current:
                raise AccountsError("invalid_value", "the same as the current file")
            refusal = await self._core.begin_config_change()
            if refusal is not None:
                raise AccountsError("tx_busy", refusal)
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        except (OSError, UnicodeDecodeError) as exc:
            return self._api_error("config_unavailable", f"cannot read the file: {exc}")
        data = text.encode()
        sha = config_apply.digest(data)
        try:
            await asyncio.to_thread(_stage, where, data)
        except OSError as exc:
            self._core.end_config_change()
            return self._api_error("config_unavailable", f"cannot stage the file: {exc}")
        self._config_sha = sha
        logger.warning("config_upload_staged", extra=kv(account=admin.callsign, sha256=sha))
        return web.json_response({"ok": True, "sha256": sha})

    async def _api_config_result(self, request: web.Request) -> web.Response:
        """The helper's last outcome; a refusal ends the hold on transmissions."""
        try:
            self._admin(request)
            where = self._config_files_or_error()
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        result: object = None
        try:
            raw = await asyncio.to_thread(where.result.read_bytes)
            result = json.loads(raw[: config_apply.MAX_CONFIG_BYTES])
        except (OSError, ValueError):
            result = None
        if (
            isinstance(result, dict)
            and self._config_sha is not None
            and result.get("sha256") == self._config_sha
            and result.get("status") not in ("applied", "rolled_back")
        ):
            self._core.end_config_change()  # nothing was restarted
            self._config_sha = None
        return web.json_response(
            {"ok": True, "result": result, "changing": self._core.config_changing}
        )

    # SSTV transmission (D66): the picture, too large for a WebSocket message.

    async def _api_sstv_picture(self, request: web.Request) -> web.Response:
        """Raw RGB of the mode's size (``?mode=Martin 1``); an id for sstv_start."""
        account = self._account_of(request)
        if account is None:
            return self._api_error("not_logged_in", "log in first")
        busy = self._active_callsign()
        if busy is not None and busy != account.callsign:
            return self._api_error("account_busy", f"{busy} is using the station")
        if request.content_length is not None and request.content_length > MAX_SSTV_PICTURE:
            return self._api_error("invalid_value", "the picture is too large")
        chunks: list[bytes] = []
        size = 0
        async for chunk in request.content.iter_chunked(65536):
            size += len(chunk)
            if size > MAX_SSTV_PICTURE:
                return self._api_error("invalid_value", "the picture is too large")
            chunks.append(chunk)
        data = b"".join(chunks)
        try:
            mode, picture = parse_picture(request.query.get("mode"), data)
        except SstvError as exc:
            return self._api_error(exc.code, str(exc))
        picture_id = self._core.sstv_picture(account.callsign, mode, picture)
        return web.json_response({"ok": True, "picture": picture_id, "mode": mode.name})

    # Station log, ADIF (stage 9, D50): the account's own log only.

    async def _api_export_log(self, request: web.Request) -> web.StreamResponse:
        account = self._account_of(request)
        logbook = self._core.logbook
        if account is None:
            return self._api_error("not_logged_in", "log in first")
        if logbook is None:
            return self._api_error("no_log", "no station log on this server")
        station = Station(account.callsign, account.locator)
        text = await asyncio.to_thread(logbook.export_adif_apart, station)
        name = f"{account.callsign.replace('/', '-')}.adi"
        return web.Response(
            text=text,
            content_type="text/plain",
            charset="utf-8",
            headers={"Content-Disposition": f'attachment; filename="{name}"'},
        )

    # The EmComm message log (D69): the station's, for any logged-in account.

    async def _api_export_emcomm(self, request: web.Request) -> web.StreamResponse:
        log = self._core.emcomm
        if self._account_of(request) is None:
            return self._api_error("not_logged_in", "log in first")
        if log is None:
            return self._api_error("no_log", "no EmComm log on this server")
        kind = request.match_info["format"]
        name = f"emcomm-{time.strftime('%Y%m%dT%H%MZ', time.gmtime())}.{kind}"
        return web.Response(
            text=await asyncio.to_thread(log.export, kind),
            content_type="text/csv" if kind == "csv" else "text/plain",
            charset="utf-8",
            headers={"Content-Disposition": f'attachment; filename="{name}"'},
        )

    async def _api_import_log(self, request: web.Request) -> web.Response:
        account = self._account_of(request)
        logbook = self._core.logbook
        if account is None:
            return self._api_error("not_logged_in", "log in first")
        busy = self._active_callsign()
        if busy is not None and busy != account.callsign:
            # The import holds the server for seconds: not while another works.
            return self._api_error("account_busy", f"{busy} is using the station")
        if logbook is None:
            return self._api_error("no_log", "no station log on this server")
        if request.content_length is not None and request.content_length > MAX_IMPORT_BYTES:
            return self._api_error("invalid_value", "ADIF file larger than 5 MB")
        # Streamed: request.read() would stop at aiohttp's 1 MiB default.
        chunks: list[bytes] = []
        size = 0
        async for chunk in request.content.iter_chunked(65536):
            size += len(chunk)
            if size > MAX_IMPORT_BYTES:
                return self._api_error("invalid_value", "ADIF file larger than 5 MB")
            chunks.append(chunk)
        try:
            data = b"".join(chunks)  # decoded field by field (UTF-8, else CP1250; Z9)
            # In a thread with its own connection: 20 000 records took seconds,
            # and the event loop forwards the lease renewals (data review
            # 2026-12-18, Z4).
            result = await asyncio.to_thread(logbook.import_adif_apart, account.callsign, data)
        except LogbookError as exc:
            return self._api_error(exc.code, exc.message)
        logger.info("log_imported", extra=kv(account=account.callsign, **result))
        return web.json_response({"ok": True, **result})

    def _admin(self, request: web.Request) -> Account:
        account = self._account_of(request)
        if account is None:
            raise AccountsError("not_logged_in", "log in first")
        if not account.admin:
            raise AccountsError("forbidden", "only the administrator manages accounts")
        return account

    async def _api_accounts(self, request: web.Request) -> web.Response:
        try:
            self._admin(request)
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        accounts = [a.public() for a in self._accounts.accounts()]
        return web.json_response({"ok": True, "accounts": accounts})

    async def _api_add_account(self, request: web.Request) -> web.Response:
        try:
            admin = self._admin(request)
            body = await self._body(request)
            account = await asyncio.to_thread(
                self._accounts.create,
                body.get("callsign"),
                body.get("locator"),
                body.get("password"),
            )
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        logger.warning("account_created", extra=kv(account=account.callsign, by=admin.callsign))
        return web.json_response({"ok": True, "account": account.public()})

    async def _api_delete_account(self, request: web.Request) -> web.Response:
        callsign = request.match_info["callsign"].upper()
        try:
            admin = self._admin(request)
            self._accounts.delete(callsign)
        except AccountsError as exc:
            return self._api_error(exc.code, exc.message)
        logger.warning("account_deleted", extra=kv(account=callsign, by=admin.callsign))
        self._close_pages(callsign=callsign)
        return web.json_response({"ok": True})


def _utf8(text: str) -> bytes:
    """``text`` as UTF-8; a lone surrogate (valid in JSON, not in UTF-8) is a
    refusal, not an error 500 (data review 2026-12-18, Z5)."""
    try:
        return text.encode("utf-8")
    except UnicodeEncodeError:
        raise AccountsError("invalid_value", "text: not valid Unicode") from None


def _stage(where: ConfigFiles, data: bytes) -> None:
    """The file for the helper, whole or not at all (the path unit sees the final name)."""
    where.result.unlink(missing_ok=True)  # an old outcome is not this upload's
    tmp = where.staged.with_name(f".{where.staged.name}.new")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o640)
    try:
        config_apply.write_all(fd, data)  # all of it, or OSError (data review Z2)
        os.fsync(fd)
    finally:
        os.close(fd)
    config_apply.check_written(tmp, data)
    os.replace(tmp, where.staged)


# Requests answered at once, ahead of the page's queue (see serve()).
LEASE_KEEPING = frozenset({"tx_renew", "tx_release"})


# Answered beside the page's other requests too: takes about 10 s (D76).
LONG_REQUESTS = frozenset({"waterfall_calibration_measure"})


def _not_in_order(text: str) -> bool:
    """Whether a text request renews or releases a lease, or takes long;
    anything unparsable does not."""
    try:
        return parse_request(text.encode()).type in LEASE_KEEPING | LONG_REQUESTS
    except RequestError:
        return False


class _WebClient:
    """One browser connection: requests in, responses, events and lines out."""

    def __init__(  # noqa: PLR0913  (keyword-only option after the transport inputs)
        self,
        core: ServerCore,
        ws: web.WebSocketResponse,
        session: Session,
        outgoing: Outbox,
        server_traffic: Traffic,
        *,
        wire: WireMeter,
        all_wire: Callable[[], Wire],
        pages: Callable[[], list[dict[str, object]]] | None = None,
        session_live: Callable[[], bool] | None = None,
    ) -> None:
        self._core = core
        self._pages = pages  # the open pages, given only to an administrator's page
        # Whether the page's login session still lives: asked before every
        # transmit request, not only every SESSION_CHECK_S (server review S7).
        self._session_live = session_live
        self._close_after: object = None  # the answer after which the page is closed
        self._traffic = Traffic()  # this browser since it connected
        self._server_traffic = server_traffic
        self.wire = wire  # what the link really carried, after the compression
        self._all_wire = all_wire
        self._connected_at = time.monotonic()
        self._tailscaled: int | None = None  # its pid, for the resource window
        self._ws = ws
        self._session = session
        self._outgoing = outgoing
        self._subscriber: Subscriber | None = None
        # No waterfall lines while transmitting or tuning (the page's "pause on
        # TX", owner's decision 2026-12-21): the I/Q output does not carry the
        # transmitted signal (g90-measurements.md item 3).
        self._pause_tx = False
        # Lines the page acknowledges: no more under way than the link carries.
        self._flow = LineFlow()
        self._acks = False
        self._acknowledged = asyncio.Event()
        self._listener: Listener | None = None
        self._frames = 1  # audio frames per message (BUNDLE_FRAMES)
        self._gaps_logged_at: float | None = None  # the last audio_gaps logged
        self._monitor: asyncio.Task[None] | None = None
        self._log_listener: Callable[[str], None] | None = None
        self._tasks: list[asyncio.Task[None]] = []
        # Requests answered one after another, in the order they came.
        self._in_order: asyncio.Queue[str] = asyncio.Queue()
        self._lease_tasks: set[asyncio.Task[None]] = set()
        # Why the connection ended (page_closed in the log): the first reason wins.
        self._end_reason: str | None = None
        self._end_stream: str | None = None

    def _ended(self, reason: str, stream: str | None = None) -> None:
        if self._end_reason is None:
            self._end_reason = reason
            self._end_stream = stream

    def end(self) -> dict[str, object]:
        """Why and after how long the page's connection ended (a log record)."""
        reason = self._end_reason
        if reason is None:
            # serve() was cancelled when the connection was lost: aiohttp keeps
            # the heartbeat's timeout (no pong to a ping within HEARTBEAT_S).
            exc = self._ws.exception()
            if isinstance(exc, TimeoutError):
                reason = "no_pong"
            else:
                reason = "connection_error" if exc is not None else "connection_lost"
        record: dict[str, object] = {"reason": reason}
        if self._end_stream is not None:
            record["stream"] = self._end_stream
        record["close_code"] = self._ws.close_code
        record["connected_s"] = round(time.monotonic() - self._connected_at, 1)
        return record

    async def _send_failed(self, stream: str, exc: BaseException) -> None:
        self._ended("send_timeout" if isinstance(exc, TimeoutError) else "send_error", stream)
        await self._ws.close()

    async def serve(self) -> None:
        self._tasks.append(asyncio.create_task(self._send_messages()))
        self._tasks.append(asyncio.create_task(self._answer_in_order()))
        while True:
            message = await self._ws.receive()
            if message.type is WSMsgType.CLOSE:
                self._ended("client_closed")  # the page closed it; its code is close_code
                break
            if message.type is WSMsgType.ERROR:
                lost = isinstance(self._ws.exception(), TimeoutError)  # see end()
                self._ended("no_pong" if lost else "connection_error")
                break
            if message.type is WSMsgType.CLOSED:
                self._ended("connection_lost")  # gone without a closing handshake
                break
            if message.type is WSMsgType.CLOSING:
                self._ended("server_closed")
                break
            if message.type is WSMsgType.BINARY:
                self._count("received", len(message.data))
                if message.data[:1] == bytes([FRAME_LINE_ACK]):
                    self._flow.acknowledged(message.data)
                    self._acknowledged.set()
                    continue
                # Audio for the radio (stage 4): played only during this session's lease.
                self._core.tx_audio_frame(self._session, message.data)
                continue
            if message.type is not WSMsgType.TEXT:
                # text requests and binary frames only; anything else ends the session
                self._ended("bad_message")
                break
            self._count("received", len(message.data))
            if _not_in_order(message.data):
                # Renewing or releasing the lease never waits behind this page's
                # other requests: one waiting for the radio (up to a CAT timeout
                # each, in the shared CAT queue) would hold a renewal back past
                # the lease timeout and end a transmission of a page that is
                # alive. The renewal still comes from the page (rule 5).
                task = asyncio.create_task(self._answer_now(message.data))
                self._lease_tasks.add(task)
                task.add_done_callback(self._lease_tasks.discard)
            else:
                if self._in_order.qsize() >= MAX_WAITING_REQUESTS:
                    # A page gone wrong must not fill the server's memory; its
                    # lease, if any, ends with the connection (rule 5).
                    logger.warning(
                        "page_sends_too_much", extra=kv(source=self._session.context.source)
                    )
                    self._ended("too_many_requests")
                    break
                self._in_order.put_nowait(message.data)

    async def _answer_in_order(self) -> None:
        while True:
            text = await self._in_order.get()
            self._outgoing.put_nowait(await self._answer(text))

    async def _answer_now(self, text: str) -> None:
        self._outgoing.put_nowait(await self._answer(text))

    async def _answer(self, text: str) -> Message:
        try:
            request = parse_request(text.encode())
        except RequestError as exc:
            return error(exc.request_id, exc.code, exc.message)
        refusal = self._core.permission_refusal(self._session, request)
        if refusal is not None:
            return refusal
        if (
            request.type in TRANSMIT_REQUESTS
            and self._session_live is not None
            and not self._session_live()
        ):
            # Losing the session during TX ends the lease (rule 16): at once,
            # not at the next periodic check.
            logger.info("session_ended", extra=kv(source=self._session.context.source))
            self._ended("session_ended")
            # Closed right after this answer is sent, so the page reads why;
            # closing ends the lease (close_session).
            self._close_after = request.id
            return error(request.id, FORBIDDEN, "the login session has ended; log in again")
        try:
            return await self._answer_request(request)
        except Exception:
            # One failing request must not stop this page's answers (server
            # review 2026-12-18, S4); the page gets an error and the log the cause.
            logger.exception("request_failed", extra=kv(type=request.type))
            return error(request.id, INTERNAL_ERROR, "the server failed on this request")

    async def _answer_request(self, request: Request) -> Message:
        match request.type:
            case "waterfall_subscribe":
                return self._subscribe(request)
            case "waterfall_unsubscribe":
                self._unsubscribe()
                return ok(request.id)
            case "audio_subscribe":
                return self._listen(request)
            case "audio_unsubscribe":
                self._stop_listening()
                return ok(request.id)
            case "tx_buffer":
                return self._tx_buffer(request)
            case "audio_gaps":
                return self._log_gaps(request)
            case "system_subscribe":
                self._stop_monitor()
                self._monitor = asyncio.create_task(self._send_stats())
                return ok(request.id, interval_s=INTERVAL_S)
            case "system_unsubscribe":
                self._stop_monitor()
                return ok(request.id)
            case "cluster_subscribe" | "cluster_unsubscribe":
                self._outgoing.forget("cluster_")  # the answer brings them
                return await self._core.handle(self._session, request)
            case "log_subscribe":
                self._outgoing.forget("log_")
                return self._log_subscribe(request)
            case "log_unsubscribe":
                self._log_unsubscribe()
                return ok(request.id)
            case _:
                return await self._core.handle(self._session, request)

    def _subscribe(self, request: Request) -> Message:
        hub, iq = self._core.waterfall, self._core.iq
        if hub is None or iq is None:
            return error(request.id, IQ_UNAVAILABLE, IQ_OFF)
        bins = request.fields.get("bins")
        fft_size = iq.config.fft_size
        if (
            isinstance(bins, bool)
            or not isinstance(bins, int)
            or not MIN_BINS <= bins <= min(MAX_BINS, fft_size)
            or bins & (bins - 1)
        ):
            return error(
                request.id,
                INVALID_VALUE,
                f"'bins' must be a power of two from {MIN_BINS} to {fft_size}",
            )
        speed = request.fields.get("speed", DEFAULT_SPEED)
        if not isinstance(speed, str) or speed not in SPEEDS:
            return error(request.id, INVALID_VALUE, f"'speed' must be one of {', '.join(SPEEDS)}")
        level_step = request.fields.get("level_step", DEFAULT_LEVEL_STEP)
        if type(level_step) is not int or level_step not in LEVEL_STEPS:
            steps = ", ".join(map(str, LEVEL_STEPS))
            return error(request.id, INVALID_VALUE, f"'level_step' must be one of {steps}")
        pause_tx = request.fields.get("pause_tx", False)
        if not isinstance(pause_tx, bool):
            return error(request.id, INVALID_VALUE, "'pause_tx' must be true or false")
        acks = request.fields.get("acks", False)
        if not isinstance(acks, bool):
            return error(request.id, INVALID_VALUE, "'acks' must be true or false")
        every = SPEEDS[speed]
        self._unsubscribe()
        self._subscriber = hub.subscribe(bins, every, level_step)
        self._pause_tx = pause_tx
        self._acks = acks
        self._tasks.append(asyncio.create_task(self._send_lines(self._subscriber)))
        return ok(
            request.id,
            bins=bins,
            speed=speed,
            level_step=level_step,
            pause_tx=pause_tx,
            acks=acks,
            line_rate=iq.config.line_rate / every,
        )

    def _unsubscribe(self) -> None:
        if self._subscriber is not None and self._core.waterfall is not None:
            self._core.waterfall.unsubscribe(self._subscriber)
        self._subscriber = None

    # Receive audio (stage 3): one listener for the whole server.

    def _listen(self, request: Request) -> Message:
        audio = self._core.audio
        if audio is None:
            return error(request.id, AUDIO_UNAVAILABLE, "no [audio] section in the configuration")
        codec = request.fields.get("codec")
        bitrate = request.fields.get("bitrate")
        complexity = request.fields.get("complexity")
        if complexity is not None and (
            isinstance(complexity, bool) or not isinstance(complexity, int)
        ):
            return error(request.id, INVALID_VALUE, "'complexity' must be an integer 0 to 10")
        frames = request.fields.get("frames", 1)
        if type(frames) is not int or frames not in BUNDLE_FRAMES:
            choices = " or ".join(map(str, BUNDLE_FRAMES))
            return error(request.id, INVALID_VALUE, f"'frames' must be {choices}")
        # A wrong request is refused before it ends the listening it would
        # replace (audit 2026-11-15, A3).
        try:
            audio.check_listen(
                codec if isinstance(codec, str) else "",
                bitrate if isinstance(bitrate, int) and not isinstance(bitrate, bool) else None,
                complexity,
            )
        except ValueError as exc:
            return error(request.id, INVALID_VALUE, str(exc))
        self._stop_listening()
        try:
            listener = audio.subscribe(
                codec if isinstance(codec, str) else "",
                bitrate if isinstance(bitrate, int) and not isinstance(bitrate, bool) else None,
                complexity,
            )
        except AudioBusyError as exc:
            return error(request.id, AUDIO_BUSY, str(exc))
        except ValueError as exc:
            return error(request.id, INVALID_VALUE, str(exc))
        except OpusUnavailableError as exc:
            return error(request.id, AUDIO_UNAVAILABLE, str(exc))
        self._listener = listener
        self._frames = frames
        self._tasks.append(asyncio.create_task(self._send_audio(listener)))
        return ok(
            request.id,
            codec=codec,
            bitrate=bitrate,
            sample_rate=AUDIO_SAMPLE_RATE,
            frames=frames,
        )

    async def _bundle(self, listener: Listener, first: bytes) -> list[bytes]:
        """``first`` and what follows it up to ``self._frames`` audio frames;
        what came within BUNDLE_WAIT_S when the audio stops."""
        frames = [first]
        audio = int(first[0] == FRAME_AUDIO)
        deadline = asyncio.get_running_loop().time() + BUNDLE_WAIT_S
        while audio < self._frames:
            left = deadline - asyncio.get_running_loop().time()
            try:
                frame = await asyncio.wait_for(listener.queue.get(), max(0.0, left))
            except TimeoutError:
                break
            frames.append(frame)
            audio += frame[0] == FRAME_AUDIO
        return frames

    def _log_gaps(self, request: Request) -> Message:
        try:
            report = parse_gap_report(request.fields)
        except GapReportError as exc:
            return error(request.id, INVALID_VALUE, str(exc))
        now = time.monotonic()
        if self._gaps_logged_at is not None and now - self._gaps_logged_at < REPORT_EVERY_S:
            return ok(request.id, logged=False)  # a page sending too often: not logged
        self._gaps_logged_at = now
        subscriber = self._subscriber
        waterfall = "off"
        if subscriber is not None:
            waterfall = next((s for s, n in SPEEDS.items() if n == subscriber.every), "on")
        logger.info(
            "rx_audio_gap",
            extra=kv(
                account=self._session.context.account,
                source=self._session.context.source,
                gaps=report.gaps,
                silent_ms=report.silent_ms,
                longest_ms=report.longest_ms,
                buffer_ms=report.buffer_ms,
                delay_ms=report.delay_ms,
                waterfall=waterfall,
            ),
        )
        return ok(request.id, logged=True)

    def _tx_buffer(self, request: Request) -> Message:
        """The page's margin for its voice, from its next lease on."""
        start, most = request.fields.get("start_ms"), request.fields.get("max_ms")
        if (
            type(start) is not int
            or type(most) is not int
            or not 0 <= start <= most <= TX_MAX_BUFFER_MS
        ):
            return error(
                request.id,
                INVALID_VALUE,
                f"'start_ms' and 'max_ms' must be integers, 0 <= start_ms <= max_ms <= "
                f"{TX_MAX_BUFFER_MS}",
            )
        self._session.tx_buffer_ms = (start, most)
        return ok(request.id, start_ms=start, max_ms=most)

    def _stop_listening(self) -> None:
        if self._listener is not None and self._core.audio is not None:
            self._core.audio.unsubscribe(self._listener)
        self._listener = None

    async def _send_audio(self, listener: Listener) -> None:
        while self._listener is listener:
            frame = await listener.queue.get()
            if self._frames > 1:
                frame = encode_bundle(await self._bundle(listener, frame))
            self._count("audio", len(frame))
            try:
                await asyncio.wait_for(self._ws.send_bytes(frame), SEND_TIMEOUT_S)
            except (TimeoutError, ConnectionError, RuntimeError) as exc:
                await self._send_failed("audio", exc)
                return

    # Resource window: /proc is read only while it is open (server/sysmon.py).

    def _processes(self) -> list[tuple[str, int | None]]:
        processes = [("server", os.getpid()), ("guard", self._core.guard.peer_pid)]
        # Remote access goes through Tailscale: shown while its daemon runs.
        self._tailscaled = find_process("tailscaled", hint=self._tailscaled)
        if self._tailscaled is not None:
            processes.append(("tailscaled", self._tailscaled))
        return processes

    def _count(self, kind: str, size: int) -> None:
        for traffic in (self._traffic, self._server_traffic):
            setattr(traffic, kind, getattr(traffic, kind) + size)

    def summary(self) -> dict[str, object]:
        """This page's connection: how long and how many bytes each way."""
        t = self._traffic
        wire = self.wire.read()
        return {
            "connected_s": round(time.monotonic() - self._connected_at, 1),
            "sent_bytes": t.waterfall + t.audio + t.messages if wire is None else wire.sent,
            "received_bytes": t.received if wire is None else wire.received,
        }

    def _network(self) -> dict[str, object]:
        wire = self.wire.read()
        return {
            "wire": None
            if wire is None
            else {"browser": wire.as_dict(), "server": self._all_wire().as_dict()},
            "browser": self._traffic.as_dict(),
            "server": self._server_traffic.as_dict(),
            "connected_s": round(time.monotonic() - self._connected_at, 1),
        }

    async def _send_stats(self) -> None:
        core = self._core
        monitor = SystemMonitor(
            self._processes,
            disk_path=core.state_dir,
            clock_synchronized=lambda: core.clock.synchronized,
        )
        while True:
            extra: dict[str, object] = {} if self._pages is None else {"pages": self._pages()}
            stats = event("system_stats", **monitor.sample(), network=self._network(), **extra)
            self._outgoing.put_nowait(stats)
            await asyncio.sleep(INTERVAL_S)

    # System log window: the server's recent INFO+ lines, then each new one.

    def _log_subscribe(self, request: Request) -> Message:
        self._log_unsubscribe()
        loop = asyncio.get_running_loop()
        outgoing = self._outgoing

        def listener(line: str) -> None:
            # Log records may come from other threads (audio, I/Q).
            loop.call_soon_threadsafe(outgoing.put_nowait, event("log_line", line=line))

        self._log_listener = listener
        return ok(request.id, lines=LOG_BUFFER.subscribe(listener))

    def _log_unsubscribe(self) -> None:
        if self._log_listener is not None:
            LOG_BUFFER.unsubscribe(self._log_listener)
            self._log_listener = None

    def _stop_monitor(self) -> None:
        if self._monitor is not None:
            self._monitor.cancel()
            self._monitor = None

    async def _send_messages(self) -> None:
        while (message := await self._outgoing.get()) is not None:
            text = json.dumps(message)
            self._count("messages", len(text))
            try:
                await asyncio.wait_for(self._ws.send_str(text), SEND_TIMEOUT_S)
            except (TimeoutError, ConnectionError, RuntimeError) as exc:
                await self._send_failed("messages", exc)
                return
            if self._close_after is not None and message.get("id") == self._close_after:
                await self._ws.close()
                return

    async def _room_for_a_line(self) -> None:
        """Until the link has carried enough of the lines sent before (line_flow.py);
        meanwhile the subscriber's queue drops the oldest."""
        while self._acks and (wait_s := self._flow.wait_s()) != 0:
            self._acknowledged.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._acknowledged.wait(), wait_s)

    async def _send_lines(self, subscriber: Subscriber) -> None:
        while self._subscriber is subscriber:
            await self._room_for_a_line()
            if self._subscriber is not subscriber:
                return
            frame = await subscriber.queue.get()
            if self._pause_tx and self._core.transmitting:
                continue
            if self._acks:
                self._flow.sent(line_seq(frame))
            self._count("waterfall", len(frame))
            try:
                await asyncio.wait_for(self._ws.send_bytes(frame), SEND_TIMEOUT_S)
            except (TimeoutError, ConnectionError, RuntimeError) as exc:
                await self._send_failed("waterfall", exc)
                return

    def stop(self) -> None:
        self._unsubscribe()
        self._stop_listening()
        self._stop_monitor()
        self._log_unsubscribe()
        self._outgoing.put_nowait(None)
        for task in [*self._tasks, *self._lease_tasks]:
            task.cancel()
