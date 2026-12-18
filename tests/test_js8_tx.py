# SPDX-License-Identifier: GPL-3.0-or-later
"""JS8 transmission (decisions.md D68): the signal, and the server around it.

The signal is checked by the page's own decoder (src/remoteg90ctl/server/
static/js8.js) through ``node``, when it is there (it is on the CI's
runners): a frame encoded here must come back from the decoder that reads
real JS8 stations.
"""

import json
import shutil
import subprocess
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from remoteg90ctl.config import Js8Config
from remoteg90ctl.server.callsign import looks_like_callsign
from remoteg90ctl.server.js8_tx import (
    SUBMODES,
    Js8Error,
    check_timing,
    crc12,
    directed_to,
    frame_kind,
    make_signal,
    message_bits,
    tones,
)
from test_ft8_tx import CYCLE, web  # noqa: F401  (web is a fixture)
from test_web import OURS, ask

STATIC = Path(__file__).parent.parent / "src" / "remoteg90ctl" / "server" / "static"
NORMAL = {
    "submode": "Normal",
    "frame": "SP2EMWjo93ab",
    "flags": 3,
    "tone_hz": 1000,
    "level_db": -10,
    "start_ms": CYCLE,
}


# ---- The signal


def test_the_frame_bits_and_the_crc() -> None:
    bits = message_bits("000000000000", 0)
    assert len(bits) == 87
    assert bits[:75] == [0] * 75
    data = bytes(11)
    assert bits[75:] == [(crc12(data) >> b) & 1 for b in range(11, -1, -1)]
    # Every character and flag changes the CRC.
    assert message_bits("000000000001", 0)[75:] != bits[75:]
    assert message_bits("000000000000", 4)[75:] != bits[75:]


def test_the_tones_costas_parity_message() -> None:
    normal = tones("HELLOWORLD12", 1, SUBMODES["Normal"])
    fast = tones("HELLOWORLD12", 1, SUBMODES["Fast"])
    assert len(normal) == 79
    assert all(0 <= t <= 7 for t in normal)
    assert normal[0:7] == normal[36:43] == normal[72:79] == [4, 2, 5, 6, 1, 3, 0]
    assert fast[0:7] == [0, 6, 2, 3, 5, 4, 1]
    assert fast[72:79] == [2, 5, 0, 6, 4, 1, 3]
    bits = message_bits("HELLOWORLD12", 1)
    assert normal[43:72] == [
        bits[3 * s] << 2 | bits[3 * s + 1] << 1 | bits[3 * s + 2] for s in range(29)
    ]
    assert normal[7:36] == fast[7:36]  # the same codeword, other sync


def test_each_submode_lasts_79_symbols() -> None:
    for name, seconds in (("Normal", 12.64), ("Fast", 7.9), ("Turbo", 3.95), ("Slow", 25.28)):
        signal = make_signal(name, "ABCDEFGHIJKL", 0, 1000, -10, CYCLE)
        assert signal.duration_s == pytest.approx(seconds)
        assert signal.duration_s < SUBMODES[name].period_s
    pcm = make_signal("Turbo", "ABCDEFGHIJKL", 0, 1000, -6, CYCLE).pcm
    assert np.max(np.abs(pcm)) <= 32767 * 10 ** (-6 / 20) + 1
    assert abs(int(pcm[0])) < 300  # soft start, no click


@pytest.mark.parametrize(
    ("field", "value", "words"),
    [
        ("submode", "Ultra", "'submode'"),
        ("frame", "SHORT", "'frame'"),
        ("frame", "with space 1", "'frame'"),
        ("flags", 8, "'flags'"),
        ("flags", True, "'flags'"),
        ("tone_hz", 150, "200-2750 Hz"),
        ("tone_hz", 2760, "200-2750 Hz"),
        ("level_db", 3, "'level_db'"),
        ("start_ms", CYCLE + 1000, "period start"),
    ],
)
def test_bad_requests_are_refused(field: str, value: Any, words: str) -> None:
    fields = {**NORMAL, field: value}
    with pytest.raises(Js8Error, match=words):
        make_signal(
            *(fields[k] for k in ("submode", "frame", "flags", "tone_hz", "level_db", "start_ms"))
        )


def test_the_widest_submode_needs_room_for_its_tones() -> None:
    with pytest.raises(Js8Error, match="200-2640 Hz"):
        make_signal("Turbo", "ABCDEFGHIJKL", 0, 2700, -10, CYCLE)
    make_signal("Slow", "ABCDEFGHIJKL", 0, 2770, -10, CYCLE)


def test_heartbeats_go_below_1000_hz() -> None:
    hb = "3Yfyt3q-OSPu"  # SP2EMW: @HB HEARTBEAT JO93, as the page packs it
    with pytest.raises(Js8Error, match="at most 1000 Hz"):
        make_signal("Normal", hb, 3, 1500, -10, CYCLE)
    make_signal("Normal", hb, 3, 1000, -10, CYCLE)
    make_signal("Normal", hb, 3, 300, -10, CYCLE)
    # A data frame of the faster submodes has no type: anywhere.
    make_signal("Fast", hb, 4, 1500, -10, CYCLE)


def test_timing_late_and_ahead() -> None:
    signal = make_signal("Normal", "ABCDEFGHIJKL", 0, 1000, -10, CYCLE)
    start = CYCLE / 1000
    check_timing(signal, start)  # in time
    check_timing(signal, start + 0.5 + 1.5)  # as late as still decoded
    with pytest.raises(Js8Error, match="already started"):
        check_timing(signal, start + 0.5 + 1.6)
    with pytest.raises(Js8Error, match="too far ahead"):
        check_timing(signal, start - 20)


@pytest.mark.skipif(shutil.which("node") is None, reason="needs node for the page's decoder")
@pytest.mark.parametrize("name", ["Normal", "Fast", "Turbo", "Slow"])
def test_the_pages_decoder_reads_the_frame(name: str, tmp_path: Path) -> None:
    mode = SUBMODES[name]
    signal = make_signal(name, "SP2EMWjo93+-", 5, 1234, -10, CYCLE)
    # The period as the page receives it: 48 kHz, the signal from its start delay, a little noise.
    period = np.random.default_rng(1).normal(0, 300, int(mode.period_s * 48000))
    at = round(mode.start_delay_s * 48000)
    period[at : at + len(signal.pcm)] += signal.pcm
    raw = tmp_path / "period.raw"
    np.clip(period, -32768, 32767).astype("<i2").tofile(raw)
    script = tmp_path / "decode.mjs"
    script.write_text(
        f"""
import {{ readFileSync }} from "node:fs";
import {{ decodePeriod, SUBMODES, to12k }} from "{(STATIC / "js8.js").as_posix()}";
const b = readFileSync("{raw.as_posix()}");
const pcm = new Int16Array(b.buffer, b.byteOffset, b.length / 2);
const x = Float32Array.from(pcm, (v) => v / 32768);
const mode = SUBMODES.find((m) => m.name === "{name}");
console.log(JSON.stringify(decodePeriod(to12k(x, 48000), mode)));
"""
    )
    node = shutil.which("node")
    assert node is not None
    # Our own script and file, written above: no untrusted input.
    result = subprocess.run(  # noqa: S603
        [node, str(script)], capture_output=True, text=True, timeout=120, check=True
    )
    found = json.loads(result.stdout)
    assert [(d["frame"], d["flags"]) for d in found] == [("SP2EMWjo93+-", 5)]
    assert abs(found[0]["freq"] - 1234) <= 2


# ---- The server around it


async def test_the_page_sends_a_js8_frame_within_its_lease(web: Any) -> None:  # noqa: F811
    system, client, sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    assert (await ask(ws, "js8_transmit", lease="nope", **NORMAL))["error"] == "unknown_lease"
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    answer = await ask(ws, "js8_transmit", lease=lease, **NORMAL)
    assert answer["ok"], answer
    assert answer["duration_s"] == pytest.approx(12.64)
    # One signal at a time, FT8/FT4 or JS8.
    assert (await ask(ws, "js8_transmit", lease=lease, **NORMAL))["error"] == "tx_busy"
    while True:  # the event comes when the whole signal has been played
        message = await ws.receive_json(timeout=10)
        if message.get("event") == "js8_sent":
            break
    assert message["lease"] == lease
    assert message["start_ms"] == CYCLE
    assert len(sink.frames) == int(np.ceil(12.64 * 50))
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    assert not system.ptt_active
    await ws.close()


async def test_no_js8_without_a_synchronised_clock_or_too_late(web: Any) -> None:  # noqa: F811
    _, client, sink, set_clock = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    set_clock(False)
    assert (await ask(ws, "js8_transmit", lease=lease, **NORMAL))[
        "error"
    ] == "clock_not_synchronized"
    set_clock(True)
    late = {**NORMAL, "start_ms": CYCLE - 15000}  # the page's clock is 1 s before CYCLE
    assert (await ask(ws, "js8_transmit", lease=lease, **late))["error"] == "too_late"
    bad = {**NORMAL, "frame": "bad frame!!!"}
    assert (await ask(ws, "js8_transmit", lease=lease, **bad))["error"] == "invalid_value"
    assert sink.frames == []
    await ws.close()


async def test_the_cli_cannot_send_js8(web: Any) -> None:  # noqa: F811
    system, _, sink, _ = web
    cli = await system.client()
    lease = (await cli.request("tx_request", dummy_load_confirmed=True))["lease"]
    refused = await cli.request("js8_transmit", lease=lease, **NORMAL)
    assert refused["error"] == "forbidden"
    assert sink.frames == []


# ---- Automations (D68): heartbeat and its acknowledgement

# As the page packs them for SP2EMW JO93 (js8-pack.ts).
HB = "3Yfyt3q-OSPu"
CQ = "3Yfyt3q-PSPu"
ACK = "U3vCfBUUeTqJ"  # DL1ABC HEARTBEAT SNR -12
SNR_Q = "U3vCfBUUeS00"  # DL1ABC SNR?


def test_the_kind_of_a_frame() -> None:
    assert frame_kind(HB, 3) == "heartbeat"
    assert frame_kind(CQ, 3) == "cq"
    assert frame_kind(ACK, 3) == "hb_ack"
    assert frame_kind(SNR_Q, 3) == "other"
    assert frame_kind(HB, 3 | 4) == "other"  # a data frame has no type


async def test_automations_only_with_their_keys(web: Any) -> None:  # noqa: F811
    system, client, sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    hb = {**NORMAL, "frame": HB, "tone_hz": 800, "auto": "heartbeat"}
    ack = {**NORMAL, "frame": ACK, "tone_hz": 800, "auto": "hb_ack"}
    # Off by default: refused, nothing played.
    assert (await ask(ws, "js8_transmit", lease=lease, **hb))["error"] == "forbidden"
    assert (await ask(ws, "js8_transmit", lease=lease, **ack))["error"] == "forbidden"
    system.core._config = replace(system.core._config, js8=Js8Config(heartbeat=True))
    assert (await ask(ws, "js8_transmit", lease=lease, **ack))["error"] == "forbidden"
    bad = {**NORMAL, "frame": HB, "tone_hz": 800, "auto": "beacon"}
    assert (await ask(ws, "js8_transmit", lease=lease, **bad))["error"] == "invalid_value"
    # Marked as a heartbeat, the frame must be one (not a CQ, not a message).
    for frame in (CQ, SNR_Q):
        wrong = {**hb, "frame": frame}
        assert (await ask(ws, "js8_transmit", lease=lease, **wrong))["error"] == "invalid_value"
    assert sink.frames == []
    answer = await ask(ws, "js8_transmit", lease=lease, **hb)
    assert answer["ok"], answer
    while (await ws.receive_json(timeout=10)).get("event") != "js8_sent":
        pass
    # The next automatic heartbeat no sooner than 30 minutes after.
    soon = {**hb, "start_ms": CYCLE + 29 * 60 * 1000 + 45000}
    system.core.ft8_wall_clock.now = soon["start_ms"] / 1000 - 1
    assert (await ask(ws, "tx_renew", lease=lease))["ok"]  # as the page does
    assert (await ask(ws, "js8_transmit", lease=lease, **soon))["error"] == "too_soon"
    # A heartbeat on the operator's click is not an automation.
    manual = {k: v for k, v in soon.items() if k != "auto"}
    assert (await ask(ws, "tx_renew", lease=lease))["ok"]  # as the page does
    assert (await ask(ws, "js8_transmit", lease=lease, **manual))["ok"]
    while (await ws.receive_json(timeout=10)).get("event") != "js8_sent":
        pass
    # It starts the 30 minutes again (owner's decision 2026-12-11).
    later = {**hb, "start_ms": CYCLE + 31 * 60 * 1000}
    system.core.ft8_wall_clock.now = later["start_ms"] / 1000 - 1
    assert (await ask(ws, "tx_renew", lease=lease))["ok"]  # as the page does
    assert (await ask(ws, "js8_transmit", lease=lease, **later))["error"] == "too_soon"
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


async def test_status_shows_the_js8_keys(web: Any) -> None:  # noqa: F811
    _, client, _, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    status = await ask(ws, "status")
    assert status["js8"] == {
        "heartbeat": False,
        "hb_ack": False,
        "auto_reply": False,
        "mailbox": False,
        "relay": "ask",
        "relay_key": "ask",
    }
    await ws.close()


def test_a_cq_goes_at_the_operators_tone_a_heartbeat_below_1000_hz() -> None:
    # The owner's CQ at 1321 Hz was refused as a heartbeat (2026-12-10).
    assert make_signal("Normal", CQ, 3, 1321, -10, CYCLE).tone_hz == 1321
    for frame in (HB, ACK):
        with pytest.raises(Js8Error):
            make_signal("Normal", frame, 3, 1321, -10, CYCLE)
    assert make_signal("Normal", HB, 3, 1000, -10, CYCLE).tone_hz == 1000


# SP2EMW: F4NMM INFO, then its text "QTH GDANSK" in a data frame (js8-pack.ts).
INFO = ("U3vCfUnPM740", 1)
SNR_REPLY = "U3vCfBUUeTaQ"  # DL1ABC SNR -05, one frame (first and last)


def test_a_reply_frame() -> None:
    assert frame_kind(INFO[0], INFO[1]) == "reply"
    assert frame_kind(SNR_REPLY, 3) == "reply"
    assert frame_kind(SNR_Q, 3) == "other"  # a question is not a reply


async def test_automatic_replies_only_with_their_key(web: Any) -> None:  # noqa: F811
    system, client, sink, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    reply = {**NORMAL, "frame": SNR_REPLY, "flags": 3, "auto": "reply"}
    assert (await ask(ws, "js8_transmit", lease=lease, **reply))["error"] == "forbidden"
    system.core._config = replace(system.core._config, js8=Js8Config(auto_reply=True))
    # Not a reply (a question, a heartbeat), or a further frame with no reply begun.
    for frame, flags in ((SNR_Q, 3), (HB, 3), ("ABCDEFGHIJKL", 2)):
        wrong = {**reply, "frame": frame, "flags": flags}
        assert (await ask(ws, "js8_transmit", lease=lease, **wrong))["error"] == "invalid_value"
    assert sink.frames == []
    first = {**reply, "frame": INFO[0], "flags": INFO[1]}
    assert (await ask(ws, "js8_transmit", lease=lease, **first))["ok"]
    while (await ws.receive_json(timeout=10)).get("event") != "js8_sent":
        pass
    # Its next frame (data, last) belongs to it.
    system.core.ft8_wall_clock.now = (CYCLE + 15000) / 1000 - 1
    rest = {**reply, "frame": "ABCDEFGHIJKL", "flags": 2 | 4, "start_ms": CYCLE + 15000}
    assert (await ask(ws, "tx_renew", lease=lease))["ok"]  # as the page does
    assert (await ask(ws, "js8_transmit", lease=lease, **rest))["ok"]
    while (await ws.receive_json(timeout=10)).get("event") != "js8_sent":
        pass
    # After its last frame nothing more follows it.
    system.core.ft8_wall_clock.now = (CYCLE + 30000) / 1000 - 1
    more = {**rest, "start_ms": CYCLE + 30000}
    assert (await ask(ws, "tx_renew", lease=lease))["ok"]  # as the page does
    assert (await ask(ws, "js8_transmit", lease=lease, **more))["error"] == "invalid_value"
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


async def test_a_reply_goes_on_only_from_its_page_in_the_next_periods(web: Any) -> None:  # noqa: F811
    # Code review 2026-12-11, C4: a reply cut short is not continued later.
    system, client, _, _ = web
    system.core._config = replace(system.core._config, js8=Js8Config(auto_reply=True))
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    reply = {**NORMAL, "auto": "reply"}
    first = {**reply, "frame": INFO[0], "flags": INFO[1]}
    assert (await ask(ws, "js8_transmit", lease=lease, **first))["ok"]
    while (await ws.receive_json(timeout=10)).get("event") != "js8_sent":
        pass
    # Three periods later: too late, the reply is over.
    system.core.ft8_wall_clock.now = (CYCLE + 45000) / 1000 - 1
    late = {**reply, "frame": "ABCDEFGHIJKL", "flags": 2 | 4, "start_ms": CYCLE + 45000}
    assert (await ask(ws, "tx_renew", lease=lease))["ok"]  # as the page does
    assert (await ask(ws, "js8_transmit", lease=lease, **late))["error"] == "invalid_value"
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


async def test_a_reply_goes_on_only_from_the_page_that_began_it(web: Any) -> None:  # noqa: F811
    system, client, _, _ = web
    system.core._config = replace(system.core._config, js8=Js8Config(auto_reply=True))
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    reply = {**NORMAL, "auto": "reply"}
    first = {**reply, "frame": INFO[0], "flags": INFO[1]}
    assert (await ask(ws, "js8_transmit", lease=lease, **first))["ok"]
    while (await ws.receive_json(timeout=10)).get("event") != "js8_sent":
        pass
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()
    other = await client.ws_connect("/ws", headers=OURS)
    lease = (await ask(other, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    system.core.ft8_wall_clock.now = (CYCLE + 15000) / 1000 - 1
    rest = {**reply, "frame": "ABCDEFGHIJKL", "flags": 2 | 4, "start_ms": CYCLE + 15000}
    assert (await ask(other, "js8_transmit", lease=lease, **rest))["error"] == "invalid_value"
    assert (await ask(other, "tx_release", lease=lease))["ok"]
    await other.close()


async def test_the_radio_is_not_retuned_while_transmitting(web: Any) -> None:  # noqa: F811
    # Code review 2026-12-11, C1: no other mode or frequency mid-transmission
    # (the guard refuses every change of the radio during a lease).
    _, client, _, _ = web
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    for request, fields in (
        ("set_mode", {"mode": "AM"}),
        ("set_frequency", {"hz": 14_200_000}),
        ("set_vfo", {"vfo": "B"}),
        ("set_split", {"on": True}),
    ):
        assert (await ask(ws, request, **fields))["error"] == "tx_active", request
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    assert (await ask(ws, "set_mode", mode="AM"))["ok"]
    await ws.close()


async def test_automations_answer_only_callsigns(web: Any) -> None:  # noqa: F811
    # Owner's decision 2026-12-11: not to a decoding error ("111ABC" here).
    system, client, sink, _ = web
    system.core._config = replace(system.core._config, js8=Js8Config(hb_ack=True, auto_reply=True))
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    for frame, auto in (("U3vCf0tjejq4", "hb_ack"), ("U3vCf0tjejaQ", "reply")):
        bad = {**NORMAL, "frame": frame, "flags": 3, "tone_hz": 800, "auto": auto}
        answer = await ask(ws, "js8_transmit", lease=lease, **bad)
        assert answer["error"] == "invalid_value", answer
        assert "111ABC" in answer["message"]
    assert sink.frames == []
    # By hand it may go: the operator decides.
    manual = {**NORMAL, "frame": "U3vCf0tjejaQ", "flags": 3}
    assert (await ask(ws, "js8_transmit", lease=lease, **manual))["ok"]
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


def test_what_looks_like_a_callsign() -> None:
    for call in ("SP2EMW", "HF100PZK", "DR2026XMAS", "3DA0XYZ", "4U1UN", "DL/SP2EMW", "SP2EMW/P"):
        assert looks_like_callsign(call), call
    for word in ("5MURAVO5F", "111ABC", "JO93", "RR73", "599", "HEARTBEAT", ""):
        assert not looks_like_callsign(word), word
    assert directed_to(ACK, 3) is not None
    assert directed_to("U3vCf0tjejq4", 3) == "111ABC"
    assert directed_to(HB, 3) is None


# SP2EMW to HF100PZK and to 5MURAVO5F, as the page packs them: the compound
# frame with our call and grid, then the compound-directed frame.
FROM_ME = "BYfyt3q-OSPu"
ACK_HF100PZK = "I9aiAVPbm+hm"
ACK_5MURAVO5F = "GiIR6ik7w+hm"


async def test_automations_answer_compound_calls(web: Any) -> None:  # noqa: F811
    # Owner's decision 2026-12-11: special event calls such as HF100PZK too.
    system, client, _, _ = web
    system.core._config = replace(system.core._config, js8=Js8Config(hb_ack=True))
    ws = await client.ws_connect("/ws", headers=OURS)
    assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
    lease = (await ask(ws, "tx_request", antenna_confirmed=True, purpose="digital"))["lease"]
    ack = {**NORMAL, "tone_hz": 800, "auto": "hb_ack"}

    async def frame(text: str, flags: int, start_ms: int) -> dict[str, Any]:
        system.core.ft8_wall_clock.now = start_ms / 1000 - 1
        fields = {**ack, "frame": text, "flags": flags, "start_ms": start_ms}
        assert (await ask(ws, "tx_renew", lease=lease))["ok"]  # as the page does
        answer = await ask(ws, "js8_transmit", lease=lease, **fields)
        if answer.get("ok"):
            while (await ws.receive_json(timeout=10)).get("event") != "js8_sent":
                pass
        return answer

    # The compound frame alone is no acknowledgement.
    assert (await frame(FROM_ME, 3, CYCLE))["error"] == "invalid_value"
    assert (await frame(FROM_ME, 1, CYCLE))["ok"]
    assert (await frame(ACK_HF100PZK, 2, CYCLE + 15000))["ok"]
    # Nothing follows an acknowledgement.
    assert (await frame("ABCDEFGHIJKL", 2, CYCLE + 30000))["error"] == "invalid_value"
    # A decoding error gets none.
    assert (await frame(FROM_ME, 1, CYCLE + 45000))["ok"]
    answer = await frame(ACK_5MURAVO5F, 2, CYCLE + 60000)
    assert answer["error"] == "invalid_value"
    assert "5MURAVO5F" in answer["message"]
    assert (await ask(ws, "tx_release", lease=lease))["ok"]
    await ws.close()


def test_compound_frames_read() -> None:
    assert frame_kind(FROM_ME, 1) == "compound_from"
    assert frame_kind(ACK_HF100PZK, 2) == "hb_ack"
    assert directed_to(ACK_HF100PZK, 2) == "HF100PZK"
    assert frame_kind("HhOmhxccu+cW", 2) == "reply"
    assert directed_to("HhOmhxccu+cW", 2) == "DL/SP2EMW"
    assert directed_to("KnIlh-nhu+cW", 2) is None  # a group
