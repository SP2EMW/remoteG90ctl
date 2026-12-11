# SPDX-License-Identifier: GPL-3.0-or-later
"""The JS8 mailbox (decisions.md D68; owner's decisions 2026-12-11).

Two kinds of message, in one SQLite database in the server's state directory:

- ``inbox``: a MSG to the logged-in account's callsign, kept on that account;
- ``store``: a MSG TO: from another station, kept for the station or group
  it names (for the whole station, not per account), to be handed out later.
  A stored message not handed out is deleted after 7 days; one handed out is
  marked and kept until the operator deletes it. A message for a group goes
  to every station that asks for it, each once (``delivered_to``), and is
  deleted after 7 days (owner's decisions 2026-12-11, as JS8Call-improved).

Message flow as in JS8Call-improved (processCommandActivity.cpp): the page
decodes and asks the server to keep a message; the server only keeps and
lists them. Nothing here transmits: handing a message out is a JS8 message
like any other, checked by the server's JS8 automation rules (core.py).

Standard library only (``sqlite3``).
"""

import contextlib
import os
import re
import sqlite3
import time
from pathlib import Path
from typing import Any

MAILBOX_FILE = "js8-mailbox.sqlite"
SCHEMA_VERSION = 1
KINDS = ("inbox", "store")
# A message not handed out goes after this long (owner's decision 2026-12-11).
STORE_DAYS = 7
MAX_TEXT = 500
# One account (or the station's store) cannot fill the disk.
MAX_PER_BOX = 500
# The same message heard again (repeated by its sender, decoded twice) is kept once.
DUPLICATE_S = 3600
CALL = re.compile(r"[A-Z0-9/]{1,20}")
GROUP = re.compile(r"@[A-Z0-9/]{1,12}")
MAILBOX_REQUESTS = frozenset(
    {
        "js8_mailbox_list",
        "js8_mailbox_add",
        "js8_mailbox_read",
        "js8_mailbox_delivered",
        "js8_mailbox_delete",
    }
)


class MailboxError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def base_call(call: str) -> str:
    """The callsign without prefixes and suffixes (DL/SP2EMW/P -> SP2EMW), as
    JS8Call's Radio::base_callsign compares the station a message is for."""
    parts = [p for p in call.strip().upper().split("/") if p]
    with_digit = [p for p in parts if any(c.isdigit() for c in p) and any(c.isalpha() for c in p)]
    return max(with_digit or parts or [""], key=len)


def _call(value: object, name: str, *, group: bool = False) -> str:
    call = value.strip().upper() if isinstance(value, str) else ""
    if not CALL.fullmatch(call) and not (group and GROUP.fullmatch(call)):
        expected = "a callsign or a group" if group else "a callsign"
        raise MailboxError("invalid_value", f"{name}: {expected} expected")
    return call


def _text(value: object) -> str:
    if not isinstance(value, str):
        raise MailboxError("invalid_value", "text: text expected")
    text = " ".join(value.split())
    if not text or len(text) > MAX_TEXT or any(not 32 <= ord(c) < 127 for c in text):
        raise MailboxError(
            "invalid_value", f"text: 1 to {MAX_TEXT} characters JS8 carries (ASCII 32-126)"
        )
    return text.upper()


class Mailbox:
    def __init__(self, state_dir: Path, *, clock: Any = time.time) -> None:
        state_dir.mkdir(parents=True, exist_ok=True)
        self._path = state_dir / MAILBOX_FILE
        self._clock = clock
        if not self._path.exists():
            os.close(os.open(self._path, os.O_WRONLY | os.O_CREAT, 0o600))
        self._db = sqlite3.connect(self._path, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA synchronous=FULL")
        self._db.execute("PRAGMA foreign_keys=ON")
        self._db.executescript(
            """
            CREATE TABLE IF NOT EXISTS message (
                id INTEGER PRIMARY KEY,
                kind TEXT NOT NULL CHECK (kind IN ('inbox', 'store')),
                account TEXT NOT NULL DEFAULT '',
                from_call TEXT NOT NULL,
                to_call TEXT NOT NULL,
                text TEXT NOT NULL,
                received REAL NOT NULL,
                read REAL,
                delivered REAL
            );
            CREATE INDEX IF NOT EXISTS message_by_box ON message (kind, account);
            CREATE TABLE IF NOT EXISTS delivered_to (
                message_id INTEGER NOT NULL REFERENCES message (id) ON DELETE CASCADE,
                call TEXT NOT NULL,
                at REAL NOT NULL,
                PRIMARY KEY (message_id, call)
            );
            """
        )
        self._db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
        with contextlib.suppress(OSError):
            self._path.chmod(0o600)

    def close(self) -> None:
        self._db.close()

    def _purge(self) -> None:
        self._db.execute(
            "DELETE FROM message WHERE kind='store' AND delivered IS NULL AND received<?",
            (self._clock() - STORE_DAYS * 86400,),
        )

    def add(
        self, kind: str, account: str, from_call: object, to_call: object, text: object
    ) -> dict[str, Any]:
        """Keeps a message; one already kept in the last hour is returned as it is."""
        if kind not in KINDS:
            raise MailboxError("invalid_value", f"kind: one of {', '.join(KINDS)}")
        sender = _call(from_call, "from")
        to = _call(to_call, "to", group=True)
        body = _text(text)
        box = account if kind == "inbox" else ""
        now = self._clock()
        self._purge()
        same = self._db.execute(
            "SELECT id FROM message WHERE kind=? AND account=? AND from_call=? AND to_call=?"
            " AND text=? AND received>=?",
            (kind, box, sender, to, body, now - DUPLICATE_S),
        ).fetchone()
        if same is not None:
            return self._get(int(same["id"]))
        count = self._db.execute(
            "SELECT COUNT(*) FROM message WHERE kind=? AND account=?", (kind, box)
        ).fetchone()[0]
        if count >= MAX_PER_BOX:
            raise MailboxError("mailbox_full", f"at most {MAX_PER_BOX} messages; delete some")
        cursor = self._db.execute(
            "INSERT INTO message (kind, account, from_call, to_call, text, received)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (kind, box, sender, to, body, now),
        )
        return self._get(int(cursor.lastrowid or 0))

    def _get(self, message_id: int) -> dict[str, Any]:
        row = self._db.execute(
            "SELECT id, kind, from_call, to_call, text, received, read, delivered"
            " FROM message WHERE id=?",
            (message_id,),
        ).fetchone()
        if row is None:
            raise MailboxError("unknown_message", f"no message {message_id}")
        return self._with_recipients(dict(row))

    def _with_recipients(self, message: dict[str, Any]) -> dict[str, Any]:
        """``delivered_to``: the stations a group's message went to."""
        rows = self._db.execute(
            "SELECT call FROM delivered_to WHERE message_id=? ORDER BY at, rowid", (message["id"],)
        ).fetchall()
        return {**message, "delivered_to": [r["call"] for r in rows]}

    def _mine(self, account: str, message_id: int) -> dict[str, Any]:
        """A message the account may see: its own inbox, or the station's store."""
        row = self._db.execute(
            "SELECT id FROM message WHERE id=? AND (kind='store' OR account=?)",
            (message_id, account),
        ).fetchone()
        if row is None:
            raise MailboxError("unknown_message", f"no message {message_id}")
        return self._get(message_id)

    def messages(self, account: str) -> list[dict[str, Any]]:
        """The account's inbox and the station's store, newest first."""
        self._purge()
        rows = self._db.execute(
            "SELECT id, kind, from_call, to_call, text, received, read, delivered FROM message"
            " WHERE kind='store' OR account=? ORDER BY received DESC, id DESC",
            (account,),
        ).fetchall()
        return [self._with_recipients(dict(r)) for r in rows]

    def mark_read(self, account: str, message_id: int) -> dict[str, Any]:
        self._mine(account, message_id)
        self._db.execute(
            "UPDATE message SET read=? WHERE id=? AND read IS NULL", (self._clock(), message_id)
        )
        return self._get(message_id)

    def delivered(self, account: str, message_id: int, to_call: object) -> dict[str, Any]:
        """A stored message handed out in full to ``to_call``: kept, marked, not
        offered again (a group's message: not again to that station)."""
        message = self._mine(account, message_id)
        if message["kind"] != "store":
            raise MailboxError("invalid_value", "only a stored message is handed out")
        to = base_call(_call(to_call, "to"))
        if message["to_call"].startswith("@"):
            self._db.execute(
                "INSERT OR IGNORE INTO delivered_to (message_id, call, at) VALUES (?, ?, ?)",
                (message_id, to, self._clock()),
            )
            return self._get(message_id)
        if base_call(message["to_call"]) != to:
            raise MailboxError("invalid_value", f"to: message {message_id} is not for {to}")
        self._db.execute(
            "UPDATE message SET delivered=? WHERE id=? AND delivered IS NULL",
            (self._clock(), message_id),
        )
        return self._get(message_id)

    def delete(self, account: str, message_id: int) -> None:
        self._mine(account, message_id)
        self._db.execute("DELETE FROM message WHERE id=?", (message_id,))
