# SPDX-License-Identifier: GPL-3.0-or-later
"""The JS8 mailbox (decisions.md D68; owner's decisions 2026-12-11): what the
server keeps, and the automatic frames that go with it."""

from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from remoteg90ctl.config import Js8Config
from remoteg90ctl.server import js8_relay
from remoteg90ctl.server.js8_mailbox import (
    MAX_PER_BOX,
    STORE_DAYS,
    Mailbox,
    MailboxError,
    base_call,
)
from remoteg90ctl.server.js8_tx import frame_kind
from remoteg90ctl.server.protocol import REQUEST_PERMISSIONS, Permission
from server_helpers import radio_changes
from test_ft8_tx import CYCLE, web  # noqa: F401  (web is a fixture)
from test_js8_tx import NORMAL
from test_web import FIRST, OURS, ask

ME = FIRST["callsign"]


class Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


def test_base_call() -> None:
    assert base_call("DL/SP2EMW/P") == "SP2EMW"
    assert base_call("sp2emw") == "SP2EMW"
    assert base_call("HF100PZK") == "HF100PZK"


def test_the_inbox_is_the_accounts_the_store_the_stations(tmp_path: Path) -> None:
    box = Mailbox(tmp_path)
    mine = box.add("inbox", "SP1ABC", "DL1ABC", "SP1ABC", "hello  there")
    assert mine["text"] == "HELLO THERE"
    kept = box.add("store", "SP1ABC", "DL1ABC", "SP9ZZZ", "FOR YOU")
    box.add("inbox", "SP2XYZ", "DL1ABC", "SP2XYZ", "NOT YOURS")
    assert [m["id"] for m in box.messages("SP1ABC")] == [kept["id"], mine["id"]]
    # Another account sees the station's store, not this account's inbox.
    assert sorted(m["text"] for m in box.messages("SP2XYZ")) == ["FOR YOU", "NOT YOURS"]
    with pytest.raises(MailboxError):
        box.delete("SP2XYZ", mine["id"])
    with pytest.raises(MailboxError):
        box.delivered("SP1ABC", mine["id"], "DL1ABC")  # only a stored message is handed out
    with pytest.raises(MailboxError):
        box.delivered("SP1ABC", kept["id"], "SP1XYZ")  # not the station it is for
    assert box.mark_read("SP1ABC", mine["id"])["read"] is not None
    box.delete("SP1ABC", mine["id"])
    assert len(box.messages("SP1ABC")) == 1


def test_a_groups_message_goes_to_each_station_once(tmp_path: Path) -> None:
    clock = Clock()
    box = Mailbox(tmp_path, clock=clock)
    group = box.add("store", "SP1ABC", "DL1ABC", "@SPEMCOMM", "NET AT 18")
    box.add("inbox", "SP1ABC", "DL1ABC", "@SPEMCOMM", "ALL WELL")  # to a chosen group
    box.delivered("SP1ABC", group["id"], "SP9ZZZ")
    again = box.delivered("SP1ABC", group["id"], "SP9ZZZ/P")
    assert again["delivered"] is None  # still there for the other stations
    assert again["delivered_to"] == ["SP9ZZZ"]
    box.delivered("SP1ABC", group["id"], "SP2XYZ")
    listed = {m["kind"]: m for m in box.messages("SP1ABC")}
    assert listed["store"]["delivered_to"] == ["SP9ZZZ", "SP2XYZ"]
    clock.now += STORE_DAYS * 86400 + 1  # gone after 7 days, with its recipients
    assert [m["kind"] for m in box.messages("SP1ABC")] == ["inbox"]
    assert box._db.execute("SELECT COUNT(*) FROM delivered_to").fetchone()[0] == 0


def test_a_message_heard_again_is_kept_once(tmp_path: Path) -> None:
    clock = Clock()
    box = Mailbox(tmp_path, clock=clock)
    first = box.add("store", "SP1ABC", "DL1ABC", "SP9ZZZ", "HELLO")
    assert box.add("store", "SP2XYZ", "DL1ABC", "SP9ZZZ", "HELLO")["id"] == first["id"]
    clock.now += 3601
    assert box.add("store", "SP1ABC", "DL1ABC", "SP9ZZZ", "HELLO")["id"] != first["id"]


def test_stored_messages_go_after_7_days_unless_handed_out(tmp_path: Path) -> None:
    clock = Clock()
    box = Mailbox(tmp_path, clock=clock)
    waiting = box.add("store", "SP1ABC", "DL1ABC", "SP9ZZZ", "ONE")
    handed = box.add("store", "SP1ABC", "DL1ABC", "SP9ZZZ", "TWO")
    inbox = box.add("inbox", "SP1ABC", "DL1ABC", "SP1ABC", "THREE")
    assert box.delivered("SP1ABC", handed["id"], "SP9ZZZ/P")["delivered"] is not None
    clock.now += STORE_DAYS * 86400 + 1
    ids = {m["id"] for m in box.messages("SP1ABC")}
    assert ids == {handed["id"], inbox["id"]}
    assert waiting["id"] not in ids


def test_what_is_refused(tmp_path: Path) -> None:
    box = Mailbox(tmp_path)
    for kind, sender, to, text in (
        ("other", "DL1ABC", "SP9ZZZ", "X"),
        ("store", "DL 1ABC", "SP9ZZZ", "X"),
        ("store", "@R1EMCOR", "SP9ZZZ", "X"),
        ("store", "DL1ABC", "SP9ZZZ", ""),
        ("store", "DL1ABC", "SP9ZZZ", "Ł"),
        ("store", "DL1ABC", "SP9ZZZ", "X" * 501),
    ):
        with pytest.raises(MailboxError):
            box.add(kind, "SP1ABC", sender, to, text)


def test_a_box_cannot_fill_the_disk(tmp_path: Path) -> None:
    box = Mailbox(tmp_path)
    for i in range(MAX_PER_BOX):
        box.add("store", "SP1ABC", "DL1ABC", "SP9ZZZ", f"M{i}")
    with pytest.raises(MailboxError) as refused:
        box.add("store", "SP1ABC", "DL1ABC", "SP9ZZZ", "ONE MORE")
    assert refused.value.code == "mailbox_full"


async def _add(ws: Any, **fields: object) -> tuple[dict[str, Any], list[str]]:
    """js8_mailbox_add (its field "kind" is ask()'s first argument): the
    response and the events before it."""
    await ws.send_json({"v": 1, "id": 9000, "type": "js8_mailbox_add", **fields})
    events = []
    while True:
        data: dict[str, Any] = await ws.receive_json(timeout=5)
        if data.get("id") == 9000:
            return data, events
        events.append(str(data.get("event")))


async def test_the_mailbox_requests(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    written = len(system.harness.port.written)
    # For this account's inbox only a message to its own callsign.
    inbox, _ = await _add(ws, kind="inbox", **{"from": "DL1ABC"}, to=ME, text="HI")
    assert inbox["ok"], inbox
    other, _ = await _add(ws, kind="inbox", **{"from": "DL1ABC"}, to="SP9ZZZ", text="HI")
    group, _ = await _add(ws, kind="inbox", **{"from": "DL1ABC"}, to="@SPEMCOMM", text="HI")
    assert group["ok"], group
    assert other["error"] == "invalid_value"
    # For another station only with [js8] mailbox.
    store = {"kind": "store", "from": "DL1ABC", "to": "SP9ZZZ", "text": "FOR YOU"}
    assert (await _add(ws, **store))[0]["error"] == "forbidden"
    system.core._config = replace(system.core._config, js8=Js8Config(mailbox=True))
    kept, events = await _add(ws, **store)
    assert kept["ok"]
    assert "js8_mailbox_changed" in events  # the pages refresh
    listed = await ask(ws, "js8_mailbox_list")
    assert [m["kind"] for m in listed["messages"]] == ["store", "inbox", "inbox"]
    message_id = kept["message"]["id"]
    assert (await ask(ws, "js8_mailbox_delivered", message_id=message_id, to="SP9ZZZ"))["message"][
        "delivered"
    ]
    assert (await ask(ws, "js8_mailbox_delete", message_id=message_id))["ok"]
    assert (await ask(ws, "js8_mailbox_delete", message_id=message_id))[
        "error"
    ] == "unknown_message"
    assert (await ask(ws, "js8_mailbox_read", message_id="1"))["error"] == "invalid_value"
    # Nothing of it changes the radio (data review 2026-12-18, weak tests).
    assert radio_changes(system, system.harness.port.written[written:]) == []
    await ws.close()


# Frames as the page packs them (js8-pack.ts), from SP2EMW to DL1ABC.
ACK = "U3vCfBUUeSu0"  # ACK, one frame
DELIVERY = (("U3vCfBUUeSa0", 1), ("tYuNk3d2OH++", 0), ("thVbS0nJiV++", 2))  # MSG HELLO FROM SP9ZZZ
HB_ACK_IDS = (("U3vCfBUUeTqQ", 1), ("vTA7BR7+++++", 2))  # HEARTBEAT SNR -05 MSG ID 3


def test_the_mailbox_frames() -> None:
    assert frame_kind(ACK, 3) == "reply"
    assert frame_kind(*DELIVERY[0]) == "delivery"
    assert frame_kind(*HB_ACK_IDS[0]) == "hb_ack"


async def _sent(ws: Any) -> None:
    while (await ws.receive_json(timeout=10)).get("event") != "js8_sent":
        pass


async def _frames(system: Any, ws: Any, lease: str, frames: Any, auto: str) -> list[dict[str, Any]]:
    answers = []
    for i, (frame, flags) in enumerate(frames):
        start = CYCLE + 15000 * i
        system.core.ft8_wall_clock.now = start / 1000 - 1
        assert (await ask(ws, "tx_renew", lease=lease))["ok"]  # as the page does
        fields = {**NORMAL, "frame": frame, "flags": flags, "start_ms": start, "auto": auto}
        answer = await ask(ws, "js8_transmit", lease=lease, **fields)
        answers.append(answer)
        if not answer.get("ok"):
            break
        await _sent(ws)
    return answers


async def test_an_ack_is_an_automatic_reply(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    system.core._config = replace(system.core._config, js8=Js8Config(auto_reply=True))
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    assert all(a["ok"] for a in await _frames(system, ws, lease, ((ACK, 3),), "reply"))
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


@pytest.mark.parametrize(
    ("js8", "error"),
    [
        (Js8Config(mailbox=False, relay="auto"), "forbidden"),
        (Js8Config(mailbox=True, relay="ask"), "forbidden"),
    ],
)
async def test_a_stored_message_goes_by_itself_only_with_relay_auto(
    web: Any,  # noqa: F811
    js8: Js8Config,
    error: str,
) -> None:
    # D68, Third parties: other people's text waits for the operator's click.
    system, client, sink, _ = web
    system.core._config = replace(system.core._config, js8=js8)
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    answers = await _frames(system, ws, lease, DELIVERY, "delivery")
    assert answers[0]["error"] == error
    assert sink.frames == []
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


async def test_a_stored_message_handed_out_by_itself(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    system.core._config = replace(system.core._config, js8=Js8Config(mailbox=True, relay="auto"))
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "js8_relay_set", relay="auto"))["ok"]  # the administrator's choice
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    answers = await _frames(system, ws, lease, DELIVERY, "delivery")
    assert [a["ok"] for a in answers] == [True, True, True]
    # Not a delivery: a reply's frame is refused as one.
    system.core.ft8_wall_clock.now = (CYCLE + 60000) / 1000 - 1
    wrong = {**NORMAL, "frame": ACK, "flags": 3, "start_ms": CYCLE + 60000, "auto": "delivery"}
    assert (await ask(ws, "js8_transmit", lease=lease, **wrong))["error"] == "invalid_value"
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


@pytest.mark.parametrize("mailbox", [False, True])
async def test_message_ids_follow_an_acknowledgement_only_with_the_mailbox(
    web: Any,  # noqa: F811
    mailbox: bool,
) -> None:
    system, client, _, _ = web
    system.core._config = replace(system.core._config, js8=Js8Config(hb_ack=True, mailbox=mailbox))
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    answers = await _frames(system, ws, lease, HB_ACK_IDS, "hb_ack")
    assert answers[0]["ok"]
    assert answers[1].get("ok", False) is mailbox
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


# ---- Relay (D68; owner's decisions 2026-12-11)

# SP2EMW to SP9ZZZ: ">HELLO *DE* DL1ABC", a message passed on (js8-pack.ts).
RELAYED = (("U3vCfOGljiK0", 1), ("tYuNh7vcjSZ+", 0), ("tDO7ZdMvdPY7", 2))


def test_the_relay_choice_never_above_the_key(tmp_path: Path) -> None:
    assert js8_relay.load(tmp_path) == "ask"  # nothing chosen yet
    js8_relay.save(tmp_path, "auto")
    assert js8_relay.load(tmp_path) == "auto"
    assert js8_relay.effective("ask", "auto") == "ask"
    assert js8_relay.effective("auto", "off") == "off"
    assert js8_relay.effective("auto", "auto") == "auto"
    (tmp_path / js8_relay.RELAY_FILE).write_text("{broken", encoding="utf-8")
    assert js8_relay.load(tmp_path) == "off"  # unreadable: nothing of others' text
    assert REQUEST_PERMISSIONS["js8_relay_set"] is Permission.ADMIN
    assert frame_kind(*RELAYED[0]) == "relay"


async def test_the_administrator_sets_relay(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "status"))["js8"]["relay"] == "ask"
    # Not above the key ("ask" by default).
    assert (await ask(ws, "js8_relay_set", relay="auto"))["error"] == "forbidden"
    assert (await ask(ws, "js8_relay_set", relay="maybe"))["error"] == "invalid_value"
    answer = await ask(ws, "js8_relay_set", relay="off")
    assert answer["js8"]["relay"] == "off"
    assert answer["js8"]["relay_key"] == "ask"
    # Off: nothing kept for others.
    system.core._config = replace(system.core._config, js8=Js8Config(mailbox=True, relay="auto"))
    store = {"kind": "store", "from": "DL1ABC", "to": "SP9ZZZ", "text": "FOR YOU"}
    assert (await _add(ws, **store))[0]["error"] == "forbidden"
    assert (await ask(ws, "js8_relay_set", relay="auto"))["js8"]["relay"] == "auto"
    assert (await _add(ws, **store))[0]["ok"]
    await ws.close()


@pytest.mark.parametrize(("chosen", "ok"), [("ask", False), ("auto", True)])
async def test_a_message_is_passed_on_by_itself_only_with_relay_auto(
    web: Any,  # noqa: F811
    chosen: str,
    ok: bool,
) -> None:
    system, client, sink, _ = web
    system.core._config = replace(system.core._config, js8=Js8Config(relay="auto"))
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "js8_relay_set", relay=chosen))["ok"]
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    answers = await _frames(system, ws, lease, RELAYED, "relay")
    if ok:
        assert [a["ok"] for a in answers] == [True, True, True]
    else:
        assert answers[0]["error"] == "forbidden"
        assert sink.frames == []
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()
