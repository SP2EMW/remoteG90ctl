# Server protocol (version 2)

Version 2 (2026-12-19), not compatible with version 1: `tx_request` from a
browser needs `purpose`, and `PUT /api/locator` is the administrator's only.
A client with another version gets `unsupported_version`; a page opened before
an update of the server has to be reloaded.

Clients (the `remoteg90ctl` CLI and the browser) talk only to the
server. The server is the only client of the guard (see
[guard-protocol.md](guard-protocol.md)) and relays the transmit lease.

## Transport

- For the CLI: a Unix stream socket at `server.socket_path`, mode `0660`. Members of
  the service group can connect. The peer's uid and pid (`SO_PEERCRED`) identify
  the client and are recorded as the transmission source in the TX log, e.g.
  `cli uid=1000 pid=4242 session=3fa2b19c`.
- JSON Lines, UTF-8, lines up to 4096 bytes; a longer line closes the
  connection. Requests on one connection are answered in order. Events may be
  interleaved between responses. Exception, on the browsers' WebSocket only:
  `tx_renew` and `tx_release` are answered at once, ahead of the requests still
  waiting (e.g. for the radio), so a slow request never holds a renewal back
  past the lease timeout; match responses by `id`.
- A client that stops reading for 2 s is disconnected.
- For browsers: HTTP and WebSocket on the TCP addresses in `server.listen`,
  loopback only (AGENTS.md rule 15); see "Browsers" below.

Messages have the same envelope as the guard protocol:

```json
{"v": 2, "id": 1, "type": "get_frequency"}
{"v": 2, "id": 1, "ok": true, "hz": 7074000}
{"v": 2, "id": 2, "ok": false, "error": "radio_timeout", "message": "the radio did not answer"}
```

## Requests

| Type | Fields | Response fields |
|---|---|---|
| `status` | — | `version` (server program version), `backend`, `guard_connected`, `guard` (guard status including its `version`, or `null`), `tx_active`, `tx_yours`, `iq` (I/Q input, below, or `null` without an `[iq]` section), `audio` (`running`, `error`, `listening` (a browser listens), `dropped` (frames the listener lost), `clock_synchronized`; `null` without an `[audio]` section), `power` (as the event `radio_power`, and `transmitting`: the power meter shows output), `max_rf_power_w` (highest power `set_rf_power` accepts, or `null` when setting the power is off), `js8` (the `[js8]` automation keys: `heartbeat`, `hb_ack`, `auto_reply`, `mailbox` booleans, `relay` in force — `off`, `ask` or `auto`, the administrator's choice never above the key — and `relay_key`, the configuration's `ask` or `auto`; decisions.md D68), `hardware_checklist` (`null` with the simulator; else `result`: `passed`, `skipped` or `missing` for the configured port, `skipped`: the items left out, `time`; written by `remoteg90ctl setup`, decisions.md D56), `radio_silent` (boolean, the event below) |
| `get_frequency` | — | `hz` |
| `set_frequency` | `hz` (positive integer) | — |
| `get_mode` | — | `mode`, with `U-D`/`L-D` for the data modes (read with `26 00`) |
| `get_atu` | — | `on` (antenna tuner on) |
| `set_atu` | `on` (boolean) | —; refused during a transmission (`tx_active`); `atu_mismatch` when the radio then reports the tuner otherwise |
| `get_front_end` | — | `front_end`: `off`, `pre` (preamplifier) or `att` (12 dB attenuator); one front-panel button on the G90, read with `11` and `16 02` |
| `set_front_end` | `state`: `off`, `pre` or `att` | `front_end` (read back from the radio); `front_end_mismatch` when the radio reports another state; refused during a transmission (`tx_active`) |
| `get_agc` | — | `agc`: `off`, `fast`, `slow` or `auto` (`16 12`; AGC-F, AGC-S, AGC-A on the radio) |
| `set_agc` | `agc`: `off`, `fast`, `slow` or `auto` | `agc` (read back); refused during a transmission (`tx_active`) |
| `get_nb` | — | `nb_on`, `nb_level` (menu step 0–10; `16 22` and `14 12`) |
| `set_nb` | `on` (boolean) and/or `level` (integer 0–10) | `nb_on`, `nb_level` (read back); `nb_mismatch` when the radio reports another state; refused during a transmission (`tx_active`) |
| `get_vfo` | — | `vfo` (`A`/`B`, selected), `other_hz` (the other VFO), `split` (boolean) |
| `set_vfo` | `vfo` (`A` or `B`) | as `get_vfo`, read back; with `radio.ssb_data_mode` USB/LSB on the newly selected VFO become U-D/L-D; `vfo_mismatch` when the radio reports another VFO; refused during a transmission |
| `set_split` | `on` (boolean) | as `get_vfo`, read back; switching on with `radio.ssb_data_mode` puts the other VFO from USB/LSB into U-D/L-D (it is selected for a moment for that); `vfo_mismatch`; refused during a transmission |
| `get_rf_gain` | — | `rf_gain` (1–100 %, `14 02`) |
| `set_rf_gain` | `percent` (integer 1–100) | `rf_gain` (read back); `rf_gain_mismatch` when the radio reports another value; refused during a transmission (`tx_active`) |
| `get_af` | — | `level` (the radio's speaker volume 0–255, `14 01`) |
| `set_af` | `level` (integer 0–255) | `level` (read back); used by the CLI (`remoteg90ctl af`); while the speaker is muted (below) the server sets 0 again (D64) |
| `get_speaker_mute` | — | `speaker_muted`: whether the server keeps the radio's speaker muted |
| `set_speaker_mute` | `on` (boolean) | `speaker_muted`; `true` sets the speaker volume to 0 and keeps it there, `false` brings back the volume from before, if it is known (D64). One choice for the station, kept on the server; until it is made, `radio.mute_speaker` counts. Refused during a transmission or a tuning (`tx_active`); `not_saved`: in force, but not kept for the next start |
| `get_alc` | — | `alc`: `level` (0–255, `15 13`; 0 in receive), `display` (the number on the radio's display, from the measured scale in `server/alc.py`) |
| `get_s_meter` | — | `s_meter`: `level` (0–255, `15 02`), `db` (relative to S9, from the measured scale), `text` (`S0`–`S9`, `S9+10` …) |
| `atu_tune` | — | `max_s`, `min_interval_s`; the guard's `atu_tune` (D43): it lasts until the power meter reads zero twice (at least 3 s; over 30 s: lockout), the real time counts towards the duty cycle, the next one 10 s after the end, logged in the TX log; errors as for `tx_request`; from a browser `out_of_band` when the selected VFO is outside the bands of the account's ITU region (D54); `power_too_high` when the radio is set above `safety.max_rf_power_w` (D44) |
| `get_bandplan` | — | `region` (ITU region of the account's locator, or `null`), `bands` (`[[low_hz, high_hz], …]`: the region's amateur allocations, the transmit limits), `segments` (`[{low, high, kind, note}, …]`: the IARU band plan, display only; `kind` one of `cw`, `narrow`, `all`, `beacon`, `satellite`, `fm`, `guard`) (D54) |
| `set_rf_power` | `watts` (number, 1 to `safety.max_rf_power_w`) | `setting`, `setting_watts` (read back from the radio); `rf_power_disabled` without `safety.max_rf_power_w`; `rf_power_mismatch` when the radio reports another level than the one set (a setting above the limit is then lowered to the minimum at once, D44); refused during a transmission (`tx_active`) |
| `get_power_meter` | — | `value` (meter level 0–255; 0 = no RF output), `watts` (from `radio.power_meter_watts`, or `null` without calibration), `above` (level beyond the last calibration point: power is more than `watts`), `raw` (reply frame, hex), `setting` (RF power setting level 0–255, `14 0A`), `setting_watts`, `setting_raw`, `swr_level` (SWR meter level 0–255, `15 12`), `swr_raw` |
| `set_mode` | `mode`: `LSB`, `USB`, `AM`, `CW`, `FM`, `CW-R`, `L-D`, `U-D` (case-insensitive); with `radio.ssb_data_mode` USB/LSB are set as U-D/L-D | — |
| `tx_request` | `dummy_load_confirmed` (boolean, default `false`); `antenna_confirmed` (boolean: browsers, and the CLI's test on the antenna, D56); `purpose` (browsers only, required: `voice` — the page's audio, binary frames, is played; `digital` — only the signals the server makes, `ft8_transmit`, `js8_transmit`, `rtty_start`, `psk_start`, `olivia_start`, `sstv_start`, which refuse a voice lease with `invalid_value`; decisions.md D53) | `lease`, `lease_renew_interval_s`, `lease_timeout_s`, `hard_limit_s` |
| `tx_renew` | `lease` | `remaining_s`; for a browser's lease with the sound card open also `audio`: `margin_ms` (the server's adaptive margin), `queued_ms` (voice waiting for the card), `card_ms` (the card's output latency, or `null`), `ran_dry`, `dropped`, `played` (counted for this lease) |
| `tx_release` | `lease` | — |
| `ft8_transmit` | `lease` (this browser's), `mode` (`FT8`/`FT4`), `message` (the whole message, e.g. `DL1XYZ SP1ABC R-07`), `tone_hz` (lowest tone; the signal must stay within 200–2800 Hz), `level_db` (−40…0 dBFS, default −10), `start_ms` (UTC start of the cycle to send in) | `message` (as sent), `duration_s`; the server makes the signal (ft8lib) and plays it from 0.5 s into the cycle, through the limiter, only within the lease; then `ft8_sent`. Browser only (`forbidden` otherwise); `clock_not_synchronized`, `too_late` (later than the others could still decode it: 1.5 s after the transmission's usual start for FT8, 0.8 s for FT4), `tx_busy`, `invalid_value` (decisions.md D53) |
| `js8_transmit` | `lease` (this browser's), `submode` (`Normal`/`Fast`/`Turbo`/`Slow`), `frame` (12 characters of `0-9 A-Z a-z + -`, as the page packed it), `flags` (0–7: first, last, data), `tone_hz` (lowest tone; the whole signal within 200–2800 Hz), `level_db` (−40…0 dBFS, default −10), `start_ms` (UTC start of the period to send in) | `duration_s`; the server encodes the frame and plays it from the submode's start delay into the period (0.5 s Normal and Slow, 0.2 s Fast, 0.1 s Turbo), through the limiter, only within the lease; then `js8_sent`. One FT8/FT4 or JS8 signal at a time. Browser only (`forbidden` otherwise); `clock_not_synchronized`, `too_late` (1.5 s Normal, 1 s Fast, 0.5 s Turbo, 2 s Slow after the usual start), `tx_busy`, `invalid_value` (also for a heartbeat or a heartbeat acknowledgement with `tone_hz` above 1000 Hz, automatic or sent by hand) (decisions.md D68). Optional `auto` (`heartbeat`, `hb_ack`, `reply`, `delivery` or `relay`) marks an automation's frame: refused with `forbidden` while its `[js8]` key is off (`auto_reply` for `reply`, `mailbox` for `delivery`; a `delivery` and a `relay` — a frame beginning with ">", a message passed on or an answer along a relay path — also need relay `auto` in force), `invalid_value` when the frame is not of that kind (a CQ is not a heartbeat; a reply starts with a directed SNR, GRID, INFO, STATUS, HEARING, YES or ACK frame, a delivery with a directed MSG frame; an acknowledgement is its frame alone, followed by "MSG ID n" only with `mailbox`, and its further frames are accepted only while that reply is under way: from the same page, in one of the two periods after its previous frame; the addressee of an acknowledgement or a reply must look like a callsign; to or from a compound call the directed frame comes after a compound frame (type 1) with the sender's call), `too_soon` for an automatic heartbeat within 30 minutes of the last heartbeat, automatic or not |
| `rtty_start` | `lease` (this browser's), `mark_hz` (the mark tone; space is 170 Hz above it; 300–2530 Hz, so that the whole signal stays within 200–2800 Hz), `reverse` (boolean, default `false`: mark is then the higher tone), `level_db` (−40…0 dBFS, default −10), optional `text` | `waiting` (characters queued); the server keys RTTY (45.45 baud, 1.5 stop bits, Baudot) through the limiter, only within the lease: 0.3 s of mark, two LTRS, the text, and LTRS while nothing waits, until `rtty_end`. Browser only (`forbidden` otherwise); `tx_busy` (FT8/FT4, RTTY, PSK, Olivia or SSTV already playing), `invalid_value` (decisions.md D61) |
| `rtty_text` | `lease`, `text` (A–Z 0–9, space, new line and `- ? : ( ) . , ' / " $ ! & # ;`; lower case is raised) | `waiting`; at most 1000 characters may wait. `invalid_value` for other characters (nothing of the text is taken), with no RTTY transmission on this lease, or once the tail after `rtty_end` has begun (until then the text is added) |
| `rtty_end` | `lease` | `waiting`; what waits is sent, then 0.2 s of mark, then `rtty_done` (the page then releases the lease). A released or ended lease stops the sound at once and drops what waits |
| `psk_start` | `lease` (this browser's), `tone_hz` (the tone; the whole signal within 200–2800 Hz: 250–2750 Hz for PSK31, 300–2700 Hz for PSK63), `speed` (`31` or `63`, default `31`), `level_db` (−40…0 dBFS, default −10), optional `text` | `waiting`; the server keys BPSK with Varicode (31.25 or 62.5 baud) through the limiter, only within the lease: about 1 s of reversals, the text (a new line as CR LF), and reversals while nothing waits, until `psk_end`. Browser only (`forbidden` otherwise); `tx_busy` (FT8/FT4, RTTY, PSK, Olivia or SSTV already playing), `invalid_value` (decisions.md D75) |
| `psk_text` | `lease`, `text` (printable ASCII and new lines) | `waiting`; at most 1000 characters may wait. `invalid_value` for other characters (nothing of the text is taken), with no PSK transmission on this lease, or once the tail after `psk_end` has begun (until then the text is added) |
| `psk_end` | `lease` | `waiting`; what waits is sent, then 16 symbols of plain tone, then `psk_done` (the page then releases the lease). A released or ended lease stops the sound at once and drops what waits |
| `olivia_start` | `lease` (this browser's), `tone_hz` (the middle of the signal; 350–2650 Hz, so that the whole signal stays within 200–2800 Hz), `reverse` (boolean, default `false`: the tones the other way round, for L-D), `level_db` (−40…0 dBFS, default −10), optional `text` | `waiting`; the server keys Olivia 8/250 through the limiter, only within the lease: blocks of 2.048 s with 3 characters (a new line as CR LF), and empty ones while nothing waits, until `olivia_end`. Browser only (`forbidden` otherwise); `tx_busy` (FT8/FT4, RTTY, PSK, Olivia or SSTV already playing), `invalid_value` (decisions.md D78) |
| `olivia_text` | `lease`, `text` (printable ASCII and new lines) | `waiting`; as `psk_text`; after `olivia_end` the text is added until the last block is out |
| `olivia_end` | `lease` | `waiting`; what waits is sent to the end of its block, then `olivia_done` (the page then releases the lease). A released or ended lease stops the sound at once and drops what waits |
| `sstv_start` | `lease` (this browser's), `picture` (the id from `POST /api/sstv/picture`, used once), `level_db` (−40…0 dBFS, default −10) | `mode`, `duration_s`; the server sends the picture (VIS header and lines, 1100–2300 Hz) through the limiter, only within the lease, with `sstv_sent` about once a second, then `sstv_done` (the page then releases the lease); a released or ended lease stops it at once. Browser only (`forbidden` otherwise); `power_too_high` (the radio set above the installation's limit, `safety.max_rf_power_w`, or 20 W without one; decisions.md D66), `too_soon` with `wait_s` (the next picture at the earliest 2 minutes plus the last one's length after its end), `tx_busy` (FT8/FT4, RTTY, PSK, Olivia or SSTV already playing), `invalid_value` |
| `tx_unlock` | — | `was_locked` |
| `get_tx_output` | — | `db` (the sound card's output level now, or `null` if `amixer` did not answer), `min_db`, `max_db`; `audio_unavailable` without a card for the radio |
| `set_tx_output` | `db` | the level the card then has (`db`, `min_db`, `max_db`), kept on the server and set again whenever the card opens; allowed while transmitting (it drives the radio after the limiter: tuned watching the ALC); a `tx_output` event (`db`) goes to every page |
| `server_restart` | — | `restart_in_s`; then the server ends every session (a transmission would end as `server_shutdown`) and exits with status 75, and systemd starts it again (`Restart=on-failure`). Refused with `tx_busy` while a lease is active or the radio transmits. The page's "restart server" button in the resources window |
| `port_open` | — | `port` |
| `radio_resume` | — | — ; the radio is on: ask it again after `radio_silent` (D74) |
| `iq_record` | `seconds` (0 < s ≤ 30) | `path`, `sample_rate`, `sample_bits`; records raw I/Q to a WAV file on the server (measurement tool, `AGENTS.md` section 8) |
| `waterfall_calibration_measure` | — | after about 10 s `correction_hz` (to add to `[iq.center_offset_hz]`), `in_use_hz` (the one in use, or `null`), `tone_hz` (the carrier in the audio), `spread_hz`; changes nothing. Needs one steady carrier heard in USB/LSB/U-D/L-D; `calibration_failed` with the reason otherwise, also when the radio is retuned or transmits meanwhile (D76). A page's other requests do not wait for it |
| `waterfall_calibration_set` | `correction_hz` (-100 to 100, or `null`: none) | `correction_hz`; applies at once to the lines' centre frequency and is kept on the server |

Mode codes and the set of modes the G90 accepts are UNVERIFIED (AGENTS.md
section 8). Changing frequency or mode during a transmission is refused
(`tx_active`).

`set_frequency` requests are coalesced: one CAT command is sent at a time, and
requests arriving meanwhile are replaced by the newest one, which is always
sent. Every request is answered with the outcome of the command that carried
its value or a newer one.

## Transmit lease

- **The radio is held while a transmission starts** (AGENTS.md rule 17, code
  review 2026-11-10): from the check of the frequency and mode in `tx_request`
  until after the lease is granted — and for `atu_tune` from its reading of the
  frequency to the guard's start of the tuning — `set_frequency`, `set_mode`,
  `set_vfo` and `set_split` are answered `tx_busy` ("held for a moment").
  Those already under way when it starts (from another page, the CLI, or the
  restore after login) reach the radio first: the check waits for them, at
  most 5 s, then answers `tx_busy` ("the radio is being retuned"). A request
  from a page that is closing is answered `unknown_lease`. After
  the grant the server reads the transmit frequency and mode once more (the
  guard refuses every change from then on); a browser's lease that is outside
  the band, not in U-D/L-D, or whose radio cannot be read at that moment is
  ended at once and the request answered with the refusal.

- `tx_request` is granted to at most one client at a time. The `lease` is a
  server token; the guard's own lease id is never exposed.
- On `backend = "hardware"`, `tx_request` requires `dummy_load_confirmed: true`
  (the CLI test, decisions.md D15) or `antenna_confirmed: true`, and the guard
  additionally requires `safety.allow_transmit = true`. From the CLI,
  `antenna_confirmed` without a dummy load is the PTT test on the antenna
  (D56): refused unless the radio is in SSB (`not_data_mode`), the whole signal
  (3 kHz) lies in a band all three ITU regions have (`out_of_band`) and the set
  power is at most 1 W (`power_too_high`); checked before the guard grants the
  lease and again right after, like a browser's request.
- **Split** (measured 2026-11-08): the G90 then transmits on the
  unselected VFO, in that VFO's mode. Before every `tx_request` the server
  reads split from the radio (never from its cache); in split it takes the
  transmit frequency from `25 01` and the mode from `26 01`. That frequency
  goes to the TX log (AGENTS.md rule 7), and a browser is refused with
  `not_data_mode` unless the transmit VFO is in U-D/L-D. A failed read refuses
  a browser's request.
- The client must send `tx_renew` at least every `lease_renew_interval_s`. The
  server renews at the guard **only** when it receives a renewal from the
  client that owns the lease (AGENTS.md rule 5).
- A client that stays connected but stops renewing loses the transmission after
  `lease_timeout_s` (the server and the guard each enforce this independently).
- A client that disconnects loses the transmission immediately.
- The transmission never lasts longer than `hard_limit_s`; then transmit is
  locked until `tx_unlock`.

## Events

| Event | Fields | Sent to |
|---|---|---|
| `tx_ended` | `lease`, `reason`, `message` (only with `power_too_high`: text for the operator) | the owner of the transmission |
| `ft8_sent` | `lease`, `start_ms` | the owner, when the whole FT8/FT4 signal has been played (the page then releases the lease) |
| `js8_sent` | `lease`, `start_ms` | the owner, when the whole JS8 signal of a period has been played (the page then releases the lease) |
| `js8_mailbox_changed` | — | every logged-in page, after a change of the JS8 mailbox |
| `emcomm_changed` | — | every logged-in page, after a change of the EmComm message log |
| `emcomm_frequencies_changed` | — | all clients, after the administrator changed the station's emergency frequencies |
| `js8_keys_changed` | `js8` (as in `status`) | all clients, after the administrator changed JS8 relay |
| `rtty_sent` | `lease`, `sent` (characters of the text keyed out so far), `waiting` | the owner, whenever another RTTY character is out |
| `rtty_done` | `lease`, `sent` | the owner, when the RTTY transmission ended as asked by `rtty_end` |
| `psk_sent` | `lease`, `sent` (characters of the text keyed out so far), `waiting` | the owner, whenever another PSK character is out |
| `psk_done` | `lease`, `sent` | the owner, when the PSK transmission ended as asked by `psk_end` |
| `olivia_sent` | `lease`, `sent` (characters of the text keyed out so far), `waiting` | the owner, whenever another block of Olivia is out |
| `olivia_done` | `lease`, `sent` | the owner, when the Olivia transmission ended as asked by `olivia_end` |
| `sstv_sent` | `lease`, `seconds` | the owner, about once a second while an SSTV picture goes out |
| `sstv_done` | `lease` | the owner, when the whole SSTV picture went out |
| `port_lost` | `message` | all clients |
| `radio_silent` | `silent`: `true` when the radio left five questions in a row unanswered and is not asked any more (D74), `false` after `radio_resume` | all clients |
| `line_fault` | `message` | all clients |
| `atu_tune_end` | `reason`, `duration_s`, `emitted` | all clients; an antenna tuning ended for the guard. The page warns in red when `emitted` is false with `reason` `meter_zero`: the radio did not tune (owner's decision 2026-11-14) |
| `atu_tune_overrun` | `message` | all clients; transmit locked until `tx_unlock` |
| `guard_disconnected` | — | all clients |
| `guard_connected` | — | all clients |
| `radio_atu` | `on` | all clients; when the antenna tuner is switched (read every 1 s while a browser watches) |
| `radio_front_end` | `front_end` | all clients; when the preamplifier/attenuator state changes (read every 1 s while a browser watches) |
| `radio_agc` | `agc` | all clients; when the AGC setting changes (read every 1 s while a browser watches) |
| `radio_alc` | `level`, `display` (as in `get_alc`) | all clients; when the level changes (read every 0.5 s with the VFO while a browser watches, only during a transmission — ours or seen on the power meter) |
| `radio_s_meter` | `level`, `db`, `text` (as in `get_s_meter`) | all clients; when the level changes (read every 0.5 s with the VFO while a browser watches, not during a transmission) |
| `radio_vfo` | `vfo`, `other_hz`, `split` (as in `get_vfo`) | all clients; when one changes (the VFOs every 0.5 s, split every 1 s while a browser watches, and before every transmission) |
| `radio_rf_gain` | `rf_gain` | all clients; when the RF gain changes (read every 1 s while a browser watches) |
| `speaker_mute` | `speaker_muted` | all clients, after the muting of the radio's speaker was changed |
| `radio_nb` | `nb_on`, `nb_level` | all clients; when the noise blanker state or level changes (read every 1 s while a browser watches) |
| `radio_power` | `value`, `watts`, `above`, `setting`, `setting_watts`, `swr_level` (as in `get_power_meter`), `swr_high` (two readings in a row at the end of the SWR scale while emitting — SWR about 2 or more; kept until a later transmission shows less; also logged as `high_swr`) | all clients; when the meter level or the power setting changes (both read every 1 s) |
| `radio_transmitting` | `active` (a lease is active or the power meter shows output), `leased` (a transmission through this server is active) | all clients; when a lease starts or ends, when the radio's power meter starts showing output, and 3 s after it stops (decisions.md D33, informational only); `active` without `leased` is also logged as `tx_without_lease`; output within 2 s after this server's lease ends counts as that lease's (the meter lags) |
| `radio_tx_suspected` | `active` | all clients; when the S-meter, read every 0.5 s while a browser watches and this server does not transmit, falls from S1 or more to 242 (below its scale) on the same frequency and stays there 1 s — the G90 mutes it while transmitting, also without output (measured 2026-11-08) — and when that ends. Informational: a removed antenna, the RF gain turned down or a quiet band look the same, so the page says "very low signal" with the possible causes |
| `radio_state` | `hz`, `mode`, `passband_hz` (configured `[low, high]` Hz around the dial for the mode, or `null`) | all clients; when the known frequency or mode changes (CAT requests, and every 0.5 s while a browser is connected, with or without the waterfall) |

`reason` is one of the guard's reasons (`released`, `lease_expired`,
`hard_limit`, `port_lost`, `line_mismatch`, `shutdown`, `error`, …) or a
server reason: `client_silent`, `guard_disconnected`, `server_shutdown`,
`power_too_high` (the power was turned up on the radio above `safety.max_rf_power_w` during a browser's transmission, D44),
`ft8_playback_failed`, `js8_playback_failed`, `rtty_playback_failed`, `psk_playback_failed`, `olivia_playback_failed` and `sstv_playback_failed` (the signal could not be made or played to the end, e.g. the card took no audio for a second) and `audio_unavailable` (the sound card did not open for a browser's lease).

## Error codes

Server codes: `bad_request`, `unsupported_version`, `unknown_type`,
`out_of_band` (a browser's signal would leave the bands of its account's ITU
region, or the region is unknown, D54),
`invalid_value`, `guard_unavailable`, `dummy_load_required`, `unknown_lease`,
`tx_busy`, `clock_not_synchronized`, `too_late`, `too_soon` (SSTV, D66; an automatic JS8 heartbeat, D68), `rf_power_disabled`, `rf_power_mismatch`, `atu_mismatch`, `front_end_mismatch`, `nb_mismatch`, `rf_gain_mismatch`, `vfo_mismatch`, `radio_timeout`, `radio_silent` (not asked until `radio_resume`; also refuses `tx_request` and `atu_tune`, D74), `radio_rejected` (radio answered NG),
`radio_bad_reply`, `not_data_mode` (the radio is not in a mode this transmission may use), `power_too_high`
(the radio is set above `safety.max_rf_power_w`: a browser's `tx_request` and any `atu_tune`, D44; SSTV, D66; the CLI's test on the antenna, D56), `calibration_failed` (D76), `config_changing` (a new `config.toml` is being applied, D72),
`audio_unavailable`, `audio_busy`, `forbidden` (the client lacks the permission the request
needs; also a page's `tx_request`, `tx_renew` or `atu_tune` once its login
session has ended, after which the server closes the page), `internal_error`
(the server failed on this request; the cause is in its log, and the
connection keeps working), `iq_unavailable` (no `[iq]` section, the I/Q input is not running, or a
recording is already in progress), `accounts_unavailable` (account requests from the CLI
while the server runs without the web server, so without accounts), `unknown_message`
(no JS8 mailbox message of this account or the station, or no EmComm message, with this id), `unknown_station`
(no such station checked in to the net). Guard codes are passed through unchanged (`tx_locked`,
`tx_blocked`, `tx_active`, `port_unavailable`, `tx_log_failed`, …; see
[guard-protocol.md](guard-protocol.md)).

## Permissions

Every request type needs one permission (AGENTS.md rule 16; `REQUEST_PERMISSIONS`
in `server/protocol.py`); a request without it is answered with `forbidden`:

| Permission | Requests |
|---|---|
| `receive` | `status`, `get_frequency`, `get_mode`, `get_bandplan`, `get_power_meter`, `get_af`, `get_speaker_mute`, `get_atu`, `get_front_end`, `get_agc`, `get_nb`, `get_rf_gain`, `get_s_meter`, `get_alc`, `get_vfo`, `get_tx_output`, `cluster_subscribe`, `cluster_unsubscribe`, `cluster_query_solar`, `js8_mailbox_list`, `js8_mailbox_add`, `js8_mailbox_read`, `js8_mailbox_delete`, `emcomm_frequencies`, `waterfall_subscribe`, `waterfall_unsubscribe`, `audio_subscribe`, `audio_unsubscribe`, `audio_gaps`, `system_subscribe`, `system_unsubscribe` |
| `control` | `set_frequency`, `set_mode`, `set_af`, `set_speaker_mute`, `set_atu`, `set_front_end`, `set_agc`, `set_nb`, `set_rf_gain`, `set_rf_power`, `set_vfo`, `set_split`, `radio_resume` |
| `accounts` | `account_list`, `account_password`, `account_delete`, `account_locator` (CLI only, D48) |
| `log` | `log_list`, `log_worked`, `log_add`, `log_update`, `log_delete` (an account's own log, D50); `emcomm_list`, `emcomm_get`, `emcomm_add`, `emcomm_update`, `emcomm_mark`, `emcomm_delete`, `emcomm_stations`, `emcomm_station_in`, `emcomm_station_heard`, `emcomm_station_out`, `emcomm_station_remove`, `emcomm_hand_over` (the station's EmComm log, D69) |
| `tune` | `atu_tune` (an antenna tuning transmits a short carrier, decisions.md D43) |
| `transmit` | `tx_request`, `tx_renew`, `tx_release`, `ft8_transmit`, `js8_transmit`, `js8_mailbox_delivered`, `rtty_start`, `rtty_text`, `rtty_end`, `psk_start`, `psk_text`, `psk_end`, `olivia_start`, `olivia_text`, `olivia_end`, `sstv_start`, `tx_buffer`, `tx_unlock`, `port_open`, `set_tx_output` |
| `admin` | `server_restart`, `iq_record` (fills the disk), `waterfall_calibration_measure`, `waterfall_calibration_set` (one scale for the station, D76), `log_subscribe`, `log_unsubscribe` (the server's log shows logins), `cluster_config`, `cluster_set` (which DX cluster, and with which callsign), `js8_relay_set` (relay for the whole station), `emcomm_frequency_add`, `emcomm_frequency_delete` (the station's emergency frequencies, D69) — the administrator, i.e. the first account, and the CLI |

Clients of the Unix socket (members of group `remoteg90ctl`) have every
permission, `accounts` included (decisions.md D24.11). A browser has none until
it logs in to an account, then `receive`, `control`, `tune`, `transmit` and
`log`, and `admin` for the administrator (D48, "Accounts and login" below). Each session carries a client context
(`kind`, session id, uid/pid of the CLI process, the account, permissions); the
account goes into the TX log's `source`.

## I/Q input (`status.iq`)

`source`, `running`, `error` (why it is not running, or `null`), `sample_rate`,
`sample_bits`, `fft_size`, `line_rate`, `lines` (waterfall lines computed so
far), `idle` (`true` while no browser watches the waterfall: the spectrum is
then not computed, to save CPU), `level_dbfs` (mean power of the last block,
after correction; while idle straight from the card),
`overruns` (card overflows), `dropped_blocks` (blocks dropped because the
server fell behind), `center_offset_hz` and `calibrated` (`false` until the
centre offset has been measured and configured), `correction_hz` (the
correction measured with "calibrate", D76, or `null`). A source that cannot be
opened, or stops delivering, is retried every 5 s; the page shows `error` over
the waterfall and asks for `status` again until lines come.

With `[iq] source = "none"` there is no I/Q input and no waterfall
(`waterfall_subscribe` answers `iq_unavailable`); `status.iq` is then only
`source` (`"none"`), `running` (`false`), `error` (`null`), `sample_rate` and
`passband_hz`, and the page shows the frequency scale alone, `sample_rate` wide.
Without an `[iq]` section `status.iq` is `null` and the page does the same,
96 kHz wide.

## Browsers (HTTP and WebSocket)

`GET /` serves the page, `/static/` its files, `/ws` is the WebSocket.

**Same origin only (decisions.md D34).** Every request must carry a `Host` that
addresses this server (`127.0.0.1:PORT`, `[::1]:PORT` or `localhost:PORT` for a
port in `server.listen`); a request with an `Origin` must carry exactly
`http://<that host>`; a WebSocket without `Origin` is refused. Refusals answer
`403` and are logged (`web_request_refused`). Any page open in the browser could
otherwise open `ws://127.0.0.1:…`, and a foreign `Host` is the mark of DNS
rebinding.
Under an HTTPS proxy on loopback (`tailscale serve`, decisions.md D38) the names
in `server.allowed_hosts` are accepted as `Host`, only with an `https://` `Origin`
and only with Tailscale's identity header `Tailscale-User-Login` (decisions.md
D57): `tailscale serve` adds it for tailnet users and removes a client's copy,
while Tailscale Funnel serves the same name to the internet without it. Without
it the answer is `403` (`web_request_refused`, `reason="no Tailscale identity"`)
unless `server.require_tailnet_identity = false`. A request with
`X-Forwarded-Host` (set by `tailscale serve` on everything it proxies, while the
client's `Host` passes unchanged) is a proxied one: under a loopback `Host` it is
refused (`reason="proxied request without the tailnet name"`), and it needs the
identity like the tailnet name. A request with `Tailscale-Funnel-Request` is
always refused.

**Permissions.** A page opens its WebSocket only with a login session and has
the permissions of its account ("Permissions" above); it transmits only within
a lease of its own.

**Text messages** on `/ws` are the requests, responses and events of this
protocol, as JSON (one message per WebSocket frame). These requests exist only
here:

| Type | Fields | Response fields |
|---|---|---|
| `waterfall_subscribe` | `bins`: power of two from 256 to `iq.fft_size`; optional `speed`: `fast` (default), `medium`, `slow`, `slower` or `slowest`; optional `level_step`: 1 (default), 2, 3, 4, 6, 8, 12, 16 or 24; optional `pause_tx`: `true` sends no lines while a lease is held or an antenna tuning lasts (default `false`); optional `acks`: `true` when the page acknowledges the lines (frame `0x06`, below; default `false`) | `bins`, `speed`, `level_step`, `pause_tx`, `acks`, `line_rate` (lines per second at most; fewer on a slow link with `acks`); binary waterfall frames follow |
| `audio_subscribe` | `codec` (`opus` or `raw`), `bitrate` (8, 16, 24, 32 or 48 kbit/s for Opus), optional `complexity` (the Opus encoder's 0-10, default 10: lower costs the server less CPU), optional `frames`: 1 (default) or 3 audio frames per message (bundles, below) | `codec`, `bitrate`, `sample_rate` (48000), `frames`; WebSocket only; one listener for the whole server, a second gets `audio_busy` |
| `audio_unsubscribe` | — | — |
| `tx_buffer` | `start_ms`, `max_ms`: integers, 0 ≤ `start_ms` ≤ `max_ms` ≤ 500 | `start_ms`, `max_ms`; needs `transmit`. The margin of this page's voice before it goes to the radio, from its next voice lease on: it starts at `start_ms` and grows by 20 ms after each gap up to `max_ms`. It shrinks again by 20 ms for every minute without a gap, transmitting or not. Without it: 160 ms up to `[audio] tx_jitter_ms` |
| `audio_gaps` | `gaps` (1-1000), `silent_ms` (0-600000: the gaps together), `longest_ms` (0 to `silent_ms`), `buffer_ms` (0-2000: the playback buffer's target), `delay_ms` (-60000 to 60000, or null: the whole delay to the speaker) | `logged`: false when the page's last report was logged less than 5 s ago; the server writes `rx_audio_gap` to its log with the account and the waterfall's speed (`off` without one) |
| `waterfall_unsubscribe` | — | — |
| `system_subscribe` | — | `interval_s`; `system_stats` events follow, the first at once |
| `system_unsubscribe` | — | — |
| `log_subscribe` | — | (permission `admin`) `lines`: the server's last 500 log lines of level INFO and above, oldest first (key=value, as in the journal); then a `log_line` event (`line`) for each new one |
| `log_unsubscribe` | — | — |

## Station log (decisions.md D50)

Each account has its own log; a client without an account (the CLI) gets
`no_log`. The log never talks to the radio. A QSO has `call`, `freq_hz`
(hertz), `mode` (`SSB`, `USB`, `LSB`, `CW`, `AM`, `FM`, `FT8`, `FT4`, `RTTY`, `PSK31`, `PSK63`, `OLIVIA 8/250`,
`SSTV`, `JS8`),
`rst_sent`, `rst_rcvd`, `name`, `qth`, `gridsquare`, `comment`, and `qso_date`
(`YYYYMMDD`) and `time_on` (`HHMM[SS]`), both UTC and set to the moment of
saving when left out; the server adds `id`, `band` and `dupe` (same call, band
and mode on the same UTC day).

| Request | Fields | Answer |
|---|---|---|
| `log_list` | `search` (part of a call), `limit` (≤ 500) | `qsos` (newest first), `total` |
| `log_worked` | `call` | `worked`: the last five QSOs with it |
| `log_add` | the QSO fields | `qso` |
| `log_update` | `qso_id` and the QSO fields | `qso` |
| `log_delete` | `qso_id` | — (`unknown_qso` if not in this log) |

After a change the account's pages get a `log_changed` event. ADIF over HTTP,
with the session cookie: `GET /api/logbook.adi` (ADIF 3.1.5, with
`STATION_CALLSIGN` and `MY_GRIDSQUARE` from the account) and
`POST /api/logbook/import` (the file as the body, ≤ 5 MB) → `added`,
`skipped` (already in the log), `failed` (not readable). It is written in
parts: an import that breaks off leaves the QSOs added so far.

## JS8 mailbox (decisions.md D68)

The page decodes; the server keeps the messages (SQLite in the state
directory) and transmits nothing for the mailbox. A message: `id`, `kind`
(`inbox`: to this account's callsign or a group it chose, kept on the
account; `store`: left here for another station or a group, kept for the
whole station), `from_call`, `to_call`, `text`, `received`, `read`,
`delivered` (UTC seconds or `null`), `delivered_to` (a group's message: the
stations it was handed out to, each once).
A client without an account (the CLI) gets `no_log`.

| Request | Fields | Answer |
|---|---|---|
| `js8_mailbox_list` | — | `messages`: the account's inbox and the station's store, newest first; a stored message not handed out goes after 7 days |
| `js8_mailbox_add` | `kind`, `from`, `to`, `text` (1–500 characters, ASCII 32–126) | `message`; the same message within an hour is kept once; `inbox` only to the account's own callsign or a group (`invalid_value`), `store` only with `[js8] mailbox` (`forbidden`); `mailbox_full` at 500 messages |
| `js8_mailbox_read` | `message_id` | `message` |
| `js8_mailbox_delivered` | `message_id` (a stored message), `to` (the station it went to) | `message`, marked handed out; a group's message gets `to` in `delivered_to` and stays for the other stations; `invalid_value` when a station's message is not for `to` |
| `js8_mailbox_delete` | `message_id` | — (`unknown_message` if not this account's or the station's) |

After a change every logged-in page gets a `js8_mailbox_changed` event.

`js8_relay_set` (`relay`: `off`, `ask` or `auto`; administrator only) sets
relay for the whole station, kept in the state directory; `forbidden` above
the `[js8] relay` key; answers `js8` as in `status`.

## EmComm message log (decisions.md D69)

One log for the station (SQLite in the state directory), for any logged-in
account; a client without an account (the CLI) gets `no_log`. The log only
keeps and lists: saying that a message was sent keys nothing.

A message: `id`, `direction` (`received` or `sent`), `account` (who made the
entry), `created`, `state`, `versions` (how many), `content` (the latest
version), `words` (of its text), `check_ok` (`null` without a check) and
`last_event`. `emcomm_get`, `emcomm_add`, `emcomm_update` and `emcomm_mark`
also give `history` (every version: `n`, `at`, `account`, `content`) and
`events` (`state`, `at` when it happened, `recorded` when it was written down,
`account`, `station`, `freq_hz`, `mode`, `note`). Times are UTC seconds.

`content`: `form` (`full`, the default; `quick`: number, station, time;
`free`: text only), `template` (`international`, the default, or `polish`),
`exercise` (boolean), `number` (1–99999), `precedence` (`E`, `P` or `R`),
`origin` (a callsign), `check` (0–999), `place` (≤ 60 characters), `time`
(`HHMM` UTC), `date` (`YYYY-MM-DD`), `address` and `signature` (≤ 200), `text`
(≤ 1000). What is left out is empty or `null`. Letters are kept as typed, with
no control characters; only `address`, `text` and `signature` may have new lines.

| Request | Fields | Answer |
|---|---|---|
| `emcomm_list` | `search` (a part of any field or of a station's call), `limit` (≤ 500) | `messages` (newest first), `total`, `now` (the server's clock, UTC seconds), `clock_synchronized` (`null`: not known) |
| `emcomm_get` | `message_id` | `message` |
| `emcomm_add` | `direction`, `content`, `event` (for `received`: `station` it came from, optional `at` or `ago_s` (seconds since it happened: by the server's clock, whatever the page's says), `freq_hz`, `mode`, `note`) | `message`. A message of ours (`sent`) begins as a `draft`: without a number it gets the next one, and its check is counted |
| `emcomm_update` | `message_id`, `content` (whole) | `message`. A draft is changed in place; otherwise the correction is a new version and the earlier ones stay |
| `emcomm_mark` | `message_id`, `state` (ours: `sent`, `interrupted` — a transmission of it was cut —, `confirmed`, `undelivered`; received: `passed_on`, `interrupted`, `delivered`), `event` (as above, all optional), optional `content`: what was sent, when the page sent it | `message`. A draft changed since then keeps `content` as its first version and the change as a later one. The same entry again within 10 s of the time it names is kept once. A draft is first `sent` or `interrupted`, and only when complete (`invalid_value` names what is missing) |
| `emcomm_delete` | `message_id` | —; only a draft (`invalid_value` otherwise) |

`unknown_message`: no such message; `emcomm_full`: 10000 messages in the log, or
100 versions or events of one message. After a change every logged-in page gets
an `emcomm_changed` event. `GET /api/emcomm.txt` and `GET /api/emcomm.csv`
download the whole log (in the CSV one line for each event; a cell that a
spreadsheet would run as a formula gets a `'` in front), then the entries of the
net (in the CSV with `net` as the direction and the kind of entry as the state).

A request is one line of at most 4096 bytes, counted in UTF-8.

**Stations in the net** and the duty (the same permission and database). Each
request answers like `emcomm_stations`: `now` (the server's clock, UTC seconds), `stations` (`call`, `place`, `power`,
`note`, `account`, `checked_in`, `last_contact`, `mode` of the last contact,
`checked_out` or `null`; those checked out are listed for a day) and `duty` (the
latest 20 hand-overs, newest first: `at`, `operator`, `account`, `note`,
`exercise`).

| Request | Fields |
|---|---|
| `emcomm_stations` | — |
| `emcomm_station_in` | `call`, optional `place` (≤ 60 characters), `power` (≤ 40), `note` (≤ 200), `at` or `ago_s`, `freq_hz`, `mode`, `exercise`. A station already in the net: its details change to those given; with the same details it counts as heard |
| `emcomm_station_heard`, `emcomm_station_out` | `call`, optional `freq_hz`, `mode`, `exercise`; `unknown_station` when it is not checked in |
| `emcomm_station_remove` | `call`, optional `exercise`: one typed by mistake leaves the list, its entries stay; `unknown_station` when it is not there |
| `emcomm_hand_over` | `operator` (≤ 40, who takes over), optional `note` (≤ 200), `exercise` |

A message `received`, `sent`, `confirmed` or `passed_on` is also the last contact
of its station when that is in the net. `emcomm_full`: 1000 stations or 20000
entries. After a change every logged-in page gets an `emcomm_stations_changed` event.

**Emergency frequencies** (lists only; "Set radio" on the page is `set_frequency`
and `set_mode`, decisions.md D64 point 12):

| Request | Fields | Answer |
|---|---|---|
| `emcomm_frequencies` | — | `region` (of the account's locator, or `null`), `iaru` (the IARU's emergency centres of activity there, Hz), `span_hz` (how far around them), `source`, `source_date`, `station` (the station's own list: `id`, `freq_hz`, `mode`, `name`, `source`), `station_error` (`null`, or why the list cannot be read; it is then not changed either) |
| `emcomm_frequency_add` | `freq_hz` (500 kHz–30 MHz), `mode` (`SSB`, `CW`, `RTTY`, `PSK`, `JS8`), `name` (≤ 40 characters), `source` (≤ 100, required) | as `emcomm_frequencies`; administrator only; at most 50 |
| `emcomm_frequency_delete` | `frequency_id` | as `emcomm_frequencies`; administrator only |

After a change all clients get an `emcomm_frequencies_changed` event.

## DX cluster (decisions.md D63)

The spots come from the `remoteg90ctl-cluster` process
([cluster-protocol.md](cluster-protocol.md)); the server itself never reaches
the network. A spot has `spotter`, `dx`, `freq_khz`, `comment`, `utc`
(`HHMM`), `locator` (or `null`) and `received_ms`; the server keeps the last
hour, also across restarts (saved every 5 minutes and when the server stops). A spot never tunes the radio by itself: the page tunes with
`set_frequency` and `set_mode`.

| Request | Fields | Answer |
|---|---|---|
| `cluster_subscribe` | — | `spots` (the last hour, oldest first), `status` (`state`, `message`), `solar` (the last WWV/WCY report of the last six hours, kept across restarts, or `null`), `solar_history` (the reports of the last six hours, oldest first); then `cluster_spot` (`spot`), `cluster_status` and `cluster_solar` (`solar`: `kind`, `source`, `hour`, `sfi`, `a`, `k`, `exp_k`, `sa`, `au`, `report_ms`, `received_ms` — the newest by `report_ms`; `history`: as `solar_history`) events |
| `cluster_unsubscribe` | — | — |
| `cluster_query_solar` | — | — (the page asks when its Propagation window opens; the cluster process sends `sh/wwv` and `sh/wcy` at most once an hour for the station; the answers come as `cluster_solar`) |
| `cluster_config` | — | (permission `admin`) `host`, `port`, `call` (all `null` when none is set), `status` |
| `cluster_set` | `host`, `port`, `call`; `host` `null` or empty: none | (permission `admin`) — |

`status.state` is the process's (`off`, `connecting`, `connected`,
`retrying`), or `unavailable` while the server cannot reach the process.

## Accounts and login (decisions.md D48)

A browser logs in to a station account over plain HTTP JSON routes, then opens
`/ws` with the session cookie (`remoteg90ctl_session`; 30 days, `HttpOnly`,
`SameSite=Strict`, `Secure` over HTTPS). `POST` and `DELETE` need our own
`Origin` (D34). Errors: `{"ok": false, "error", "message"}` with an HTTP status; without a
login session 401 `not_logged_in`.

| Route | Body | Answer |
|---|---|---|
| `GET /api/session` | — | `first_account_needed`, `accounts_unusable`, `account` (`callsign`, `locator`, `admin`) or null, `busy` (the callsign with pages open, when it is another account); for the administrator also `busy_since` (UTC seconds since that account's pages are open) and `busy_transmitting` (whether it holds the transmit lease) |
| `POST /api/first-account` | `callsign`, `locator`, `password` | `account`, session cookie; only while there is no account (else 403 `forbidden`) |
| `POST /api/login` | `callsign`, `password` | `account`, session cookie; 401 `login_failed`, 429 `login_throttled` (after 5 failures, up to 60 s), 409 `account_busy` (another account has pages open; not for the administrator, who logs in but whose page does not open until it takes over) |
| `POST /api/take-over` | — | administrator only (403 `forbidden` otherwise): logs out every other account with a session, revokes its sessions and closes its pages (their leases end); the administrator's own sessions stay |
| `POST /api/logout` | — | the session ends, its pages close (and their lease) |
| `POST /api/password` | `old_password`, `new_password` | new session cookie; every other session of the account ends |
| `GET /api/accounts` | — | `accounts` (administrator only) |
| `POST /api/accounts` | `callsign`, `locator`, `password` | `account` (administrator only, 403 `forbidden` otherwise; 409 `account_exists`) |
| `DELETE /api/accounts/{callsign}` | — | deletes it and closes its pages (administrator only; it cannot delete itself) |
| `PUT /api/locator` | `locator`, optional `callsign` (default: the administrator's own) | `callsign`, `locator` as kept: an account's QTH locator, the administrator only (403 otherwise), checked as for a new account; 409 `account_busy` while that account transmits, `unknown_account` (D54) |
| `GET /api/config` | — | `text`, `path`, `helper` (whether the installation can replace the file); administrator only (D72) |
| `POST /api/config` | `text` (at most 64 KiB) | `sha256`; checked by the rules of the start (400 `invalid_value` with `problems`), refused while transmitting (409 `tx_busy`) or without the helper (503 `config_unavailable`); staged for `remoteg90ctl-config.service`; `tx_request` and `atu_tune` then answer `config_changing` until the restart (at most 90 s); administrator only |
| `GET /api/config/result` | — | `result`: the helper's last outcome (`status`, `sha256`, `message`, `problems`, `backup`, `at`) or null; `changing`; administrator only |
| `GET /api/settings` | — | `page`: the page's own settings kept on the account (string keys and values) |
| `POST /api/sstv/picture?mode=…` | the picture as the body: raw RGB, 3 bytes a pixel, row by row; 320×256 for `Martin 1`, `Martin 2`, `Scottie 1` and `Scottie 2`, 320×240 for `Robot 36` | `picture` (its id, for `sstv_start`), `mode`; the account's last picture only (D66). 409 `account_busy` while another account uses the station |
| `PUT /api/settings` | `page` (strings, 32 KiB): added to the settings kept, a key sent replacing the kept one; at most 200 in all | — |

**Radio settings on the account.** While an account has pages open, the server
saves its radio settings every 30 s when they changed, and when its last page
closes (VFO, frequency, mode,
split, PRE/ATT, AGC, NB, RF gain, ATU, power in whole watts). When the
account's first page opens, they are set again through the ordinary requests
of that page — with its permissions, refused during a transmission, the power
never above `safety.max_rf_power_w` — and the page gets a
`radio_settings_restored` event (`failed`: the steps that did not work).
Nothing is saved before the restore ends, so logging in does not overwrite them.

`/ws` without a valid session is refused with 401, and with 409 while another
account has pages open. A logged-in page gets `receive`, `control`, `tune`,
`transmit` and `log`, the administrator's also `admin`. Open pages are checked against their session every 30 s; an ended
session closes them, which ends their transmit lease (AGENTS.md rule 16).

The CLI (Unix socket) manages accounts with the `accounts` permission, which
browsers never have:

| Request | Fields | Answer |
|---|---|---|
| `account_list` | — | `accounts`, `broken` (why the accounts file is unusable, or null) |
| `account_password` | `callsign`, `password` | — (every session of the account ends) |
| `account_delete` | `callsign` | — (not the administrator) |
| `account_locator` | `callsign`, `locator` | `locator` as kept (its ITU region follows; `account_busy` while it transmits, D54) |

**System log window.** The server keeps its last 500 log lines of level INFO
and above in memory (`server/logbuffer.py`; DEBUG lines with every CI-V frame
stay out) and sends new ones only to browsers with the window open. Permission:
`admin` (only the administrator's account; AGENTS.md rule 16, D48).

**Resource window.** While a browser is subscribed, the server reads `/proc`
every `interval_s` (2 s) and sends it a `system_stats` event; nothing is read
while no browser is subscribed, and a closed connection ends the subscription.
Reading only — no process is signalled or changed.

| Field | Content |
|---|---|
| `processes` | list of `{name, pid, cpu_percent, rss_bytes, threads, error}` for `server` and `guard`, and `tailscaled` while Tailscale's daemon runs (found by name in `/proc`); `cpu_percent` is the share of **one** core since the previous event (`null` in the first event), `rss_bytes` the resident memory; `error` is `"not connected"` (guard pid unknown) or `"cannot read /proc"`, and the other values are then `null`. The guard's pid comes from the credentials of the server's guard connection (`SO_PEERCRED`) |
| `system` | `{cpu_percent, cpus, load, mem_total_bytes, mem_available_bytes, disk, clock_synchronized, cpu_temperature}` for the whole machine (`cpu_percent` over all cores, `null` in the first event; `load` = 1, 5, 15 min load average; `disk` = `{path, free_bytes, total_bytes}` of the file system holding the server's state directory; `clock_synchronized` as in `status.audio`; `cpu_temperature` = `{celsius, source}` from the CPU's thermal zone — `x86_pkg_temp`, `cpu-thermal` and similar — or the `coretemp` sensor, `null` without one), or `null` if unreadable |

**Binary frames**, version 1, little-endian, one per waterfall line:

| Offset | Type | Field |
|---|---|---|
| 0 | u8 | frame type, `0x01` = waterfall line |
| 1 | u8 | flags: bit 0 = centre frequency calibrated (offset known for the mode); bit 1 = blanked (taken while the radio transmits or just after, not a receive line) |
| 2 | u16 | number of bins `n` |
| 4 | u32 | line sequence number |
| 8 | f64 | centre frequency in Hz (CAT frequency + `iq.center_offset_hz` of the mode + the calibration, D76), NaN if unknown |
| 16 | f32 | span in Hz (the sample rate) |
| 20 | f32 | dB value of byte 0 |
| 24 | f32 | dB value of byte 255 |
| 28 | u8[n] | bins from the lowest to the highest frequency |

Blanked lines are still sent; the page draws them dimmed and leaves them out of
its automatic levels.

Bins are merged by their maximum when fewer are requested than the FFT has, so
narrow carriers stay visible.

`level_step` rounds the level bytes to multiples of it (the top one stays 255),
so a step is 0.47 dB times `level_step`: the frame format is the same, and the
WebSocket compression makes a coarser line smaller.

`speed` sets how many consecutive lines become one sent line: `fast` every line
(`iq.line_rate` per second), `medium` 2, `slow` 4, `slower` 10, `slowest` 20
(the page shows them as lines per second). Merged lines take the
maximum of each bin over the merged lines, so a short signal is not lost; a
merged line is blanked when any of its lines was, and carries the sequence
number and centre frequency of its last line. Sending `waterfall_subscribe`
again replaces the subscription (e.g. to change the speed); `waterfall_unsubscribe`
stops the lines altogether (the page's "off" speed, to save the link). A client that does not keep up loses lines: each
has a queue of a few lines and the oldest is dropped when it is full.

**Acknowledged lines** (`acks`). Everything goes over one connection in order,
and what the server hands over may wait a long time in the kernel or in
tailscaled: on a link too slow for the waterfall the audio and the answers, the
one to `tx_request` too, waited behind the lines. The page acknowledges the
lines it got, at most ten times a second, for the newest one (the older ones
are then there as well):

| Offset | Type | Field |
|---|---|---|
| 0 | u8 | frame type, `0x06` = line acknowledgement (browser to server) |
| 1 | u8 | 0 |
| 2 | u16 | ms since that line came (up to 65535), left out of its delay |
| 4 | u32 | sequence number of the line |

There is no answer. The server keeps so many lines under way that they come at
most about 0.1-0.2 s later than usual, and never more than 40; on a slower link
it sends fewer lines, down to one at a time with a pause between them. Without
`acks` it sends every line at once.



## Receive audio frames

Binary WebSocket messages after `audio_subscribe`, one per 20 ms, 48 kHz mono:

| Offset | Type | Field |
|---|---|---|
| 0 | u8 | frame type, `0x02` = audio |
| 1 | u8 | codec: 0 raw PCM (signed 16-bit little-endian), 1 Opus |
| 2 | u16 | samples in the frame (960) |
| 4 | u32 | sequence number |
| 8 | bytes | payload: 960 samples, or one Opus packet |

Before frame 0 and then every 50 frames (once a second) comes a **clock frame**
(decisions.md D52), 16 bytes:

| Offset | Type | Field |
|---|---|---|
| 0 | u8 | frame type, `0x04` = clock |
| 1 | u8 | flags: bit 0 the server's clock is synchronised (NTP), bit 1 unknown |
| 2 | u16 | 0 |
| 4 | u32 | sequence number of the next audio frame |
| 8 | f64 | UTC time (seconds) of that frame's first sample, by the server's clock |

The time is when the card's block reached the server, less its length, smoothed
over the arrival jitter (the card's own delay is not included). The page cuts
FT8/FT4 cycles out of the audio by it. `status.audio.clock_synchronized` is the
same flag, checked once a minute. It comes from chrony first
(`chronyc -c tracking`): synchronised only while the clock's error bound,
|offset| + root delay / 2 + root dispersion, is at most 0.2 s; without chrony
from `timedatectl`, and without D-Bus from the file systemd-timesyncd creates
after its first synchronisation; `null` when none of them answers.
`ft8_transmit` is refused (`clock_not_synchronized`) unless it is `true`.

With `frames` = 3 the audio and clock frames come in **bundles**, one
message per 3 audio frames (60 ms), in their order; when the audio stops, a
bundle waits at most 0.1 s and goes with what it has:

| Offset | Type | Field |
|---|---|---|
| 0 | u8 | frame type, `0x05` = bundle |
| 1 | u8 | frames in it |
| 2 | u16 | 0 |
| 4 | — | per frame: u16 length, then the frame (audio or clock, as above) |

The listener's queue holds 2 s and drops the oldest frame when full. Errors:
`audio_busy` (another browser listens), `audio_unavailable` (no `[audio]`
section, or no libopus), `invalid_value`.


`system_stats` also carries `network`: bytes of the WebSocket messages **before
their compression** for this
browser (`browser`) and for all browsers since the server started (`server`),
each split into `waterfall`, `audio`, `messages` (sent) and `received`, plus
`connected_s`. `wire` has what the TCP connections really carried, after the
compression, as the kernel counts it (`TCP_INFO`), without TLS and VPN overhead:
`browser` and `server`, each with `sent` (to the browser) and `received`; `null`
where the system does not tell. The page computes rates from consecutive samples.

To an administrator's page `system_stats` also carries `pages`: the browser
pages open now, longest connected first, each with `account`, `browser` (a
short name from its `User-Agent`, e.g. `Chrome, Android`), `connected_s`,
`sent_bytes` and `received_bytes` (as in `wire` when it is known). Other accounts do not get it.


## Voice from the browser

A browser's `tx_request` is also refused with `out_of_band` unless the whole
signal — 3 kHz above (U-D) or below (L-D) the transmit frequency — lies in one
amateur band of the ITU region of its account's locator (D54).
With `safety.max_rf_power_w` set it is refused with `power_too_high` while the
radio is set to more, and with the radio's error (e.g. `radio_timeout`) when the
setting has not been read for 3 s and cannot be read now (D44).
A browser's `tx_request` is answered `audio_unavailable` when the sound card did not open (the lease is not kept: it would key the radio without sound).
`tx_request` takes `antenna_confirmed` (browsers, instead of
`dummy_load_confirmed` on hardware); a browser's request is refused with
`not_data_mode` unless the radio is in U-D or L-D. While it holds the lease
the browser sends binary frames with the receive-audio header and type
`0x03`: codec 0 raw PCM s16le or 1 Opus, 960 samples (20 ms at 48 kHz). The
server plays them, through its limiter, only during that browser's lease;
other frames are dropped. Permission: `transmit` (D48).
