# SPDX-License-Identifier: GPL-3.0-or-later AND GPL-3.0-only
"""JS8 transmission (decisions.md D68; AGENTS.md section 10): the signal is made here.

The page packs the operator's message into JS8 frames as JS8Call does (12
characters of a 64-character alphabet and 3 flag bits each) and sends one
frame for each period, within a lease of its own. The server checks the
frame, the submode, the tone and the time, encodes the frame and plays it
from the submode's start delay into the period by this server's clock,
through ``TxAudio`` during that lease and through its limiter, as FT8/FT4
(D53).

The encoder is our own code (AGENTS.md section 6: transmit paths are never
copied). The protocol's tables must be JS8Call's for other stations to
decode us; they are data, taken from JS8Call-improved
(https://github.com/JS8Call-improved/JS8Call-improved, JS8_Mode/JS8.cpp and
JS8.h, JS8_Include/commons.h, commit a455f08; GPL-3.0; (C) Jordan Sherer
KN4CRD, Allan Bazinet W6BAZ and the JS8Call-improved developers): the LDPC
(174,87) generator matrix, the CRC-12 (polynomial 0xC06, augmented, XOR 42),
the Costas arrays and the submodes' timing. The page's decoder (js8.ts)
checks the signal in the tests.
"""

import re
from dataclasses import dataclass

import numpy as np
import numpy.typing as npt

from remoteg90ctl.audio.source import AUDIO_SAMPLE_RATE

TONE_MIN_HZ = 200.0
TONE_MAX_HZ = 2800.0
# Heartbeats and their acknowledgements go below 1000 Hz, as JS8Call-improved
# sends them (owner's decision 2026-12-10): their lowest tone at most this.
HEARTBEAT_MAX_HZ = 1000.0
FLAG_FIRST = 1
FLAG_LAST = 2
FLAG_DATA = 4
LEVEL_MIN_DB = -40.0
RAMP_S = 0.005  # level up at the start and down at the end: no click
FRAME = re.compile(r"[0-9A-Za-z+-]{12}")
TEXT_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-+"

COSTAS_ORIGINAL = ((4, 2, 5, 6, 1, 3, 0),) * 3
COSTAS_MODIFIED = ((0, 6, 2, 3, 5, 4, 1), (1, 5, 0, 2, 3, 6, 4), (2, 5, 0, 6, 4, 1, 3))


@dataclass(frozen=True, slots=True)
class Js8Submode:
    name: str
    symbol_samples: int  # at 12 kHz
    period_s: float
    start_delay_s: float
    costas: tuple[tuple[int, ...], ...]
    max_late_s: float  # a request may come this late after the start and still go

    @property
    def baud(self) -> float:
        return 12000 / self.symbol_samples

    @property
    def bandwidth_hz(self) -> float:
        return 8 * self.baud


SUBMODES = {
    m.name: m
    for m in (
        Js8Submode("Normal", 1920, 15.0, 0.5, COSTAS_ORIGINAL, 1.5),
        Js8Submode("Fast", 1200, 10.0, 0.2, COSTAS_MODIFIED, 1.0),
        Js8Submode("Turbo", 600, 6.0, 0.1, COSTAS_MODIFIED, 0.5),
        Js8Submode("Slow", 3840, 30.0, 0.5, COSTAS_MODIFIED, 2.0),
    )
}

# The LDPC generator: 87 rows of 87 columns (the last of each row's 88 bits unused).
_GENERATOR_HEX = (
    "23bba830e23b6b6f50982e",
    "1f8e55da218c5df3309052",
    "ca7b3217cd92bd59a5ae20",
    "56f78313537d0f4382964e",
    "6be396b5e2e819e373340c",
    "293548a138858328af4210",
    "cb6c6afcdc28bb3f7c6e86",
    "3f2a86f5c5bd225c961150",
    "849dd2d63673481860f62c",
    "56cdaec6e7ae14b43feeee",
    "04ef5cfa3766ba778f45a4",
    "c525ae4bd4f627320a3974",
    "41fd9520b2e4abeb2f989c",
    "7fb36c24085a34d8c1dbc4",
    "40fc3e44bb7d2bb2756e44",
    "d38ab0a1d2e52a8ec3bc76",
    "3d0f929ef3949bd84d4734",
    "45d3814f504064f80549ae",
    "f14dbf263825d0bd04b05e",
    "db714f8f64e8ac7af1a76e",
    "8d0274de71e7c1a8055eb0",
    "51f81573dd4049b082de14",
    "d8f937f31822e57c562370",
    "b6537f417e61d1a7085336",
    "ecbd7c73b9cd34c3720c8a",
    "3d188ea477f6fa41317a4e",
    "1ac4672b549cd6dba79bcc",
    "a377253773ea678367c3f6",
    "0dbd816fba1543f721dc72",
    "ca4186dd44c3121565cf5c",
    "29c29dba9c545e267762fe",
    "1616d78018d0b4745ca0f2",
    "fe37802941d66dde02b99c",
    "a9fa8e50bcb032c85e3304",
    "83f640f1a48a8ebc0443ea",
    "3776af54ccfbae916afde6",
    "a8fc906976c35669e79ce0",
    "f08a91fb2e1f78290619a8",
    "cc9da55fe046d0cb3a770c",
    "d36d662a69ae24b74dcbd8",
    "40907b01280f03c0323946",
    "d037db825175d851f3af00",
    "1bf1490607c54032660ede",
    "0af7723161ec223080be86",
    "eca9afa0f6b01d92305edc",
    "7a8dec79a51e8ac5388022",
    "9059dfa2bb20ef7ef73ad4",
    "6abb212d9739dfc02580f2",
    "f6ad4824b87c80ebfce466",
    "d747bfc5fd65ef70fbd9bc",
    "612f63acc025b6ab476f7c",
    "05209a0abb530b9e7e34b0",
    "45b7ab6242b77474d9f11a",
    "6c280d2a0523d9c4bc5946",
    "f1627701a2d692fd9449e6",
    "8d9071b7e7a6a2eed6965e",
    "bf4f56e073271f6ab4bf80",
    "c0fc3ec4fb7d2bb2756644",
    "57da6d13cb96a7689b2790",
    "a9fa2eefa6f8796a355772",
    "164cc861bdd803c547f2ac",
    "cc6de59755420925f90ed2",
    "a0c0033a52ab6299802fd2",
    "b274db8abd3c6f396ea356",
    "97d4169cb33e7435718d90",
    "81cfc6f18c35b1e1f17114",
    "481a2a0df8a23583f82d6c",
    "081c29a10d468ccdbcecb6",
    "2c4142bf42b01e71076acc",
    "a6573f3dc8b16c9d19f746",
    "c87af9a5d5206abca532a8",
    "012dee2198eba82b19a1da",
    "b1ca4ea2e3d173bad4379c",
    "b33ec97be83ce413f9acc8",
    "5b0f7742bca86b8012609a",
    "37d8e0af9258b9e8c5f9b2",
    "35ad3fb0faeb5f1b0c30dc",
    "6114e08483043fd3f38a8a",
    "cd921fdf59e882683763f6",
    "95e45ecd0135aca9d6e6ae",
    "2e547dd7a05f6597aac516",
    "14cd0f642fc0c5fe3a65ca",
    "3a0a1dfd7eee29c2e827e0",
    "c8b5dffc335095dcdcaf2a",
    "3dd01a59d86310743ec752",
    "8abdb889efbe39a510a118",
    "3f231f212055371cf3e2a2",
)
_GENERATOR = np.array(
    [[(int(row, 16) >> (87 - j)) & 1 for j in range(87)] for row in _GENERATOR_HEX], dtype=np.uint8
)


class Js8Error(ValueError):
    """A refused transmission: the code is a server protocol error code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def crc12(data: bytes) -> int:
    """The augmented CRC-12 of ``data`` (polynomial 0xC06), XOR 42."""
    rem = 0
    for byte in data:
        for bit in range(7, -1, -1):
            top = rem & 0x800
            rem = ((rem << 1) | ((byte >> bit) & 1)) & 0xFFF
            if top:
                rem ^= 0xC06
    return rem ^ 42


def message_bits(frame: str, flags: int) -> list[int]:
    """The 87 message bits: 12 characters of 6 bits, 3 flag bits, 12 of CRC."""
    bits = [(TEXT_ALPHABET.index(ch) >> b) & 1 for ch in frame for b in range(5, -1, -1)]
    bits += [(flags >> b) & 1 for b in (2, 1, 0)]
    data = bytearray(11)
    for i, bit in enumerate(bits):
        if bit:
            data[i >> 3] |= 1 << (7 - (i & 7))
    crc = crc12(bytes(data))
    return bits + [(crc >> b) & 1 for b in range(11, -1, -1)]


# Automations the page may mark a frame as (D68): each needs its [js8] key.
AUTO_KINDS = ("heartbeat", "hb_ack", "reply", "delivery", "relay")
# The commands an automatic reply begins with (JS8Call-improved's replies to
# SNR?, GRID?, INFO?, STATUS?, HEARING?, QUERY CALL and QUERY MSGS, and its
# acknowledgement of a MSG or MSG TO:): SNR, GRID, INFO, STATUS, HEARING,
# YES, ACK.
REPLY_COMMANDS = frozenset({25, 15, 17, 7, 8, 27, 14})
# A stored message handed out (JS8Call's answer to QUERY MSG n) begins with MSG.
DELIVERY_COMMAND = 9
# A message passed on, or an answer along a relay path, begins with ">".
RELAY_COMMAND = 5
# At most one automatic heartbeat in this time (D68).
HEARTBEAT_INTERVAL_S = 30 * 60


_NBASEGRID = 180 * 180
_NUSERGRID = _NBASEGRID + 10


def _bits_value(bits: list[int]) -> int:
    return int("".join(str(b) for b in bits), 2)


def _compound_command(bits: list[int]) -> int | None:
    """The command of a compound-directed frame (type 2): its 16-bit number is
    NUSERGRID + the packed command (JS8Call's packCompoundFrame); None if none."""
    num = _bits_value(bits[53:64]) << 5 | _bits_value(bits[64:72]) >> 3
    if num < _NUSERGRID:
        return None
    value = num - _NUSERGRID
    if value & (1 << 7):
        return 29 if value & (1 << 6) else 25
    return value & 127


def frame_kind(frame: str, flags: int) -> str:
    """ "heartbeat", "cq" (both frame type 0, told apart by the grid field's
    top bit, as JS8Call's packHeartbeatMessage sets it), "hb_ack" (a directed
    frame with the HEARTBEAT SNR command, 29), "reply" (a directed frame with
    one of REPLY_COMMANDS), "delivery" (a directed frame with MSG, 9),
    "relay" (a directed frame with ">", 5),
    "compound_from" (type 1: the sender's compound
    call, before a compound-directed frame) or "other". A directed frame is
    type 3 between standard calls or type 2 to or from a compound call
    (HF100PZK, DL/SP2EMW)."""
    if flags & FLAG_DATA:
        return "other"
    bits = message_bits(frame, flags)
    kind = bits[0] << 2 | bits[1] << 1 | bits[2]
    if kind == 0:
        # type (3), callsign (50), then the 16-bit number: its top bit is CQ.
        return "cq" if bits[53] else "heartbeat"
    if kind == 1:
        return "compound_from"
    if kind == 2:
        command: int | None = _compound_command(bits)
    elif kind == 3:
        command = _bits_value(bits[59:64])
    else:
        return "other"
    if command == 29:
        return "hb_ack"
    if command == DELIVERY_COMMAND:
        return "delivery"
    if command == RELAY_COMMAND:
        return "relay"
    return "reply" if command in REPLY_COMMANDS else "other"


_CALL_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ /@"
_NBASECALL = 37 * 36 * 10 * 27 * 27 * 27


def _unpack_callsign(value: int, portable: bool) -> str | None:
    """A 28-bit callsign of a directed frame, closely after JS8Call-improved's
    Varicode::unpackCallsign (GPL-3.0; (C) 2018 Jordan Sherer KN4CRD; D68);
    None for a group or the compound marker, which are not callsigns."""
    if value >= _NBASECALL:
        return None
    word = [""] * 6
    word[5] = _CALL_ALPHABET[value % 27 + 10]
    value //= 27
    word[4] = _CALL_ALPHABET[value % 27 + 10]
    value //= 27
    word[3] = _CALL_ALPHABET[value % 27 + 10]
    value //= 27
    word[2] = _CALL_ALPHABET[value % 10]
    value //= 10
    word[1] = _CALL_ALPHABET[value % 36]
    value //= 36
    word[0] = _CALL_ALPHABET[value] if value < len(_CALL_ALPHABET) else ""
    call = "".join(word)
    if call.startswith("3D0"):
        call = "3DA0" + call[3:]
    if call[0] == "Q" and call[1].isalpha():
        call = "3X" + call[1:]
    call = call.strip()
    return f"{call}/P" if portable else call


def _unpack_alphanumeric50(value: int) -> str:
    """A compound call of 50 bits, closely after JS8Call-improved's
    Varicode::unpackAlphaNumeric50 (GPL-3.0; (C) 2018 Jordan Sherer KN4CRD; D68)."""
    word = [""] * 11
    for i, base in ((10, 38), (9, 38), (8, 38), (7, 2), (6, 38), (5, 38), (4, 38), (3, 2)):
        digit = value % base
        value //= base
        word[i] = ("/" if digit else " ") if base == 2 else _CALL_ALPHABET[digit]
    word[2] = _CALL_ALPHABET[value % 38]
    value //= 38
    word[1] = _CALL_ALPHABET[value % 38]
    value //= 38
    word[0] = _CALL_ALPHABET[value] if value < len(_CALL_ALPHABET) else ""
    return "".join(word).replace(" ", "")


def directed_to(frame: str, flags: int) -> str | None:
    """The station a directed frame is for (type 3, or type 2 to or from a
    compound call); None for anything else, a group among them."""
    if flags & FLAG_DATA:
        return None
    bits = message_bits(frame, flags)
    kind = bits[0] << 2 | bits[1] << 1 | bits[2]
    if kind == 2:
        call = _unpack_alphanumeric50(_bits_value(bits[3:53]))
        return None if call.startswith("@") else call
    if kind != 3:
        return None
    return _unpack_callsign(_bits_value(bits[31:59]), bool(bits[65]))


def tones(frame: str, flags: int, submode: Js8Submode) -> list[int]:
    """The 79 tones: Costas, 29 of parity, Costas, 29 of the message, Costas."""
    message = np.array(message_bits(frame, flags), dtype=np.uint8)
    parity = (_GENERATOR @ message) % 2
    out = [0] * 79
    for n, costas in enumerate(submode.costas):
        out[36 * n : 36 * n + 7] = costas
    for s in range(29):
        out[7 + s] = int(parity[3 * s] << 2 | parity[3 * s + 1] << 1 | parity[3 * s + 2])
        out[43 + s] = int(message[3 * s] << 2 | message[3 * s + 1] << 1 | message[3 * s + 2])
    return out


@dataclass(frozen=True)
class Js8Signal:
    mode: str  # the submode's name, for the playback's log
    frame: str
    flags: int
    tone_hz: float
    start_utc: float  # the period's start, s
    delay_s: float  # the transmission begins this far into the period
    pcm: npt.NDArray[np.int16]

    @property
    def duration_s(self) -> float:
        return len(self.pcm) / AUDIO_SAMPLE_RATE


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    number = float(value)
    return number if np.isfinite(number) else None


def make_signal(  # noqa: PLR0913, PLR0917  (each field of the request, checked here)
    submode: object,
    frame: object,
    flags: object,
    tone_hz: object,
    level_db: object,
    start_ms: object,
) -> Js8Signal:
    """Checks every field; raises Js8Error("invalid_value", ...)."""
    if not isinstance(submode, str) or submode not in SUBMODES:
        raise Js8Error("invalid_value", f"'submode' must be one of {', '.join(SUBMODES)}")
    mode = SUBMODES[submode]
    if not isinstance(frame, str) or not FRAME.fullmatch(frame):
        raise Js8Error("invalid_value", "'frame': 12 characters of 0-9 A-Z a-z + -")
    if isinstance(flags, bool) or not isinstance(flags, int) or not 0 <= flags <= 7:
        raise Js8Error("invalid_value", "'flags' must be 0 to 7")
    highest = TONE_MAX_HZ - mode.bandwidth_hz
    tone = _number(tone_hz)
    if tone is None or not TONE_MIN_HZ <= tone <= highest:
        raise Js8Error(
            "invalid_value",
            f"'tone_hz' must be {TONE_MIN_HZ:.0f}-{highest:.0f} Hz for JS8 {submode}",
        )
    # A heartbeat and its acknowledgement below 1000 Hz, as in JS8Call-improved;
    # a CQ (the same frame type) goes at the operator's tone, as there
    # (owner's approval 2026-12-10).
    if frame_kind(frame, flags) in ("heartbeat", "hb_ack") and tone > HEARTBEAT_MAX_HZ:
        raise Js8Error(
            "invalid_value",
            f"a heartbeat or its acknowledgement goes at most {HEARTBEAT_MAX_HZ:.0f} Hz",
        )
    level = _number(level_db)
    if level is None or not LEVEL_MIN_DB <= level <= 0:
        raise Js8Error("invalid_value", f"'level_db' must be {LEVEL_MIN_DB:.0f} to 0")
    start = _number(start_ms)
    if start is None or start % (mode.period_s * 1000) != 0:
        raise Js8Error("invalid_value", f"'start_ms' must be a JS8 {submode} period start (UTC ms)")
    samples = round(mode.symbol_samples * AUDIO_SAMPLE_RATE / 12000)
    freqs = np.repeat(tone + np.array(tones(frame, flags, mode)) * mode.baud, samples)
    phase = np.cumsum(2 * np.pi * freqs / AUDIO_SAMPLE_RATE)
    ramp = max(1, round(RAMP_S * AUDIO_SAMPLE_RATE))
    index = np.arange(len(freqs))
    gain = np.minimum(1.0, np.minimum((index + 1) / ramp, (len(freqs) - index) / ramp))
    amplitude = 32767 * 10 ** (level / 20)
    pcm = np.round(gain * np.sin(phase) * amplitude).astype(np.int16)
    return Js8Signal(submode, frame, flags, tone, start / 1000, mode.start_delay_s, pcm)


def check_timing(signal: Js8Signal, now_utc: float) -> None:
    """Raises Js8Error("too_late" / "invalid_value") for a period not to be sent now."""
    mode = SUBMODES[signal.mode]
    start = signal.start_utc + signal.delay_s
    if now_utc > start + mode.max_late_s:
        raise Js8Error("too_late", f"the JS8 {signal.mode} period has already started")
    if start - now_utc > mode.period_s + 1:
        raise Js8Error("invalid_value", "'start_ms' is too far ahead")
