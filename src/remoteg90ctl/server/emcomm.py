# SPDX-License-Identifier: GPL-3.0-or-later
"""The EmComm message log (decisions.md D69; AGENTS.md section 10).

One log for the station, in one SQLite database in the server's state
directory: the messages received and sent in an emergency net, in the form of
the IARU HF International Emergency Operating Procedure. Every entry has the
account that made it.

- A message has versions of its content. A draft is changed in place; a
  message already sent or received is never changed silently: a correction is
  a new version, and the first one stays.
- What happened to it (sent, confirmed, passed on, ...) is a list of events,
  each with its time, the other station, frequency and mode. Events are only
  added.
- Nothing is deleted by the program; only a draft can be deleted at all.
- Beside the messages: the stations in the net (checked in by the operator,
  with the last contact) and who took over the duty. Each change is also an
  entry of its own, which stays.

Nothing here transmits or changes the radio. What a message says is untrusted
text: bounded, without control characters, and only ever shown as text.

Standard library only (``sqlite3``).
"""

import contextlib
import csv
import io
import json
import math
import os
import re
import sqlite3
import time
from collections.abc import Iterator
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

EMCOMM_FILE = "emcomm.sqlite"
SCHEMA_VERSION = 1
# The preamble: complete, the quick one (number, station, time) or none.
FORMS = ("full", "quick", "free")
TEMPLATES = ("international", "polish")
PRECEDENCES = ("E", "P", "R")  # emergency, priority, routine
# The states a message goes through; the last event gives the present one.
# "interrupted": a transmission of it by RTTY or JS8 was cut, so the other
# station has at most a part (owner's decision 2026-12-13).
SENT_STATES = ("sent", "interrupted", "confirmed", "undelivered")
RECEIVED_STATES = ("passed_on", "interrupted", "delivered")
# A request is one line of at most 4096 bytes (protocol.MAX_LINE_BYTES); 1000
# characters are also about what RTTY sends within the guard's 180 s.
MAX_TEXT = 1000
MAX_LINE = 200  # address, signature, note
MAX_PLACE = 60
MAX_NUMBER = 99999
MAX_CHECK = 999
# The log cannot fill the disk, nor hold the event loop while it is searched.
MAX_MESSAGES = 10000
MAX_VERSIONS = 100  # of one message, and as many events
MAX_LIST = 500
# The stations in the net.
MAX_STATIONS = 1000
MAX_NET_EVENTS = 20000
MAX_POWER = 40  # "battery", "mains, generator"
MAX_OPERATOR = 40
MAX_DUTY = 20  # hand-overs listed
OUT_SHOWN_S = 86400  # a station checked out is still listed for a day
MAX_AGO_S = 30 * 86400  # an entry written down afterwards
SAME_EVENT_S = 10  # the page sends an entry again when it did not hear the answer
# What happened to a message that means a contact with the station named.
CONTACT_STATES = ("received", "sent", "confirmed", "passed_on")
CALL = re.compile(r"(?=.*[0-9A-Z])[A-Z0-9/]{1,20}")
GROUP = re.compile(r"@[A-Z0-9/]{1,12}")
MODE = re.compile(r"[A-Z0-9/-]{1,12}")
TIME = re.compile(r"([01][0-9]|2[0-3])[0-5][0-9]")
CONTENT_FIELDS = frozenset(
    {
        "form",
        "template",
        "exercise",
        "number",
        "precedence",
        "origin",
        "check",
        "place",
        "time",
        "date",
        "address",
        "text",
        "signature",
    }
)
EMCOMM_REQUESTS = frozenset(
    {
        "emcomm_list",
        "emcomm_get",
        "emcomm_add",
        "emcomm_update",
        "emcomm_mark",
        "emcomm_delete",
    }
)
NET_KINDS = {
    "check_in": "checked in",
    "changed": "details changed",
    "heard": "heard",
    "check_out": "checked out",
    "removed": "taken off the list, a mistake",
    "hand_over": "took over the duty",
}
EMCOMM_NET_REQUESTS = frozenset(
    {
        "emcomm_stations",
        "emcomm_station_in",
        "emcomm_station_heard",
        "emcomm_station_out",
        "emcomm_station_remove",
        "emcomm_hand_over",
    }
)
# A spreadsheet would run a cell beginning with one of these as a formula.
FORMULA_START = ("=", "+", "-", "@", "\t")


class EmcommError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _invalid(message: str) -> EmcommError:
    return EmcommError("invalid_value", message)


def count_words(text: str) -> int:
    """The check: the words of the text, as divided by spaces. A number, a
    hyphenated word, "stop" and "X" are one word each."""
    return len(text.split())


def _text(value: object, name: str, limit: int, *, lines: bool = False) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise _invalid(f"{name}: text expected")
    text = value.replace("\r\n", "\n").strip()
    if len(text) > limit:
        raise _invalid(f"{name}: at most {limit} characters")
    if any(not c.isprintable() and not (lines and c == "\n") for c in text):
        raise _invalid(f"{name}: characters that cannot be shown")
    return text


def _call(value: object, name: str, *, group: bool = False) -> str:
    call = _text(value, name, 20).upper()
    if call and not CALL.fullmatch(call) and not (group and GROUP.fullmatch(call)):
        raise _invalid(f"{name}: a callsign{' or a group' if group else ''} expected")
    return call


def _integer(value: object, name: str, low: int, high: int) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise _invalid(f"{name}: a whole number from {low} to {high}")
    return value


def _choice(value: object, name: str, choices: tuple[str, ...]) -> str:
    if not isinstance(value, str) or value not in choices:
        raise _invalid(f"{name}: one of {', '.join(choices)}")
    return value


def clean_content(content: object) -> dict[str, Any]:
    """The content of a message, checked; what is missing is empty or ``None``.

    Nothing is corrected but spaces at the ends and the case of calls: a
    message is kept exactly as it was written or received.
    """
    if not isinstance(content, dict):
        raise _invalid("content: an object expected")
    unknown = set(content) - CONTENT_FIELDS
    if unknown:
        raise _invalid(f"content: unknown field(s) {', '.join(sorted(map(str, unknown)))}")
    exercise = content.get("exercise", False)
    if not isinstance(exercise, bool):
        raise _invalid("exercise: true or false")
    precedence = content.get("precedence")
    filed_time = _text(content.get("time"), "time", 4)
    if filed_time and not TIME.fullmatch(filed_time):
        raise _invalid("time: HHMM in UTC expected")
    filed_date = _text(content.get("date"), "date", 10)
    if filed_date:
        try:
            if date.fromisoformat(filed_date).isoformat() != filed_date:
                raise ValueError
        except ValueError:
            raise _invalid("date: YYYY-MM-DD expected") from None
    return {
        "form": _choice(content.get("form", "full"), "form", FORMS),
        "template": _choice(content.get("template", "international"), "template", TEMPLATES),
        "exercise": exercise,
        "number": _integer(content.get("number"), "number", 1, MAX_NUMBER),
        "precedence": ""
        if precedence in (None, "")
        else _choice(precedence, "precedence", PRECEDENCES),
        "origin": _call(content.get("origin"), "origin"),
        "check": _integer(content.get("check"), "check", 0, MAX_CHECK),
        "place": _text(content.get("place"), "place", MAX_PLACE),
        "time": filed_time,
        "date": filed_date,
        "address": _text(content.get("address"), "address", MAX_LINE, lines=True),
        "text": _text(content.get("text"), "text", MAX_TEXT, lines=True),
        "signature": _text(content.get("signature"), "signature", MAX_LINE, lines=True),
    }


def missing_fields(content: dict[str, Any]) -> list[str]:
    """What a message of ours still needs before it may be marked as sent."""
    needed = {
        "full": (
            "number",
            "precedence",
            "origin",
            "place",
            "time",
            "date",
            "address",
            "text",
            "signature",
        ),
        "quick": ("number", "origin", "time", "address", "text"),
        "free": ("text",),
    }[content["form"]]
    return [name for name in needed if content[name] in (None, "")]


class EmcommLog:
    def __init__(self, state_dir: Path, *, clock: Any = time.time, read_only: bool = False) -> None:
        self._path = state_dir / EMCOMM_FILE
        self._clock = clock
        if read_only:
            uri = f"{self._path.resolve().as_uri()}?mode=ro"
            self._db = sqlite3.connect(uri, uri=True, isolation_level=None)
            self._db.row_factory = sqlite3.Row
            self._db.execute("BEGIN")  # one state of the log for the whole export
            return
        state_dir.mkdir(parents=True, exist_ok=True)
        if not self._path.exists():
            # Created private: SQLite gives its -wal and -shm files the same mode.
            os.close(os.open(self._path, os.O_WRONLY | os.O_CREAT, 0o600))
        self._db = sqlite3.connect(self._path, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        try:
            version = int(self._db.execute("PRAGMA user_version").fetchone()[0])
            if version > SCHEMA_VERSION:
                raise sqlite3.DatabaseError(f"made by a newer program (format {version})")
            self._db.execute("PRAGMA journal_mode=WAL")
            self._db.execute("PRAGMA synchronous=FULL")
            self._db.execute("PRAGMA foreign_keys=ON")
            self._db.executescript(
                """
                CREATE TABLE IF NOT EXISTS message (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    direction TEXT NOT NULL CHECK (direction IN ('received', 'sent')),
                    account TEXT NOT NULL,
                    created REAL NOT NULL,
                    state TEXT NOT NULL,
                    number INTEGER
                );
                CREATE TABLE IF NOT EXISTS version (
                    message_id INTEGER NOT NULL REFERENCES message (id) ON DELETE CASCADE,
                    n INTEGER NOT NULL,
                    at REAL NOT NULL,
                    account TEXT NOT NULL,
                    content TEXT NOT NULL,
                    search TEXT NOT NULL,
                    PRIMARY KEY (message_id, n)
                );
                CREATE TABLE IF NOT EXISTS event (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    message_id INTEGER NOT NULL REFERENCES message (id) ON DELETE CASCADE,
                    state TEXT NOT NULL,
                    at REAL NOT NULL,
                    recorded REAL NOT NULL,
                    account TEXT NOT NULL,
                    station TEXT NOT NULL,
                    freq_hz INTEGER,
                    mode TEXT NOT NULL,
                    note TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS event_by_message ON event (message_id);
                CREATE TABLE IF NOT EXISTS station (
                    call TEXT PRIMARY KEY,
                    place TEXT NOT NULL,
                    power TEXT NOT NULL,
                    note TEXT NOT NULL,
                    account TEXT NOT NULL,
                    checked_in REAL NOT NULL,
                    last_contact REAL NOT NULL,
                    mode TEXT NOT NULL,
                    checked_out REAL
                );
                CREATE TABLE IF NOT EXISTS net_event (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    kind TEXT NOT NULL,
                    station TEXT NOT NULL,
                    at REAL NOT NULL,
                    recorded REAL NOT NULL,
                    account TEXT NOT NULL,
                    freq_hz INTEGER,
                    mode TEXT NOT NULL,
                    note TEXT NOT NULL,
                    exercise INTEGER NOT NULL
                );
                """
            )
            self._db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
        except BaseException:
            self._db.close()
            raise
        with contextlib.suppress(OSError):
            self._path.chmod(0o600)

    def close(self) -> None:
        self._db.close()

    def now(self) -> float:
        return float(self._clock())

    @contextlib.contextmanager
    def _transaction(self) -> Iterator[None]:
        """All of a change or nothing of it."""
        self._db.execute("BEGIN IMMEDIATE")
        try:
            yield
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        self._db.execute("COMMIT")

    # Reading

    def get(self, message_id: int) -> dict[str, Any]:
        """A message with all its versions and events."""
        row = self._row(message_id)
        versions = [
            {
                "n": v["n"],
                "at": v["at"],
                "account": v["account"],
                "content": json.loads(v["content"]),
            }
            for v in self._db.execute(
                "SELECT n, at, account, content FROM version WHERE message_id=? ORDER BY n",
                (message_id,),
            )
        ]
        return {**self._summary(row), "history": versions, "events": self._events(message_id)}

    def messages(self, search: str = "", limit: int = 100) -> tuple[list[dict[str, Any]], int]:
        """The log, newest first, and how many messages match ``search``
        (a part of any field of the latest version or of a station's call)."""
        wanted = search.strip().casefold()
        # One query: the server's event loop waits for it (a lease is renewed there).
        matching = """
            FROM message m WHERE :wanted = ''
            OR EXISTS (SELECT 1 FROM version v WHERE v.message_id = m.id
                       AND v.n = (SELECT MAX(n) FROM version WHERE message_id = m.id)
                       AND instr(v.search, :wanted) > 0)
            OR EXISTS (SELECT 1 FROM event e WHERE e.message_id = m.id
                       AND instr(lower(e.station), :wanted) > 0)
            """
        total = self._db.execute(f"SELECT COUNT(*) {matching}", {"wanted": wanted}).fetchone()[0]
        rows = self._db.execute(
            f"SELECT m.* {matching} ORDER BY m.created DESC, m.id DESC LIMIT :count",
            {"wanted": wanted, "count": max(1, min(limit, MAX_LIST))},
        ).fetchall()
        return [self._summary(row) for row in rows], int(total)

    def _row(self, message_id: int) -> sqlite3.Row:
        row: sqlite3.Row | None = self._db.execute(
            "SELECT * FROM message WHERE id=?", (message_id,)
        ).fetchone()
        if row is None:
            raise EmcommError("unknown_message", f"no message {message_id}")
        return row

    def _events(self, message_id: int) -> list[dict[str, Any]]:
        """In the order they were recorded; ``at`` is when they happened."""
        return [
            dict(e)
            for e in self._db.execute(
                "SELECT state, at, recorded, account, station, freq_hz, mode, note"
                " FROM event WHERE message_id=? ORDER BY id",
                (message_id,),
            )
        ]

    def _summary(self, row: sqlite3.Row) -> dict[str, Any]:
        latest = self._db.execute(
            "SELECT n, content FROM version WHERE message_id=? ORDER BY n DESC LIMIT 1",
            (row["id"],),
        ).fetchone()
        last = self._db.execute(
            "SELECT state, at, station, freq_hz, mode FROM event"
            " WHERE message_id=? ORDER BY id DESC LIMIT 1",
            (row["id"],),
        ).fetchone()
        content = json.loads(latest["content"])
        words = count_words(content["text"])
        return {
            "id": row["id"],
            "direction": row["direction"],
            "account": row["account"],
            "created": row["created"],
            "state": row["state"],
            "versions": latest["n"],
            "content": content,
            "words": words,
            # None: the message came without a check.
            "check_ok": None if content["check"] is None else content["check"] == words,
            "last_event": dict(last) if last is not None else None,
        }

    # Writing

    def add(
        self, account: str, direction: object, content: object, event: object = None
    ) -> dict[str, Any]:
        """A message received (``event``: when, from whom, on what frequency
        and mode), or a draft of one to be sent."""
        kind = _choice(direction, "direction", ("received", "sent"))
        body = clean_content(content)
        if kind == "received":
            if not body["text"]:
                raise _invalid("text: empty")
            happened = self._event_fields(event)
            if not happened["station"]:
                raise _invalid("station: the station it was received from")
        elif event is not None:
            raise _invalid("event: a message to be sent begins as a draft")
        now = self._clock()
        with self._transaction():
            total = self._db.execute("SELECT COUNT(*) FROM message").fetchone()[0]
            if total >= MAX_MESSAGES:
                raise EmcommError("emcomm_full", f"at most {MAX_MESSAGES} messages")
            if kind == "sent":
                body = self._as_ours(body)
            state = "received" if kind == "received" else "draft"
            cursor = self._db.execute(
                "INSERT INTO message (direction, account, created, state, number)"
                " VALUES (?, ?, ?, ?, ?)",
                (kind, account, now, state, body["number"]),
            )
            message_id = int(cursor.lastrowid or 0)
            self._insert_version(message_id, 1, now, account, body)
            if kind == "received":
                self._insert_event(message_id, state, account, happened)
        return self.get(message_id)

    def update(self, account: str, message_id: int, content: object) -> dict[str, Any]:
        """New content: a draft is changed in place, anything else gets a new
        version (the same content again changes nothing)."""
        body = clean_content(content)
        with self._transaction():
            row = self._row(message_id)
            if row["direction"] == "sent":
                body = self._as_ours(body)
            latest = self._db.execute(
                "SELECT n, content FROM version WHERE message_id=? ORDER BY n DESC LIMIT 1",
                (message_id,),
            ).fetchone()
            if json.loads(latest["content"]) == body:
                return self.get(message_id)
            now = self._clock()
            if row["state"] == "draft":
                self._db.execute(
                    "UPDATE version SET at=?, account=?, content=?, search=?"
                    " WHERE message_id=? AND n=?",
                    (now, account, _dump(body), _searchable(body), message_id, latest["n"]),
                )
            else:
                if row["direction"] == "sent":
                    self._refuse_incomplete(body)
                elif not body["text"]:
                    raise _invalid("text: empty")
                if latest["n"] >= MAX_VERSIONS:
                    raise EmcommError("emcomm_full", f"at most {MAX_VERSIONS} versions")
                self._insert_version(message_id, latest["n"] + 1, now, account, body)
            self._db.execute("UPDATE message SET number=? WHERE id=?", (body["number"], message_id))
        return self.get(message_id)

    def mark(
        self,
        account: str,
        message_id: int,
        state: object,
        event: object = None,
        content: object = None,
    ) -> dict[str, Any]:
        """Something happened to a message: the operator says so. Nothing is
        sent by this. ``content``: what was sent, when the page sent it; a draft
        changed since then keeps it as the first version, the change being a
        correction made later."""
        happened = self._event_fields(event)
        sent_body = None if content is None else clean_content(content)
        with self._transaction():
            row = self._row(message_id)
            if self._written_already(message_id, state, account, happened):
                return self.get(message_id)
            states = SENT_STATES if row["direction"] == "sent" else RECEIVED_STATES
            wanted = _choice(state, "state", states)
            if row["state"] == "draft":
                if wanted not in ("sent", "interrupted"):
                    raise _invalid("state: a draft is first sent")
                body = self._summary(row)["content"]
                if sent_body is not None:
                    sent_body = self._as_ours(sent_body)
                self._refuse_incomplete(body if sent_body is None else sent_body)
                if sent_body is not None and sent_body != body:
                    self._keep_what_was_sent(message_id, sent_body, account, happened["at"])
            count = self._db.execute(
                "SELECT COUNT(*) FROM event WHERE message_id=?", (message_id,)
            ).fetchone()[0]
            if count >= MAX_VERSIONS:
                raise EmcommError("emcomm_full", f"at most {MAX_VERSIONS} events")
            self._insert_event(message_id, wanted, account, happened)
            self._db.execute("UPDATE message SET state=? WHERE id=?", (wanted, message_id))
        return self.get(message_id)

    def _written_already(
        self, message_id: int, state: object, account: str, happened: dict[str, Any]
    ) -> bool:
        last = self._db.execute(
            "SELECT * FROM event WHERE message_id=? ORDER BY id DESC LIMIT 1", (message_id,)
        ).fetchone()
        return (
            last is not None
            and (last["state"], last["account"]) == (state, account)
            and all(last[k] == happened[k] for k in ("station", "freq_hz", "mode", "note"))
            and abs(last["at"] - happened["at"]) < SAME_EVENT_S
        )

    def _keep_what_was_sent(
        self, message_id: int, sent: dict[str, Any], account: str, at: float
    ) -> None:
        latest = self._db.execute(
            "SELECT n, at, account, content FROM version WHERE message_id=?"
            " ORDER BY n DESC LIMIT 1",
            (message_id,),
        ).fetchone()
        self._db.execute("DELETE FROM version WHERE message_id=?", (message_id,))
        self._insert_version(message_id, 1, at, account, sent)
        changed = json.loads(latest["content"])
        if not missing_fields(changed):  # half a correction is none
            self._insert_version(message_id, 2, latest["at"], latest["account"], changed)
        number = sent["number"] if missing_fields(changed) else changed["number"]
        self._db.execute("UPDATE message SET number=? WHERE id=?", (number, message_id))

    def delete(self, message_id: int) -> None:
        """Only a draft: what was sent or received stays in the log."""
        with self._transaction():
            if self._row(message_id)["state"] != "draft":
                raise _invalid("only a draft can be deleted")
            self._db.execute("DELETE FROM message WHERE id=?", (message_id,))

    def _as_ours(self, body: dict[str, Any]) -> dict[str, Any]:
        """A message of ours: the check is counted, a missing number is the next."""
        if body["form"] == "free":
            return {**body, "check": None}
        number = body["number"]
        if number is None:
            last = self._db.execute(
                "SELECT MAX(number) FROM message WHERE direction='sent'"
            ).fetchone()[0]
            number = 1 if last is None or last >= MAX_NUMBER else last + 1
        check = count_words(body["text"]) if body["form"] == "full" else None
        return {**body, "number": number, "check": check}

    @staticmethod
    def _refuse_incomplete(body: dict[str, Any]) -> None:
        missing = missing_fields(body)
        if missing:
            raise _invalid(f"missing: {', '.join(missing)}")

    def _event_fields(self, event: object) -> dict[str, Any]:
        fields = {} if event is None else event
        if not isinstance(fields, dict):
            raise _invalid("event: an object expected")
        unknown = set(fields) - {"at", "ago_s", "station", "freq_hz", "mode", "note"}
        if unknown:
            raise _invalid(f"event: unknown field(s) {', '.join(sorted(map(str, unknown)))}")
        return {
            **self._when_and_where(fields),
            "station": _call(fields.get("station"), "station", group=True),
            "note": _text(fields.get("note"), "note", MAX_LINE),
        }

    def _when_and_where(self, fields: dict[str, Any]) -> dict[str, Any]:
        at = fields.get("at")
        ago = fields.get("ago_s")  # by the page's clock, which may be wrong as a clock
        now = self._clock()
        if ago is not None:
            if (
                at is not None
                or isinstance(ago, bool)
                or not isinstance(ago, int | float)
                or not 0 <= ago <= MAX_AGO_S
            ):
                raise _invalid("ago_s: seconds since it happened, without 'at'")
            at = now - ago
        elif at is None:
            at = now
        elif (
            isinstance(at, bool)
            or not isinstance(at, int | float)
            or not math.isfinite(at)
            or not 0 < at <= now + 86400
        ):
            raise _invalid("at: UTC seconds, not in the future")
        mode = _text(fields.get("mode"), "mode", 12).upper()
        if mode and not MODE.fullmatch(mode):
            raise _invalid("mode: letters and digits expected")
        return {
            "at": float(at),
            "recorded": now,
            "freq_hz": _integer(fields.get("freq_hz"), "freq_hz", 1, 10**11),
            "mode": mode,
        }

    def _insert_version(
        self, message_id: int, n: int, at: float, account: str, body: dict[str, Any]
    ) -> None:
        self._db.execute(
            "INSERT INTO version (message_id, n, at, account, content, search)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (message_id, n, at, account, _dump(body), _searchable(body)),
        )

    def _insert_event(
        self, message_id: int, state: str, account: str, fields: dict[str, Any]
    ) -> None:
        self._db.execute(
            "INSERT INTO event (message_id, state, at, recorded, account, station, freq_hz,"
            " mode, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                message_id,
                state,
                fields["at"],
                fields["recorded"],
                account,
                fields["station"],
                fields["freq_hz"],
                fields["mode"],
                fields["note"],
            ),
        )
        if state in CONTACT_STATES:
            self._contact(fields["station"], fields)

    # The stations in the net (owner's decision 2026-12-13)

    def stations(self) -> dict[str, Any]:
        """Those in the net, those checked out in the last day, and the latest
        hand-overs of the duty, newest first."""
        rows = self._db.execute(
            "SELECT * FROM station WHERE checked_out IS NULL OR checked_out > ?"
            " ORDER BY checked_out IS NOT NULL, checked_in, call",
            (self._clock() - OUT_SHOWN_S,),
        )
        duty = self._db.execute(
            "SELECT at, station AS operator, account, note, exercise FROM net_event"
            " WHERE kind='hand_over' ORDER BY id DESC LIMIT ?",
            (MAX_DUTY,),
        )
        return {
            "now": self._clock(),
            "stations": [dict(r) for r in rows],
            "duty": [{**dict(d), "exercise": bool(d["exercise"])} for d in duty],
        }

    def station_in(self, account: str, fields: dict[str, Any]) -> None:
        """A station checks in, or what is known of one in the net changes."""
        call = self._net_call(fields)
        happened = self._when_and_where(fields)
        details = {
            "place": _text(fields.get("place"), "place", MAX_PLACE),
            "power": _text(fields.get("power"), "power", MAX_POWER),
            "note": _text(fields.get("note"), "note", MAX_LINE),
        }
        said = "; ".join(d for d in details.values() if d)
        at = min(happened["at"], happened["recorded"])
        with self._transaction():
            row = self._db.execute("SELECT * FROM station WHERE call=?", (call,)).fetchone()
            if row is not None and row["checked_out"] is None:
                if any(row[name] != value for name, value in details.items()):
                    self._db.execute(
                        "UPDATE station SET place=:place, power=:power, note=:note"
                        " WHERE call=:call",
                        {**details, "call": call},
                    )
                    self._net_event("changed", call, account, fields, happened, said)
                else:  # nothing new: it called again
                    self._contact(call, happened)
                    self._net_event("heard", call, account, fields, happened, "")
                return
            if row is None:
                total = self._db.execute("SELECT COUNT(*) FROM station").fetchone()[0]
                if total >= MAX_STATIONS:
                    raise EmcommError("emcomm_full", f"at most {MAX_STATIONS} stations")
            self._db.execute(
                "INSERT OR REPLACE INTO station (call, place, power, note, account, checked_in,"
                " last_contact, mode, checked_out) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)",
                (call, *details.values(), account, at, at, happened["mode"]),
            )
            self._net_event("check_in", call, account, fields, happened, said)

    def station_heard(self, account: str, fields: dict[str, Any]) -> None:
        self._station_change("heard", account, fields)

    def station_out(self, account: str, fields: dict[str, Any]) -> None:
        self._station_change("check_out", account, fields)

    def _station_change(self, kind: str, account: str, fields: dict[str, Any]) -> None:
        call = self._net_call(fields)
        happened = self._when_and_where(fields)
        with self._transaction():
            row = self._db.execute(
                "SELECT 1 FROM station WHERE call=? AND checked_out IS NULL", (call,)
            ).fetchone()
            if row is None:
                raise EmcommError("unknown_station", f"{call} is not checked in")
            self._contact(call, happened)
            if kind == "check_out":
                self._db.execute(
                    "UPDATE station SET checked_out=? WHERE call=?",
                    (min(happened["at"], happened["recorded"]), call),
                )
            self._net_event(kind, call, account, fields, happened, "")

    def station_remove(self, account: str, fields: dict[str, Any]) -> None:
        """A callsign typed by mistake leaves the list; what was entered about
        it stays in the log, with an entry that says so."""
        call = self._net_call(fields)
        happened = self._when_and_where(fields)
        with self._transaction():
            if self._db.execute("DELETE FROM station WHERE call=?", (call,)).rowcount == 0:
                raise EmcommError("unknown_station", f"{call} is not in the list")
            self._net_event("removed", call, account, fields, happened, "")

    def hand_over(self, account: str, fields: dict[str, Any]) -> None:
        """Somebody takes over the duty at this station."""
        operator = _text(fields.get("operator"), "operator", MAX_OPERATOR)
        if not operator:
            raise _invalid("operator: who takes over")
        note = _text(fields.get("note"), "note", MAX_LINE)
        with self._transaction():
            self._net_event(
                "hand_over", operator, account, fields, self._when_and_where(fields), note
            )

    def _contact(self, call: str, happened: dict[str, Any]) -> None:
        """A station already in the net was in contact; no station is added."""
        at = min(happened["at"], happened["recorded"])
        self._db.execute(
            "UPDATE station SET last_contact=?, mode=?"
            " WHERE call=? AND checked_out IS NULL AND last_contact<?",
            (at, happened["mode"], call, at),
        )

    @staticmethod
    def _net_call(fields: dict[str, Any]) -> str:
        call = _call(fields.get("call"), "call")
        if not call:
            raise _invalid("call: a callsign expected")
        return call

    def _net_event(  # noqa: PLR0913, PLR0917  (the columns of one entry)
        self,
        kind: str,
        station: str,
        account: str,
        fields: dict[str, Any],
        happened: dict[str, Any],
        note: str,
    ) -> None:
        exercise = fields.get("exercise", False)
        if not isinstance(exercise, bool):
            raise _invalid("exercise: true or false")
        if self._db.execute("SELECT COUNT(*) FROM net_event").fetchone()[0] >= MAX_NET_EVENTS:
            raise EmcommError("emcomm_full", f"at most {MAX_NET_EVENTS} entries of the net")
        self._db.execute(
            "INSERT INTO net_event (kind, station, at, recorded, account, freq_hz, mode, note,"
            " exercise) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                kind,
                station,
                happened["at"],
                happened["recorded"],
                account,
                happened["freq_hz"],
                happened["mode"],
                note,
                exercise,
            ),
        )

    def _net_events(self) -> list[sqlite3.Row]:
        return self._db.execute("SELECT * FROM net_event ORDER BY id").fetchall()

    # Export

    def export(self, kind: str) -> str:
        """The whole log as ``csv`` or ``txt``. Through a connection of its
        own, so that it can run in another thread: the server's event loop,
        where leases are renewed, does not wait for it."""
        reader = EmcommLog(self._path.parent, clock=self._clock, read_only=True)
        try:
            return reader.export_csv() if kind == "csv" else reader.export_text()
        finally:
            reader.close()

    def _all(self) -> Iterator[dict[str, Any]]:
        for row in self._db.execute("SELECT id FROM message ORDER BY created, id").fetchall():
            yield self.get(row["id"])

    def export_csv(self) -> str:
        """One line for each event of each message (a draft: one line), with
        the latest version of the message; oldest first. Then the entries of
        the net: direction "net", the kind of entry as the state."""
        out = io.StringIO()
        writer = csv.writer(out)
        columns = [
            "id",
            "direction",
            "state",
            "utc",
            "station",
            "freq_khz",
            "mode",
            "account",
            "note",
            "exercise",
            "number",
            "precedence",
            "origin",
            "check",
            "words",
            "place",
            "filed_time",
            "filed_date",
            "address",
            "text",
            "signature",
            "versions",
        ]
        writer.writerow(columns)
        for message in self._all():
            content = message["content"]
            for event in message["events"] or [None]:
                freq = event["freq_hz"] if event else None
                writer.writerow(
                    [
                        _cell(value)
                        for value in (
                            message["id"],
                            message["direction"],
                            event["state"] if event else message["state"],
                            _utc(event["at"] if event else message["created"]),
                            event["station"] if event else "",
                            f"{freq / 1000:g}" if freq else "",
                            event["mode"] if event else "",
                            event["account"] if event else message["account"],
                            event["note"] if event else "",
                            "yes" if content["exercise"] else "",
                            content["number"],
                            content["precedence"],
                            content["origin"],
                            content["check"],
                            message["words"],
                            content["place"],
                            content["time"],
                            content["date"],
                            content["address"],
                            content["text"],
                            content["signature"],
                            message["versions"],
                        )
                    ]
                )
        for entry in self._net_events():
            values = (
                "",
                "net",
                entry["kind"],
                _utc(entry["at"]),
                entry["station"],
                f"{entry['freq_hz'] / 1000:g}" if entry["freq_hz"] else "",
                entry["mode"],
                entry["account"],
                entry["note"],
                "yes" if entry["exercise"] else "",
            )
            writer.writerow(
                [_cell(value) for value in values] + [""] * (len(columns) - len(values))
            )
        return out.getvalue()

    def export_text(self) -> str:
        """The whole log to read or print, oldest first, with every version."""
        parts = [f"EMCOMM MESSAGE LOG, exported {_utc(self._clock())} UTC", ""]
        for message in self._all():
            parts.append("=" * 60)
            parts.append(f"#{message['id']} {message['direction']}, {message['state']}")
            for version in message["history"]:
                if message["versions"] > 1:
                    parts.append(
                        f"-- version {version['n']}, {_utc(version['at'])} UTC,"
                        f" {version['account']}"
                    )
                parts += _as_text(version["content"])
            if message["check_ok"] is False:
                parts.append(
                    f"CHECK DOES NOT AGREE: {message['words']} words,"
                    f" check {message['content']['check']}"
                )
            for event in message["events"]:
                freq = f"{event['freq_hz'] / 1000:g} kHz" if event["freq_hz"] else ""
                details = (event["station"], freq, event["mode"], event["account"], event["note"])
                parts.append(
                    f"{_utc(event['at'])} UTC {event['state']}: "
                    + ", ".join(d for d in details if d)
                )
            parts.append("")
        net = self._net_events()
        if net:
            parts += ["=" * 60, "STATIONS IN THE NET AND DUTY"]
        for entry in net:
            freq = f"{entry['freq_hz'] / 1000:g} kHz" if entry["freq_hz"] else ""
            said = (entry["note"], freq, entry["mode"], f"by {entry['account']}")
            parts.append(
                f"{_utc(entry['at'])} UTC {entry['station']} {NET_KINDS[entry['kind']]}: "
                + ", ".join(d for d in said if d)
                + (" (EXERCISE)" if entry["exercise"] else "")
            )
        return "\n".join(parts)


def _dump(body: dict[str, Any]) -> str:
    return json.dumps(body, ensure_ascii=False, sort_keys=True)


def _searchable(body: dict[str, Any]) -> str:
    """The words the operator typed, for the search of the list."""
    names = ("number", "origin", "place", "date", "address", "text", "signature")
    return "\n".join(str(body[n]) for n in names if body[n] is not None).casefold()


def _utc(at: float) -> str:
    return datetime.fromtimestamp(at, UTC).strftime("%Y-%m-%d %H:%M")


def _cell(value: object) -> str:
    text = "" if value is None else str(value)
    return f"'{text}" if text.startswith(FORMULA_START) else text


def _as_text(content: dict[str, Any]) -> list[str]:
    preamble = [
        f"NR {content['number']}" if content["number"] is not None else "",
        content["precedence"],
        content["origin"],
        str(content["check"]) if content["check"] is not None else "",
        content["place"],
        content["time"],
        content["date"],
    ]
    lines = ["*** EXERCISE ***"] if content["exercise"] else []
    lines.append(" ".join(p for p in preamble if p))
    lines += [f"To: {content['address']}", content["text"], f"Signed: {content['signature']}"]
    return [line for line in lines if line not in ("", "To: ", "Signed: ")]
