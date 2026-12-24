# SPDX-License-Identifier: GPL-3.0-or-later
"""The waterfall's frequency scale measured on a carrier (decisions.md D76).

Signals are made here or come from the synthetic sources; no radio (rule 9).
"""

import asyncio
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from remoteg90ctl.config import AudioConfig, AudioSourceKind
from remoteg90ctl.server import calibration
from remoteg90ctl.server.calibration import CalibrationError, Measured, measure
from remoteg90ctl.server.waterfall import decode_header
from server_helpers import async_wait_for, radio_changes, running_system
from test_web import OURS, ask, start_logged_in, web_config

RATE = 96_000
SECONDS = 10
Shift = Callable[[Any], Any]


def carrier(
    *,
    centre: float,
    side: int = 1,
    tone: float = 1000.0,
    noise: float = 0.01,
    drift: Shift = lambda t: 0 * t,
    others: tuple[tuple[float, float], ...] = (),
    audio_level: Shift = lambda t: 1 + 0 * t,
) -> tuple[Any, Any]:
    """The same carrier in the audio and in the I/Q whose centre is ``centre``
    from the dial. ``others``: (audio Hz, level) of more signals."""
    rng = np.random.default_rng(3)
    ta = np.arange(SECONDS * 48_000) / 48_000
    ti = np.arange(SECONDS * RATE) / RATE
    audio, iq = np.zeros(ta.size), np.zeros(ti.size, dtype=complex)
    for hz, level in ((tone, 0.1), *others):
        audio += level * np.cos(2 * np.pi * (hz * ta + drift(ta)))
        iq += level * np.exp(2j * np.pi * (((side * hz) - centre) * ti + side * drift(ti)))
    audio = audio * audio_level(ta) + noise * rng.standard_normal(ta.size)
    iq += noise * (rng.standard_normal(ti.size) + 1j * rng.standard_normal(ti.size))
    return audio.astype(np.float32), iq.astype(np.complex64)


def measured(audio: Any, iq: Any, side: int = 1, offset: float = -21.5) -> Measured:
    return measure(audio, iq, RATE, side=side, offset_hz=offset)


@pytest.mark.parametrize("side", [1, -1])
@pytest.mark.parametrize("centre", [0.0, -21.5, 37.3, -80.0])
def test_the_centre_is_found_in_both_sidebands(side: int, centre: float) -> None:
    result = measured(*carrier(centre=centre, side=side, tone=1234.4), side=side)
    assert result.correction_hz == pytest.approx(centre + 21.5, abs=0.3)
    assert result.tone_hz == pytest.approx(1234.4, abs=1)


def test_a_carrier_that_wanders_is_measured_all_the_same() -> None:
    # As RWM on the owner's radio: 5 Hz to and fro, the same in both.
    def drift(t: Any) -> Any:
        return 8 * np.sin(2 * np.pi * t / 20)  # +-2.5 Hz

    result = measured(*carrier(centre=0.0, drift=drift))
    assert result.correction_hz == pytest.approx(21.5, abs=0.5)


def test_a_weak_carrier_and_weaker_signals_beside_it() -> None:
    signals = carrier(centre=0.0, noise=0.5, others=((1070.0, 0.02), (930.0, 0.02)))
    assert measured(*signals).correction_hz == pytest.approx(21.5, abs=0.6)


@pytest.mark.parametrize(
    ("signal", "why"),
    [
        ({"tone": 1000.0, "others": ((1000.0, -0.1),)}, "no clear carrier in the audio"),
        ({"others": ((1031.25, 0.1),)}, "more than one strong signal"),  # PSK31 idle
        ({"others": ((2100.0, 0.09),)}, "more than one strong signal"),
        ({"audio_level": lambda t: (t < 4) * 1.0}, "fades too much"),
        ({"centre": 95.0}, "more than 100 Hz"),
        ({"centre": 400.0}, "no clear carrier at its place on the waterfall"),
    ],
)
def test_what_is_not_one_steady_carrier_is_refused(signal: dict[str, Any], why: str) -> None:
    with pytest.raises(CalibrationError, match=why):
        measured(*carrier(**{"centre": 0.0, **signal}))


def test_a_carrier_that_moves_in_one_only_is_refused() -> None:
    audio, _ = carrier(centre=0.0, drift=lambda t: 0.9 * t**2)  # 1.8 Hz/s: 18 Hz over it
    _, iq = carrier(centre=0.0)
    with pytest.raises(CalibrationError):
        measured(audio, iq)


def test_the_correction_is_kept_with_the_offsets_it_was_measured_for(tmp_path: Path) -> None:
    offsets = {"USB": -21.5, "CW": -821.5}
    assert calibration.load(tmp_path, offsets) is None
    calibration.save(tmp_path, 21.5, offsets)
    assert calibration.load(tmp_path, offsets) == 21.5
    # The configuration corrected since: the same error must not be taken twice.
    assert calibration.load(tmp_path, {"USB": 0.0, "CW": -800.0}) is None
    calibration.save(tmp_path, None, offsets)
    assert calibration.load(tmp_path, offsets) is None
    calibration.save(tmp_path, None, offsets)  # nothing to forget


@pytest.mark.parametrize(
    "text",
    [
        "",
        "[]",
        "{}",
        '{"correction_hz": 500, "center_offset_hz": {}}',
        '{"correction_hz": NaN, "center_offset_hz": {}}',
        '{"correction_hz": 1, "center_offset_hz": 3}',
    ],
)
def test_a_damaged_file_means_no_correction(tmp_path: Path, text: str) -> None:
    (tmp_path / calibration.CALIBRATION_FILE).write_text(text)
    assert calibration.load(tmp_path, {}) is None


# The server


def config(tmp_path: Path) -> Any:
    # The synthetic I/Q has its tone 5 kHz up and the audio at 1 kHz: with the
    # centre configured at -4021.5 Hz it is 21.5 Hz too low.
    made = web_config(tmp_path, center_offset_hz={"USB": -4021.5, "CW": -4821.5})
    return replace(made, audio=AudioConfig(AudioSourceKind.SYNTHETIC, None))


async def test_measured_applied_and_kept(tmp_path: Path, monkeypatch: Any) -> None:
    monkeypatch.setattr(calibration, "MEASURE_S", 2.0)
    async with running_system(config(tmp_path)) as system:
        client = await start_logged_in(system)
        ws = await client.ws_connect("/ws", headers=OURS)
        assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
        assert (await ask(ws, "set_frequency", hz=14_070_000))["ok"]
        await async_wait_for(lambda: system.core.radio_hz == 14_070_000)
        before = len(system.harness.port.written)
        # The page's other requests do not wait for it.
        await ws.send_json({"v": 2, "id": 9001, "type": "waterfall_calibration_measure"})
        assert (await ask(ws, "status"))["iq"]["correction_hz"] is None
        assert system.core._calibrating
        second = await ask(ws, "waterfall_calibration_measure")
        assert "already in progress" in second["message"]
        while (answer := await ws.receive_json(timeout=10)).get("id") != 9001:
            pass
        assert answer["ok"], answer
        assert answer["correction_hz"] == pytest.approx(21.5, abs=0.3)
        assert answer["in_use_hz"] is None
        # Measuring changes neither the scale nor the radio.
        assert system.core._waterfall_center() == (14_070_000 - 4021.5, True)
        assert radio_changes(system, system.harness.port.written[before:]) == []
        assert (await ask(ws, "waterfall_calibration_set", correction_hz=21.5))["ok"]
        assert system.core._waterfall_center() == (14_070_000 - 4000, True)
        assert (await ask(ws, "status"))["iq"]["correction_hz"] == 21.5
        await ws.close()
        await client.close()
    async with running_system(config(tmp_path)) as system:  # after a restart
        assert system.core.calibration_hz == 21.5
        system.core.radio_hz, system.core.radio_mode = 7_030_000, "CW"  # one for every mode
        assert system.core._waterfall_center() == (7_030_000 - 4800, True)


async def test_no_measurement_while_the_radio_is_retuned_or_transmits(tmp_path: Path) -> None:
    async with running_system(config(tmp_path)) as system:
        client = await start_logged_in(system)
        ws = await client.ws_connect("/ws", headers=OURS)
        assert (await ask(ws, "set_mode", mode="CW"))["ok"]
        await async_wait_for(lambda: system.core.radio_mode == "CW")
        answer = await ask(ws, "waterfall_calibration_measure")
        assert (answer["error"], "U-D or L-D" in answer["message"]) == ("calibration_failed", True)
        assert (await ask(ws, "set_mode", mode="U-D"))["ok"]
        await async_wait_for(
            lambda: system.core.radio_mode == "U-D" and system.core.radio_hz is not None
        )

        measuring = asyncio.create_task(ask(ws, "waterfall_calibration_measure"))
        await async_wait_for(lambda: system.core._calibrating)
        system.core.radio_hz = 7_000_000
        assert "retuned" in (await measuring)["message"]
        assert not system.core._calibrating

        measuring = asyncio.create_task(ask(ws, "waterfall_calibration_measure"))
        await async_wait_for(lambda: system.core._calibrating)
        system.core._tx_starting = True
        assert "transmits" in (await measuring)["message"]
        system.core._tx_starting = False
        # Both inputs are free again, for a recording too.
        assert system.core.iq is not None
        assert system.core.audio is not None
        assert system.core.iq._recording is None
        assert system.core.audio._captured is None
        await ws.close()
        await client.close()


@pytest.mark.parametrize("hz", ["1", True, 101, -100.5, float("nan")])
async def test_the_correction_is_checked(tmp_path: Path, hz: object) -> None:
    async with running_system(config(tmp_path)) as system:
        cli = await system.client()
        answer = await cli.request("waterfall_calibration_set", correction_hz=hz)
        assert answer["ok"] is False
        assert system.core.calibration_hz is None
        await cli.close()


async def test_the_lines_carry_the_corrected_centre(tmp_path: Path) -> None:
    async with running_system(config(tmp_path)) as system:
        cli = await system.client()
        assert (await cli.request("waterfall_calibration_set", correction_hz=10))["ok"]
        system.core.radio_hz, system.core.radio_mode = 14_000_000, "USB"
        assert system.core.waterfall is not None
        subscriber = system.core.waterfall.subscribe(256)
        line = decode_header(await asyncio.wait_for(subscriber.queue.get(), 5))
        system.core.waterfall.unsubscribe(subscriber)
        assert line["center_hz"] == 14_000_000 - 4021.5 + 10
        assert (await cli.request("waterfall_calibration_set", correction_hz=None))["ok"]
        assert system.core.calibration_hz is None
        await cli.close()
