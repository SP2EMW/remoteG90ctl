# SPDX-License-Identifier: GPL-3.0-or-later
"""Server logic: client sessions, CAT and relaying of the transmit lease.

Independent of the transport. Each connected client gets a :class:`Session`
with a :class:`ClientContext` saying who it is; permissions (AGENTS.md rule 16)
will be checked against that context in stage 5.

Lease relay (AGENTS.md rule 5):

* The guard lease is renewed **only** in :meth:`ServerCore._forward_client_renewal`,
  which is called only while handling a ``tx_renew`` message from the client
  that owns the transmission. There is no timer or background task that renews.
* A client that disconnects has its transmission released immediately.
* A client that stays connected but stops renewing has its transmission
  released by the server after ``lease_timeout_s`` — in addition to, not
  instead of, the guard's own timeout.
"""

import asyncio
import contextlib
import functools
import logging
import math
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from remoteg90ctl import __version__
from remoteg90ctl.bandplan import BANDS, PLANS, in_band, region_of
from remoteg90ctl.checklist_record import RECORD as CHECKLIST_RECORD
from remoteg90ctl.checklist_record import checklist_state
from remoteg90ctl.civ import AGC_MODES, NB_LEVEL_STEPS, RF_GAIN_MAX, RF_GAIN_MIN, Mode
from remoteg90ctl.config import Backend, Config, IqSourceKind
from remoteg90ctl.iq.dsp import Spectrum, frames_to_iq
from remoteg90ctl.logging_setup import kv
from remoteg90ctl.server import calibration, emcomm_freq, js8_relay
from remoteg90ctl.server.accounts import AccountsError, AccountStore
from remoteg90ctl.server.alc import level_to_display
from remoteg90ctl.server.audio_service import (
    FRAME_TX_AUDIO,
    AudioCaptureError,
    AudioService,
)
from remoteg90ctl.server.audio_service import HEADER as TX_HEADER
from remoteg90ctl.server.callsign import looks_like_callsign
from remoteg90ctl.server.cat import SILENT_MESSAGE, Cat, CatError
from remoteg90ctl.server.clock import ClockWatch
from remoteg90ctl.server.cluster import CLUSTER_REQUESTS, ClusterHub, check_target
from remoteg90ctl.server.emcomm import (
    EMCOMM_NET_REQUESTS,
    EMCOMM_REQUESTS,
    EmcommError,
    EmcommLog,
)
from remoteg90ctl.server.ft8_tx import (
    Ft8Error,
    Ft8Signal,
    Pcm,
    check_timing,
    make_signal,
    play,
)
from remoteg90ctl.server.guard_client import GuardClient, GuardUnavailableError
from remoteg90ctl.server.iq_service import IqService, IqUnavailableError, SourceFactory
from remoteg90ctl.server.js8_mailbox import MAILBOX_REQUESTS, Mailbox, MailboxError, base_call
from remoteg90ctl.server.js8_tx import AUTO_KINDS as JS8_AUTO_KINDS
from remoteg90ctl.server.js8_tx import FLAG_FIRST as JS8_FLAG_FIRST
from remoteg90ctl.server.js8_tx import FLAG_LAST as JS8_FLAG_LAST
from remoteg90ctl.server.js8_tx import HEARTBEAT_INTERVAL_S as JS8_HEARTBEAT_INTERVAL_S
from remoteg90ctl.server.js8_tx import SUBMODES as JS8_SUBMODES
from remoteg90ctl.server.js8_tx import Js8Error, Js8Signal
from remoteg90ctl.server.js8_tx import check_timing as js8_check_timing
from remoteg90ctl.server.js8_tx import directed_to as js8_directed_to
from remoteg90ctl.server.js8_tx import frame_kind as js8_frame_kind
from remoteg90ctl.server.js8_tx import make_signal as js8_make_signal
from remoteg90ctl.server.logbook import Logbook, LogbookError
from remoteg90ctl.server.mixer import OUTPUT_MAX_DB, OUTPUT_MIN_DB
from remoteg90ctl.server.olivia_tx import OliviaTransmitter
from remoteg90ctl.server.power import (
    SETTING_MAX_W,
    SETTING_MIN_W,
    meter_to_watts,
    setting_to_watts,
    setting_whole_watts,
    watts_to_setting,
)
from remoteg90ctl.server.protocol import (
    ACCOUNTS_UNAVAILABLE,
    ALL_PERMISSIONS,
    ATU_MISMATCH,
    AUDIO_UNAVAILABLE,
    CALIBRATION_FAILED,
    CLOCK_NOT_SYNCHRONIZED,
    CONFIG_CHANGING,
    DUMMY_LOAD_REQUIRED,
    FORBIDDEN,
    FRONT_END_MISMATCH,
    FRONT_END_STATES,
    GUARD_UNAVAILABLE,
    INVALID_VALUE,
    IQ_OFF,
    IQ_UNAVAILABLE,
    NB_MISMATCH,
    NO_LOG,
    NOT_DATA_MODE,
    NOT_SAVED,
    OUT_OF_BAND,
    POWER_TOO_HIGH,
    RADIO_SILENT,
    REQUEST_PERMISSIONS,
    RF_GAIN_MISMATCH,
    RF_POWER_DISABLED,
    RF_POWER_MISMATCH,
    TOO_SOON,
    TX_BUSY,
    UNKNOWN_LEASE,
    UNKNOWN_TYPE,
    VFO_MISMATCH,
    Permission,
    Request,
    error,
    event,
    ok,
)
from remoteg90ctl.server.psk_tx import PskTransmitter
from remoteg90ctl.server.rtty_tx import KeyedSignal, RttyError, RttyTransmitter, key
from remoteg90ctl.server.smeter import BELOW_SCALE_FROM, db_to_text, level_to_db
from remoteg90ctl.server.speaker import SpeakerMute
from remoteg90ctl.server.sstv_stamp import stamp
from remoteg90ctl.server.sstv_tx import (
    PAUSE_S,
    WARN_POWER_W,
    Rgb,
    SstvError,
    SstvMode,
    SstvTransmitter,
    duration_s,
    send,
)
from remoteg90ctl.server.tx_audio import TxAudio
from remoteg90ctl.server.waterfall import WaterfallHub

logger = logging.getLogger(__name__)

Clock = Callable[[], float]
Message = dict[str, object]
SILENCE_CHECK_INTERVAL_S = 0.1
# Diagnostics only (lease_expired cut a JS8 frame on 2026-12-12): the event
# loop is checked this often and logged when it was blocked longer than
# LOOP_STALL_S, which delays both the client's renewals and their forwarding;
# from LOOP_GAP_S on, already enough for a gap in a transmitted signal, too.
LOOP_CHECK_INTERVAL_S = 0.05
LOOP_GAP_S = 0.1
LOOP_STALL_S = 0.5
# While a browser is connected (with or without the waterfall), the radio's
# frequency, mode and tuner are read this often so the page follows the VFO
# (the G90 sends no transceive frames).
FOLLOW_INTERVAL_S = 0.5
SETTINGS_EVERY = 2  # follow cycles per read of the radio's settings (1 s)
# The radio's power meter is read this often, whether anybody watches or not, so
# a transmission the guard did not key is noticed (microphone PTT, TUNE, VOX).
POWER_INTERVAL_S = 1.0
# Before a transmission from a browser and a tuning the set power is compared
# with safety.max_rf_power_w (D44): a reading this old still counts, an older
# one is read again (owner's decision 2026-12-27).
POWER_SETTING_MAX_AGE_S = 3.0
# A transmission ends after this long without any power on the meter: speech
# in SSB has pauses, and PTT without modulation shows no power at all.
POWER_HOLD_S = 3.0
# After our lease ends, output on the power meter is still ours for this long:
# the meter is read once a second and still showed power right after PTT was
# released (owner's radio, 2026-11-08), which raised a false "without a lease".
LEASE_TAIL_S = 2.0
# Speaker muting on: the volume is read this often and muted again if it is not 0
# (owner's request 2026-11-10: somebody may turn the knob at the radio).
SPEAKER_CHECK_S = 30.0
# After an antenna tuning the guard refuses changes of the radio for 3 s (the
# carrier cannot be stopped, D43); the speaker check keeps away a little longer.
TUNING_HOLD_S = 4.0
# Requests that retune the radio; held while a transmission or a tuning starts.
# What a browser's lease is for (tx_request "purpose", S9).
VOICE = "voice"
DIGITAL = "digital"
NOT_DIGITAL = "this lease is for voice; ask for one with purpose 'digital'"
RADIO_TARGET_CHANGES = frozenset({"set_frequency", "set_mode", "set_vfo", "set_split"})
# How long a transmission or tuning waits for retunes already under way.
RETUNE_WAIT_S = 5.0
# Width of a browser's transmitted signal from the dial, for the band check
# (D54): the radio's SSB filter; the IARU Region 1 plan also keeps USB dials
# 3 kHz below the upper band edge.
TX_SPAN_HZ = 3000
# The CLI's PTT test on the antenna (D56, owner's decision 2026-11-11): the
# radio's set power at most this.
ANTENNA_TEST_MAX_W = 1.0
# How often the logged-in account's radio settings are saved when they changed,
# and always when its last page closes. Not more often: each save is a write
# with fsync, and the machine by the radio runs from a small 8 GB disk.
RADIO_SAVE_S = 30.0
# The S-meter reads 242 ("below the scale") while the radio transmits, also
# without output (measured 2026-11-08: microphone PTT in U-D or without speech,
# which the power meter cannot see). A drop from at least S1 to 242 that lasts
# MUTED_S_METER_S, while this server does not transmit, is reported (owner's
# decision 2026-11-08). Informational, like D33: the same 242 also comes from a
# quiet band, a removed or untuned antenna or the RF gain turned down, so the
# page says "very low signal" with the possible causes (owner, 2027-01-01).
MUTED_S_METER_FROM = 22  # S1 (measured scale, server/smeter.py)
MUTED_S_METER_S = 1.0
# SWR meter (15 12) level at the end of its scale. Measured on the owner's G90
# (2026-11-03, mag loop): 100 at SWR 1.1, 220 at 1.5, 255 at 2.0, so the end
# of the scale means "SWR about 2 or more" (it may be reached from about 1.7).
SWR_HIGH_LEVEL = 255
# Consecutive readings at the end of the scale before warning (not on the rise
# of a transmission).
SWR_HIGH_READINGS = 2
# server_restart: the answer goes out first; then the server exits with
# EXIT_RESTART and systemd starts it again (Restart=on-failure).
RESTART_DELAY_S = 0.5
# From a config.toml upload to the restart by the helper (D72): no new
# transmission. Longer than the helper's wait and restarts; ends earlier when
# the helper reports that it did not restart.
CONFIG_CHANGE_S = 90.0
# Waterfall lines dimmed after a transmission ends: the I/Q output clicks and
# needs about 0.4 s to settle (AGENTS.md section 8, item 3).
BLANK_AFTER_TX_LINES = 10


@dataclass
class _RememberedRadio:
    """Accounts whose settings were restored at login, and what was saved last."""

    restored: set[str] = field(default_factory=set)
    saved: dict[str, dict[str, object]] = field(default_factory=dict)
    save_failing: bool = False  # the last save failed (one log line per outage)


@dataclass(frozen=True, slots=True)
class ClientContext:
    """Who is asking and what they may do. ``kind`` is the transport (``cli``).

    Members of the ``remoteg90ctl`` group on the Unix socket have every
    permission until stage 5 (decisions.md D24.11); other transports get less.
    """

    kind: str
    session_id: str
    uid: int | None = None
    pid: int | None = None
    permissions: frozenset[Permission] = ALL_PERMISSIONS
    account: str | None = None  # the logged-in station's callsign (browsers, D48)

    @property
    def source(self) -> str:
        """Description recorded in the guard's TX log."""
        parts = [self.kind]
        if self.account is not None:
            parts.append(f"account={self.account}")
        if self.uid is not None:
            parts.append(f"uid={self.uid}")
        if self.pid is not None:
            parts.append(f"pid={self.pid}")
        parts.append(f"session={self.session_id}")
        return " ".join(parts)


@dataclass(eq=False)
class Session:
    context: ClientContext
    send: Callable[[Message], None]
    closed: bool = False
    # The page's transmit audio buffer, start and most in ms (tx_buffer); None:
    # the configuration's.
    tx_buffer_ms: tuple[int, int] | None = None


@dataclass(eq=False)
class _Transmission:
    token: str
    guard_lease: str
    session: Session
    last_client_renew: float
    limits: dict[str, Any] = field(default_factory=dict)
    # What a browser's lease is for (server review 2026-12-18, S9; owner's
    # decision): VOICE takes the page's audio, DIGITAL only the signals the
    # server makes (FT8/FT4, JS8, RTTY, SSTV); "" for the CLI (no audio).
    purpose: str = ""
    # How long the guard's lease lasts for certain (time.monotonic).
    guard_until: float = 0.0
    # Diagnostics only: renewals from the client, the longest pause between
    # them and the slowest forwarding to the guard (logged at the end).
    renewals: int = 0
    max_client_gap_s: float = 0.0
    max_guard_renew_s: float = 0.0
    # Set while the server ends it (the tail is played, then PTT is released).
    ended: asyncio.Event | None = None
    # Why the server ended it, in words for the operator (the power, D44).
    end_message: str | None = None


def mode_name(mode: Mode) -> str:
    return mode.name.replace("_", "-")


# Data modes (26 00 with the data flag) and the mode they are a variant of.
DATA_MODE_NAMES = {"U-D": Mode.USB, "L-D": Mode.LSB}


def display_mode(mode: Mode, data: bool) -> str:
    """The mode as the radio shows it: U-D and L-D for USB and LSB with the data flag."""
    if data:
        for name, base in DATA_MODE_NAMES.items():
            if base is mode:
                return name
    return mode_name(mode)


def base_mode(name: str | None) -> str | None:
    """USB for U-D and LSB for L-D (for the I/Q offset and passband tables)."""
    if name in DATA_MODE_NAMES:
        return mode_name(DATA_MODE_NAMES[name])
    return name


def parse_mode(name: object) -> Mode | None:
    if not isinstance(name, str):
        return None
    try:
        return Mode[name.upper().replace("-", "_")]
    except KeyError:
        return None


class _Retunes:
    """Retunes (RADIO_TARGET_CHANGES) past the _tx_starting check and not yet
    answered. A transmission or tuning waits for them before it reads the radio,
    so none can land between its band check and the guard's request (server
    review 2026-12-18, S1, S2)."""

    def __init__(self) -> None:
        self._count = 0
        self._done = asyncio.Event()
        self._done.set()

    def __enter__(self) -> None:
        self._count += 1
        self._done.clear()

    def __exit__(self, *_exc: object) -> None:
        self._count -= 1
        if self._count == 0:
            self._done.set()

    async def settled(self, timeout_s: float) -> bool:
        try:
            await asyncio.wait_for(self._done.wait(), timeout_s)
        except TimeoutError:
            return False
        return True


class ServerCore:
    # Browser accounts (D48) and the station log (D50), set by the web
    # transport; None without one.
    accounts: AccountStore | None = None
    logbook: Logbook | None = None
    js8_mailbox: Mailbox | None = None
    emcomm: EmcommLog | None = None  # the EmComm message log (D69)
    _emcomm_stations: emcomm_freq.StationFrequencies | None = None  # read at the first request
    _js8_relay_chosen: str | None = None  # the administrator's choice, read once
    # FT8/FT4 transmission being played (stage 7, D53), and the clock it is
    # timed by (replaced in tests).
    _ft8_task: "asyncio.Task[None] | None" = None
    # UTC start (s) of the last JS8 heartbeat, automatic or on a click (D68: an
    # automatic one at most every 30 min after it).
    _js8_last_auto_heartbeat: float | None = None
    # An automatic acknowledgement or reply under way: the page sending it, the
    # period its next frame may come in at the latest (code review 2026-12-11,
    # C4), which automation, and whether its directed frame is still to come
    # (after the compound frame of a message to or from a compound call).
    _js8_answer: "tuple[Session, float, str, bool] | None" = None
    ft8_wall_clock: Callable[[], float] = staticmethod(time.time)
    ft8_monotonic: Callable[[], float] = staticmethod(time.monotonic)
    ft8_sleep: Callable[[float], Awaitable[None]] = staticmethod(asyncio.sleep)
    # RTTY (D61), PSK (D75) or Olivia (D78) being keyed: the lease, the signal,
    # "rtty", "psk" or "olivia".
    _typed: "tuple[_Transmission, KeyedSignal, str] | None" = None
    _typed_task: "asyncio.Task[None] | None" = None
    # SSTV transmission (D66): the picture being sent, and the time the next
    # may start (monotonic; the pause after the last one, owner's decision
    # 2026-12-05). Pictures sent by the page wait here by account.
    _sstv_task: "asyncio.Task[None] | None" = None
    _sstv_next_at = 0.0
    # Pictures sent by the pages, by account: (id, mode, picture), the last
    # one only; taken by sstv_start. Made at the first picture.
    _sstv_pictures: "dict[str, tuple[str, SstvMode, Rgb]] | None" = None
    _config_change_until: float | None = None  # monotonic (D72)
    # The waterfall's correction measured on a carrier (D76); None: none.
    calibration_hz: float | None = None
    _calibrating = False
    _mute_task: "asyncio.Task[None] | None" = None  # muting on a new guard connection
    _tuning = False  # an antenna tuning the guard has not ended yet (D74)
    # The last reading of the power setting and its monotonic time (_power_refusal).
    _power_setting_read: tuple[int, float] | None = None

    def __init__(
        self,
        config: Config,
        *,
        clock: Clock = time.monotonic,
        iq_source_factory: SourceFactory | None = None,
    ) -> None:
        self._config = config
        self._clock = clock
        self.iq: IqService | None = None
        if config.iq is not None and config.iq.source is not IqSourceKind.NONE:
            self.iq = (
                IqService(config.iq)
                if iq_source_factory is None
                else IqService(config.iq, source_factory=iq_source_factory)
            )
        self.audio: AudioService | None = (
            AudioService(config.audio, state_dir=config.server.state_dir)
            if config.audio is not None
            else None
        )
        self.tx_audio: TxAudio | None = TxAudio(config.audio) if config.audio is not None else None
        self.guard = GuardClient(
            config.guard.socket_path,
            on_event=self._on_guard_event,
            on_connection=self._on_guard_connection,
        )
        self.cat = self._make_cat()
        self.waterfall = self._attach_waterfall()
        # Last frequency and mode known from CAT (None until read).
        self.radio_hz: int | None = None
        self.radio_mode: str | None = None
        # How the web transport closes the open pages of an account whose
        # sessions ended (rule 16: ends its lease).
        self.close_pages: Callable[[str], None] = lambda _callsign: None
        # Radio settings remembered on the logged-in account (D48 part C): saved
        # only once restored at login, so the login itself does not overwrite them.
        self._remembered = _RememberedRadio()
        # Tuning: one CAT command at a time; a newer target replaces waiting ones.
        self._tune_lock = asyncio.Lock()
        # Newest waiting target and everyone waiting for it.
        self._tune_pending: tuple[int, list[asyncio.Future[None]]] | None = None
        self.tune_commands = 0  # observable by tests: CAT set-frequency frames sent
        self._blank_left = 0  # waterfall lines still dimmed after a transmission
        # Power meter (decisions.md D33): last value, and whether the radio emits.
        self.power_interval_s = POWER_INTERVAL_S
        self.power_hold_s = POWER_HOLD_S
        self.power_value: int | None = None
        self.rf_power_level: int | None = None  # RF power setting, 0-255
        self.swr_level: int | None = None  # SWR meter, 0-255
        self.swr_high = False  # informational warning, no safety path (D33)
        self.atu_on: bool | None = None  # antenna tuner state, read with the VFO
        self.front_end: str | None = None  # "off", "pre" or "att", read with the VFO
        self.agc: str | None = None  # "off", "fast", "slow" or "auto", read with the VFO
        self.nb: tuple[bool, int] | None = None  # noise blanker on, level 0-10
        self.rf_gain: int | None = None  # 1-100 %, read with the VFO
        self.s_meter: int | None = None  # 15 02 level, read with the VFO in receive
        self.alc: int | None = None  # 15 13 level, read with the VFO in transmit
        self.vfo: str | None = None  # "A" or "B", read with the VFO (25 01)
        self.other_hz: int | None = None  # the unselected VFO, read with the VFO
        self.split: bool | None = None  # read with the settings and before TX
        self._swr_high_count = 0
        self.rf_active = False
        self._rf_seen_at: float | None = None
        self._tx_ended_at: float | None = None  # monotonic, for LEASE_TAIL_S
        self._s_meter_heard = False  # the last S-meter reading was S1 or more
        self._s_meter_muted_at: float | None = None  # 242 after such a reading
        self.tx_suspected = False  # the S-meter fell to S0 (yellow bar)
        self.speaker = SpeakerMute(config.server.state_dir, config.radio.mute_speaker)
        self.warnings_without_lease = 0  # observable by tests: tx_without_lease logged
        self._sessions: set[Session] = set()
        self._tx_state: _Transmission | None = None
        self._background: set[asyncio.Task[None]] = set()
        self._audio_failed_for: _Transmission | None = None
        self._tuned_at: float | None = None  # monotonic time of the last antenna tuning
        self._tx_starting = False
        self.guard_renewals = 0  # observable by tests: every one stems from a client renewal

    # The active transmission. Every change goes through this property, so the
    # browser's audio path to the radio opens with a lease and closes with it,
    # whatever ends it (AGENTS.md section 3).

    @property
    def _tx(self) -> "_Transmission | None":
        return self._tx_state

    @_tx.setter
    def _tx(self, tx: "_Transmission | None") -> None:
        old, self._tx_state = self._tx_state, tx
        if old is not None and old is not tx:
            self._log_renewals(old)
        if (old is None) != (tx is None):
            if tx is None:
                # What the meter shows next is the tail of this lease (LEASE_TAIL_S).
                self._tx_ended_at = time.monotonic()
                self._rf_seen_at = None
                self.rf_active = False
            # The page's red bar: on for the whole lease, not only while the
            # power meter (read every second, zero between words) shows output.
            self._broadcast(
                event("radio_transmitting", active=tx is not None, leased=tx is not None)
            )
        if self.tx_audio is None or old is tx:
            return
        if tx is None:
            self.tx_audio.end()  # _end_tx has already played a tail, if any
        elif tx.session.context.kind == "web":
            self.tx_audio.start(tx.session, tx.session.tx_buffer_ms)
            self.tx_audio.lease_until(tx.guard_until)
            if not self.tx_audio.active:
                # The card did not open: a lease without sound would key the
                # radio for nothing (code review 2026-11-10, point 10e).
                self._audio_failed_for = tx
                task = asyncio.get_running_loop().create_task(
                    self._end_tx(tx, notify_reason="audio_unavailable")
                )
                self._background.add(task)
                task.add_done_callback(self._background.discard)

    def tx_audio_frame(self, session: "Session", frame: bytes) -> bool:
        """A binary frame from a browser: audio for the radio, played only during its lease."""
        if self.tx_audio is None or len(frame) < TX_HEADER.size:
            return False
        kind, codec, _samples, _seq = TX_HEADER.unpack_from(frame)
        if kind != FRAME_TX_AUDIO:
            return False
        tx = self._tx
        if tx is None or tx.session is not session or tx.purpose != VOICE:
            # Only a voice lease takes the page's audio (S9).
            return False
        return self.tx_audio.feed(session, codec, frame[TX_HEADER.size :])

    # Lifecycle

    def hardware_checklist(self) -> dict[str, object] | None:
        """``status.hardware_checklist``; None with the simulator (nothing to check)."""
        if self._config.radio.backend is not Backend.HARDWARE:
            return None
        return checklist_state(
            self._config.server.state_dir / CHECKLIST_RECORD, self._config.radio.port
        )

    async def run(self) -> None:
        """Run the guard connection and the silence watch until cancelled."""
        checklist = self.hardware_checklist()
        if checklist is not None and checklist["result"] != "passed":
            skipped = checklist["skipped"]
            names = ",".join(str(item) for item in skipped) if isinstance(skipped, list) else ""
            logger.warning(
                "hardware_checklist_not_passed", extra=kv(result=checklist["result"], skipped=names)
            )
        async with asyncio.TaskGroup() as group:
            group.create_task(self.guard.run())
            group.create_task(self._watch_silent_clients())
            group.create_task(self._watch_loop())
            group.create_task(self._watch_power())
            group.create_task(self._watch_speaker())
            group.create_task(self._remember_radio())
            group.create_task(self.cluster.run())
            group.create_task(self.cluster.keep_spots())
            group.create_task(self.cluster.keep_solar())
            if self.audio is not None:
                group.create_task(self.audio.run())  # it runs its clock watch
            else:
                group.create_task(self.clock.run())
            if self.iq is not None:
                group.create_task(self.iq.run())
                group.create_task(self._follow_radio())

    def tx_account(self) -> str | None:
        """The account whose page holds the transmit lease now, if any."""
        tx = self._tx
        return tx.session.context.account if tx is not None else None

    async def _tx_output(self, session: Session, request: Request) -> Message:
        """The sound card's output level, which drives the radio (server/mixer.py).
        Set also while transmitting (owner's decision 2026-11-14: tuned while
        watching the ALC); power and time stay limited by the radio's setting,
        max_rf_power_w and the guard."""
        audio = self.audio
        if audio is None or not audio.output.available:
            return error(request.id, AUDIO_UNAVAILABLE, "no sound card for the radio configured")
        limits = {"min_db": OUTPUT_MIN_DB, "max_db": OUTPUT_MAX_DB}
        if request.type == "get_tx_output":
            return ok(request.id, db=await audio.output.read(), **limits)
        db = request.fields.get("db")
        if isinstance(db, bool) or not isinstance(db, int | float) or not math.isfinite(db):
            return error(request.id, INVALID_VALUE, "'db' must be a number")
        level = await audio.output.set(float(db))
        if level is None:
            return error(request.id, AUDIO_UNAVAILABLE, "the sound card's level could not be set")
        logger.info("tx_output_set", extra=kv(source=session.context.source, db=level))
        self._broadcast(event("tx_output", db=level))
        return ok(request.id, db=level, **limits)

    @functools.cached_property
    def cluster(self) -> ClusterHub:
        """The DX cluster (D63): spots from the remoteg90ctl-cluster process."""
        return ClusterHub(self._config.cluster.socket_path, self._config.server.state_dir)

    @functools.cached_property
    def clock(self) -> ClockWatch:
        """Whether the system clock is synchronised, also without audio (review
        2026-12-16, S2: EmComm warned of an unsynchronised clock without it)."""
        return self.audio.clock if self.audio is not None else ClockWatch()

    @functools.cached_property
    def restart_requested(self) -> asyncio.Event:
        """Set by server_restart; run_server() then stops and main() exits for systemd."""
        return asyncio.Event()

    def _server_restart(self, session: Session, request: Request) -> Message:
        """Restart this server (the page's button); never while anything transmits."""
        if self._tx is not None or self._tx_starting or self.rf_active:
            return error(request.id, TX_BUSY, "the radio is transmitting; restart when it ends")
        logger.warning("server_restart_requested", extra=kv(source=session.context.source))
        asyncio.get_running_loop().call_later(RESTART_DELAY_S, self.restart_requested.set)
        return ok(request.id, restart_in_s=RESTART_DELAY_S)

    # A config.toml uploaded from the page (D72)

    async def begin_config_change(self) -> str | None:
        """Hold new transmissions for the helper's restart; why not, if not now."""
        if self._tx is not None or self._tx_starting or self.rf_active:
            return "the radio is transmitting; upload when it ends"
        # Set before asking the guard, so nothing can start meanwhile.
        self._config_change_until = time.monotonic() + CONFIG_CHANGE_S
        if self.guard.connected:
            try:
                status = await self.guard.request("status")
            except GuardUnavailableError:
                status = {}
            if status.get("tx") is not None or status.get("tuning"):
                self._config_change_until = None
                return "the guard reports a transmission or an antenna tuning; upload when it ends"
        return None

    def end_config_change(self) -> None:
        self._config_change_until = None

    @property
    def config_changing(self) -> bool:
        until = self._config_change_until
        return until is not None and time.monotonic() < until

    async def shutdown(self) -> None:
        tx = self._tx
        if tx is not None:
            await self._end_tx(tx, notify_reason="server_shutdown")
        await self.guard.close()
        self.cluster.save_spots()
        self.cluster.save_solar()

    # Accounts (D48): the CLI may list them, reset a password and delete one.

    def _account_request(self, request: Request) -> Message:
        store = self.accounts
        if store is None:
            return error(request.id, ACCOUNTS_UNAVAILABLE, "no web server: no accounts")
        try:
            if request.type == "account_list":
                return ok(
                    request.id,
                    accounts=[a.public() for a in store.accounts()],
                    broken=store.broken,
                )
            callsign = str(request.fields.get("callsign", "")).strip().upper()
            if request.type == "account_locator":
                # The ITU region follows the locator (rule 17): set by the
                # administrator only, never while the account transmits (D54;
                # data review 2026-12-18, Z10).
                if self.tx_account() == callsign:
                    raise AccountsError("account_busy", "not while this account transmits")
                old, new = store.set_locator(callsign, request.fields.get("locator"))
                logger.warning(
                    "account_locator_changed",
                    extra=kv(account=callsign, old=old, new=new, by="cli"),
                )
                return ok(request.id, locator=new)
            if request.type == "account_password":
                store.set_password(callsign, request.fields.get("password"))
            else:
                store.delete(callsign)
        except AccountsError as exc:
            return error(request.id, exc.code, exc.message)
        logger.warning("account_changed", extra=kv(type=request.type, callsign=callsign))
        self.close_pages(callsign)  # its sessions ended: so do its open pages
        return ok(request.id)

    # Station log (stage 9, D50): the account's own log. Nothing here talks to
    # the radio (AGENTS.md, stage 9).

    def _log_request(self, session: Session, request: Request) -> Message:
        account = session.context.account
        if self.logbook is None or account is None:
            return error(request.id, NO_LOG, "the log belongs to a logged-in account (web page)")
        fields = request.fields
        try:
            if request.type == "log_list":
                search = fields.get("search", "")
                limit = fields.get("limit", 100)
                qsos, total = self.logbook.qsos(
                    account,
                    search if isinstance(search, str) else "",
                    limit if isinstance(limit, int) and not isinstance(limit, bool) else 100,
                )
                return ok(request.id, qsos=qsos, total=total)
            if request.type == "log_worked":
                call = fields.get("call", "")
                return ok(request.id, worked=self.logbook.worked_before(account, str(call)))
            if request.type == "log_add":
                result: dict[str, Any] | None = self.logbook.add(account, fields)
            else:
                qso_id = fields.get("qso_id")
                if isinstance(qso_id, bool) or not isinstance(qso_id, int):
                    return error(request.id, INVALID_VALUE, "'qso_id' must be an integer")
                if request.type == "log_update":
                    result = self.logbook.update(account, qso_id, fields)
                else:
                    self.logbook.delete(account, qso_id)
                    result = None
        except LogbookError as exc:
            return error(request.id, exc.code, exc.message)
        for other in self._sessions:  # the account's other pages refresh their list
            if other.context.account == account:
                other.send(event("log_changed"))
        logger.info("log_changed", extra=kv(account=account, type=request.type))
        return ok(request.id, qso=result)

    # The JS8 mailbox (D68; owner's decisions 2026-12-11): the page decodes,
    # the server keeps and lists. Nothing here transmits.

    def _mailbox_request(self, session: Session, request: Request) -> Message:
        account = session.context.account
        mailbox = self.js8_mailbox
        if mailbox is None or account is None:
            return error(
                request.id, NO_LOG, "the JS8 mailbox belongs to a logged-in account (web page)"
            )
        fields = request.fields
        try:
            if request.type == "js8_mailbox_list":
                return ok(request.id, messages=mailbox.messages(account))
            if request.type == "js8_mailbox_add":
                refusal = self._mailbox_add_refusal(account, fields)
                if refusal is not None:
                    return error(request.id, refusal[0], refusal[1])
                result = mailbox.add(
                    str(fields.get("kind")),
                    account,
                    fields.get("from"),
                    fields.get("to"),
                    fields.get("text"),
                )
            else:
                message_id = fields.get("message_id")
                if isinstance(message_id, bool) or not isinstance(message_id, int):
                    return error(request.id, INVALID_VALUE, "'message_id' must be an integer")
                if request.type == "js8_mailbox_read":
                    result = mailbox.mark_read(account, message_id)
                elif request.type == "js8_mailbox_delivered":
                    result = mailbox.delivered(account, message_id, fields.get("to"))
                else:
                    mailbox.delete(account, message_id)
                    result = None
        except MailboxError as exc:
            return error(request.id, exc.code, exc.message)
        for other in self._sessions:  # the pages refresh their mailbox
            if other.context.account is not None:
                other.send(event("js8_mailbox_changed"))
        logger.info("js8_mailbox_changed", extra=kv(account=account, type=request.type))
        return ok(request.id, message=result)

    # The EmComm message log (D69; AGENTS.md section 10): one log for the
    # station. Nothing here transmits or changes the radio.

    def _emcomm_request(self, session: Session, request: Request) -> Message:
        account = session.context.account
        log = self.emcomm
        if log is None or account is None:
            return error(
                request.id, NO_LOG, "the EmComm log belongs to a logged-in account (web page)"
            )
        fields = request.fields
        try:
            if request.type == "emcomm_list":
                search = fields.get("search", "")
                limit = fields.get("limit", 100)
                messages, total = log.messages(
                    search if isinstance(search, str) else "",
                    limit if isinstance(limit, int) and not isinstance(limit, bool) else 100,
                )
                return ok(
                    request.id,
                    messages=messages,
                    total=total,
                    # The filing time of a message is the server's, not the phone's.
                    now=log.now(),
                    clock_synchronized=self.clock.synchronized,
                )
            if request.type == "emcomm_add":
                result: dict[str, Any] | None = log.add(
                    account, fields.get("direction"), fields.get("content"), fields.get("event")
                )
            else:
                message_id = fields.get("message_id")
                if isinstance(message_id, bool) or not isinstance(message_id, int):
                    return error(request.id, INVALID_VALUE, "'message_id' must be an integer")
                if request.type == "emcomm_get":
                    return ok(request.id, message=log.get(message_id))
                if request.type == "emcomm_update":
                    result = log.update(account, message_id, fields.get("content"))
                elif request.type == "emcomm_mark":
                    result = log.mark(
                        account,
                        message_id,
                        fields.get("state"),
                        fields.get("event"),
                        fields.get("content"),
                    )
                else:
                    log.delete(message_id)
                    result = None
        except EmcommError as exc:
            return error(request.id, exc.code, exc.message)
        for other in self._sessions:  # the pages refresh their log
            if other.context.account is not None:
                other.send(event("emcomm_changed"))
        logger.info("emcomm_changed", extra=kv(account=account, type=request.type))
        return ok(request.id, message=result)

    # The stations in the net and the duty (D69): entries of the operator only.
    # Nothing here transmits or changes the radio.

    def _emcomm_net(self, session: Session, request: Request) -> Message:
        account = session.context.account
        log = self.emcomm
        if log is None or account is None:
            return error(
                request.id, NO_LOG, "the EmComm log belongs to a logged-in account (web page)"
            )
        if request.type != "emcomm_stations":
            change = {
                "emcomm_station_in": log.station_in,
                "emcomm_station_heard": log.station_heard,
                "emcomm_station_out": log.station_out,
                "emcomm_station_remove": log.station_remove,
                "emcomm_hand_over": log.hand_over,
            }[request.type]
            try:
                change(account, dict(request.fields))
            except EmcommError as exc:
                return error(request.id, exc.code, exc.message)
            for other in self._sessions:
                if other.context.account is not None:
                    other.send(event("emcomm_stations_changed"))
            logger.info("emcomm_stations_changed", extra=kv(account=account, type=request.type))
        return ok(request.id, **log.stations())

    # Emergency frequencies (D69): the IARU's centres for the account's region
    # and the station's own list. Nothing here tunes the radio.

    def _emcomm_frequencies(self, session: Session, request: Request) -> Message:
        if self._emcomm_stations is None:
            self._emcomm_stations = emcomm_freq.StationFrequencies(self._config.server.state_dir)
        station = self._emcomm_stations
        if request.type != "emcomm_frequencies":
            fields = request.fields
            try:
                if request.type == "emcomm_frequency_add":
                    station.add(fields)
                else:
                    entry_id = fields.get("frequency_id")
                    if isinstance(entry_id, bool) or not isinstance(entry_id, int):
                        return error(request.id, INVALID_VALUE, "'frequency_id' must be an integer")
                    station.delete(entry_id)
            except emcomm_freq.FrequencyError as exc:
                return error(request.id, exc.code, exc.message)
            logger.info("emcomm_frequencies_changed", extra=kv(type=request.type))
            for other in self._sessions:
                other.send(event("emcomm_frequencies_changed"))
        region = self._region(session)
        return ok(
            request.id,
            region=region,
            iaru=list(emcomm_freq.CENTRES_HZ.get(region or 0, ())),
            span_hz=emcomm_freq.SPAN_HZ,
            source=emcomm_freq.SOURCE,
            source_date=emcomm_freq.SOURCE_DATE,
            station=station.entries(),
            station_error=station.broken,
        )

    def _mailbox_add_refusal(self, account: str, fields: dict[str, Any]) -> tuple[str, str] | None:
        kind = fields.get("kind")
        to = fields.get("to")
        if kind == "store" and not self._config.js8.mailbox:
            # A message for another station only with the key (D68).
            return FORBIDDEN, "[js8] mailbox is off in the server configuration"
        if kind == "store" and self.js8_relay == "off":
            # As JS8Call's relay_off: nothing kept for others.
            return FORBIDDEN, "JS8 relay is off for this station"
        if kind == "inbox" and (
            not isinstance(to, str)
            or (not to.startswith("@") and base_call(to) != base_call(account))
        ):
            # The inbox is the account whose callsign (or chosen group) the
            # message is for.
            return INVALID_VALUE, f"to: not {account} or a group"
        return None

    def open_session(self, context: ClientContext, send: Callable[[Message], None]) -> Session:
        account = context.account
        first_page = account is not None and not any(
            s.context.account == account for s in self._sessions
        )
        session = Session(context, send)
        self._sessions.add(session)
        logger.info("client_connected", extra=kv(source=context.source))
        if first_page and account is not None:
            # The account's first open page: put the radio as the station left it.
            self._remembered.restored.discard(account)
            asyncio.get_running_loop().create_task(self._restore_radio(session, account))
        return session

    # Radio settings on the account (D48 part C, owner's decision 2026-11-08)

    def _radio_snapshot(self) -> dict[str, object]:
        """The settings known now; unknown ones are left out."""
        snapshot: dict[str, object] = {
            "vfo": self.vfo,
            "hz": self.radio_hz,
            "mode": self.radio_mode,
            "split": self.split,
            "front_end": self.front_end,
            "agc": self.agc,
            "rf_gain": self.rf_gain,
            "atu": self.atu_on,
        }
        if self.nb is not None:
            snapshot["nb_on"], snapshot["nb_level"] = self.nb
        if self.rf_power_level is not None:
            snapshot["power_w"] = setting_whole_watts(self.rf_power_level)
        return {k: v for k, v in snapshot.items() if v is not None}

    def _restore_requests(self, saved: dict[str, Any]) -> list[tuple[str, dict[str, object]]]:
        """The settings as ordinary requests, in an order that works on the G90:
        the VFO first (its own frequency and mode), split last of the tuning."""
        steps: list[tuple[str, dict[str, object]]] = []
        if saved.get("vfo") in ("A", "B"):
            steps.append(("set_vfo", {"vfo": saved["vfo"]}))
        if isinstance(saved.get("hz"), int):
            steps.append(("set_frequency", {"hz": saved["hz"]}))
        if isinstance(saved.get("mode"), str):
            steps.append(("set_mode", {"mode": saved["mode"]}))
        if isinstance(saved.get("split"), bool):
            steps.append(("set_split", {"on": saved["split"]}))
        if isinstance(saved.get("front_end"), str):
            steps.append(("set_front_end", {"state": saved["front_end"]}))
        if isinstance(saved.get("agc"), str):
            steps.append(("set_agc", {"agc": saved["agc"]}))
        if isinstance(saved.get("nb_on"), bool) and isinstance(saved.get("nb_level"), int):
            steps.append(("set_nb", {"on": saved["nb_on"], "level": saved["nb_level"]}))
        if isinstance(saved.get("rf_gain"), int):
            steps.append(("set_rf_gain", {"percent": saved["rf_gain"]}))
        if isinstance(saved.get("atu"), bool):
            steps.append(("set_atu", {"on": saved["atu"]}))
        limit = self._config.safety.max_rf_power_w
        if isinstance(saved.get("power_w"), int) and limit is not None:
            # Never above the configured limit, even if it was lowered since.
            steps.append(("set_rf_power", {"watts": min(saved["power_w"], int(limit))}))
        return steps

    async def _restore_radio(self, session: Session, account: str) -> None:
        """Set the saved settings through the normal requests (permissions, TX refusal)."""
        stored = self.accounts.get(account) if self.accounts is not None else None
        saved = stored.settings.get("radio") if stored is not None else None
        failed: list[str] = []
        if isinstance(saved, dict) and saved:
            for kind, fields in self._restore_requests(saved):
                if session.closed:
                    return
                answer = await self.handle(session, Request("restore", kind, dict(fields)))
                if not answer.get("ok"):
                    failed.append(f"{kind}: {answer.get('message', answer.get('error'))}")
            logger.info("radio_settings_restored", extra=kv(account=account, failed=len(failed)))
            session.send(event("radio_settings_restored", failed=failed))
        self._remembered.saved[account] = self._radio_snapshot()
        self._remembered.restored.add(account)

    async def _remember_radio(self) -> None:
        """Every RADIO_SAVE_S: the logged-in account's radio settings, when they changed."""
        while True:
            await asyncio.sleep(RADIO_SAVE_S)
            if self.accounts is None:
                continue
            account = next(
                (s.context.account for s in self._sessions if s.context.account is not None),
                None,
            )
            if account is not None:
                self._save_radio(account)

    def _save_radio(self, account: str) -> None:
        """Save the account's radio settings if they changed; a failing disk never raises.

        A full or failing disk (the machine by the radio has 8 GB; code review
        2026-11-10, point 5) would otherwise end the whole server from the
        saving task, or skip the clean-up of a closing page.
        """
        try:
            self._save_radio_unguarded(account)
        except OSError as exc:
            if not self._remembered.save_failing:
                logger.error("radio_settings_not_saved", extra=kv(account=account, error=exc))
            self._remembered.save_failing = True
        else:
            self._remembered.save_failing = False

    def _save_radio_unguarded(self, account: str) -> None:
        if self.accounts is None or account not in self._remembered.restored:
            return
        snapshot = self._radio_snapshot()
        if snapshot and snapshot != self._remembered.saved.get(account):
            stored = self.accounts.get(account)
            if stored is None:
                return
            self.accounts.save_settings(account, {**stored.settings, "radio": snapshot})
            self._remembered.saved[account] = snapshot

    async def close_session(self, session: Session) -> None:
        session.closed = True
        self._sessions.discard(session)
        self.cluster.unsubscribe(session)
        logger.info("client_disconnected", extra=kv(source=session.context.source))
        # The lease first: nothing else may delay the radio's return to receive.
        tx = self._tx
        if tx is not None and tx.session is session:
            await self._end_tx(tx, notify_reason=None)
        account = session.context.account
        if account is not None and not any(s.context.account == account for s in self._sessions):
            self._save_radio(account)  # its last page closed

    # Requests

    def permission_refusal(self, session: Session, request: Request) -> Message | None:
        """``forbidden`` if the session lacks the permission the request needs (rule 16).

        Also for the requests the web transport answers itself (subscriptions).
        """
        required = REQUEST_PERMISSIONS.get(request.type)
        if required is None or required in session.context.permissions:
            return None
        logger.warning(
            "request_forbidden",
            extra=kv(source=session.context.source, type=request.type, needs=required),
        )
        return error(request.id, FORBIDDEN, f"{request.type} needs the {required} permission")

    async def handle(self, session: Session, request: Request) -> Message:
        refusal = self.permission_refusal(session, request)
        if refusal is not None:
            return refusal
        tx = self._tx
        if tx is not None and tx.ended is not None:
            # A release is under way (its tail, at most about a second): what
            # comes after it finds the radio free.
            await tx.ended.wait()
        if request.type not in RADIO_TARGET_CHANGES:
            return await self._handle_permitted(session, request)
        if self._tx_starting:
            # A transmission is being checked and keyed: the frequency, mode and
            # VFO it was checked at must stay (code review 2026-11-10, point 2).
            return error(
                request.id,
                TX_BUSY,
                f"{request.type} is held for a moment: a transmission is starting",
            )
        # Counted until answered: one that started before a transmission's
        # check must reach the radio before the check reads it (S1, S2).
        with self._retunes:
            return await self._handle_permitted(session, request)

    @functools.cached_property
    def _retunes(self) -> _Retunes:
        return _Retunes()

    async def _wait_for_retunes(self, request: Request) -> Message | None:
        """With _tx_starting set (no new retunes): wait for those under way."""
        if not await self._retunes.settled(RETUNE_WAIT_S):
            return error(request.id, TX_BUSY, "the radio is being retuned; try again")
        return None

    def _purpose(self, request: Request, *, web: bool) -> tuple[str, Message | None]:
        """What a browser's lease is for ("" for the CLI, S9), or why the
        request is refused before anything else is looked at."""
        confirmed = request.fields.get("dummy_load_confirmed", False)
        on_antenna = request.fields.get("antenna_confirmed", False)
        if not isinstance(confirmed, bool) or not isinstance(on_antenna, bool):
            return "", error(request.id, INVALID_VALUE, "confirmations must be booleans")
        if self._config.radio.backend is Backend.HARDWARE and not (confirmed or on_antenna):
            return "", error(
                request.id,
                DUMMY_LOAD_REQUIRED,
                "transmitting on hardware requires confirming a dummy load is connected",
            )
        purpose = request.fields.get("purpose", "")
        if not web:
            return "", None
        if purpose not in (VOICE, DIGITAL):
            # The voice path would otherwise carry a ready-made FT8 signal past
            # the clock and tone checks of D53 (server review S9).
            return "", error(request.id, INVALID_VALUE, "'purpose' must be 'voice' or 'digital'")
        return str(purpose), None

    def _start_refusal(self, session: Session, request: Request) -> Message | None:
        """Why a transmission or tuning may not start now, or None."""
        if session.closed:
            # A page that is closing (S12): its queued request must not key.
            return error(request.id, UNKNOWN_LEASE, "client disconnected")
        if self._tx is not None or self._tx_starting:
            return error(request.id, TX_BUSY, "a transmission is already active")
        if self.config_changing:
            return error(request.id, CONFIG_CHANGING, "the configuration is being replaced")
        if self.cat.silent:
            return error(request.id, RADIO_SILENT, SILENT_MESSAGE)
        return None

    def _make_cat(self) -> Cat:
        cat = Cat(
            self.guard,
            radio_address=self._config.radio.radio_address,
            controller_address=self._config.radio.controller_address,
        )
        cat.may_fall_silent = self._may_fall_silent
        cat.on_silent = self._on_radio_silent
        return cat

    @property
    def transmitting(self) -> bool:
        """A lease (starting or held) or an antenna tuning the guard has not ended."""
        return self._tx is not None or self._tx_starting or self._tuning

    def _may_fall_silent(self) -> bool:
        """Not during a lease or a tuning: the guard ends a tuning on the power
        meter readings this server asks for (D43, D74)."""
        return self._tx is None and not self._tx_starting and not self._tuning

    def _on_radio_silent(self, silent: bool) -> None:
        self._broadcast(event("radio_silent", silent=silent))

    async def _handle_permitted(self, session: Session, request: Request) -> Message:
        if request.type == "server_restart":
            return self._server_restart(session, request)
        if request.type in ("get_tx_output", "set_tx_output"):
            return await self._tx_output(session, request)
        if request.type in CLUSTER_REQUESTS:
            return self._cluster_request(session, request)
        if request.type in MAILBOX_REQUESTS:
            return self._mailbox_request(session, request)
        if request.type in EMCOMM_REQUESTS:
            return self._emcomm_request(session, request)
        if request.type in EMCOMM_NET_REQUESTS:
            return self._emcomm_net(session, request)
        if request.type.startswith("emcomm_frequenc"):
            return self._emcomm_frequencies(session, request)
        if request.type == "js8_relay_set":
            return self._js8_relay_set(request)
        if request.type == "radio_resume":
            logger.info("radio_resume", extra=kv(source=session.context.source))
            self.cat.resume()
            return ok(request.id)
        try:
            return await self._dispatch(session, request)
        except GuardUnavailableError as exc:
            return error(request.id, GUARD_UNAVAILABLE, str(exc))
        except CatError as exc:
            return error(request.id, exc.code, exc.message)

    async def _dispatch(self, session: Session, request: Request) -> Message:
        fields = request.fields
        match request.type:
            case "status":
                return await self._status(session, request)
            case "get_frequency":
                current = await self.cat.get_frequency()
                self._radio_state(hz=current)
                return ok(request.id, hz=current)
            case "set_frequency":
                hz = fields.get("hz")
                if isinstance(hz, bool) or not isinstance(hz, int) or hz <= 0:
                    return error(request.id, INVALID_VALUE, "'hz' must be a positive integer")
                await self._tune(hz)
                return ok(request.id)
            case (
                "get_power_meter"
                | "set_rf_power"
                | "get_atu"
                | "set_atu"
                | "atu_tune"
                | "get_af"
                | "set_af"
                | "get_speaker_mute"
                | "set_speaker_mute"
                | "get_front_end"
                | "set_front_end"
                | "get_agc"
                | "set_agc"
                | "get_nb"
                | "set_nb"
                | "get_rf_gain"
                | "set_rf_gain"
                | "get_s_meter"
                | "get_alc"
                | "get_vfo"
                | "set_vfo"
                | "set_split"
            ):
                return await self._meters_and_tuner(session, request)
            case "get_mode":
                name = await self._read_mode()
                self._radio_state(mode=name)
                return ok(request.id, mode=name)
            case "set_mode":
                return await self._set_mode(request, fields.get("mode"))
            case (
                "waterfall_subscribe"
                | "waterfall_unsubscribe"
                | "system_subscribe"
                | "system_unsubscribe"
                | "log_subscribe"
                | "log_unsubscribe"
            ):
                return error(request.id, UNKNOWN_TYPE, f"{request.type} is served on the WebSocket")
            case "account_list" | "account_password" | "account_delete" | "account_locator":
                return self._account_request(request)
            case "log_list" | "log_worked" | "log_add" | "log_update" | "log_delete":
                return self._log_request(session, request)
            case "iq_record" | "waterfall_calibration_measure" | "waterfall_calibration_set":
                return await self._iq_request(request)
            case _:
                return await self._dispatch_transmit(session, request)

    def _cluster_request(self, session: Session, request: Request) -> Message:
        """The DX cluster (D63): spots for the page; the cluster set by the administrator."""
        cluster = self.cluster
        match request.type:
            case "cluster_subscribe":
                spots = cluster.subscribe(session, session.send)
                return ok(
                    request.id,
                    spots=spots,
                    status=cluster.status,
                    solar=cluster.solar,
                    solar_history=cluster.solar_history,
                )
            case "cluster_unsubscribe":
                cluster.unsubscribe(session)
                return ok(request.id)
            case "cluster_query_solar":
                # The Propagation window opened: the process may ask the cluster (D63).
                cluster.query_solar()
                return ok(request.id)
            case "cluster_config":
                target = cluster.target
                if target is None:
                    return ok(request.id, host=None, port=None, call=None, status=cluster.status)
                host, port, call = target
                return ok(request.id, host=host, port=port, call=call, status=cluster.status)
        fields = request.fields
        if fields.get("host") in (None, ""):
            target = None
        else:
            checked = check_target(fields.get("host"), fields.get("port"), fields.get("call"))
            if isinstance(checked, str):
                return error(request.id, INVALID_VALUE, checked)
            target = checked
        try:
            cluster.configure(target)
        except OSError as exc:
            logger.error("cluster_config_not_saved", extra=kv(error=exc))
            return error(
                request.id, INVALID_VALUE, f"the setting could not be saved: {exc.strerror or exc}"
            )
        logger.info(
            "cluster_set",
            extra=kv(source=session.context.source, host=None if target is None else target[0]),
        )
        return ok(request.id)

    async def _dispatch_transmit(self, session: Session, request: Request) -> Message:
        match request.type:
            case "tx_request":
                return await self._tx_request(session, request)
            case "tx_renew":
                return await self._tx_renew(session, request)
            case "tx_release":
                return await self._tx_release(session, request)
            case "ft8_transmit":
                return await self._ft8_transmit(session, request)
            case "js8_transmit":
                return await self._js8_transmit(session, request)
            case "rtty_start" | "psk_start" | "olivia_start":
                return self._typed_start(session, request)
            case "rtty_text" | "rtty_end" | "psk_text" | "psk_end" | "olivia_text" | "olivia_end":
                return self._typed_more(session, request)
            case "sstv_start":
                return await self._sstv_start(session, request)
            case "get_bandplan":
                return self._bandplan(session, request)
            case "tx_unlock" | "port_open":
                return self._passthrough(request, await self.guard.request(request.type))
            case _:
                return error(request.id, UNKNOWN_TYPE, f"unknown type {request.type}")

    async def _status(self, session: Session, request: Request) -> Message:
        guard_status: dict[str, Any] | None = None
        if self.guard.connected:
            with contextlib.suppress(GuardUnavailableError):
                response = await self.guard.request("status")
                guard_status = {k: v for k, v in response.items() if k not in ("v", "id", "ok")}
                # The guard's lease id is internal to the server.
                if isinstance(guard_status.get("tx"), dict):
                    guard_status["tx"] = {
                        k: v for k, v in guard_status["tx"].items() if k != "lease"
                    }
        tx = self._tx
        return ok(
            request.id,
            version=__version__,
            backend=str(self._config.radio.backend),
            guard_connected=guard_status is not None,
            guard=guard_status,
            tx_active=tx is not None,
            tx_yours=tx is not None and tx.session is session,
            iq=self._iq_status(),
            audio=self.audio.status() if self.audio is not None else None,
            power={**self._power_fields(), "transmitting": self.rf_active},
            max_rf_power_w=self._config.safety.max_rf_power_w,
            js8=self._js8_keys(),
            hardware_checklist=self.hardware_checklist(),
            radio_silent=self.cat.silent,
            speaker_muted=self.speaker.muted,
        )

    @property
    def js8_relay(self) -> str:
        """Relay and handing out stored messages: "off", "ask" or "auto" —
        the administrator's choice in the JS8 window, never above the
        [js8] relay key (D68)."""
        if self._js8_relay_chosen is None:
            self._js8_relay_chosen = js8_relay.load(self._config.server.state_dir)
        return js8_relay.effective(self._config.js8.relay, self._js8_relay_chosen)

    def _js8_relay_set(self, request: Request) -> Message:
        """The administrator's relay choice for the whole station (D68)."""
        relay = request.fields.get("relay")
        if relay not in js8_relay.LEVELS:
            return error(request.id, INVALID_VALUE, f"relay: one of {', '.join(js8_relay.LEVELS)}")
        key = self._config.js8.relay
        if js8_relay.effective(key, str(relay)) != relay:
            return error(request.id, FORBIDDEN, f"[js8] relay is {key} in the server configuration")
        try:
            js8_relay.save(self._config.server.state_dir, str(relay))
        except OSError as exc:
            return error(request.id, INVALID_VALUE, f"not saved: {exc}")
        self._js8_relay_chosen = str(relay)
        logger.warning("js8_relay_set", extra=kv(relay=relay))
        for session in self._sessions:
            session.send(event("js8_keys_changed", js8=self._js8_keys()))
        return ok(request.id, js8=self._js8_keys())

    def _js8_keys(self) -> dict[str, object]:
        """``status.js8``: the automation keys (D68), shown on the page;
        ``relay`` is the one in force, ``relay_key`` the configuration's."""
        js8 = self._config.js8
        return {
            "heartbeat": js8.heartbeat,
            "hb_ack": js8.hb_ack,
            "auto_reply": js8.auto_reply,
            "mailbox": js8.mailbox,
            "relay": self.js8_relay,
            "relay_key": js8.relay,
        }

    def _iq_status(self) -> dict[str, object] | None:
        """``status.iq``: the I/Q input, the switched-off one, or None without [iq]."""
        if self.iq is not None:
            return {**self.iq.status(), "correction_hz": self.calibration_hz}
        iq = self._config.iq
        if iq is None:
            return None
        return {
            "source": str(iq.source),
            "running": False,
            "error": None,
            "sample_rate": iq.sample_rate,
            "passband_hz": {mode: list(edges) for mode, edges in iq.passband_hz.items()},
        }

    async def _iq_request(self, request: Request) -> Message:
        if request.type == "iq_record":
            return await self._iq_record(request)
        return await self._waterfall_calibration(request)

    async def _iq_record(self, request: Request) -> Message:
        seconds = request.fields.get("seconds")
        if isinstance(seconds, bool) or not isinstance(seconds, int | float):
            return error(request.id, INVALID_VALUE, "'seconds' must be a number")
        if self.iq is None:
            return error(request.id, IQ_UNAVAILABLE, IQ_OFF)
        try:
            path = await self.iq.record(float(seconds))
        except ValueError as exc:
            return error(request.id, INVALID_VALUE, str(exc))
        except IqUnavailableError as exc:
            return error(request.id, IQ_UNAVAILABLE, str(exc))
        iq = self.iq.config
        return ok(
            request.id, path=str(path), sample_rate=iq.sample_rate, sample_bits=iq.sample_bits
        )

    async def _waterfall_calibration(self, request: Request) -> Message:
        """The waterfall's frequency scale (D76). Measuring changes nothing; the
        correction applies when the administrator sets it (null: none)."""
        if self.iq is None:
            return error(request.id, IQ_UNAVAILABLE, IQ_OFF)
        if request.type == "waterfall_calibration_measure":
            try:
                measured = await self._measure_waterfall(self.iq)
            except (calibration.CalibrationError, IqUnavailableError, AudioCaptureError) as exc:
                return error(request.id, CALIBRATION_FAILED, str(exc))
            logger.info(
                "waterfall_measured",
                extra=kv(
                    correction_hz=measured.correction_hz,
                    in_use_hz=self.calibration_hz,
                    spread_hz=measured.spread_hz,
                ),
            )
            return ok(
                request.id,
                correction_hz=measured.correction_hz,
                in_use_hz=self.calibration_hz,
                tone_hz=measured.tone_hz,
                spread_hz=measured.spread_hz,
            )
        hz = request.fields.get("correction_hz")
        if hz is not None and (
            isinstance(hz, bool)
            or not isinstance(hz, int | float)
            or not abs(hz) <= calibration.MAX_CORRECTION_HZ
        ):
            most = f"{calibration.MAX_CORRECTION_HZ:g}"
            return error(
                request.id, INVALID_VALUE, f"'correction_hz' must be -{most} to {most}, or null"
            )
        correction = None if hz is None else float(hz)
        try:
            calibration.save(
                self._config.server.state_dir, correction, self.iq.config.center_offset_hz
            )
        except OSError as exc:
            return error(request.id, INVALID_VALUE, f"not saved: {exc}")
        self.calibration_hz = correction
        logger.warning("waterfall_calibrated", extra=kv(correction_hz=correction))
        return ok(request.id, correction_hz=correction)

    async def _measure_waterfall(self, iq: IqService) -> calibration.Measured:
        """The carrier heard now, in the audio and in the I/Q; the radio must
        stay as it is and receive."""
        side = {"USB": 1, "LSB": -1}.get(base_mode(self.radio_mode) or "")
        if side is None or self.radio_hz is None:
            raise calibration.CalibrationError("set the radio to U-D or L-D first")
        if self.audio is None:
            raise calibration.CalibrationError("no receive audio on this server")
        if self._calibrating:
            raise calibration.CalibrationError("a measurement is already in progress")

        def problem() -> str | None:
            if self.transmitting or self.rf_active:
                return "the radio transmits"
            if (self.radio_hz, self.radio_mode) != radio:
                return "the radio was retuned during the measurement"
            return None

        radio = (self.radio_hz, self.radio_mode)
        self._calibrating = True
        both = asyncio.gather(
            self.audio.capture(calibration.MEASURE_S), iq.capture(calibration.MEASURE_S)
        )
        try:
            while True:
                if (why := problem()) is not None:
                    raise calibration.CalibrationError(why)
                done, _ = await asyncio.wait({both}, timeout=0.1)
                if done:
                    break
            audio, frames = both.result()
            config = iq.config
            return await asyncio.to_thread(
                lambda: calibration.measure(
                    audio,
                    frames_to_iq(
                        frames, swap_channels=config.swap_channels, invert_q=config.invert_q
                    ),
                    config.sample_rate,
                    side=side,
                    offset_hz=config.center_offset_hz.get(base_mode(radio[1]) or "", 0.0),
                )
            )
        finally:
            both.cancel()
            with contextlib.suppress(asyncio.CancelledError, IqUnavailableError, AudioCaptureError):
                await both
            self._calibrating = False

    # Transmit lease relay

    async def _tx_request(self, session: Session, request: Request) -> Message:
        web = session.context.kind == "web"
        purpose, wrong = self._purpose(request, web=web)
        if wrong is not None:
            return wrong
        confirmed = request.fields.get("dummy_load_confirmed", False) is True
        on_antenna = request.fields.get("antenna_confirmed", False) is True
        # The CLI test confirms a dummy load (D15), or the antenna at low power
        # (owner's decision 2026-11-11, D56: SSB, bands common to every ITU
        # region, at most ANTENNA_TEST_MAX_W set); a browser confirms
        # transmitting on the antenna in a dialog instead (stage 4, D46).
        antenna_test = not web and on_antenna and not confirmed
        refusal = self._start_refusal(session, request)
        if refusal is not None:
            return refusal
        # From here to the end of the check after the grant nothing may retune
        # the radio (the flag holds set_frequency, set_mode, set_vfo and
        # set_split, and the retunes already under way are waited for): the
        # band check and the keying are one step (code review 2026-11-10,
        # point 2; server review 2026-12-18, S2; AGENTS.md rule 17).
        self._tx_starting = True
        try:
            refusal = await self._wait_for_retunes(request)
            if refusal is not None:
                return refusal
            hz: int | None = None
            if web:
                hz, refusal = await self._web_target_check(session, request)
                if refusal is None:
                    refusal = await self._power_refusal(request)
            elif antenna_test:
                hz, refusal = await self._antenna_test_check(request)
            if refusal is not None:
                return refusal
            frequency = hz if web or antenna_test else await self._frequency_for_log()
            if self.tx_audio is not None:
                await self.tx_audio.wait_closed()  # the card of the lease before
            asked_at = time.monotonic()
            response = await self.guard.request(
                "tx_request", source=session.context.source, frequency_hz=frequency
            )
            if not response.get("ok"):
                return self._passthrough(request, response)
            guard_lease = str(response["lease"])
            keys = ("lease_renew_interval_s", "lease_timeout_s", "hard_limit_s")
            if any(key not in response for key in keys):
                # Not a grant this server understands: give it back at once
                # rather than leave it without an owner (server review S13).
                await self.guard.request("tx_release", lease=guard_lease)
                return error(request.id, GUARD_UNAVAILABLE, "the guard's answer lacks its limits")
            limits = {key: response[key] for key in keys}
            tx = _Transmission(
                secrets.token_hex(8),
                guard_lease,
                session,
                self._clock(),
                limits,
                purpose=purpose,
                guard_until=asked_at + float(limits["lease_timeout_s"]),
            )
            self._tx = tx
            refusal = await self._confirm_grant(
                session, request, tx, web=web, antenna_test=antenna_test
            )
            if refusal is not None:
                return refusal
        finally:
            self._tx_starting = False
        logger.info("tx_granted", extra=kv(source=session.context.source, frequency_hz=frequency))
        return ok(request.id, lease=tx.token, **limits)

    async def _confirm_grant(
        self,
        session: Session,
        request: Request,
        tx: _Transmission,
        *,
        web: bool,
        antenna_test: bool = False,
    ) -> Message | None:
        """After the guard's grant: the refusal that ends the new lease again, or None."""
        if session.closed:
            # The client vanished while we waited for the guard.
            await self._end_tx(tx, notify_reason=None)
            return error(request.id, UNKNOWN_LEASE, "client disconnected")
        if web or antenna_test:
            # The lease exists, so the guard now refuses every change of the
            # radio: what is read now is the truth. Anything that slipped in
            # after the first check ends the lease again at once; a radio that
            # cannot be read is not transmitted on either.
            try:
                if web:
                    _, refusal = await self._web_target_check(session, request)
                else:
                    _, refusal = await self._antenna_test_check(request)
            except Exception:
                await self._end_tx(tx, notify_reason=None)
                raise
            if refusal is not None:
                await self._end_tx(tx, notify_reason=None)
                return refusal
        if self._tx is not tx:
            # Ended meanwhile: not granted. Only a card that did not open is
            # "audio_unavailable"; the guard or the port may end it too, or the
            # power turned up above the limit (D44).
            if tx.end_message is not None:
                return error(request.id, POWER_TOO_HIGH, tx.end_message)
            if self._audio_failed_for is tx:
                return error(request.id, AUDIO_UNAVAILABLE, "the sound card did not open")
            return error(request.id, UNKNOWN_LEASE, "the transmission ended while starting")
        return None

    async def _antenna_test_check(self, request: Request) -> tuple[int, Message | None]:
        """The CLI's PTT test on the antenna (D56): SSB, a band of every region, low power.

        No account and so no region here: the whole signal (3 kHz in SSB) must
        lie in a band that every ITU region has (rule 17's spirit without a
        locator), and the radio's set power must be at most ANTENNA_TEST_MAX_W.
        A radio that cannot be read is not transmitted on.
        """
        hz, mode, _split = await self._tx_target()
        if mode in ("USB", "U-D"):
            low, high = hz, hz + TX_SPAN_HZ
        elif mode in ("LSB", "L-D"):
            low, high = hz - TX_SPAN_HZ, hz
        else:
            return hz, error(
                request.id,
                NOT_DATA_MODE,
                f"the radio is in {mode}; a test on the antenna needs SSB",
            )
        if not all(in_band(region, low, high) for region in BANDS):
            return hz, error(
                request.id,
                OUT_OF_BAND,
                f"{hz / 1e6:.4f} MHz: a test on the antenna needs a band every ITU region has",
            )
        level, _ = await self.cat.get_rf_power()
        watts = setting_whole_watts(level)  # the radio sets whole watts (D44)
        if watts > ANTENNA_TEST_MAX_W:
            return hz, error(
                request.id,
                POWER_TOO_HIGH,
                f"the radio is set to {watts:.0f} W; a test on the antenna needs at most"
                f" {ANTENNA_TEST_MAX_W:g} W",
            )
        return hz, None

    async def _power_refusal(self, request: Request) -> Message | None:
        """The refusal when the radio is set above safety.max_rf_power_w, or None (D44).

        The limit bounds what the program sets; the power may also be turned
        up on the radio itself. The reading of the last seconds is enough
        (_watch_power), so that nothing delays PTT; an old one, or one above
        the limit (it may have been turned down since), is read again. A power
        that cannot be read is not transmitted with. Nothing is changed on the
        radio (rule 18). Without a limit nothing is checked.
        """
        limit = self._config.safety.max_rf_power_w
        if limit is None:
            return None
        known = self._power_setting_read
        if (
            known is None
            or time.monotonic() - known[1] > POWER_SETTING_MAX_AGE_S
            or setting_whole_watts(known[0]) > limit
        ):
            try:
                level, _ = await self.cat.get_rf_power()
            except CatError as exc:
                return error(
                    request.id,
                    exc.code,
                    f"the power set on the radio could not be read ({exc.message}); with a limit"
                    f" of {limit:g} W on this installation nothing is transmitted without it",
                )
            self._rf_power_setting(level)
        else:
            level = known[0]
        if setting_whole_watts(level) <= limit:
            return None
        return error(request.id, POWER_TOO_HIGH, self._too_high(level, limit))

    @staticmethod
    def _too_high(level: int, limit: float) -> str:
        return (
            f"the radio is set to {setting_whole_watts(level)} W; the limit of this installation"
            f" is {limit:g} W: turn the power down"
        )

    async def _end_above_the_limit(self, level: int) -> None:
        """End a browser's transmission when the power was turned up above the limit (D44)."""
        limit = self._config.safety.max_rf_power_w
        tx = self._tx
        if limit is None or tx is None or tx.session.context.kind != "web":
            return
        if setting_whole_watts(level) <= limit:
            return
        logger.warning("tx_power_too_high", extra=kv(level=level, limit_w=limit))
        tx.end_message = self._too_high(level, limit)
        await self._end_tx(tx, notify_reason=POWER_TOO_HIGH)

    async def _web_target_check(
        self, session: Session, request: Request
    ) -> tuple[int, Message | None]:
        """Read where the radio would transmit; the refusal if a browser may not there.

        The G90 takes audio from the DE-19 only in U-D/L-D; in USB it would send
        whatever its microphone hears (owner's decision, stage 4). In split it
        transmits on the other VFO, in that VFO's mode (measured 2026-11-08):
        that is the one checked. A failed read refuses TX. The whole signal
        must lie inside the account's ITU region's band (D54).
        """
        hz, mode, split = await self._tx_target()
        if mode not in DATA_MODE_NAMES:
            where = f"the transmit VFO (split) is in {mode}" if split else f"the radio is in {mode}"
            return hz, error(
                request.id,
                NOT_DATA_MODE,
                f"{where}; voice from the browser needs U-D or L-D",
            )
        low, high = (hz, hz + TX_SPAN_HZ) if mode == "U-D" else (hz - TX_SPAN_HZ, hz)
        refusal = self._band_refusal(session, low, high)
        if refusal is not None:
            return hz, error(request.id, OUT_OF_BAND, refusal)
        return hz, None

    async def _tx_renew(self, session: Session, request: Request) -> Message:
        tx = self._owned(session, request)
        if tx is None:
            return error(request.id, UNKNOWN_LEASE, "no active lease of yours with this id")
        now = self._clock()
        tx.max_client_gap_s = max(tx.max_client_gap_s, now - tx.last_client_renew)
        tx.renewals += 1
        tx.last_client_renew = now
        response = await self._forward_client_renewal(tx, request)
        tx.max_guard_renew_s = max(tx.max_guard_renew_s, self._clock() - now)
        if not response.get("ok"):
            if self._tx is tx:
                self._tx = None
            return self._passthrough(request, response)
        audio = self.tx_audio
        if audio is not None and audio.active and tx.session.context.kind == "web":
            # The voice path's state, shown next to PTT (2026-11-21).
            return ok(request.id, remaining_s=response.get("remaining_s"), audio=audio.stats())
        return ok(request.id, remaining_s=response.get("remaining_s"))

    def _log_renewals(self, tx: _Transmission) -> None:
        """Diagnostics: how the client's renewals went, logged at every end of a lease."""
        now = self._clock()
        logger.info(
            "tx_renewals",
            extra=kv(
                source=tx.session.context.source,
                renewals=tx.renewals,
                max_client_gap_s=round(max(tx.max_client_gap_s, now - tx.last_client_renew), 3),
                since_last_renew_s=round(now - tx.last_client_renew, 3),
                max_guard_renew_s=round(tx.max_guard_renew_s, 3),
            ),
        )

    async def _forward_client_renewal(self, tx: _Transmission, client_request: Request) -> Message:
        """The only place that renews the guard lease; ``client_request`` is the cause."""
        if client_request.type != "tx_renew" or client_request.fields.get("lease") != tx.token:
            raise RuntimeError("guard renewal without a matching client renewal")
        self.guard_renewals += 1
        asked_at = time.monotonic()
        response = await self.guard.request("tx_renew", lease=tx.guard_lease)
        if response.get("ok"):
            # Counted from before the guard renewed it, so never longer than the
            # guard's own time.
            until = asked_at + float(tx.limits["lease_timeout_s"])
            tx.guard_until = max(tx.guard_until, until)
            if self._tx is tx and self.tx_audio is not None:
                self.tx_audio.lease_until(tx.guard_until)
        return response

    async def _tx_release(self, session: Session, request: Request) -> Message:
        tx = self._owned(session, request)
        if tx is None:
            return error(request.id, UNKNOWN_LEASE, "no active lease of yours with this id")
        await self._end_tx(tx, notify_reason=None)
        return ok(request.id)

    # FT8/FT4 transmission (stage 7, D53): the page holds the lease; the
    # server makes the signal and plays it, only within that lease.

    def _digital_refusal(
        self, session: Session, request: Request, what: str
    ) -> tuple[_Transmission | None, Message | None]:
        """The FT8/FT4 or JS8 lease of ``session``, or why its signal may not play now.

        Checked before the signal is made and again after, since it is made off
        the event loop (server review 2026-12-18, S10) and anything may change
        meanwhile."""
        if session.context.kind != "web":
            # Only a browser's lease opens the audio path to the radio.
            return None, error(request.id, FORBIDDEN, f"{what} transmission is for the web page")
        tx = self._owned(session, request)
        if tx is None:
            return None, error(request.id, UNKNOWN_LEASE, "no active lease of yours with this id")
        if tx.purpose != DIGITAL:
            return None, error(request.id, INVALID_VALUE, NOT_DIGITAL)
        if self.tx_audio is None or self.audio is None:
            return None, error(
                request.id, AUDIO_UNAVAILABLE, "no [audio] section in the configuration"
            )
        if self.audio.clock.synchronized is not True:
            # AGENTS.md section 10: no FT8/FT4 or JS8 transmission without a
            # synchronised clock.
            return None, error(
                request.id, CLOCK_NOT_SYNCHRONIZED, "the server's clock is not synchronised (NTP)"
            )
        if self._ft8_task is not None and not self._ft8_task.done():
            return None, error(request.id, TX_BUSY, "an FT8/FT4 or JS8 signal is already playing")
        if self._typed_busy():
            return None, error(
                request.id, TX_BUSY, "an RTTY, PSK or Olivia transmission is being keyed"
            )
        if self._sstv_busy():
            return None, error(request.id, TX_BUSY, "an SSTV picture is being sent")
        return tx, None

    async def _ft8_transmit(self, session: Session, request: Request) -> Message:
        tx, refusal = self._digital_refusal(session, request, "FT8/FT4")
        if refusal is not None:
            return refusal
        fields = request.fields
        try:
            signal = await asyncio.to_thread(
                make_signal,
                fields.get("mode"),
                fields.get("message"),
                fields.get("tone_hz"),
                fields.get("level_db", -10),
                fields.get("start_ms"),
            )
        except Ft8Error as exc:
            return error(request.id, exc.code, str(exc))
        tx, refusal = self._digital_refusal(session, request, "FT8/FT4")
        if refusal is not None or tx is None:
            return refusal or error(request.id, UNKNOWN_LEASE, "the lease ended")
        try:
            check_timing(signal, self.ft8_wall_clock())
        except Ft8Error as exc:
            return error(request.id, exc.code, str(exc))
        self._ft8_task = asyncio.create_task(self._ft8_play(tx, signal))
        logger.info(
            "ft8_transmit",
            extra=kv(mode=signal.mode, message=signal.message, tone_hz=signal.tone_hz),
        )
        return ok(request.id, message=signal.message, duration_s=round(signal.duration_s, 2))

    def _playing(self, tx: _Transmission) -> bool:
        return self._tx is tx and tx.ended is None

    async def _ft8_play(self, tx: _Transmission, signal: Ft8Signal) -> None:
        audio = self.tx_audio
        if audio is None:
            return

        def feed(pcm: Pcm) -> bool:
            return self._playing(tx) and audio.feed_pcm(tx.session, pcm)

        def alive() -> bool:
            return self._playing(tx) and audio.active

        try:
            done = await play(
                signal,
                feed,
                alive=alive,
                wall_clock=self.ft8_wall_clock,
                monotonic=self.ft8_monotonic,
                sleep=self.ft8_sleep,
            )
        except Exception:
            # A bug in the generator: the lease must not stay keyed without
            # sound (server review 2026-12-18, S3).
            logger.exception("ft8_playback_error", extra=kv(source=tx.session.context.source))
            done = False
        if not self._playing(tx):
            return  # the lease ended meanwhile; whoever ended it told the page
        if done:
            if not tx.session.closed:
                tx.session.send(
                    event("ft8_sent", lease=tx.token, start_ms=round(signal.start_utc * 1000))
                )
        else:
            # The playback broke while the lease lives: the radio would key
            # without sound until the hard limit (code review 2026-11-10, 1).
            logger.error("ft8_playback_failed", extra=kv(source=tx.session.context.source))
            await self._end_tx(tx, notify_reason="ft8_playback_failed")

    # JS8 transmission (D68): the page packs the message into frames and holds
    # a lease for each period; the server encodes the frame and plays it, only
    # within that lease, in the slot FT8/FT4 playback uses (one at a time).

    async def _js8_transmit(self, session: Session, request: Request) -> Message:
        tx, refusal = self._digital_refusal(session, request, "JS8")
        if refusal is not None:
            return refusal
        fields = request.fields
        try:
            signal = await asyncio.to_thread(
                js8_make_signal,
                fields.get("submode"),
                fields.get("frame"),
                fields.get("flags"),
                fields.get("tone_hz"),
                fields.get("level_db", -10),
                fields.get("start_ms"),
            )
        except Js8Error as exc:
            return error(request.id, exc.code, str(exc))
        tx, refusal = self._digital_refusal(session, request, "JS8")
        if refusal is not None or tx is None:
            return refusal or error(request.id, UNKNOWN_LEASE, "the lease ended")
        try:
            js8_check_timing(signal, self.ft8_wall_clock())
        except Js8Error as exc:
            return error(request.id, exc.code, str(exc))
        automation = self._js8_automation(session, fields.get("auto"), signal)
        if automation is not None:
            return error(request.id, automation[0], automation[1])
        self._ft8_task = asyncio.create_task(self._js8_play(tx, signal))
        logger.info(
            "js8_transmit",
            extra=kv(
                submode=signal.mode, frame=signal.frame, flags=signal.flags, tone_hz=signal.tone_hz
            ),
        )
        return ok(request.id, duration_s=round(signal.duration_s, 2))

    def _js8_automation(
        self, session: Session, auto: object, signal: Js8Signal
    ) -> tuple[str, str] | None:
        """Checks a frame an automation sends and keeps its state; None: go on."""
        if auto is not None:
            refusal = self._js8_auto_refusal(session, auto, signal)
            if refusal is not None:
                return refusal
            if auto == "heartbeat":
                self._js8_last_auto_heartbeat = signal.start_utc
            if auto in ("hb_ack", "reply", "delivery", "relay"):
                self._js8_answer_goes_on(session, auto, signal)
        elif js8_frame_kind(signal.frame, signal.flags) == "heartbeat":
            # A heartbeat on the operator's click starts the 30 minutes again:
            # no automatic one right after it (owner's decision 2026-12-11).
            self._js8_last_auto_heartbeat = signal.start_utc
        if auto not in ("hb_ack", "reply", "delivery", "relay") and signal.flags & JS8_FLAG_FIRST:
            self._js8_answer = None  # another message began
        return None

    def _js8_answer_goes_on(self, session: Session, auto: str, signal: Js8Signal) -> None:
        """After an accepted frame of an automatic acknowledgement or reply:
        what may follow it, from this page, in one of the next two periods."""
        if signal.flags & JS8_FLAG_LAST:
            self._js8_answer = None
            return
        kind = js8_frame_kind(signal.frame, signal.flags)
        directed_next = bool(signal.flags & JS8_FLAG_FIRST) and kind == "compound_from"
        if not directed_next and auto == "hb_ack" and not self._config.js8.mailbox:
            # An acknowledgement is its directed frame and nothing after it;
            # with the mailbox, "MSG ID n" may follow it (as JS8Call's).
            self._js8_answer = None
            return
        period = JS8_SUBMODES[signal.mode].period_s
        self._js8_answer = (session, signal.start_utc + 2 * period, auto, directed_next)

    def _js8_answer_refusal(
        self, session: Session, auto: str, signal: Js8Signal
    ) -> tuple[str, str] | None:
        """An automatic acknowledgement or reply: a directed frame of its kind
        to a callsign — alone, or after the compound frame of a message to or
        from a compound call (HF100PZK, DL/SP2EMW) — then, for a reply, the
        rest of its text."""
        name = auto.replace("_", " ").replace("hb", "heartbeat")
        kind = js8_frame_kind(signal.frame, signal.flags)
        if signal.flags & JS8_FLAG_FIRST:
            if kind == "compound_from":
                if signal.flags & JS8_FLAG_LAST:
                    return INVALID_VALUE, f"the frame is not a {name}"
                return None
            return self._js8_addressee_refusal(auto, kind, signal)
        under_way = self._js8_answer
        if (
            under_way is None
            or under_way[0] is not session
            or signal.start_utc > under_way[1]
            or under_way[2] != auto
        ):
            self._js8_answer = None
            return INVALID_VALUE, f"no automatic {name} under way for this frame"
        if under_way[3]:
            return self._js8_addressee_refusal(auto, kind, signal)
        return None

    @staticmethod
    def _js8_addressee_refusal(auto: str, kind: str, signal: Js8Signal) -> tuple[str, str] | None:
        if kind != auto:
            return INVALID_VALUE, f"the frame is not a {auto.replace('_', ' ')}"
        # Automations answer only what looks like a callsign, never a decoding
        # error (owner's decision 2026-12-11).
        to = js8_directed_to(signal.frame, signal.flags)
        if to is None or not looks_like_callsign(to):
            return INVALID_VALUE, f"{to or 'the addressee'} does not look like a callsign"
        return None

    def _js8_auto_refusal(
        self, session: Session, auto: object, signal: Js8Signal
    ) -> tuple[str, str] | None:
        """An automation's frame (D68, AGENTS.md section 10): only its kind,
        only with its [js8] key, a heartbeat at most every 30 minutes; a reply
        begins with a reply command, its further frames follow it."""
        if not isinstance(auto, str) or auto not in JS8_AUTO_KINDS:
            return INVALID_VALUE, f"'auto' must be one of {', '.join(JS8_AUTO_KINDS)}"
        js8 = self._config.js8
        key = {
            "heartbeat": "heartbeat",
            "hb_ack": "hb_ack",
            "reply": "auto_reply",
            "delivery": "mailbox",
            "relay": "relay",
        }[auto]
        if key != "relay" and not getattr(js8, key):
            return FORBIDDEN, f"[js8] {key} is off in the server configuration"
        if auto in ("delivery", "relay") and self.js8_relay != "auto":
            # Other people's text, and anything passed along a relay path,
            # goes out by itself only with relay "auto" (D68, Third parties);
            # else it waits for the operator's click.
            return FORBIDDEN, f"JS8 relay is {self.js8_relay}: it goes out on the operator's click"
        if auto in ("hb_ack", "reply", "delivery", "relay"):
            return self._js8_answer_refusal(session, auto, signal)
        if js8_frame_kind(signal.frame, signal.flags) != auto:
            return INVALID_VALUE, f"the frame is not a {auto.replace('_', ' ')}"
        last = self._js8_last_auto_heartbeat
        if (
            auto == "heartbeat"
            and last is not None
            and signal.start_utc - last < JS8_HEARTBEAT_INTERVAL_S
        ):
            return TOO_SOON, "an automatic heartbeat goes at most every 30 minutes"
        return None

    async def _js8_play(self, tx: _Transmission, signal: Js8Signal) -> None:
        audio = self.tx_audio
        if audio is None:
            return

        def feed(pcm: Pcm) -> bool:
            return self._playing(tx) and audio.feed_pcm(tx.session, pcm)

        def alive() -> bool:
            return self._playing(tx) and audio.active

        try:
            done = await play(
                signal,
                feed,
                delay_s=signal.delay_s,
                alive=alive,
                wall_clock=self.ft8_wall_clock,
                monotonic=self.ft8_monotonic,
                sleep=self.ft8_sleep,
            )
        except Exception:
            # A bug in the generator: the lease must not stay keyed without
            # sound (server review 2026-12-18, S3).
            logger.exception("js8_playback_error", extra=kv(source=tx.session.context.source))
            done = False
        if not self._playing(tx):
            return  # the lease ended meanwhile; whoever ended it told the page
        if done:
            if not tx.session.closed:
                tx.session.send(
                    event("js8_sent", lease=tx.token, start_ms=round(signal.start_utc * 1000))
                )
        else:
            logger.error("js8_playback_failed", extra=kv(source=tx.session.context.source))
            await self._end_tx(tx, notify_reason="js8_playback_failed")

    # RTTY (D61), PSK (D75) and Olivia (D78) transmission: the page holds the
    # lease and sends the text as it is typed; the server keys it out, only within
    # that lease. They share everything but the signal; one at a time.

    def _typed_busy(self) -> bool:
        return self._typed_task is not None and not self._typed_task.done()

    def _typed_start(self, session: Session, request: Request) -> Message:
        kind = request.type.removesuffix("_start")
        if session.context.kind != "web":
            # Only a browser's lease opens the audio path to the radio.
            return error(request.id, FORBIDDEN, f"{kind.upper()} transmission is for the web page")
        tx = self._owned(session, request)
        if tx is None:
            return error(request.id, UNKNOWN_LEASE, "no active lease of yours with this id")
        if tx.purpose != DIGITAL:
            return error(request.id, INVALID_VALUE, NOT_DIGITAL)
        if self.tx_audio is None:
            return error(request.id, AUDIO_UNAVAILABLE, "no [audio] section in the configuration")
        if (
            self._typed_busy()
            or self._sstv_busy()
            or (self._ft8_task is not None and not self._ft8_task.done())
        ):
            return error(request.id, TX_BUSY, "a transmission is already being played")
        fields = request.fields
        signal: KeyedSignal
        try:
            if kind == "psk":
                psk = PskTransmitter(
                    fields.get("tone_hz"), fields.get("speed", 31), fields.get("level_db", -10)
                )
                described = kv(tone_hz=psk.tone_hz, speed=psk.speed, level_db=psk.level_db)
                signal = psk
            elif kind == "olivia":
                olivia = OliviaTransmitter(
                    fields.get("tone_hz"), fields.get("reverse", False), fields.get("level_db", -10)
                )
                described = kv(
                    tone_hz=olivia.tone_hz, reverse=olivia.reverse, level_db=olivia.level_db
                )
                signal = olivia
            else:
                rtty = RttyTransmitter(
                    fields.get("mark_hz"), fields.get("reverse", False), fields.get("level_db", -10)
                )
                described = kv(mark_hz=rtty.mark_hz, reverse=rtty.reverse, level_db=rtty.level_db)
                signal = rtty
            if "text" in fields:
                signal.add(fields["text"])
        except RttyError as exc:
            return error(request.id, exc.code, str(exc))
        self._typed = (tx, signal, kind)
        self._typed_task = asyncio.create_task(self._typed_play(tx, signal, kind))
        logger.info(f"{kind}_transmit", extra=described)
        return ok(request.id, waiting=signal.waiting)

    def _typed_more(self, session: Session, request: Request) -> Message:
        kind = request.type.split("_")[0]
        tx = self._owned(session, request)
        if tx is None:
            return error(request.id, UNKNOWN_LEASE, "no active lease of yours with this id")
        current = self._typed
        if current is None or current[0] is not tx or current[2] != kind or not self._typed_busy():
            return error(request.id, INVALID_VALUE, f"no {kind.upper()} transmission on this lease")
        signal = current[1]
        if request.type.endswith("_end"):
            signal.end()
            return ok(request.id, waiting=signal.waiting)
        try:
            waiting = signal.add(request.fields.get("text"))
        except RttyError as exc:
            return error(request.id, exc.code, str(exc))
        return ok(request.id, waiting=waiting)

    async def _typed_play(self, tx: _Transmission, signal: KeyedSignal, kind: str) -> None:
        """Keys the signal out while the lease lives; tells the page how it goes."""
        audio = self.tx_audio
        if audio is None:
            return

        def feed(pcm: Pcm) -> bool:
            return self._playing(tx) and audio.feed_pcm(tx.session, pcm)

        def alive() -> bool:
            return self._playing(tx) and audio.active

        def on_sent(sent: int, waiting: int) -> None:
            if not tx.session.closed:
                tx.session.send(event(f"{kind}_sent", lease=tx.token, sent=sent, waiting=waiting))

        try:
            done = await key(
                signal,
                feed,
                alive=alive,
                name=kind,
                on_sent=on_sent,
                monotonic=self.ft8_monotonic,
                sleep=self.ft8_sleep,
            )
        except Exception:
            # A bug in the generator: the lease must not stay keyed without
            # sound (server review 2026-12-18, S3).
            logger.exception(f"{kind}_playback_error", extra=kv(source=tx.session.context.source))
            done = False
        finally:
            if self._typed is not None and self._typed[1] is signal:
                self._typed = None
        if not self._playing(tx):
            return  # the lease ended meanwhile, the queue with it; the page was told
        if done:
            if not tx.session.closed:
                tx.session.send(event(f"{kind}_done", lease=tx.token, sent=signal.sent))
        else:
            # The playback broke while the lease lives: the radio would key
            # without sound until the hard limit.
            logger.error(f"{kind}_playback_failed", extra=kv(source=tx.session.context.source))
            await self._end_tx(tx, notify_reason=f"{kind}_playback_failed")

    # SSTV transmission (D66): the page sends the picture (POST /api/sstv/picture),
    # then holds a lease and asks for it to be sent; the server makes the signal.

    def sstv_picture(self, account: str, mode: SstvMode, picture: Rgb) -> str:
        """Keeps the picture an account sent for its next sstv_start; its id."""
        if self._sstv_pictures is None:
            self._sstv_pictures = {}
        picture_id = secrets.token_hex(8)
        # The callsign always on the picture (section 10, D66), whatever the
        # page drew: the same stamp as its preview, so stamping again changes
        # nothing there (server review 2026-12-18, S8).
        self._sstv_pictures[account] = (picture_id, mode, stamp(picture, account))
        return picture_id

    def _sstv_busy(self) -> bool:
        return self._sstv_task is not None and not self._sstv_task.done()

    async def _sstv_start(self, session: Session, request: Request) -> Message:
        if session.context.kind != "web" or session.context.account is None:
            # Only a browser's lease opens the audio path to the radio.
            return error(request.id, FORBIDDEN, "SSTV transmission is for the web page")
        tx = self._owned(session, request)
        if tx is None:
            return error(request.id, UNKNOWN_LEASE, "no active lease of yours with this id")
        if tx.purpose != DIGITAL:
            return error(request.id, INVALID_VALUE, NOT_DIGITAL)
        if self.tx_audio is None:
            return error(request.id, AUDIO_UNAVAILABLE, "no [audio] section in the configuration")
        if (
            self._sstv_busy()
            or self._typed_busy()
            or (self._ft8_task is not None and not self._ft8_task.done())
        ):
            return error(request.id, TX_BUSY, "a transmission is already being played")
        pictures = self._sstv_pictures or {}
        kept = pictures.get(session.context.account)
        if kept is None or kept[0] != request.fields.get("picture"):
            return error(request.id, INVALID_VALUE, "no such picture: send it first")
        _, mode, picture = kept
        wait = self._sstv_next_at - self.ft8_monotonic()
        if wait > 0:
            refused = error(
                request.id,
                TOO_SOON,
                f"the next SSTV picture in {math.ceil(wait)} s (a pause of 2 minutes plus"
                " the last picture's length)",
            )
            return {**refused, "wait_s": math.ceil(wait)}
        level, _ = await self.cat.get_rf_power()
        watts = setting_whole_watts(level)  # the radio sets whole watts (D44)
        # The installation's limit, or the G90's full power without one (owner's
        # decision 2026-12-06); the page warns from WARN_POWER_W.
        limit = self._config.safety.max_rf_power_w
        allowed = SETTING_MAX_W if limit is None else limit
        if watts > allowed:
            return error(
                request.id,
                POWER_TOO_HIGH,
                f"the radio is set to {watts:.0f} W; SSTV is sent with at most {allowed:g} W,"
                f" the limit of this installation ({WARN_POWER_W} W recommended: up to"
                " 2 minutes of a continuous carrier heats the G90)",
            )
        try:
            signal = SstvTransmitter(mode, picture, request.fields.get("level_db", -10))
        except SstvError as exc:
            return error(request.id, exc.code, str(exc))
        del pictures[session.context.account]
        self._sstv_task = asyncio.create_task(self._sstv_play(tx, signal))
        logger.info(
            "sstv_transmit", extra=kv(mode=mode.name, level_db=signal.level_db, watts=watts)
        )
        return ok(request.id, mode=mode.name, duration_s=round(duration_s(mode), 1))

    async def _sstv_play(self, tx: _Transmission, signal: SstvTransmitter) -> None:
        """Sends the picture while the lease lives; tells the page how it goes."""
        audio = self.tx_audio
        if audio is None:
            return

        def feed(pcm: Pcm) -> bool:
            return self._playing(tx) and audio.feed_pcm(tx.session, pcm)

        def alive() -> bool:
            return self._playing(tx) and audio.active

        def on_progress(seconds: float) -> None:
            if not tx.session.closed:
                tx.session.send(event("sstv_sent", lease=tx.token, seconds=round(seconds)))

        try:
            done = await send(
                signal,
                feed,
                alive=alive,
                on_progress=on_progress,
                monotonic=self.ft8_monotonic,
                sleep=self.ft8_sleep,
            )
        except Exception:
            # A bug in the generator: the lease must not stay keyed without
            # sound (server review 2026-12-18, S3).
            logger.exception("sstv_playback_error", extra=kv(source=tx.session.context.source))
            done = False
        finally:
            # The pause counts from the end, whatever ended it (D66).
            self._sstv_next_at = self.ft8_monotonic() + PAUSE_S + signal.seconds_sent
        if not self._playing(tx):
            return  # the lease ended meanwhile; whoever ended it told the page
        if done:
            if not tx.session.closed:
                tx.session.send(event("sstv_done", lease=tx.token))
        else:
            # The playback broke while the lease lives: the radio would key
            # without sound until the hard limit.
            logger.error("sstv_playback_failed", extra=kv(source=tx.session.context.source))
            await self._end_tx(tx, notify_reason="sstv_playback_failed")

    # Band limits (D54): a browser transmits only inside the amateur bands of
    # the ITU region of its account's locator (regional allocations only).

    def _region(self, session: Session) -> int | None:
        account = session.context.account
        stored = self.accounts.get(account) if self.accounts and account else None
        if stored is None:
            return None
        try:
            return region_of(stored.locator)
        except ValueError:
            return None

    def _band_refusal(self, session: Session, low_hz: float, high_hz: float) -> str | None:
        region = self._region(session)
        if region is None:
            return "the account has no QTH locator, so its ITU region is unknown"
        if low_hz > 0 and in_band(region, low_hz, high_hz):
            return None
        span = (
            f"{low_hz / 1e6:.4f} MHz"
            if low_hz == high_hz
            else f"{low_hz / 1e6:.4f}-{high_hz / 1e6:.4f} MHz"
        )
        return f"the signal ({span}) is outside the amateur bands of ITU Region {region}"

    def _bandplan(self, session: Session, request: Request) -> Message:
        region = self._region(session)
        if region is None:
            return ok(request.id, region=None, bands=[], segments=[])
        return ok(
            request.id,
            region=region,
            bands=[[low, high] for low, high in BANDS[region]],
            segments=[
                {"low": s.low_hz, "high": s.high_hz, "kind": s.kind, "note": s.note}
                for s in PLANS[region]
            ],
        )

    def _owned(self, session: Session, request: Request) -> _Transmission | None:
        tx = self._tx
        if tx is None or tx.session is not session or request.fields.get("lease") != tx.token:
            return None
        if tx.ended is not None:
            return None  # being released: over for its owner
        return tx

    async def _end_tx(self, tx: _Transmission, *, notify_reason: str | None) -> None:
        """Release a transmission at the guard; optionally tell the owner why."""
        if self._tx is not tx:
            return
        if tx.ended is not None:  # someone else is ending it
            await tx.ended.wait()
            return
        tx.ended = asyncio.Event()
        # The guard still holds PTT until tx_release below: the tail of the last
        # word may be played (only here; every other end throws it away). Only
        # for a plain release: a server-side end with a reason (a silent
        # client, a failed card, shutdown) may race the guard's own expiry,
        # and then the tail would come after PTT (review 2026-11-21).
        try:
            if self.tx_audio is not None:
                self.tx_audio.end(play_tail=notify_reason is None)
                await self.tx_audio.wait_closed()
        finally:  # also when cancelled: the guard is always told
            try:
                await self._release(tx, notify_reason)
            finally:
                tx.ended.set()

    async def _release(self, tx: _Transmission, notify_reason: str | None) -> None:
        if self._tx is not tx:
            return  # the guard has ended it meanwhile, and the owner knows
        self._tx = None
        # If the connection is gone, the guard has already ended the transmission.
        with contextlib.suppress(GuardUnavailableError):
            await self.guard.request("tx_release", lease=tx.guard_lease)
        if notify_reason is not None and not tx.session.closed:
            more = {} if tx.end_message is None else {"message": tx.end_message}
            tx.session.send(event("tx_ended", lease=tx.token, reason=notify_reason, **more))
        logger.info("tx_released", extra=kv(source=tx.session.context.source, reason=notify_reason))

    async def _watch_loop(self) -> None:
        """Diagnostics only: log when the event loop was blocked (loop_stall)."""
        loop = asyncio.get_running_loop()
        while True:
            before = loop.time()
            await asyncio.sleep(LOOP_CHECK_INTERVAL_S)
            late = loop.time() - before - LOOP_CHECK_INTERVAL_S
            if late > LOOP_GAP_S:
                logger.log(
                    logging.WARNING if late > LOOP_STALL_S else logging.INFO,
                    "loop_stall",
                    extra=kv(late_s=round(late, 3), tx_active=self._tx is not None),
                )

    async def _watch_silent_clients(self) -> None:
        timeout = self._config.safety.lease_timeout_s
        while True:
            await asyncio.sleep(SILENCE_CHECK_INTERVAL_S)
            tx = self._tx
            if tx is not None and self._clock() - tx.last_client_renew >= timeout:
                logger.warning("client_silent", extra=kv(source=tx.session.context.source))
                await self._end_tx(tx, notify_reason="client_silent")

    async def _meters_and_tuner(self, session: Session, request: Request) -> Message:
        if request.type == "get_power_meter":
            return await self._get_power_meter(request)
        if request.type == "set_rf_power":
            return await self._set_rf_power(request)
        if request.type in ("get_front_end", "set_front_end"):
            return await self._front_end(request)
        if request.type in ("get_agc", "set_agc"):
            return await self._agc(request)
        if request.type in ("get_nb", "set_nb"):
            return await self._nb(request)
        if request.type in ("get_vfo", "set_vfo", "set_split"):
            return await self._vfo(request)
        if request.type in ("get_rf_gain", "set_rf_gain"):
            return await self._rf_gain(request)
        if request.type == "get_s_meter":
            meter = await self.cat.get_s_meter()
            self._s_meter_state(meter)
            return ok(request.id, s_meter=self._s_meter_fields(meter))
        if request.type == "get_alc":
            alc = await self.cat.get_alc()
            return ok(request.id, alc={"level": alc, "display": level_to_display(alc)})
        if request.type in ("get_af", "set_af", "get_speaker_mute", "set_speaker_mute"):
            return await self._speaker(request)
        return await self._atu(session, request)

    async def _speaker(self, request: Request) -> Message:
        """The speaker volume (14 01) and its muting."""
        if request.type in ("get_speaker_mute", "set_speaker_mute"):
            return await self._speaker_mute(request)
        if request.type == "set_af":
            level = request.fields.get("level")
            if isinstance(level, bool) or not isinstance(level, int) or not 0 <= level <= 255:
                return error(request.id, INVALID_VALUE, "'level' must be an integer 0-255")
            await self.cat.set_af(level)
            return ok(request.id, level=await self.cat.get_af())
        return ok(request.id, level=await self.cat.get_af())

    async def _get_power_meter(self, request: Request) -> Message:
        """Power meter, power setting and SWR meter, with their raw replies."""
        value, raw = await self.cat.get_power_meter()
        setting, setting_raw = await self.cat.get_rf_power()
        swr, swr_raw = await self.cat.get_swr_meter()
        watts, above = meter_to_watts(self._config.radio.power_meter_watts, value)
        return ok(
            request.id,
            value=value,
            watts=None if watts is None else round(watts, 1),
            above=above,
            raw=raw,
            setting=setting,
            setting_watts=round(setting_to_watts(setting), 1),
            setting_raw=setting_raw,
            swr_level=swr,
            swr_raw=swr_raw,
        )

    async def _set_rf_power(self, request: Request) -> Message:
        """Set the RF power (14 0A) within safety.max_rf_power_w, then read it back (D44).

        The guard passes the frame without reading the value (rule 3) and refuses
        it during a transmission; the limit is checked here. How the G90 decodes
        a written level is UNVERIFIED, so the setting is read back: on a
        mismatch the request fails, and a setting above the limit is lowered to
        the minimum at once.
        """
        limit = self._config.safety.max_rf_power_w
        if limit is None:
            return error(
                request.id,
                RF_POWER_DISABLED,
                "setting the power needs safety.max_rf_power_w in the configuration",
            )
        watts = request.fields.get("watts")
        if (
            isinstance(watts, bool)
            or not isinstance(watts, int | float)
            or not math.isfinite(watts)
            or not float(watts).is_integer()
            or not SETTING_MIN_W <= watts <= limit
        ):
            return error(
                request.id,
                INVALID_VALUE,
                f"'watts' must be whole watts from {SETTING_MIN_W:g} to {limit:g}",
            )
        level = watts_to_setting(int(watts))
        await self.cat.set_rf_power(level)
        actual, _ = await self.cat.get_rf_power()
        # The radio reports another level than written (54 -> 53): compare watts.
        if setting_whole_watts(actual) != int(watts):
            logger.warning("rf_power_mismatch", extra=kv(requested=level, read=actual))
            if setting_to_watts(actual) > limit:
                await self.cat.set_rf_power(0)
                actual, _ = await self.cat.get_rf_power()
                logger.warning("rf_power_lowered", extra=kv(read=actual))
            self._rf_power_setting(actual)
            return error(
                request.id,
                RF_POWER_MISMATCH,
                f"the radio reports level {actual} after level {level} was set",
            )
        logger.info("rf_power_set", extra=kv(level=level, watts=watts))
        self._rf_power_setting(actual)
        return ok(request.id, setting=actual, setting_watts=round(setting_to_watts(actual), 1))

    def _rf_power_setting(self, level: int) -> None:
        self._power_setting_read = (level, time.monotonic())
        if level != self.rf_power_level:
            self.rf_power_level = level
            self._broadcast(event("radio_power", **self._power_fields()))

    async def _atu(self, session: Session, request: Request) -> Message:
        """Antenna tuner: state, on/off, and tuning through the guard (D43)."""
        if request.type == "get_atu":
            on = await self.cat.get_atu()
            self._atu_state(on)
            return ok(request.id, on=on)
        if request.type == "set_atu":
            wanted = request.fields.get("on")
            if not isinstance(wanted, bool):
                return error(request.id, INVALID_VALUE, "'on' must be a boolean")
            # 1C 01 00/01 TOGGLES the tuner on the G90 (seen 2026-11-08: "off"
            # switched it on, "on" switched it off), like the attenuator: send
            # it only when the state differs, then read back.
            current = await self.cat.get_atu()
            if current != wanted:
                await self.cat.set_atu(wanted)
                current = await self.cat.get_atu()
            self._atu_state(current)
            if current != wanted:
                return error(
                    request.id,
                    ATU_MISMATCH,
                    f"the radio reports the tuner {'on' if current else 'off'}",
                )
            return ok(request.id)
        return await self._atu_tune(session, request)

    async def _atu_tune(self, session: Session, request: Request) -> Message:
        """A tuning transmits a carrier the guard cannot stop; the guard decides (D43)."""
        not_now = self._start_refusal(session, request)
        if not_now is not None:
            return not_now
        # Nothing may retune the radio between the band check and the tuning
        # (code review 2026-11-10, point 2): the tuning cannot be stopped once
        # started, so there is no check "afterwards" as for a lease. Retunes
        # already under way reach the radio before it is read (server review
        # 2026-12-18, S1).
        self._tx_starting = True
        try:
            not_now = await self._wait_for_retunes(request)
            if not_now is not None:
                return not_now
            # The G90 tunes on the selected (receive) VFO, also in split (measured
            # 2026-11-08), so that frequency goes to the TX log, not _tx_target's.
            try:
                frequency: int | None = await self.cat.get_frequency()
            except (CatError, GuardUnavailableError) as exc:
                logger.warning("tx_frequency_unknown", extra=kv(error=exc))
                frequency = None
            if session.context.kind == "web":
                # The tuning carrier must be inside the band too (D54); no
                # frequency, no tuning.
                where = frequency if frequency is not None else -1
                refusal = self._band_refusal(session, where, where)
                if refusal is not None:
                    return error(request.id, OUT_OF_BAND, refusal)
            # A tuning is a carrier too, and it cannot be stopped (D44).
            not_now = await self._power_refusal(request)
            if not_now is not None:
                return not_now
            response = await self.guard.request(
                "atu_tune", source=session.context.source, frequency_hz=frequency
            )
            if response.get("ok"):
                self._tuned_at = time.monotonic()
                self._tuning = True
        finally:
            self._tx_starting = False
        logger.warning(
            "atu_tune",
            extra=kv(source=session.context.source, frequency_hz=frequency, ok=response.get("ok")),
        )
        return self._passthrough(request, response)

    async def _front_end(self, request: Request) -> Message:
        """Preamplifier / attenuator (16 02, 11): one state, set and read back.

        The guard refuses the setting during a transmission (category B).
        """
        if request.type == "set_front_end":
            wanted = request.fields.get("state")
            if wanted not in FRONT_END_STATES:
                names = ", ".join(FRONT_END_STATES)
                return error(request.id, INVALID_VALUE, f"'state' must be one of {names}")
            # Each switch-on switches the other one off in the radio, and 11
            # toggles the attenuator whatever its data (measured): it is sent
            # only when the attenuator has to change.
            current = await self.cat.get_front_end()
            if wanted == "pre" and current != "pre":
                await self.cat.set_preamp(True)
            elif (wanted == "att") != (current == "att"):
                await self.cat.toggle_attenuator()
            elif wanted == "off" and current == "pre":
                await self.cat.set_preamp(False)
            actual = await self.cat.get_front_end()
            self._front_end_state(actual)
            if actual != wanted:
                logger.warning("front_end_mismatch", extra=kv(requested=wanted, read=actual))
                return error(
                    request.id,
                    FRONT_END_MISMATCH,
                    f"the radio reports {actual} after {wanted} was set",
                )
            return ok(request.id, front_end=actual)
        state = await self.cat.get_front_end()
        self._front_end_state(state)
        return ok(request.id, front_end=state)

    async def _agc(self, request: Request) -> Message:
        """AGC (16 12): set and read back; the guard refuses setting it during TX."""
        if request.type == "set_agc":
            wanted = request.fields.get("agc")
            if wanted not in AGC_MODES.values():
                names = ", ".join(AGC_MODES.values())
                return error(request.id, INVALID_VALUE, f"'agc' must be one of {names}")
            await self.cat.set_agc(str(wanted))
        agc = await self.cat.get_agc()
        self._agc_state(agc)
        return ok(request.id, agc=agc)

    async def _nb(self, request: Request) -> Message:
        """Noise blanker (16 22) and its level (14 12, menu steps 0-10), read back.

        ``set_nb`` takes ``on``, ``level`` or both; the guard refuses it during TX.
        """
        if request.type == "set_nb":
            on, level = request.fields.get("on"), request.fields.get("level")
            if on is None and level is None:
                return error(request.id, INVALID_VALUE, "'on' or 'level' is needed")
            if on is not None and not isinstance(on, bool):
                return error(request.id, INVALID_VALUE, "'on' must be a boolean")
            if level is not None and (
                isinstance(level, bool)
                or not isinstance(level, int)
                or not 0 <= level <= NB_LEVEL_STEPS
            ):
                return error(
                    request.id, INVALID_VALUE, f"'level' must be an integer 0-{NB_LEVEL_STEPS}"
                )
            if level is not None:
                await self.cat.set_nb_level(level)
            if on is not None:
                await self.cat.set_nb(on)
            actual = await self.cat.get_nb()
            self._nb_state(actual)
            if (on is not None and actual[0] != on) or (level is not None and actual[1] != level):
                logger.warning("nb_mismatch", extra=kv(on=on, level=level, read=actual))
                return error(
                    request.id,
                    NB_MISMATCH,
                    f"the radio reports on={actual[0]} level={actual[1]} after the setting",
                )
            return ok(request.id, nb_on=actual[0], nb_level=actual[1])
        actual = await self.cat.get_nb()
        self._nb_state(actual)
        return ok(request.id, nb_on=actual[0], nb_level=actual[1])

    async def _rf_gain(self, request: Request) -> Message:
        """RF gain (14 02), 1-100 %, set and read back; the guard refuses it during TX."""
        if request.type == "set_rf_gain":
            percent = request.fields.get("percent")
            if (
                isinstance(percent, bool)
                or not isinstance(percent, int)
                or not RF_GAIN_MIN <= percent <= RF_GAIN_MAX
            ):
                return error(
                    request.id,
                    INVALID_VALUE,
                    f"'percent' must be an integer {RF_GAIN_MIN}-{RF_GAIN_MAX}",
                )
            await self.cat.set_rf_gain(percent)
            actual = await self.cat.get_rf_gain()
            self._rf_gain_state(actual)
            if actual != percent:
                logger.warning("rf_gain_mismatch", extra=kv(requested=percent, read=actual))
                return error(
                    request.id,
                    RF_GAIN_MISMATCH,
                    f"the radio reports {actual} % after {percent} % was set",
                )
            return ok(request.id, rf_gain=actual)
        actual = await self.cat.get_rf_gain()
        self._rf_gain_state(actual)
        return ok(request.id, rf_gain=actual)

    def _s_meter_fields(self, level: int) -> dict[str, object]:
        db = level_to_db(level)
        return {"level": level, "db": round(db, 1), "text": db_to_text(db)}

    def _s_meter_state(self, level: int) -> None:
        if level != self.s_meter:
            self.s_meter = level
            self._broadcast(event("radio_s_meter", **self._s_meter_fields(level)))

    def _muted_s_meter(self, level: int | None, now: float) -> None:
        """Yellow bar: S1 or more, then 242 for MUTED_S_METER_S. ``None``: not read
        (our lease or output on the power meter, which the red bar covers)."""
        suspected = self.tx_suspected
        if level is None:
            self._s_meter_heard, self._s_meter_muted_at, suspected = False, None, False
        elif level >= BELOW_SCALE_FROM:
            if self._s_meter_heard:
                self._s_meter_heard, self._s_meter_muted_at = False, now
            muted_at = self._s_meter_muted_at
            if muted_at is not None and now - muted_at >= MUTED_S_METER_S:
                suspected = True
        else:
            self._s_meter_heard = level >= MUTED_S_METER_FROM
            self._s_meter_muted_at, suspected = None, False
        if suspected != self.tx_suspected:
            self.tx_suspected = suspected
            self._broadcast(event("radio_tx_suspected", active=suspected))
            if suspected:
                logger.warning("tx_suspected", extra=kv(hz=self.radio_hz, mode=self.radio_mode))

    def _alc_state(self, level: int) -> None:
        if level != self.alc:
            self.alc = level
            self._broadcast(event("radio_alc", level=level, display=level_to_display(level)))

    def _vfo_fields(self) -> dict[str, object]:
        return {"vfo": self.vfo, "other_hz": self.other_hz, "split": self.split}

    def _vfo_state(
        self, *, vfo: str | None = None, other_hz: int | None = None, split: bool | None = None
    ) -> None:
        changed = False
        for name, value in (("vfo", vfo), ("other_hz", other_hz), ("split", split)):
            if value is not None and value != getattr(self, name):
                setattr(self, name, value)
                changed = True
        if changed:
            self._broadcast(event("radio_vfo", **self._vfo_fields()))

    async def _vfo(self, request: Request) -> Message:
        """VFO A/B and split. USB/LSB become U-D/L-D on the VFO that takes over
        (radio.ssb_data_mode; owner's decision 2026-11-08), so the browser's
        voice reaches the DE-19 on either VFO."""
        if request.type == "set_vfo":
            wanted = request.fields.get("vfo")
            if wanted not in ("A", "B"):
                return error(request.id, INVALID_VALUE, "'vfo' must be 'A' or 'B'")
            await self.cat.select_vfo(str(wanted))
            await self._ssb_as_data()
        elif request.type == "set_split":
            on = request.fields.get("on")
            if not isinstance(on, bool):
                return error(request.id, INVALID_VALUE, "'on' must be a boolean")
            if on:
                await self._other_vfo_ssb_as_data()
            await self.cat.set_split(on)
        vfo, other_hz = await self.cat.get_vfo_frequency(unselected=True)
        split = await self.cat.get_split()
        # Each at once: a tuning may come between the two readings.
        self._radio_state(hz=await self.cat.get_frequency())
        self._radio_state(mode=await self._read_mode())
        self._vfo_state(vfo=vfo, other_hz=other_hz, split=split)
        if request.type == "set_vfo" and vfo != request.fields.get("vfo"):
            return error(request.id, VFO_MISMATCH, f"the radio reports VFO {vfo}")
        if request.type == "set_split" and split != request.fields.get("on"):
            return error(
                request.id, VFO_MISMATCH, f"the radio reports split {'on' if split else 'off'}"
            )
        return ok(request.id, **self._vfo_fields())

    async def _ssb_as_data(self) -> None:
        """With radio.ssb_data_mode: the selected VFO in USB/LSB becomes U-D/L-D."""
        if not self._config.radio.ssb_data_mode:
            return
        mode, data = await self.cat.get_data_mode()
        if mode in (Mode.USB, Mode.LSB) and not data:
            await self.cat.set_data_mode(mode, True)

    async def _other_vfo_ssb_as_data(self) -> None:
        """The same for the unselected VFO: selected for a moment, then back."""
        if not self._config.radio.ssb_data_mode:
            return
        mode, data = await self.cat.get_data_mode(unselected=True)
        if mode not in (Mode.USB, Mode.LSB) or data:
            return
        vfo, _ = await self.cat.get_vfo_frequency(unselected=False)
        await self.cat.select_vfo("B" if vfo == "A" else "A")
        try:
            await self.cat.set_data_mode(mode, True)
        finally:
            await self.cat.select_vfo(vfo)

    def _rf_gain_state(self, percent: int) -> None:
        if percent != self.rf_gain:
            self.rf_gain = percent
            self._broadcast(event("radio_rf_gain", rf_gain=percent))

    def _nb_state(self, nb: tuple[bool, int]) -> None:
        if nb != self.nb:
            self.nb = nb
            self._broadcast(event("radio_nb", nb_on=nb[0], nb_level=nb[1]))

    def _agc_state(self, agc: str) -> None:
        if agc != self.agc:
            self.agc = agc
            self._broadcast(event("radio_agc", agc=agc))

    def _front_end_state(self, state: str) -> None:
        if state != self.front_end:
            self.front_end = state
            self._broadcast(event("radio_front_end", front_end=state))

    def _atu_state(self, on: bool) -> None:
        if on != self.atu_on:
            self.atu_on = on
            self._broadcast(event("radio_atu", on=on))

    async def _tx_target(self) -> tuple[int, str, bool]:
        """Where and in which mode the radio would transmit now, and whether split is on.

        In split the G90 transmits on the unselected VFO, in that VFO's mode
        (measured 2026-11-08); split is read fresh, never taken from the cache.
        """
        split = await self.cat.get_split()
        self._vfo_state(split=split)
        if split:
            vfo, hz = await self.cat.get_vfo_frequency(unselected=True)
            self._vfo_state(vfo=vfo, other_hz=hz)
            tx_mode, data = await self.cat.get_data_mode(unselected=True)
            return hz, display_mode(tx_mode, data), True
        hz = await self.cat.get_frequency()
        name = await self._read_mode()
        self._radio_state(hz=hz, mode=name)
        return hz, name, False

    async def _frequency_for_log(self) -> int | None:
        """The transmit frequency for the TX log: the other VFO in split (rule 7)."""
        try:
            hz, _, _ = await self._tx_target()
            return hz
        except (CatError, GuardUnavailableError) as exc:
            logger.warning("tx_frequency_unknown", extra=kv(error=exc))
            return None

    # Guard events

    def _on_guard_event(self, message: dict[str, Any]) -> None:
        match message.get("event"):
            case "civ_rx":
                self.cat.on_civ_rx(message.get("frame"))
            case "tx_ended":
                tx = self._tx
                if tx is not None and message.get("lease") == tx.guard_lease:
                    self._tx = None
                    if not tx.session.closed:
                        tx.session.send(
                            event("tx_ended", lease=tx.token, reason=message.get("reason"))
                        )
            case "port_lost" | "line_fault" | "atu_tune_overrun" as name:
                self._broadcast(event(name, message=message.get("message")))
            case "atu_tune_end":
                self._tuning = False
                # The page warns when the radio did not tune (owner, 2026-11-14).
                self._broadcast(
                    event(
                        "atu_tune_end",
                        reason=message.get("reason"),
                        duration_s=message.get("duration_s"),
                        emitted=message.get("emitted") is True,
                    )
                )
            case other:
                logger.warning("guard_unknown_event", extra=kv(event=other))

    async def _mute_speaker(self) -> None:
        """Mute the speaker if that is on (D64 point 7); a failure is only logged."""
        try:
            await self.speaker.keep_muted(self.cat)
        except (CatError, GuardUnavailableError) as exc:
            logger.warning("speaker_mute_failed", extra=kv(error=exc))

    async def _watch_speaker(self) -> None:
        """Every SPEAKER_CHECK_S: a speaker to be muted and turned up is muted again.

        Not while a transmission or a tuning is starting or going on: the guard
        refuses every change of the radio then, and nothing is gained by trying.
        """
        failing = False
        while True:
            await asyncio.sleep(SPEAKER_CHECK_S)
            if not self.speaker.muted or not self.guard.connected or self._speaker_must_wait():
                continue
            try:
                if await self.speaker.keep_muted(self.cat):
                    logger.warning("speaker_unmuted")  # somebody had turned it up
            except (CatError, GuardUnavailableError) as exc:
                if not failing:  # one line per outage, not one every 30 s
                    logger.warning("speaker_check_failed", extra=kv(error=exc))
                failing = True
            else:
                failing = False

    def _speaker_must_wait(self) -> bool:
        """A transmission or a tuning, or one just ended (the guard's 3 s)."""
        tuned = self._tuned_at
        return (
            self.transmitting
            or self.rf_active
            or (tuned is not None and time.monotonic() - tuned < TUNING_HOLD_S)
        )

    async def _speaker_mute(self, request: Request) -> Message:
        """The "mute speaker" checkbox: one choice for the station, kept on the server."""
        if request.type == "set_speaker_mute":
            on = request.fields.get("on")
            if not isinstance(on, bool):
                return error(request.id, INVALID_VALUE, "'on' must be a boolean")
            if self._speaker_must_wait():
                return error(request.id, "tx_active", "not during a transmission or a tuning")
            try:
                await self.speaker.choose(on, self.cat)
            except OSError as exc:
                logger.error("speaker_not_saved", extra=kv(error=exc))
                self._broadcast(event("speaker_mute", speaker_muted=on))
                return error(request.id, NOT_SAVED, f"works until the server restarts: {exc}")
            self._broadcast(event("speaker_mute", speaker_muted=on))
        return ok(request.id, speaker_muted=self.speaker.muted)

    def _on_guard_connection(self, connected: bool) -> None:
        if connected:
            self._broadcast(event("guard_connected"))
            if self.speaker.muted:
                self._mute_task = asyncio.get_running_loop().create_task(self._mute_speaker())
            return
        self._tuning = False
        tx, self._tx = self._tx, None
        if tx is not None and not tx.session.closed:
            tx.session.send(event("tx_ended", lease=tx.token, reason="guard_disconnected"))
        self._broadcast(event("guard_disconnected"))

    async def _tune(self, hz: int) -> None:
        """Set the frequency; a burst of requests sends the newest value, not each one.

        Dragging across the waterfall produces many requests. Only one CAT
        command is in flight; requests arriving meanwhile replace the waiting
        target, and the last one always reaches the radio.
        """
        done: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        waiters = self._tune_pending[1] if self._tune_pending is not None else []
        self._tune_pending = (hz, [*waiters, done])
        async with self._tune_lock:
            batch, self._tune_pending = self._tune_pending, None
            if batch is not None:  # else an earlier caller already sent our batch
                target, batch_waiters = batch
                try:
                    self.tune_commands += 1
                    await self.cat.set_frequency(target)
                    self._radio_state(hz=target)
                except Exception as exc:  # every caller of the batch gets the outcome
                    for waiter in batch_waiters:
                        waiter.set_exception(exc)
                else:
                    for waiter in batch_waiters:
                        waiter.set_result(None)
        await done

    # Transmissions seen on the radio's power meter (decisions.md D33): informational

    async def _watch_power(self) -> None:
        while True:
            await asyncio.sleep(self.power_interval_s)
            if not self.guard.connected:
                continue
            try:
                value, _ = await self.cat.get_power_meter()
                setting, _ = await self.cat.get_rf_power()
                # At once: a failed SWR reading must not lose it, nor a power
                # set meanwhile be overwritten by it.
                self._rf_power_setting(setting)
                await self._end_above_the_limit(setting)
                swr, _ = await self.cat.get_swr_meter()
            except (CatError, GuardUnavailableError):
                continue
            self._power_reading(value, setting=setting, swr=swr)

    def _power_reading(
        self,
        value: int,
        now: float | None = None,
        setting: int | None = None,
        swr: int | None = None,
    ) -> None:
        now = time.monotonic() if now is None else now
        changed = (
            value != self.power_value
            or (setting is not None and setting != self.rf_power_level)
            or (swr is not None and swr != self.swr_level)
        )
        ended = self._tx_ended_at
        lease_tail = self._tx is None and ended is not None and 0 <= now - ended < LEASE_TAIL_S
        if value > 0 and not lease_tail:
            self._rf_seen_at = now
        active = self._rf_seen_at is not None and now - self._rf_seen_at < self.power_hold_s
        swr_high = self._swr_is_high(swr, emitting=value > 0)
        if changed or swr_high != self.swr_high:
            self.power_value = value
            if setting is not None:
                self.rf_power_level = setting
            if swr is not None:
                self.swr_level = swr
            if swr_high and not self.swr_high:
                logger.warning("high_swr", extra=kv(hz=self.radio_hz, swr_level=swr))
            self.swr_high = swr_high
            self._broadcast(event("radio_power", **self._power_fields()))
        if active == self.rf_active:
            return
        self.rf_active = active
        leased = self._tx is not None
        self._broadcast(event("radio_transmitting", active=active or leased, leased=leased))
        if active and not leased:
            # Microphone PTT, TUNE or VOX: the guard did not key this (D26, D33).
            self.warnings_without_lease += 1
            logger.warning(
                "tx_without_lease", extra=kv(hz=self.radio_hz, mode=self.radio_mode, meter=value)
            )
        else:
            logger.info("radio_transmitting", extra=kv(active=active, leased=leased))

    def _swr_is_high(self, swr: int | None, *, emitting: bool) -> bool:
        """SWR at the end of the meter's scale for SWR_HIGH_READINGS readings in a row."""
        if swr is None:
            return self.swr_high
        if emitting and swr >= SWR_HIGH_LEVEL:
            self._swr_high_count += 1
        elif emitting:
            self._swr_high_count = 0
        else:
            # No output: SWR is not measured. The warning stays until the next
            # transmission shows a lower SWR.
            return self.swr_high
        return self._swr_high_count >= SWR_HIGH_READINGS

    def _power_fields(self) -> dict[str, object]:
        """Meter level, its watts (and whether above the calibrated range), setting level."""
        watts: float | None = None
        above = False
        if self.power_value is not None:
            watts, above = meter_to_watts(self._config.radio.power_meter_watts, self.power_value)
        return {
            "value": self.power_value,
            "watts": None if watts is None else round(watts, 1),
            "above": above,
            "setting": self.rf_power_level,
            "setting_watts": (
                None
                if self.rf_power_level is None
                else round(setting_to_watts(self.rf_power_level), 1)
            ),
            "swr_level": self.swr_level,
            "swr_high": self.swr_high,
        }

    @property
    def state_dir(self) -> Path:
        """The server's state directory (accounts, settings, the log)."""
        return self._config.server.state_dir

    def _attach_waterfall(self) -> WaterfallHub | None:
        """Lines from the I/Q input to the browsers; computed only while one watches."""
        if self.iq is None:
            return None
        self.calibration_hz = calibration.load(
            self._config.server.state_dir, self.iq.config.center_offset_hz
        )
        hub = WaterfallHub(self._waterfall_center, self.iq.config.sample_rate)
        self.iq.on_line = self._on_iq_line
        self.iq.wanted = hub.wanted
        return hub

    # Waterfall lines taken while the radio transmits are dimmed (D33)

    def _on_iq_line(self, line: Spectrum) -> None:
        if self._tx is not None or self.rf_active:
            self._blank_left = BLANK_AFTER_TX_LINES  # the TX->RX click comes after
            blanked = True
        else:
            blanked = self._blank_left > 0
            self._blank_left = max(0, self._blank_left - 1)
        if self.waterfall is not None:
            self.waterfall.on_line(line, blanked)

    # Radio state (frequency and mode) for the waterfall scale

    def _radio_state(self, *, hz: int | None = None, mode: str | None = None) -> None:
        if hz is not None and hz != self.radio_hz:
            # Another band can be silent (S0 = 242 at once, seen 2026-11-08 on
            # 160 m): the muted S-meter check starts over on the new frequency.
            self._s_meter_heard, self._s_meter_muted_at = False, None
            if self.tx_suspected:
                self.tx_suspected = False
                self._broadcast(event("radio_tx_suspected", active=False))
        changed = (hz is not None and hz != self.radio_hz) or (
            mode is not None and mode != self.radio_mode
        )
        if hz is not None:
            self.radio_hz = hz
        if mode is not None:
            self.radio_mode = mode
        if changed:
            self._broadcast_radio_state()

    def _broadcast_radio_state(self) -> None:
        self._broadcast(
            event(
                "radio_state",
                hz=self.radio_hz,
                mode=self.radio_mode,
                passband_hz=self.passband(),
            )
        )

    def passband(self) -> list[float] | None:
        """Configured receive passband of the current mode, [low, high] Hz around the dial.

        From [iq.passband_hz]: the G90 neither reports nor accepts its filter
        over CAT (decisions.md D37).
        """
        mode = base_mode(self.radio_mode)
        if mode is None:
            return None
        table = self._config.iq.passband_hz if self._config.iq is not None else {}
        edges = table.get(mode)
        return list(edges) if edges is not None else None

    def _waterfall_center(self) -> tuple[float | None, bool]:
        """Centre frequency of the I/Q spectrum and whether it is calibrated."""
        if self.radio_hz is None or self.iq is None:
            return None, False
        offsets = self.iq.config.center_offset_hz
        mode = base_mode(self.radio_mode)
        centre = self.radio_hz + (self.calibration_hz or 0.0)
        if mode is None or mode not in offsets:
            # Without the configured offsets a calibration holds for SSB alone.
            return centre, self.calibration_hz is not None and mode in ("USB", "LSB")
        return centre + offsets[mode], True

    async def _follow_radio(self) -> None:
        """Read frequency and mode, and the other VFO and the settings (tuner,
        preamp/attenuator, AGC, NB, RF gain, split) every SETTINGS_EVERY cycles,
        while a browser is connected.

        Also with the waterfall switched off in the browser (to save the link):
        the frequency display still follows the dial.
        """
        cycle = -1
        while True:
            await asyncio.sleep(FOLLOW_INTERVAL_S)
            if not self._browser_connected():
                continue
            if not self.guard.connected:
                continue
            with contextlib.suppress(CatError, GuardUnavailableError):
                # A change made between the exchanges of one reading is newer than
                # the reading, which is then dropped; the next cycle reads again.
                changes = self.cat.changes
                hz = await self.cat.get_frequency()
                mode = await self._read_mode()
                if self.cat.changes == changes:
                    self._radio_state(hz=hz, mode=mode)
                # In receive only: during a transmission the S-meter means nothing.
                # The ALC only in transmit (ours, or microphone PTT seen on the power meter).
                if self._tx is None and not self.rf_active:
                    meter = await self.cat.get_s_meter()
                    self._s_meter_state(meter)
                    self._muted_s_meter(meter, time.monotonic())
                    self.alc = None  # sent again in the next transmission
                else:
                    self.s_meter = None  # sent again after the transmission
                    self._muted_s_meter(None, time.monotonic())
                    self._alc_state(await self.cat.get_alc())
                # Settings change rarely: every other cycle, to keep the bus free.
                # So does the other VFO (code review 2026-12-04, D1: two CAT
                # exchanges a second fewer).
                cycle += 1
                if cycle % SETTINGS_EVERY == 0:
                    vfo, other_hz = await self.cat.get_vfo_frequency(unselected=True)
                    self._vfo_state(vfo=vfo, other_hz=other_hz)
                    self._atu_state(await self.cat.get_atu())
                    changes = self.cat.changes
                    front_end = await self.cat.get_front_end()
                    if self.cat.changes == changes:
                        self._front_end_state(front_end)
                    self._agc_state(await self.cat.get_agc())
                    changes = self.cat.changes
                    nb = await self.cat.get_nb()
                    if self.cat.changes == changes:
                        self._nb_state(nb)
                    self._rf_gain_state(await self.cat.get_rf_gain())
                    self._vfo_state(split=await self.cat.get_split())

    async def _read_mode(self) -> str:
        """The mode with its data flag (26 00); 0x04 alone cannot see U-D/L-D."""
        try:
            mode, data = await self.cat.get_data_mode()
        except CatError:
            return mode_name(await self.cat.get_mode())  # radio without 26 00
        return display_mode(mode, data)

    async def _set_mode(self, request: Request, wanted: object) -> Message:
        """Set a mode; USB/LSB become U-D/L-D with radio.ssb_data_mode (audio to the DE-19)."""
        name = wanted.upper() if isinstance(wanted, str) else None
        mode = DATA_MODE_NAMES.get(name) if name in DATA_MODE_NAMES else parse_mode(wanted)
        if mode is None:
            names = ", ".join([*(mode_name(m) for m in Mode), *DATA_MODE_NAMES])
            return error(request.id, INVALID_VALUE, f"'mode' must be one of {names}")
        if name in DATA_MODE_NAMES:
            data: bool | None = True
        elif mode in (Mode.USB, Mode.LSB):
            data = self._config.radio.ssb_data_mode
        else:
            data = None
        if data is None:
            await self.cat.set_mode(mode)
            self._radio_state(mode=mode_name(mode))
        else:
            await self.cat.set_data_mode(mode, data)
            self._radio_state(mode=display_mode(mode, data))
        return ok(request.id)

    def _browser_connected(self) -> bool:
        if self.waterfall is not None and self.waterfall.subscriber_count:
            return True
        return any(session.context.kind == "web" for session in self._sessions)

    def _broadcast(self, message: Message) -> None:
        for session in list(self._sessions):
            session.send(message)

    @staticmethod
    def _passthrough(request: Request, response: dict[str, Any]) -> Message:
        """Relay a guard response, keeping only client-relevant fields."""
        if response.get("ok"):
            fields = {k: v for k, v in response.items() if k not in ("v", "id", "ok", "lease")}
            return ok(request.id, **fields)
        return error(request.id, str(response.get("error")), str(response.get("message")))
