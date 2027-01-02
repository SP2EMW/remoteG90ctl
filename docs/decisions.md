# Design decisions

This file explains **why** remoteG90ctl is built the way [AGENTS.md](../AGENTS.md)
describes. When a situation is not covered by any rule, follow the reasoning
here rather than only the letter of the rules. When a rule and its reasoning
seem to contradict each other, ask the maintainer.

Decisions keep the numbers they had during development, because the code
refers to them (`D24.7`, `D43` …). Numbers that are missing were about project
organisation and are not relevant to users or contributors.

Facts about the radio quoted here were measured on one G90 with firmware 1.81
([g90-measurements.md](g90-measurements.md)).

---

## D8. The PTT guard is a separate process

The safety-critical transmit logic lives in a small separate process, the
**guard**, not in the server. If the server — with audio, numpy, networking and
the UI — hangs or crashes, the guard still releases PTT. What matters is the
**isolation**, not the language: the guard is Python too, but with the standard
library and `pyserial` only (rule 11). No safety path in the guard waits for an
answer from the server; its code is short and fully tested.

## D10. The guard owns the whole serial port

The DE-19 carries CI-V and the PTT line on the same serial port, and only one
process can own the port. Since PTT belongs to the guard, the guard owns the
whole port and the server sends its CI-V frames through it. For the same
reason the project uses its own CI-V layer instead of Hamlib: Hamlib would
have to own the port itself.

## D11. CI-V allowlist, deny by default

The guard forwards only explicitly allowed CI-V commands, judged by addresses,
command and sub-command; it never interprets the data. Blocking "transmit
commands" (a denylist) would need complete knowledge of the G90's commands,
which nobody has; an allowlist is safe with incomplete knowledge. Not
interpreting the data keeps the guard simple. Every new command is a deliberate
allowlist change, with a test.

Gluing a second, forbidden frame behind an allowed one must not work, which is
why a message must be **exactly one valid frame** (rule 3), tested with random
data (`hypothesis`).

## D12. Lease timing: 0.5 s / 2 s / 180 s

The client renews every 0.5 s; 2 s without a renewal releases PTT; a single
transmission ends after 180 s and leaves a lockout that needs an explicit
unlock. Two seconds react quickly to a failure but survive a short network
hiccup over a VPN. The hard limit protects the radio (20 W, it gets hot) and
prevents a "forgotten" transmission; the lockout forces a conscious decision.
The configuration may shorten these values, never lengthen them.

**At the hard limit PTT goes down before anything is written** (owner's
decision 2026-12-28; before, the lockout was saved first). A disk that hangs
would otherwise keep the radio transmitting past the limit, and the watchdog
cannot kill a process stuck in the kernel on a disk operation. The lockout is
not lost: until `lockout.json` holds it, the run marker on the disk says that a
transmission is active or names the lockout, and with either the guard starts
locked. The tests let the guard die before and after every write at the limit.

## D13. The lease chain reaches the end client

The lease is renewed by the end client (browser, CLI) → server → guard. The
server never renews by itself. A closed browser tab, a sleeping phone or a
dropped VPN must end the transmission within 2 s; a server renewing "on behalf
of" its client would keep transmitting. Clients never talk to the guard
directly.

## D14. Devices by stable identifiers

With two USB sound cards the numbering can swap after a reboot. Transmit audio
on the wrong card, or the microphone taken from the I/Q input, is a safety
problem, not just an inconvenience. Devices are therefore named by
`/dev/serial/by-id/...` and stable card names, and a missing or mismatching
device blocks transmitting.

## D15. Simulator first; a double gate for transmitting on hardware

Development and tests run against the simulator; tests never touch a radio.
Hardware needs `radio.backend = "hardware"`; transmitting on hardware
additionally needs `safety.allow_transmit = true`; the CLI transmit test on
hardware needs a flag confirming either a dummy load or, with the limits of
D56 (SSB, at most 1 W), the antenna.

## D20. Our own core, with knowledge and patterns from others

The guard and the server are written for this project. A review of existing
projects found none that combined browser control of the G90, two-way audio, an
I/Q waterfall and transmit protection; none had a PTT guard with a lease and
time limits. Facts measured by other projects are taken as hypotheses
([g90-measurements.md](g90-measurements.md)), and patterns or GPL-compatible
code are reused where they help ([third-party.md](third-party.md)) — never for
the transmit paths.

## D23. No hardware PTT timer; the G90 has no TOT

There is no independent hardware time limit on the PTT line. The G90 has no
transmit time-out (TOT) either: neither the manual nor the menu has one. All
protection against a long transmission is therefore software, with a common
weak point in the USB adapter and the kernel. Rules 12–14 and their tests are
the last line of defence and must not be simplified.

Consequences:
- **PTT over CI-V is not acceptable as the main keying method.** With CI-V the
  radio keeps transmitting until a release command arrives; a dead guard or a
  lost USB link would leave it transmitting forever. Keying a line instead
  means that closing the port (HUPCL, rule 2) drops PTT.
- **Residual risk:** if the guard hangs inside the USB driver in the kernel
  (uninterruptible state), the watchdog cannot kill it, the descriptor stays
  open and HUPCL does not act. Software cannot remove this risk.
- **Port-open pulse (measured):** every open of the port keys the G90 for a
  fraction of a second — the kernel raises RTS in `open()` and the guard can
  lower it only about 1 ms later. Plugging in the cable and booting the
  computer do not key the radio. The risk is accepted: the pulse happens only
  when the guard starts or the port is reopened; start the guard with the
  radio in SSB, on a dummy load or an antenna.

## D24. Guard behaviour in detail

1. **Port loss:** the guard does not reopen the port by itself; only an
   explicit `port_open` does, after which the "port lost" block ends. The first
   open at service start is automatic.
2. **No port at start:** the guard starts (`READY=1`) with TX blocked and a
   reason; otherwise systemd would restart it in a loop.
3. **Simulator:** transmissions are only simulated, whatever `allow_transmit` says.
4. **`ptt_line = "civ"`:** starts with TX blocked (D23).
5. **One source at a time:** a second `tx_request` during a lease is refused,
   also from the same client. A second server connection to the guard is
   refused and logged.
6. **Server ↔ guard connection lost:** PTT is released immediately.
7. **Changing frequency, mode and other radio state during TX is refused**
   (reads are allowed): a band change while transmitting could take the
   signal out of the band and stress the final stage.
8. **Unclean restart during TX** (crash, watchdog kill with an active lease) →
   TX locked until `tx_unlock`. This needs a durable "TX active" record before
   PTT is raised.
9. **TX log:** if the start-of-transmission entry cannot be written, the
   transmission is refused.
10. **Line mismatch after raising PTT** (the read-back does not confirm the
    requested state) → lines lowered, lease ended, treated as a lost port.
11. **`tx_unlock` and `port_open`** need the `transmit` permission.
12. **Network barrier:** there is no `auth.enabled`-style switch; such a
    switch would be a loophole. Only the literal `127.0.0.1` and `[::1]` are
    accepted as listen addresses.

## D25. Hardening after a code review

1. **Another process could key the radio**, because the kernel raises DTR/RTS
   on every open of the tty and pyserial's `exclusive` is only an advisory
   `flock`. Three layers: `TIOCEXCL` after open (blocks others, except root);
   the lines are checked on every loop pass also without a transmission — an
   active line without a lease is lowered at once on the still **open** port
   (closing it would not drop the line while another process holds the
   device), the state becomes `line_fault`, the TX log gets an entry and TX is
   blocked until `port_open`; and the install guide disables ModemManager and
   brltty for the device.
3. **A stop signal while keying:** after PTT has been raised and confirmed
   the guard checks again whether it is stopping and releases at once.
4. **Narrow allowlist entries:** setting the frequency only with exactly 5 data bytes.
5. **A lockout that cannot be saved** is written into the run marker
   (`running.json`, `pending_lockout`), which survives even a clean shutdown,
   so the next start is locked.
6. **CAT:** after a reply time-out, late frames are discarded for a moment, so
   they are not taken as the answer to the next question.

## D26. VOX and the antenna tuner

- **VOX off is a hardware precondition.** With VOX on, sound at the radio's
  audio input becomes a transmission that bypasses the guard, and the G90
  probably cannot report its VOX state over CI-V.
- **The server sends no sound to the radio outside an active lease** — no
  silence, no test tones, no monitoring. Without sound, an accidentally
  enabled VOX cannot key the radio. The playback stream opens with the lease
  and closes with it.
- **Antenna tuning is transmitting** (it sends a carrier), and so is PTT over
  CI-V (`1C 00`); see D43 for the only way tuning is possible.
- [civ-g90.md](civ-g90.md) is the starting point for every allowlist change:
  categories A (read), B (changes state without transmitting), C (transmits)
  and N (not supported). Category C never goes on the allowlist.

## D29. FT8/FT4 built in instead of WSJT-X

The goal is operating from a browser, also from a phone and remotely. WSJT-X
on the server needs a desktop and a remote desktop, and it keys PTT by itself,
which does not fit the lease. Built-in FT8/FT4 gives one interface, and the
server knows exactly when each transmit window starts and ends, so the lease
fits naturally. Cost: QSO sequencing, time keeping and the log are our code.
External digital-mode programs get no access to the radio through the server.

## D30. Own station log; LoTW through TQSL

The log is part of the server: SQLite, ADIF import and export, working without
internet. Signing for LoTW is not reimplemented: ARRL's TQSL will run as a
separate program in a separate service with network access and without access
to the radio; the certificate and its password are available only to that
service. Uploads happen only on the operator's request. The log has no path to
transmitting.

The part about a separate upload service is replaced by D59: TQSL runs on the
operator's computer, not on the server.

**Characters in ADIF** (owner's decision 2026-12-18, data review Z8, Z9): an
`.adi` String holds ASCII 32–126 only, so the export writes letters without
their marks ("Łódź" → "Lodz") and other characters as "?". An import reads
each field as UTF-8, and as CP1250 (which Polish programs wrote) when it is
not UTF-8; field lengths count the file's bytes.

## D31. Duty cycle in the guard

At most **300 s of transmission in any sliding 600 s window** (raised to
**420 s** by D71). The 180 s limit
applies to one transmission, so releasing and immediately requesting again
would bypass it, while the reason for the limit — the radio heating up — is
about the total. With FT8 every window is a separate lease; without a window
limit, 180 s would never trigger. A limit in the server alone would not do:
the guard is the last line of defence (D8).

- When the limit is reached during a transmission, it ends at once
  (`duty_limit`); new requests are refused until the window has room. The
  block clears by itself (the radio cools down); no unlock is needed.
- The history is persistent and atomic like the lockout. An unreadable file
  means a **full window** for 600 s.
- If saving the history fails, new transmissions and tunings are refused until
  a save succeeds, and the file is emptied — an empty file is unreadable, so a
  restart in that state also sees a full window, rather than an old file
  without the latest transmissions. A guard being stopped tries the save once
  more. A file that cannot even be emptied would hide those transmissions, so
  the run marker then carries a lockout (`history_not_saved`) to the next start
  (owner's decision 26 December 2026, from the guard's failure matrix).
- **The history knows its boot** (owner's decision 18 December 2026, after a
  review of the guard). Each interval is stored in wall-clock time and in the
  monotonic clock of the boot that wrote it (`boot_id` from the kernel), with
  its kind: a transmission, a tuning, or a tuning held for its longest end. A
  restart in the same boot uses the monotonic times, so a step of the wall
  clock (chrony correcting it, a wrong clock after a boot without the
  internet) can no longer age the history out of the window; times ahead of
  that boot's clock mean a full window. After a reboot the wall-clock times
  are used, as before, so a clock stepped forward across a reboot can still
  shorten the window: the owner chose not to block transmitting until the
  clock is synchronised, which would also block local use without the
  internet. The file has its own format version (2); version 1 is still read,
  and an older guard reads version 2 as unreadable (a full window once).

## D32. Radio identity check at port open

After every safe port open the guard asks the radio for its identity (`1D 19`;
the G90 answers `1D 19 00 90`) and compares the raw reply with
`radio.identity` from the configuration, which has no default. Until it
matches, transmitting is blocked; CAT keeps working.

Why: the DE-19's `/dev/serial/by-id` name is the same for every CH340 adapter
(it has no serial number). A second such adapter could take the name, and the
guard would key RTS on someone else's device. `19 00` is not enough: it only
returns the CI-V address.

## D33. Detecting transmissions the guard did not key (informational)

The guard only knows about transmissions it keyed. The microphone's PTT, the
TUNE button and VOX key the radio without it. The server reads the radio's
power meter (`15 11`) every second and reports power without a lease from this
server as `tx_without_lease` with a red bar in the browser. A first attempt
that detected transmissions from the I/Q level was withdrawn: band changes and
other level changes caused false alarms, and false alarms teach people to
ignore warnings. The power meter shows real emission (zero with PTT and no
modulation), which is the quantity that matters. This is information only, not
a safety path (D8).

The power meter cannot see a transmission without output (PTT from the
microphone in U-D/L-D, or SSB without speech). While transmitting, the G90's
S-meter reads a constant 242, its below-scale value. When the S-meter falls
from at least S1 to 242 for 1 s while this server is not transmitting, the
browser shows a yellow bar (`radio_tx_suspected`). This is information only,
too: a quiet band, no propagation, a disconnected or untuned antenna or RF gain
turned right down gives the same reading. So the bar says "very low signal" and
lists the possible causes, a transmission among them (owner's decision
2027-01-01; before, "the radio may be transmitting").

## D34. The web server accepts only its own origin

Every HTTP request and WebSocket must carry our own `Host`, and a WebSocket
(and every non-GET request) our own `Origin`. A browser lets any open page
connect to a WebSocket on `127.0.0.1`, and WebSockets are not covered by the
same-origin policy; without this check a page in another tab could retune the
radio or try to transmit. Checking `Host` also defeats DNS rebinding.
Authentication complements this check, it does not replace it.

Every answer also carries a Content Security Policy (front-end review
2026-12-18, D1): scripts, workers, styles and connections only from the server
itself, the one exception being the browser's connection to PSK Reporter's
feed for "Heard by" (D70); pictures and sounds the page makes as `blob:`
URLs; no frames (`frame-ancestors 'none'`), so another site, also another
service on the same machine, cannot cover the page and catch clicks. With
`X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. The page
has nothing inline. A future mistake that inserts HTML could then still not
run a script.

## D35. The I/Q card through ALSA, opened only by the server

The server opens the I/Q sound card directly through ALSA by a stable name set
by a udev rule, never by number, and the card is excluded from PipeWire by a
WirePlumber rule. One owner per device, as with the guard and the port: two
processes fighting over a card give dropouts and unpredictable state.

## D36. TypeScript frontend, compiled JavaScript committed

The frontend is TypeScript without a framework, drawing on canvases. The
compiled JavaScript is committed, so the machine next to the radio needs no
Node.js or build tools; CI checks that it matches the source. `typescript` is a
development dependency only.

## D37. Radio menu items on the allowlist

For the menu command `1A 05` the two item bytes count as part of the
sub-command; the allowlist names items, separately for reading and writing,
and values are not interpreted. Allowing the whole `1A 05` by length would
allow reading and writing any item, including ones whose effect is unknown.
Items that could cause a transmission or disable a protection (VOX, tuning,
SWR threshold, PTT settings) are never writable, and the menu is never scanned
blindly. On the G90 with firmware 1.81 the one item tried (RX filter `00 10`)
is refused by the radio, so no item is currently on the list.

## D38. Remote access through a loopback HTTPS proxy

The server listens on loopback only (rule 15). For remote access a proxy such
as `tailscale serve` publishes the page over HTTPS inside the operator's
private network and forwards to `127.0.0.1`. Host names listed in
`server.allowed_hosts` are accepted only with an `https://` origin. Listening
on `0.0.0.0` was rejected: it would expose the page on every network the
machine joins. Browsers need HTTPS anyway to use the microphone.

## D39. Audio processing in the browser

Filters, notch, noise reduction and the transmit compressor and equaliser run
in the browser: they cost nothing on the small machine next to the radio, each
operator has their own settings, and the G90 does not expose its DSP filters
over CAT. Browser processing is never a safety measure: the server applies its
own level limiter and "audio only during a lease" whatever the client did.

## D40. Waterfall speed for slow links

The waterfall is almost all of the traffic (about 170 kbit/s at 1024 points and
20 lines per second). The browser can choose fewer lines per second, or switch
the waterfall off; the server merges lines by taking the **maximum** of each
point, so a short signal between sent lines is not lost. The spectrum is
computed only while a browser watches it.

## D43. Remote antenna tuning as a guard function

Remote tuning is essential for a remote station, so it is allowed — but only
as the guard function `atu_tune`, never as a forwarded frame. The allowlist
contains only the exact frames for reading the tuner state and switching it
off and on (`1C 01`, `1C 01 00`, `1C 01 01`); `1C 01 02` (start tuning) and
the rest of the `1C` family, including PTT `1C 00`, are rejected.

Tuning cannot be interrupted: on the G90 it lasts about 1–1.5 s with a matched
antenna and about 9 s with a poor one (below), and a stop command during it is
acknowledged and ignored. The guard can therefore only prevent it from
starting. Conditions: its own switch `safety.allow_atu_tune` (independent of
`allow_transmit`), a confirmed radio identity, a safe port, no lockout and no
active lease; the TX log entry is written before the frame is sent. How long a
tuning holds everything else and counts towards the duty cycle is set by the
power meter (next paragraph); the first design, before that measurement,
assumed a fixed 3 s. Browsers need the `tune`
permission, ask for confirmation, and are subject to the band check (D54).


**Tuning until the meter reads zero (13 November 2026).** Measured: with a
poorly matched antenna a tuning lasted about 9 s, found no match (SWR above
3.5) without the display saying so, and the power meter (`15 11`) showed the
carrier — above 2 W whatever the power setting — for the whole tuning and 0
after it; the radio answers CI-V meanwhile. So the guard reads the power meter
replies that pass through it (the server asks every second; the guard sends
nothing itself and takes nothing from the server) and ends a tuning at two
zero readings in a row, not before 3 s. Until then no other transmission
starts and nothing changes the radio. A tuning still going after 30 s (the
radio still emitting, or nobody asking for the meter) is a fault: transmit is
locked until `tx_unlock`, durably. 30 s must fit into the duty cycle before a
tuning starts; the history holds 30 s until the end is seen, then the real
duration (at least 3 s). The 30 s are saved before the frame goes to the radio:
if that save fails, the tuning is refused (rule 4). A guard restart during a
tuning finds those 30 s ending in the future: it counts them in full and blocks
every transmission until their end (the radio may still be tuning), not for a
whole window as for a clock that went back (17 December 2026; found by
ALIGN-Tony in a fork, fixed in our own code). Until that end the guard also
refuses changes of the radio and spaces the next tuning from it, and the TX
log gets the tuning's end; an overrun lockout that cannot be written goes to
the run marker, as for the hard limit; a tuning frame whose write fails counts
as sent (18 December 2026, from a review of the guard). The run marker names
the tuning before its frame goes out, and a tuning that cannot be written there
is refused: when nothing could be written later, the overrun lockout was
forgotten at a restart. A guard that crashed during a tuning and starts only
after its longest end cannot tell whether it ended, so it starts locked, as
when no end is seen for 30 s; within the 30 s it only holds the radio, as
above (26 December 2026, from the guard's failure matrix). The next tuning is allowed 10 s after the end of the
previous one. The server's readings can only shorten the hold, never fake its
end: only frames from the radio count.

**A screen-blanked G90 does not tune (14 November 2026).** It acknowledges the
command and carries the tuning out only when its screen comes on, so the guard
ends the "tuning" at the zero readings with no power seen (`emitted: false`).
The owner chose a warning only, no lockout: the guard sends the end of every
tuning to the server, and the page shows in red that the radio did not tune
and the antenna is not tuned. Screen blanking off is a hardware precondition.
A very short real tuning (under about 0.5 s) can fall between meter readings
and give the same warning.

## D44. Setting the RF power over CAT, limited by the server

`14 0A` with exactly 2 data bytes is on the allowlist and refused during a
transmission. The guard does not read the value (rule 3), so the limit lives
in the server: only 1 W … `safety.max_rf_power_w` is accepted, and without
that key setting the power is disabled — there is no silent default. After
every write the server reads the setting back; on a mismatch the request
fails, and a setting above the limit is lowered to the minimum at once. The
G90 sets whole watts and rounds down, so the server writes the lowest level
for the requested watts and compares watts, not levels.

**The power set on the radio itself** (owner's decision 2026-12-27). The limit
above bounds only what the program sets; the power can also be turned up on the
radio. With `safety.max_rf_power_w` set:

- A browser's `tx_request` and every `atu_tune` are refused
  (`power_too_high`) while the radio is set to more. A tuning is included
  because it cannot be stopped; which power the G90 tunes with has not been
  measured.
- The server reads the setting every second anyway, so a reading at most 3 s
  old counts and PTT is not delayed. An older one, or one above the limit, is
  read once more first.
- A setting that cannot be read is a refusal.
- Turned up above the limit during a browser's transmission, the transmission
  ends at the next reading (`tx_ended`, reason `power_too_high`). Failed
  readings during a transmission do not end it.
- The program only refuses; it does not turn the power down (rule 18).

Without a limit nothing is checked (SSTV has its own check, D66). Not covered:
PTT on the radio's microphone, which the server does not key, the CLI's test
into a dummy load (D15), and the second or two before a change is read. The
CLI's test on the antenna keeps its own limit of 1 W (D56).

**Why:** a remote operator, or one with an amplifier, relies on the limit; a
knob turned at the radio used to bypass it.

## D46. Transmitting from the browser on an antenna

A browser confirms once per page session, in a dialog that names the
frequency and power, that it transmits on the antenna; the CLI test confirms a
dummy load or a low-power antenna test instead (D15, D56). The server accepts voice from the browser only in
U-D/L-D (the G90 takes audio from the DE-19 only in the data modes; in USB it
would transmit its own microphone), and in split checks the transmit VFO.

## D48. Login: station accounts

- **An account is a station:** callsign (also the login), the QTH locator of
  the remote station, a password of at least 10 characters.
- **The first account** is created on the page of a fresh installation and is
  the only one that adds and deletes accounts. Lost access is recovered with
  `remoteg90ctl user passwd` on the server.
- **Permissions:** every account has `receive`, `control`, `tune`, `transmit`
  and `log`; account management over the server protocol is CLI-only. Without
  a session a browser has no permissions at all (rule 16).
- **Sessions:** 30 days, `HttpOnly`, `SameSite=Strict`, `Secure` over HTTPS;
  only a SHA-256 hash of the token is stored. Logging out, a new password or a
  deleted account ends the sessions and closes the account's pages — and with
  them the transmit lease.
- **One account at a time** may have pages open (one radio, one operator);
  the same account may have several pages.
- **The administrator** is the first account. It also has `admin` (the
  "restart server" button; the server only, refused while transmitting), and
  since a security review on 14.11.2026 the "System log" window (the server's
  log shows who logged in and when) and I/Q recording (it fills the disk).
  Without a session, `/api/session` says only "another account". It
  **may take the station over**: while another account works, the
  administrator can log in but its page does not open; it shows who uses the
  station, since when and whether it transmits, with "Close …'s page and take
  over" and "Wait". Only that button (after a confirmation) closes the other
  account's pages and logs it out (sessions revoked, transmit lease ended);
  the administrator's own sessions on other devices stay. Logging in or a
  page reconnecting by itself throws nobody out. No other account can log the
  administrator out. Why: the owner must be able to get the station back
  remotely without a terminal, and taking over only by a deliberate choice,
  knowing who works and whether they transmit, protects a working operator.
- **Settings on the account:** the radio settings are restored after login
  through the normal requests (permissions, refusal during TX, power not above
  `max_rf_power_w`).
- **Security:** `scrypt` password hashes, growing delays after 5 failed logins,
  `POST` without `Origin` refused (D34), and an unreadable accounts file locks
  the browser out instead of offering a new first account (which would let
  anyone take over the station). Accepted risk: until the first account
  exists, any device that can reach the page can create it.

## D49. Browser audio processing in detail

Two noise reductions written for this project, without extra libraries: an
**LMS** adaptive predictor (no latency, works on CW too) and a **spectral**
one (minimum-statistics noise estimate, Wiener-type gain, one frame ≈ 21 ms of
latency). The receive band-pass follows the passband sliders on the waterfall.
In LSB, USB, L-D and U-D it has steep edges (maintainer's order, 2026-12-31; at
this station voice goes through L-D and U-D): 6 dB down at an edge, some 50 dB
down 100 Hz beyond it, for 11 ms of latency; in the other modes, and in the
microphone's low cut and high cut, 24 dB/octave.
Manual notches are set by clicking the audio spectrum; the automatic notch is
switched off in CW and CW-R. Both notches work in U-D/L-D: at this station
those modes carry voice through the DE-19 (owner's decision); the automatic
notch is held off only while FT8/FT4, JS8, RTTY, PSK or SSTV decodes and while
the CW window is open (owner, 2026-12-30: CW is read in U-D/L-D, where the
notch took it out of what is heard and recorded). The transmit equaliser has 6
bands (100–3200 Hz).
RNNoise was rejected for now (good for speech, harmful to CW and weak signals).

## D50. One station log per account

Each account sees and exports only its own QSOs; ADIF gets `STATION_CALLSIGN`
and `MY_GRIDSQUARE` from the account. A duplicate (same call, band and mode on
the same UTC day) is a warning, not a block; ADIF import skips QSOs already
present. The `log` permission guards the log; tests check that log requests
never send a frame that changes the radio state.

## D51. Recording and automatic calling

A recording of the processed microphone (at most 15 s) lives only in the
browser tab. "Play" plays it locally, without transmitting; the transmit
spectrum shows it greyed out and marked "not sent". "Call" transmits it, waits
5–120 s and repeats: every call is an ordinary transmission with its own
lease, renewed by the page, with all guard limits. Each automatic call needs
its own confirmation and stops on Stop, PTT, a hidden page, a lost connection,
a refusal or an ended lease, and after 2 minutes without operator activity.

## D52. FT8/FT4 reception in the browser

The browser decodes, using `ft8ts` (GPL-3.0, a TypeScript port of the WSJT-X
decoder) in a Web Worker: a small machine next to the radio could not decode a
full band in time. The server adds clock frames to the audio stream (the UTC
time of a sample and whether the clock is synchronised), so the browser cuts
cycles by the server's clock regardless of network delay. Decoding runs on the
audio before any browser processing.

## D53. FT8/FT4 transmission: automation in the browser, signal from the server

The page sequences QSOs like WSJT-X (CQ, answering by clicking a decode,
Tx1–Tx6) because it has the decodes. The **server** generates the signal from
the message text with `ft8lib`: it starts exactly on its synchronised clock and
knows what it transmits, so it can check the message and the tone. Sending
FT8 audio from the browser through the voice path would bypass these checks.

Every window is an ordinary page lease taken about 1.5 s before the cycle and
returned after the `ft8_sent` event. `ft8_transmit` requires the session's
lease, a synchronised clock, a message that encodes completely, the whole
signal within 200–2800 Hz, a level of −40…0 dBFS and a cycle not more than 2 s
late. The audio goes through the same limiter and the same "audio only during
a lease" path as voice. The page stops on Halt TX, voice PTT, a hidden tab, a
lost connection, any refusal, an ended lease, and after **6 minutes** without
operator activity (as WSJT-X's Tx watchdog); enabling transmission needs a
confirmation that names the frequency and power.

**`free TX`** (owner's request 2026-12-17), also in the JS8 window: on a click
the page sets the TX tone to the middle of the widest quiet place in the last
three cycles heard on this frequency (at most 3 minutes old), measured in the
audio the decoder gets. In FT8/FT4 the cycles we transmit in count; when none
of them was heard, the others. It is a button, not an automation: a place quiet
here may be busy at the other station. It transmits nothing, changes no tone
during a transmission, and the server's 200–2800 Hz limit stays.

**`max repeats`** (owner's request 2026-11-15, decided 2026-12-29): after the
same message has gone out this many times in a row (1–20, 6 by default) and
the station has not answered, the page halts transmitting and says why. It does
not go back to calling CQ by itself: what comes next is the operator's choice.
It waits for the decodes of the cycle after the last call, before taking a
lease. Any message from the station to us, or a click on a decode, starts the
count again; a CQ is not counted. It adds to the 6-minute watchdog and does not
replace it.

**A lease says what it is for** (owner's decision 2026-12-18, server review
S9): a browser's `tx_request` names its `purpose`. A `voice` lease takes the
page's audio and none of the server's signals; a `digital` lease takes only
the signals the server makes (FT8/FT4, JS8, RTTY, PSK, SSTV) and drops the page's
audio. Before, a changed client could send a ready-made FT8 signal as voice
in any lease, past the clock, tone and message checks here (the band check
and the limiter still applied).

**Kept by the page, not the server** (server review 2026-12-18, S8): the
operator watchdog (6 minutes, here and for JS8, RTTY, PSK and SSTV) runs in the
page; the server cannot see clicks, so it does not check them. A changed
client of a logged-in account could keep a lease without an operator: the
lease chain (rule 5), the hard limit, the duty cycle, the band check, the
clock and the tone are still enforced by the server and the guard.

"Synchronised clock" means chrony's error bound (|offset| + root delay / 2 +
root dispersion) is at most **0.2 s**; without chrony the operating system's
flag counts. A flag alone was not enough: a laptop's clock once drifted 2.3 s
while it still reported itself synchronised, and every decode showed DT 2.3 s.

## D54. Transmitting only inside the ITU region's amateur bands

A remote transmission is easy to start on a wrong frequency (a click on the
waterfall, a remembered band). The server therefore refuses a browser's
`tx_request` when the **whole signal** — 3 kHz above (U-D) or below (L-D) the
transmit frequency, on the other VFO in split — is not inside one amateur band
of the account's ITU region, and refuses `atu_tune` when the tuning carrier is
outside. No locator or no frequency reading means refusal.

- The region is computed from the account's QTH locator using the ITU lines
  A, B and C (Radio Regulations No. 5.3–5.9) and their exceptions; borders are
  approximate (a 4-character square is 2° × 1°).
- Only the **regional** allocations of Article 5 count, without national
  footnotes: the block may be narrower than a licence, never wider. In Region 1
  this means 160 m is 1810–1850 kHz only.
- The IARU band plans (Region 1 2020, Region 2 2020, Region 3 2024) are
  displayed above the waterfall as a recommendation, not enforced.
- Accepted risk: a locator that does not match the transmitter's location
  gives the region of another place.
- **Changing the locator** (owner, 2026-12-15; changed 2026-12-18 after the
  data review, Z10): **the administrator only**, for any account: in the
  Account window ("QTH locator of an account"), by importing an exported
  settings file of their own, or with `remoteg90ctl user locator CALLSIGN
  LOCATOR` on the server. Another account cannot change its own, and so its
  ITU region; importing a settings file leaves its locator as it is and says
  so. The server checks the locator as when an account is made, refuses it
  while that account transmits (`account_busy`) and logs the change with who
  made it (`account_locator_changed`); the next `tx_request` uses the new
  region.
- **The band check sees where the radio really is** (server review
  2026-12-18, S1, S2). From the check to the guard's grant (or the start of a
  tuning) no change of frequency, mode, VFO or split can start, and those
  already under way (another page of the same account, the CLI, the restore
  after login) reach the radio before it is read; at most 5 s, then the
  request is refused. Before this, such a change could land after the check:
  a tuning, which cannot be stopped, could go out on a frequency outside the
  band, and a lease could key for a moment before the check after the grant
  ended it.

## D78. Olivia 8/250: reception in the browser, transmission from the server

**Decision** (owner, 2027-01-01): Olivia is received in the variant 8/250 (8
tones, 250 Hz, 31.25 symbols a second), heard around 14.071 MHz; after a trial
at the station, the same day, also transmitted, with a list of the usual
frequencies, macros and AFC as in the PSK window. AGENTS.md section 9 excluded it
until now. Other variants need a decision of their own.

- **Decoder in the browser**, on the audio before the browser's processing (as
  D52), at 48 kbit/s. It finds the start of a block by itself. Text comes 3
  characters at a time, every 2 seconds; the first ones of a station after about
  4 seconds, when it is sure where the blocks begin. Noise prints nothing.
- **AFC** as PSK's (D75): on, a station up to 35 Hz off the set tone is found and
  followed; turned off on a station, the tone stays on it; off, a right click
  looks once for the station there and sets the tone on it.
- **Transmission** from the server (as D61, D75), on the tone set: the page sends
  the text, the server makes the signal within the page's lease, through the
  limiter and the audio path to the radio. The same safeguards as PSK (AGENTS.md
  section 10); the whole signal, the tone ±150 Hz, within 200-2800 Hz. In L-D the
  tones are turned round, so that they are right on the air. Macros only on the
  operator's click; no automatic answer, no CQ in a loop. About 250 characters fit
  in one transmission (180 s).
- **The window** is called "Olivia" and is made as the PSK window. Opening it sets
  the radio to U-D, closing it brings back the band's voice mode (D64 point 4).
  One decoding window at a time, as the others.
- **The frequency list:** the calling frequencies of 8/250 and, for Region 1, the
  usual places on 160, 80 and 40 m. They are the middle of the signal on the air;
  the radio is tuned so that it comes on the set tone.
- Not done: messages of the EmComm view by Olivia, and "Heard by" for it. DX
  cluster spots of Olivia stay under DIGI.

**Code and rights:** our own code, written from the description of the mode by
its author, Pawel Jalocha SP9VRC, which the ARRL publishes
(<https://www.arrl.org/olivia>): the tones, the Gray code, the Walsh functions,
the interleaving and the scrambling sequence are the mode's definition, needed
to read any station. Not copied, and not used as a model: the author's
program (GPL-2.0) and fldigi (GPL-3.0-or-later). The transmit path is our own
code (AGENTS.md section 6). No patent on the mode was
found (a search of the web, not of the patent registers); it has been public
since about 2005.

**Measured** on signals made by the tests' own generator: read in full down to
-14 dB (noise in 2.5 kHz). Real stations recorded on 14.070-14.072 MHz are read
too. Not measured against other programs.

## D77. WSPR: reception only, for the propagation scans

**Decision** (owner, 2026-12-27): WSPR is received, not transmitted. AGENTS.md
section 9 excluded it until now. It serves a band scan in the Propagation
window beside those of FT8 and the beacons (owner, 2026-12-09); the decoder
comes first, the scan after its measurements.

- **Decoder in the browser**, in a Web Worker, on the audio before the
  browser's processing (as D52), at 48 kbit/s: our own TypeScript after `wsprd`
  of WSJT-X, with a port of Phil Karn's Fano decoder from `libfec`. It looks
  within 110 Hz of 1500 Hz in three passes, taking out what it decoded; the
  third, the slowest, ends after a minute.
- **One field from the scans** (owner, 2026-12-27): checkboxes FT8, WSPR and
  beacons above the map choose the scans shown on it, their marks as well as
  the field coloured like a hypsometric map. The field is worked out for one
  band at a time from all those checked, as a weighted mean, not a sum: a sum
  would show where many stations are. An SNR says little without the power, so
  each is brought to what a 20 W station (the G90's power) would give: WSPR
  stations say their power, a beacon's first dash is 100 W (its level is
  brought from 47 to 2500 Hz), and FT8 stations are taken as 50 W, a guess,
  and count half as much. A result an hour old counts half as much as a new
  one. A beacon not heard, or whose callsign was not read, is left out of the
  field. A fourth checkbox, spots, shows or hides the DX cluster spots, which
  have no level and never count in the field. "Heard by" stays as it was (D70; since 2026-12-29 in its own tab): it has the map to itself and shows
  the SNR as reported.
- **Nothing is transmitted** and nothing is sent to WSPRnet or anywhere else.
  A WSPR beacon transmits in a loop with nobody at the radio, which section 9
  does not allow.
- **Messages are untrusted:** a callsign, a locator or a power that no station
  can send is dropped as a false decode.
- **The scan** ("Scan WSPR" in the Propagation window) is point 13 of D64. The
  dial frequencies are those of WSJT-X, and 5.3647 MHz on 60 m (owner,
  2026-12-27). A slot is handed to the decoder 114 s in and the radio retuned
  before the next one starts, so three slots on a band take six minutes and
  ten bands an hour.
- **Shown apart from the FT8 scan:** marks of their own on the map, a row of
  their own in the band table and a list with the power each station says it
  sends. Stations known only by the hash of a callsign not heard are left out.

**Why:** WSPR stations transmit day and night with little power and say how
much, so a few minutes on a band show whether it is open, also when nobody
calls CQ there.

## D76. The waterfall calibrated on a carrier

**Decision** (owner, 2026-12-24): a "calibrate" button under Waterfall, for the
administrator. The operator tunes the radio to a steady carrier in U-D or L-D;
the server compares, second by second for 10 s, where it lies in the receive
audio and in the I/Q, and shows the difference. "Apply" corrects the scale at
once; "Reset" returns to the configuration's.

- **Why:** `[iq.center_offset_hz]` was measured against an instrument with an
  error of its own (g90-measurements.md, item 2a). On 2026-12-24 signals were
  drawn about 20 Hz too low, so a click on a PSK station set the tone that far
  off.
- **The carrier's frequency need not be known.** Audio and I/Q come from the
  same reception: an error of the radio's oscillator, drift and Doppler shift
  are the same in both. So one correction serves every band; it is added to
  the configured offset of every mode, whose differences are the CW pitch and
  the like. The radio's own dial error is not corrected.
- **Kept beside the configuration**, which the server cannot write (D72), with
  the offsets it was measured for: when those change, it no longer applies, so
  that the same error is not corrected twice.
- **Refused** without one clear, steady carrier, when the radio is retuned or
  transmits meanwhile, and for more than 100 Hz.
- It changes nothing in the radio (D64) and has no path to transmitting.

## D75. PSK31 and PSK63: reception in the browser, transmission from the server

**Decision** (owner, 2026-12-23): BPSK at 31.25 baud (PSK31) and 62.5 baud
(PSK63), received and transmitted, in U-D/L-D. AGENTS.md section 9 excluded
PSK until now; QPSK stays out.

- **Reception** in the browser, on the audio before the browser's processing
  (as D52): one signal at a time, chosen by a click on the waterfall, with
  AFC; the speed is chosen in the window. The audio comes at 48 kbit/s, as
  for RTTY. The AFC turned off leaves the tone on the station it found; with
  the AFC off, a click looks once for the station there and sets the tone on
  it. Transmission is on the tone set, so then on the station's (owner,
  2026-12-24).
- **Transmission** from the server (as D53, D61): the page sends the text, the
  server makes the signal within the page's lease, through the limiter and
  the audio path to the radio. A transmission begins with about a second of
  phase reversals and ends with a short unmodulated tone, as the mode is
  used; while the text runs out before its end is asked for, the server sends
  reversals (idle), only during the lease. (The page asks for the end with
  each text or macro, as for RTTY, so nothing idles on the air today; Enter
  sends as in D61.) The same safeguards as RTTY (AGENTS.md section 10):
  the lease, the operator watchdog, the duty cycle, the band check, a hidden
  page ends the transmission, the whole signal within 200–2800 Hz (the tone
  ±50 Hz for PSK31, ±100 Hz for PSK63). Macros only on the operator's click;
  no automatic answer, no CQ in a loop.
- **EmComm** (D69): a message is also sent by PSK, in the same way as by
  RTTY. PSK carries all of ASCII, so the procedure's "=" and "+" go as they
  are; letters it does not carry (Polish ones) are replaced by Latin ones,
  visibly.
- **The window** is called "PSK" (owner, 2026-12-23). Opening it sets the
  radio to U-D, closing it brings back the band's voice mode, as for RTTY
  (D64 point 4). A right click on the waterfall chooses the signal; a left
  click tunes the radio as always.

**Code and rights:** our own code, written from the description of the mode
published by its author, Peter Martinez G3PLX (the Varicode alphabet, the
phase reversal for a 0 bit, the cosine shaping of the amplitude). The
Varicode table is part of the mode's definition, needed for any station to
read another; it is written from that description, not copied from a
program. Ideas, not code, from fldigi (GPL-3.0-or-later): how a decoder
finds the symbol timing and tracks the frequency. Both go into
docs/third-party.md with the code that uses them. The transmit path is our own code (AGENTS.md section
6).

**Why:** PSK31 is still used on HF for keyboard contacts, and it needs a
quarter of the bandwidth of RTTY. Reception and transmission fit the paths
RTTY already has.

## D74. A radio that does not answer is left alone

**Decision** (owner, 2026-12-19): reports on the internet say that CI-V
traffic while the G90 boots can hang it (not measured here), and the server
asks the radio several questions a second.

- After **five questions in a row without an answer** the server sends the
  radio nothing more: no polling, no command of the operator.
- It asks again only when the operator says so: the button **radio is on** on
  the page (`radio_resume`, control permission) or `remoteg90ctl radio-on`.
  Nothing resumes by itself.
- Until then `tx_request` and `atu_tune` are refused.
- **Not during a lease or a tuning:** the guard ends a tuning on the power
  meter readings the server asks for (D43), so the questions go on there.
- A lost port or a missing guard is not silence: nothing reaches the radio then.
- **Known limit:** a radio switched off and on again within a few seconds is
  still asked while it boots.

## D73. The guard has a user of its own

**Decision** (owner, 2026-12-19, after a review of the deployment: K2, K3,
W9, D1–D4, D12): the guard and the server no longer share a user, so that the
guard goes on limiting transmissions whatever happens to the server.

- **Users.** The guard runs as `remoteg90ctl-guard`, the server as
  `remoteg90ctl` as before. The server can no longer write the guard's state
  (lockout, duty history, TX log; also not through `/proc/<pid>/root`), signal
  the guard, or take its open port from it.
- **The guard's socket** is in `/run/remoteg90ctl-guard`, which only these two
  can enter, and the guard serves connections of the server's user only: it
  asks the kernel who connects (`SO_PEERCRED`). The operator's account, a
  member of group `remoteg90ctl` for the CLI, could connect to the guard
  before, past the accounts, the permissions and the band check.
- **What stays with the server.** It still asks for transmissions, and the
  band check (rule 17) is the server's: the guard limits how long and how
  much, not where.
- **An uploaded config.toml** (D72): `/run/remoteg90ctl` is now the server's
  alone to write, and the helper takes only a file the directory's owner put
  there. Besides the keys of D72, a file from the page may not change
  `radio.ptt_line`, `radio.identity`, `server.listen` and
  `server.allowed_hosts`.
- **System calls** of both services are limited to `@system-service`: no
  `ptrace`, `pidfd_getfd`, `mount` and the like.
- **After repeated failures** the guard restarts ever less often, from 2 s up
  to 60 s, since every start keys the radio for an instant (D23); it never
  stops trying, as nobody may be near a remote station. This needs systemd
  254; an older one stays at 2 s.
- **Existing installations:** the installer adds the user and changes
  `guard.socket_path` in `config.toml`, nothing else; systemd gives the state
  directories to the new user at the guard's start. An update that does not
  come up goes back, the configuration and the owners included.
- **Accepted:** the DX cluster process may reach services on this computer
  (`localhost`), the page included, which asks it for a login like anyone.
  Blocking it could break name resolution through a local resolver.

## D72. config.toml from and to the page

**Decision** (owner, 2026-12-15): the administrator can download the
server's `config.toml` from the Resources window and upload a new one.

- **Checked twice, by the rules of the start.** The server validates the
  uploaded text as the guard and the server do when they start (the limits of
  rule 4 included: a file above them is refused) and shows the problems. The
  page shows the changes against the current file and sends nothing before
  the administrator confirms.
- **Some keys only by hand** (owner's decision 2026-12-18, data review Z1,
  Z3): a file from the page may not change `guard.socket_path`,
  `guard.tx_log_path`, `guard.state_dir`, `server.socket_path`,
  `cluster.socket_path` (since 2026-12-19: pointed at the guard's socket it
  would take the server's place there), `server.state_dir`, `server.require_tailnet_identity`, `radio.backend` or
  `radio.port`, and may turn `safety.allow_transmit` and
  `safety.allow_atu_tune` off but not on; the server and the helper both
  compare it with the file in place. Moving the state into memory or an empty
  directory would start the duty history, the lockout, the TX log and the
  accounts afresh (the page would offer the first account again), and the
  password of the page would otherwise give what root on the machine gives.
  These keys are changed over SSH. Besides, the guard and the server refuse
  to start with their state or the TX log in memory (tmpfs, ramfs) or in a
  place emptied at a restart (`/tmp`, `/var/tmp`, `/run`, `/dev/shm`).
- **No privileges in the server.** The server (no root, `ProtectSystem=strict`)
  only puts the checked file at `/run/remoteg90ctl/config-upload.toml`. A
  systemd path unit, `remoteg90ctl-config.path`, starts
  `remoteg90ctl-config.service` as root: it reads the file (a regular file,
  not a link, at most 64 KiB) and removes it, validates it again, keeps a copy
  of the current file next to it (`config.toml.<UTC time>.bak`, the 10 newest
  stay), replaces the file atomically with the same owner and mode, and
  restarts the guard and the server.
- **Back when it does not come up:** if the guard or the server is not active
  20 s after the restart, or 5 s later is no longer active or has been
  restarted meanwhile, the helper puts the earlier file back and restarts
  them again; the page shows the outcome (applied, unchanged, refused, rolled
  back, failed).
- **No late surprise:** the helper refuses a staged file older than 90 s (the
  server's hold on transmissions), and the server removes one left from
  before its start (review 2026-12-16).
- **The guard's restart keys the radio** for a fraction of a second, as every
  opening of the port ([measurements](g90-measurements.md), item 8; D23); the
  page says so before the upload is confirmed.
- **Never during a transmission.** An upload is refused while a lease, a
  starting transmission, RF or an antenna tuning is active. From the upload
  to the restart the server refuses `tx_request` and `atu_tune`
  (`config_changing`), for at most 90 s, or until the helper reports that it
  restarted nothing. A guard restart ends any lease and never restores one
  (rule 13).
- **Logged:** the server logs who uploaded which file (`config_upload_staged`,
  SHA-256), the helper what it did (`config_replaced`, `config_applied`,
  `config_rolled_back`) in the journal.
- Administrator only (`admin`). An installation updated from before this
  needs `install.sh` again for the two units; until then the page says so and
  refuses.

**Why:** the station is remote; changing the configuration needed SSH and an
editor, and a typing error left the services down until someone logged in.

**Consequences:** a root unit more on the server, small and our own; it does
nothing but replace this one file and restart the two services.

## D71. Duty cycle raised to 420 s in 600 s

**Decision** (owner, 2026-12-15): the guard allows at most **420 s of
transmission in any sliding 600 s window** (70 %), instead of 300 s (D31).
Everything else in D31 stays: the guard counts it, a full window ends the
transmission with `duty_limit`, the block clears by itself, the history is
persistent, and an unreadable or unsaved history means a full window. The
180 s limit of one transmission (rule 4) is unchanged. As before, a
configuration may only be stricter: `duty_max_tx_s` above 420 s is refused.

- Not based on a measurement: the radio's temperature under transmission has
  not been measured (the G90 is at the remote station). Both 300 s and 420 s
  are chosen limits, not measured ones.
- An existing installation keeps its configuration (`install.sh` never
  overwrites `config.toml`): the new limit applies only after the operator
  sets `duty_max_tx_s = 420` there.
- The pages show the guard's own limit in their previews (JS8, EmComm)
  instead of a fixed 300 s.

**Why:** owner's decision, to allow longer working sessions (RTTY, JS8
messages of many frames, SSTV) before the duty cycle stops them.

## D70. "Heard by": who reported our signal

**Decision** (owner, 2026-12-14): the Propagation window has a "Heard by"
button. While it is on, the map shows only the stations that reported this
station's FT8 and FT4 signals to PSK Reporter in the last 12 minutes, with a
field coloured by how strong they heard it, as after an FT8 band scan, and a
list of them under the map. The scans and the spots come back when it is off.

- **The browser connects, not the server.** It listens to the live feed
  `mqtt.pskreporter.info` (M0LTE) over an encrypted WebSocket, for reports of
  the account's own callsign only. The server still reaches only loopback. It
  is the only thing on the page that connects to anything but this program's
  server.
- **Only while it is wanted:** nothing is connected before the button is
  pressed; the first time the page says what the service sees (the IP address
  and the callsign) and asks. Switching it off or closing the page ends the
  connection; closing only the Propagation window does not (owner, 2026-12-14):
  the reports go on being collected and are there when it is opened again.
  Reports are not stored, and earlier ones are not fetched.
- **With FT8/FT4 reception** (owner, 2026-12-15): Start of FT8/FT4 decoding
  switches it on and Stop switches it off, with the window closed too. The
  consent is still asked once for the account: if it has not been given, the
  first Start in a page load asks, and the decoding starts either way. A
  "Heard by" switched on with the button stays on after Stop. The consent is
  never carried in a settings file, exported or imported (front-end review
  2026-12-18, D6): another account's file cannot give it.
- **The consent can be withdrawn** (owner, 2026-12-19): "withdraw consent"
  beside the button, shown only while the account's consent is given, ends
  the connection and forgets the consent. Nothing connects any more, also
  with FT8/FT4 decoding; its next Start asks again.
- **The feed's terms** (2026-12-14): free to use without asking, one connection
  a user for that user's callsign, a client id with the program's name and a
  contact (the callsign), longer and longer waits before connecting again, and
  credit under the map.
- **No path to the radio:** nothing it receives transmits, tunes or changes
  anything. Reports are untrusted: checked, limited, shown as text, placed only
  to the locator's square.

- **A tab of its own, and every digital mode** (owner, 2026-12-29): the
  Propagation window has the tabs "Scans" and "Heard by"; which one is open is
  the operator's choice, and the connection going on or off does not change it.
  The feed is asked for reports of FT8, FT4, JS8, RTTY, PSK31, PSK63,
  Olivia (added 2027-01-01; reported as "OLIVIA 8/250" or "OLIVIA") and SSTV,
  the digital modes this program transmits; a checkbox for each chooses what is
  shown. It follows Start and Stop of JS8 decoding as of FT8/FT4, under the
  same consent (the service sees the same: the IP address and the callsign);
  with RTTY, PSK, Olivia and SSTV it is switched on only with its button,
  now "Connect" / "Disconnect" in the tab.
- **The tooltip on the map names the mode** of each station (owner, 2027-01-01),
  in both tabs; for a cluster spot when it is known (D63).

**Why:** it is the quickest answer to "does my signal get out, and where". The
MQTT client is our own, only able to listen: no new dependency.

**Consequences:** it needs internet in the browser, and says so without it;
everything else works as before.

## D69. Emergency communication: the EmComm view

The page gets an EmComm view for an operator in an emergency net (owner's
decisions 2026-12-10, 2026-12-11 and 2026-12-13): a view of the same page
next to the radio's, not a window or a browser tab of its own, with the
radio's bar and PTT always in sight. It is built in stages: first the message
log, the messages, reading them by voice and the frequencies; then sending
them by RTTY and JS8.

**The message log** holds the messages received and sent, in order of time:
UTC, direction, from and to, frequency and mode, the message and its state
(draft, sent, interrupted, confirmed, not delivered; received, passed on,
delivered). It
is **one log for the station**, so that operators can take over from each
other; each entry records the account that made it. An entry sent or received
is never changed silently: a correction is kept next to the first version.
The program deletes nothing by itself. Export (text, CSV) and printing happen
on a click. These are messages, not QSOs: they do not go to the station log
(D30), and no ADIF is made of them.

**The message form** is that of the "IARU HF International Emergency
Operating Procedure", adopted by all three IARU regions: a preamble (number,
precedence, station of origin, check, place of origin, filing time and date
in UTC), address, text, signature.

- The check is the number of words of the text alone, without address and
  signature, as divided by spaces: a number, a hyphenated word, "stop" and
  "X" count as one word each. The page counts them and warns when a message
  received does not agree with its check.
- Filing time and date are those of writing the message, not of sending it,
  by the server's clock; the view says when this device's differs or the
  server's is not synchronised (owner's decision 2026-12-13).
  The station of origin is the first one that sent it over the air. A message
  passed on keeps its preamble and text exactly.
- Two templates are built in, chosen for each message: international
  (English, the international spelling alphabet) and Polish (Polish phrases
  and spelling alphabet; "stop" between sentences, "X" as a choice). The form
  writes in capitals, Polish letters too (owner's decision 2026-12-13). Both
  announce the signature when read by voice. Templates of local
  groups, added by the administrator with their source, are put off until a
  group has one (owner's decision 2026-12-13).
- The fields and the rules are taken from the procedure and from its Polish
  versions (EmCom Polska); their texts are not copied.

**Reading by voice:** the message is shown in large type, part by part, with
the words to say, spelling and the time on the air. The view keys nothing:
the operator uses the ordinary PTT, and marks the message as sent.

**Sending by RTTY and JS8:** only on the operator's click, after a preview of
exactly what goes out, the time on the air and the share of the duty cycle. A
message too long for the limits is refused before it starts. RTTY (D61) has no
"=" and "+", the procedure's separators, so "BT" and "AR" go out as words on
lines of their own (a message with either as a word of its text is refused);
letters a mode does not carry (Polish ones) are replaced
by Latin ones, visibly; a sign with nothing to send for it is named and the
message refused. JS8 goes as D68 says, to a station as MSG (with JS8Call's
checksum). Sending is never repeated by the program. (Owner's approval of the
course and the text, 2026-12-13:) the mode's own window must already run, on
the frequency the message is to go out on: the view tunes nothing and opens
nothing. An RTTY transmission begins and ends with both callsigns, and an
exercise has "EXERCISE" ("CWICZENIA" in the Polish template) three times before
and after the message. In JS8 the word goes once before and once after it
(owner's decision 2026-12-13): each repeat costs time there, and MSG has a
checksum. A JS8 message is one line with "=" and "+"; the whole of it must fit
in what is left of the duty cycle before its first frame goes. Refused as well:
"=" or "+" standing alone in a field, and a free text beginning with "TO:",
which JS8Call takes as mail for another station. Free text goes without a
preamble; its address and signature go with it when they are filled in, with
the same separators (owner's decision 2026-12-13). JS8 also sends a message to a
group (owner's decision 2026-12-13), never to @ALLCALL, @HB and the like: the
IARU's procedure speaks only of one receiving station that confirms, so the
preview says that a group's message has no single addressee and that the
confirmations must be collected. A
message sent in full is written to the log as sent by itself; one cut short
(Stop, a limit, the connection lost) as "interrupted", with the reason, and
does not count as sent. While it is being sent, and until the log has it, the
message cannot be changed or deleted; the log keeps the text that went out.
The entry is kept in the browser until it is in the log, so that a page closed
in the middle does not lose it, and its time is the server's (review
2026-12-13). Whether it was confirmed is said by the operator. A
message received is passed on in the same way, with its own preamble and text
unchanged. "To EmComm" in the mode's window puts received text into the form of
a message received; the operator checks it and saves it.

Sending by **PSK** (D75, owner's decision 2026-12-23) goes as by RTTY, but
"=" and "+" go as they are, since PSK carries all of ASCII.

**Stations in the net** (owner's decision 2026-12-13): one list for the
station, in the same database as the message log: callsign, place, power,
note, when it checked in and the last contact. Only the operator checks a
station in, with a click or Enter; stations heard in the JS8 window are only
offered. "Heard" notes a contact, "Check out" ends it; a message received,
sent, confirmed or passed on is a contact with a station already in the list
and adds nobody. A callsign typed by mistake can be taken off the list; its
entries stay, with one that says so. "Hand over" writes down who takes over the duty, with a note.
Every change is an entry that stays, with the account, and goes into the
export and the print after the messages. Nothing of it transmits or changes
the radio; "send to" only puts the callsign into the field of a message.

**Frequencies:** the built-in list is only the IARU's emergency centres of
activity for the region of the account's locator (rule 17), with the source
and its date: Region 1 3760, 7110, 14300, 18160 and 21360 kHz; Region 2 3750
or 3985, 7060, 7240 or 7275, 14300, 18160 and 21360 kHz; Region 3 3600, 7110,
14300, 18160 and 21360 kHz (IARU Region 1's page, updated 2026-09-19). They
are centres: traffic may be within ±20 kHz. The IARU gives none for RTTY or
JS8, so none is built in. The administrator keeps the station's own list,
each entry with its mode and source. Both are marked on the scale and the
spectrum of the Radio view (owner's decision 2026-12-13): a display only, a
click there tunes as anywhere else. "Set radio" is D64 point 12. The view, the log
and the export say USB and LSB for the radio's U-D and L-D (owner's decision
2026-12-13): that is what they are on the air.

**Guide** (owner's decision 2026-12-13): a part of the view with the course of
emergency traffic, passing and receiving a message, both spelling alphabets,
the Q codes of the procedure and what works without internet, in Polish and
English. It is part of the page, told in our own words after the same
procedures, with links to them; what is only practice says so.

**Permissions:** seeing the view needs the receive permission, "Set radio" the
control permission, the log and the messages the permission to write the
station log, the station's frequencies and templates `admin`.

**Why:** in an emergency the operator needs the traffic, the frequencies and
the form of a message in one place, on one screen with PTT, and working
without internet.

**Consequences:** nothing is loosened for an emergency: the lease, 180 s, the
duty cycle, the bands, the operator watchdog and the clock check stay as they
are. Without internet and a synchronised clock JS8 is refused, while RTTY and
voice still work. Messages may carry other people's data and text: they are
seen only after logging in, everything sent is public, and for third-party
traffic the note in D68 applies. Reading messages aloud by the program (text
to speech) is a possible later step and needs its own decision.

## D68. JS8 transmission from the server

The page transmits JS8 from its JS8 window (owner's decisions 2026-12-09):
each message on the operator's click — to a station or a group, CQ, free
text, a heartbeat. The page packs the text into frames as JS8Call does; the
server checks each frame, generates its signal (8-FSK, the submode's timing)
and sends it to the radio within the page's lease, as FT8 (D53). The encoder
is our own code (AGENTS.md section 6); the protocol's tables — the LDPC
generator matrix, the CRC polynomial, the Costas arrays, the JSC word list —
must be JS8Call's for other stations to decode us: they are data of the
protocol, taken from JS8Call-improved (GPL-3.0) and listed in
`third-party.md`.

**Exception to AGENTS.md section 6** (owner's decision 2026-12-14): packing a
message into frames on the page, reading a frame's addressee on the server and
choosing a free tone for a heartbeat are based on JS8Call-improved, with its authors and source kept in the files
and in `third-party.md`. The format leaves little choice, and the code is under
the GPL as ours is. The guard, the lease, PTT, the allowlist and the signal
stay our own code.

**In the window** (owner's decisions 2026-12-10): the sender of a message
is shown green, the station addressed blue, groups violet and the
operator's own callsign bold on yellow; a click on any of them puts it in
"to". The "to" list has JS8Call's groups, @R1EMCOR and the groups the
operator keeps on their account; a group JS8Call has no number for goes out
as a compound callsign, as in JS8Call. Macros (SNR?, GRID?, INFO?, STATUS?,
HEARING?, Answer with the SNR, HB ACK with "HEARTBEAT SNR" and the SNR, the
GRID reply, ACK, RR, 73) and CQ only put
their text in the text field; Send transmits it. HB alone sends at once,
always to @HB, below 1000 Hz; a heartbeat acknowledgement sent by hand (HB
ACK or typed) goes below 1000 Hz too, as the server requires (2026-12-12). As in JS8Call-improved (owner's decisions
2026-12-10): the text field turns the text into capitals and keeps only the
characters JS8 carries (NFKD, ASCII 32-127), and while JS8 receives a click
on the waterfall sets the TX tone, which stays while a message is sent; the
scale shows JS8Call's sub-bands. The server's 200-2800 Hz limit stays.

**Leases:** each period is a separate lease, so a message of several frames
is several leases; before sending, the page shows how long it lasts and how
much of the duty cycle (D31) it takes. The guard's limits stay as they are.

**Automations** (owner's decisions 2026-12-09), later and step by step:
heartbeats (at most every 30 minutes, counted also from a heartbeat sent on
a click; owner's decision 2026-12-11), heartbeat acknowledgements,
automatic replies (SNR?, INFO?, GRID?, STATUS?, HEARING?, QUERY CALL,
QUERY MSGS), the mailbox (MSG, MSG TO:, "MSG ID n" after the addressee's
heartbeat, handing out by QUERY MSG ID) and relay. Each needs its own key in
the configuration's `[js8]` section (`heartbeat`, `hb_ack`, `auto_reply`,
`mailbox`: `false` by default; `relay = "ask"` by default, `"auto"`
possible); the page shows their state, and a key set to `false` cannot be
overridden from the page. Heartbeats and heartbeat acknowledgements also
need the HB checkbox in the JS8 window (one for both) ticked and JS8
reception on (Start); the JS8 window may be closed, but not the page hidden.
Stop of JS8 reception (also by another decoding window) clears the checkbox,
and it is off after every page load (owner's decisions 2026-12-10). A hidden
page (another browser tab, a locked phone) clears both checkboxes and stops a
message under way, as FT8/FT4, RTTY and SSTV do: nobody is at it (owner,
2026-12-19). The HB and AUTO checkboxes
are kept by the page: the server checks the `[js8]` keys, the kind of each
frame and the 30 minutes between automatic heartbeats, not the checkboxes
(server review 2026-12-18, S8). Automatic replies answer
SNR?, GRID?, INFO?, STATUS?, HEARING? and QUERY CALL as JS8Call-improved
does: only to this station or its groups (@R1EMCOR and the groups the
operator added), never to @ALLCALL; INFO and STATUS from the operator's own
texts on the account, nothing when empty; at the operator's tone. They go
out only while the AUTO checkbox in the JS8 window is ticked and JS8
reception is on, cleared by Stop and off after every page load as the HB
checkbox; without it the reply only fills an empty text field with the
asker in "to", and Send transmits it (owner's decisions 2026-12-10). The
server accepts the frames of a reply after its first one only while that
reply is under way: from the same page, in one of the two periods after its
previous frame (code review 2026-12-11). As in JS8Call-improved (code
review 2026-12-12): nothing goes by itself while the operator has text in
the text field or a message to this station is still coming in; heartbeat
acknowledgements are not made while a callsign is in "to" (JS8Call's pause
during a QSO) or any message is coming in; an answer to SNR? reports the
SNR of the message's first frame. A message passed on or handed out by
itself that cannot go (it waited a minute, was refused, or AUTO was
cleared) waits for the operator's Forward or Deliver instead. Off the band's JS8 frequency in U-D
the window sends nothing (before every frame, as FT8/FT4), clears HB and
AUTO, and pauses reception until the radio is back (owner's decision
2026-12-11). The automations answer only what looks like a callsign — a
prefix, one to four digits, one to seven letters, as special event calls
(HF100PZK, DR2026XMAS), with its prefix in use according to the page's table
(`cty.dat`, owner's decision 2026-12-14) — never
a decoding error such as 5MURAVO5F; the server checks the shape of the
addressee of every automatic acknowledgement and reply; by hand the operator
may still send to anything (owner's decisions 2026-12-11). A call that does
not fit JS8's 28-bit standard callsign (DL/SP2EMW, or a special event call
of up to 9 characters such as HF100PZK) is sent, as in JS8Call-improved, as
a compound frame with our call and grid followed by a compound-directed
frame; the server accepts that pair for an automatic acknowledgement or
reply (owner's decision 2026-12-11). Longer calls (DR2026XMAS) JS8 cannot
carry. AGN? (a request to send the last message again), to this
station only, never to a group, as in JS8Call-improved: it puts our last
message and its addressee in the text field when the field is empty, even
with AUTO ticked; only Send transmits it (2026-12-11). The mailbox (owner's decisions
2026-12-11), as in JS8Call-improved, only for messages to this station
or to a group chosen in the window's mailbox (a list of its own, kept on
the account; never @ALLCALL or @HB) whose checksum matches: a MSG goes into
the inbox of the account with that callsign (or that chose the group) and
is acknowledged (ACK); a MSG TO: is kept for the station or chosen group it
names, for the whole station, only with `mailbox = true` and AUTO ticked,
and is acknowledged; a group's message goes to every station that asks for
it, each once; QUERY MSGS is answered "YES MSG ID n" (+k) when something
waits for the asker — its own messages, and asked as a group also that
group's, as JS8Call (2026-12-12) — silence otherwise; with `mailbox = true` a heartbeat
acknowledgement carries "MSG ID n" (+k) for a station something waits for
(only messages for that station itself, not a group's).
QUERY MSG n hands the message out as "MSG text FROM sender" (with "NEXT
MSG ID m" (+k) when more waits for the asker, as JS8Call) on the
operator's Deliver in the window's mailbox, by itself only with
`relay = "auto"` (the server refuses an automatic hand-out otherwise). The
acknowledgements and answers go by themselves only as the other automatic
replies do (AUTO, `auto_reply`, a callsign), otherwise they fill the text
field. The server keeps the messages (SQLite); a kept message not handed out
is deleted after 7 days, one handed out is marked and kept until deleted;
at most 500 messages per inbox and in the store. Relay may be set in the
JS8 window by the administrator only, for the whole station (not per
account), never above the key: with `relay = "ask"` in the configuration
the window cannot choose `"auto"`; choosing `"auto"` shows a warning about
ITU RR No. 25.3 (owner's decisions 2026-12-10). The window offers `off`,
`ask` and `auto` (owner's decisions 2026-12-11); the choice is kept on the
server (`ask` until one is made, `off` when its file cannot be read) and
governs handing out kept messages too. Relay works as in JS8Call-improved,
only for messages to this station itself (not through a group or
@ALLCALL) whose checksum matches: a request to pass a message on ("A:
ME> B TEXT") goes on as "B>TEXT *DE* A" on the operator's Forward in the
mailbox (it waits 30 minutes), by itself only with `auto` and AUTO ticked;
with `off` it is only shown, and nothing is kept for others. A message that
came here through others ("… *DE* A") is handled as if it came from its
writer (MSG, MSG TO:, QUERY MSGS, QUERY MSG n, the queries), its answer or
ACK going back along the path; through others such an answer goes by
itself only with `auto`, AUTO and `auto_reply`, otherwise it fills the
text field. The server accepts an automatic frame beginning with ">" (a
message passed on, or an answer along a path) only with relay `auto`. The operator
watchdog (6 minutes without a click or key press) stops all of them, as it
stops everything else (owner's choice 2026-12-09); other rules for
emergency communication belong to the planned EmComm window.

**Third parties:** relay and the mailbox send other people's text under the
operator's callsign, possibly from unlicensed senders. ITU Radio
Regulations No. 25.3 allows international communications on behalf of
third parties only in emergencies or for disaster relief; the Polish
regulation on amateur permits (Dz.U. 2026 poz. 406) says nothing on the
content of messages. So relay and handing out wait for the operator's
approval by default; `relay = "auto"` is the operator's own responsibility.

**Why:** answering and joining JS8 activity from the same page, toward the
planned EmComm window.

**Consequences:** the same safeguards as FT8 and RTTY: the page's lease,
the operator watchdog, the duty cycle, the band check (rule 17), the clock;
nothing transmits without an operator at the page.

## D67. JS8 reception in the browser

The page receives JS8 (owner's decisions 2026-12-08 and 2026-12-09) in its
own "JS8" window, as the FT8/FT4 window: the decoder runs in the browser, in
a Web Worker, on the receive audio before any processing (as FT8, D52); the
server decodes nothing. The window shows the messages received (time, SNR,
tone, text, the callsigns in them) and a list of the stations heard. The
submodes Normal (15 s), Fast (10 s), Turbo (6 s) and Slow (30 s) are decoded
together; each can be switched off in the window, for a slower device. The
window's Start tunes the radio as the FT8/FT4 window's does (D64 point 11),
to the JS8 frequencies of JS8Call-improved (1.8435, 3.578, 5.353, 7.078,
10.130, 14.078, 18.104, 21.078, 24.922 and 28.078 MHz); reception goes on
with the window closed.

**The decoder** is our own TypeScript port of the receive part of
JS8Call-improved (https://github.com/JS8Call-improved/JS8Call-improved,
GPL-3.0): demodulation with each submode's timing and sync, LDPC decoding,
and the unpacking of the text (varicode, JSC compression). Author, licence
and source in the files and in `third-party.md`. `ft8ts` cannot be used: JS8
differs from FT8 in the sync of its submodes, the timing and the packing of
the text.

**Why:** watching JS8 activity from the same page, without another program.

**Consequences:** the decoder has no path to transmitting; transmission is
D68's. JS8 messages themselves do not go to the station log; a QSO does,
on the operator's click on Log in the JS8 window (owner's request
2026-12-10), as JS8Call-improved logs it: mode JS8 (ADIF `MODE` MFSK,
`SUBMODE` JS8), the station in "to" (not a group), the locator it sent,
the report sent (the SNR it was last heard at) and the report it gave this
station, all editable before saving; the time is the moment of saving
(D30).

## D66. SSTV transmission from the server

The page transmits SSTV pictures (owner's decision 2026-12-05) in Martin 1,
Scottie 1 and Robot 36, and since 2026-12-06 also in Martin 2 and Scottie 2
(owner's decision): the same layout as Martin 1 and Scottie 1 with shorter
colour scans, about 58 s and 71 s a picture. The page prepares the picture; the server checks it,
generates the signal (VIS header and lines) and sends it to the radio within
the page's lease, as RTTY (D61). The encoder is our own code; our decoder
(D60) checks it in the tests.

**The picture:** from a file on the device, from the phone's camera, or a
received picture sent back; by default the program's logo with a small line
at the very bottom, "remoteG90ctl v<version>". The operator's callsign is
always written on the picture. A CQ text and a reply text (to a station that
called CQ) can be written on it too. The page shows a preview of exactly what
will be sent. Besides the page's own "de <callsign>" at the bottom, the
server stamps the account's callsign on every picture before it is sent, in
white on a small black box in the top right corner; the page draws the same
stamp in its preview, so the preview stays what goes out, and a page that
leaves the callsign out still cannot send a picture without it (owner's
decision 2026-12-18, server review S8).

**Power and pauses** (owner's decisions 2026-12-05, the power limit changed
2026-12-06): a picture is up to about 2 minutes of a continuous carrier, and
the G90 runs hot with digital modes (about 13 s of every 30 s in FT8). So:
- from 10 W the page warns and recommends 10 W, with the reason; above the
  installation's limit (`safety.max_rf_power_w`, or the G90's full 20 W when
  none is set) the server refuses the transmission (and the page says why);
- the next picture may start at the earliest 2 minutes plus the length of the
  last transmission after its end (234 s after Martin 1, 114 s).
The guard's limits (180 s per transmission, D31 duty cycle) stay as they are
and fit every mode of this decision.

**Why:** pictures can be answered from the same page as they are received;
transmit paths are always our own code (AGENTS.md section 6), and robot36
has no encoder.

**Consequences:** the same safeguards as RTTY: the page's lease, the operator
watchdog, the duty cycle, the band check (rule 17); a picture is sent only on
the operator's click, never in a queue or a loop.

## D65. Listening in the background on a phone: a silent loop

A phone's page stopped playing soon after it went to the background, on Wi-Fi
and on mobile data. The server's `page_closed` log (owner's tests,
2026-12-02) showed `connection_lost` (close code 1006) after 7–76 s: Android
stops a browser in the background, connection and all, unless it plays media
with a player notification. The page plays the radio through Web Audio, which
Android does not count as media.

**Way chosen (owner's decision 2026-12-02, on test; kept for good
2026-12-03):** a "background" switch in Receive audio. While listening with it on, an ordinary `<audio>`
element plays a looping, practically silent recording made in the browser
(10 s of noise at about -80 dBFS, not digital zero), and the page sets a Media
Session (remoteG90ctl, frequency and mode; pause and play stop and start
listening). Android then shows a player notification and keeps the page
going. The radio's audio still goes through Web Audio, so the delay does not
change.

Ways tried or weighed:

- The radio's audio itself through `<audio>` (Web Audio →
  `MediaStreamAudioDestinationNode` → `srcObject`): no player notification in
  Chrome on Android, which treats a `MediaStream` like a WebRTC call; the
  page still stopped (owner's test 2026-12-02).
- A stream from the server played by `<audio src=…>` (Ogg/Opus over HTTP, as
  an internet radio): the "proper" way, but it needs a new server endpoint and
  its buffering adds 1–3 s of delay. Kept in reserve.
- A native Android app with a foreground service: against "the browser is the
  client".

Accepted risk: the silent loop is a workaround; a browser update may stop
honouring it. Receiving only: hiding the page still stops transmitting, and
nothing here keeps a lease alive.

## D64. The radio's settings change only by the operator or named automation

The program does not change the radio's settings by itself (AGENTS.md
rule 18). A setting changes when the operator acts on it, or through one of
the automatic changes below, which the maintainer has named (27.11.2026: every
automatic change made so far is allowed):

1. A band change (the band list, Alt + ↑/↓) brings back the band's last
   frequency and mode. Moving to another band from the page in any other way
   (a typed frequency, a click or a drag on the waterfall, the arrow keys,
   Seek) brings back the band's mode (owner's request 2026-12-05). A band
   never used gets the mode usual on it: L-D below 10 MHz, U-D above. CW,
   CW-R, AM and FM are not remembered as the band's mode (2026-12-26). Not
   while a decoding window or FT8/FT4 sets its own mode, and not when the
   band is changed at the radio itself.
2. A click on a DX cluster spot sets the frequency and mode from the spot.
3. FT8/FT4: starting sets U-D and the calling frequency; a band change while
   it runs moves to that band's calling frequency; Stop, or another decoding
   window opening, brings back the frequency and mode from before. Closing the
   window only hides it: reception goes on and nothing changes on the radio.
4. The RTTY, CW, SSTV, PSK and Olivia windows set the mode usual on the band when they
   open and on a band change while they are open; closing one brings back the
   band's voice mode. For PSK and Olivia that is U-D on every band (owner's
   decisions 2026-12-23, D75, and 2027-01-01, D78). A window open when the page was last used in the browser
   opens again with the page, and so sets its mode (owner's decision
   2026-12-31), after the settings of point 5 and not when the operator has
   used the page's controls first. FT8/FT4 and JS8 only show their window;
   reception waits for Start.
5. After logging in, the server restores the radio settings kept on the
   account (VFO, frequency, mode, split, PRE/ATT, AGC, NB, RF gain, ATU,
   power; the power capped at `safety.max_rf_power_w`).
6. With `radio.ssb_data_mode`, USB and LSB become U-D and L-D: on a mode
   change, on the VFO that takes over, and on the other VFO when split is
   switched on (selected for a moment, then back).
7. While "mute speaker" (Receive audio) is checked, the speaker volume (AF) is
   set to 0 when the server connects to the guard, and again every 30 s if it
   was turned up (not during a transmission or a tuning). Unchecking brings back
   the volume from before the muting; when it is not known, the volume stays
   at 0 until somebody turns it up. One choice for the station, kept on the
   server; until it is used, `radio.mute_speaker` counts (owner's decision
   2026-12-26).
8. When the radio reports a power above `safety.max_rf_power_w` after a power
   change, the server sets the power to 0 (D44).
9. The FT8 band scan in the Propagation window (27.11.2026): started only by
   its button in the window; it switches the attenuator and the preamp off
   and sets RF gain to 50 % for the whole scan (owner's decision 09.12.2026;
   before, it switched the attenuator on); on each band it tunes to the FT8 calling frequency in U-D and listens
   for one to four full 15-second periods (chosen in the scan's dialog, four
   by default; owner's decision 07.12.2026), then moves to the next band; the stations
   heard go on the window's map by band. When it ends or is stopped, the
   frequency, the mode, the preamp/attenuator setting and RF gain from
   before come back.
   Closing the window warns that the scan will stop, and stops it.
   When the connection to the server breaks during a scan (this one, or those
   of points 10 and 13), they come back once it returns (owner's decision
   29.12.2026): after the server has set the account's saved settings, and
   only if the radio still is on the frequency where the scan left it and the
   operator has set nothing on the page meanwhile.
10. The NCDXF/IARU beacon scan in the Propagation window (07.12.2026):
    started only by its button in the window, on the beacon bands chosen
    there (14.100, 18.110, 21.150, 24.930 and 28.200 MHz); it switches the
    attenuator and the preamp off and sets RF gain to 50 % (owner's decision
    09.12.2026) for the whole scan; on each band it tunes
    1 kHz below the beacon frequency in U-D and listens for one full 3-minute
    cycle (all 18 beacons), then moves to the next band; the beacons heard go
    on the window's map by band. It transmits nothing. When it ends or is
    stopped, the frequency, the mode, the preamp/attenuator setting and RF
    gain from before come back. Closing the window warns that the scan will stop, and
    stops it.
    What is measured (owner's decisions 07.12.2026): from the receive audio,
    in each 10-second slot, the beacon's one-second dashes (100, 10, 1 and
    0.1 W) and the level of the first above the noise; the callsign is read
    by the CW skimmer's decoder, so that another signal on the frequency is
    not taken for the beacon. A beacon not heard may be off the air: the scan
    cannot tell that from no propagation. Results are kept for 3 hours, as
    the FT8 band scan's. The scan is stopped as the FT8 band scan is: by PTT,
    a call or a tuning (before anything is transmitted), by another decoding
    window, by a change of a radio setting after a question, by receive
    audio lost for 10 s or a closed page; the two scans never run together.
11. The JS8 window (D67, 09.12.2026; changed 10.12.2026), as the FT8/FT4
    window (point 3): opening or closing the window changes nothing in the
    radio; its Start sets U-D and the JS8 frequency of the band chosen in it;
    a band change while it receives moves to that band's JS8 frequency; its
    Stop (also when another decoding window opens) brings back the frequency
    and mode from before.
12. "Set radio" at a frequency in the EmComm view (D69, 13.12.2026; not
    called "Tune", which is the antenna tuner's and transmits): on the
    operator's click only, it sets the frequency and, for voice, L-D below
    10 MHz and U-D above (and on 60 m, where USB is used), because voice from
    the browser is sent only in those modes; for another mode in the
    station's own list, the mode usual for it, as in points 3, 4 and 11 (PSK: U-D,
    with the signal on the tone set in the PSK window). Nothing is brought back afterwards, and
    nothing scans the list.
13. The WSPR band scan in the Propagation window (D77, owner's decisions
    2026-12-09 and 2026-12-27): started only by its button in the window, on
    the bands chosen there (160-10 m); it switches the attenuator and the
    preamp off and sets RF gain to 50 % for the whole scan; on each band it
    tunes to the WSPR frequency in U-D and listens for one to five 2-minute
    slots (chosen in the scan's dialog, three by default), then moves to the
    next band. It transmits nothing. It ends, is stopped and puts the radio
    back as the FT8 band scan does (points 9 and 10); the scans never run
    together, and one started during another brings back the settings from
    before the first.

Seek, tuning by a click on the waterfall, a choice from the frequency list of
the SSTV, RTTY, PSK or Olivia window (the mode as in point 4) and the SSB dialog's
"This computer" are the operator's own actions. So is Ctrl + Z (owner's request
2027-01-01): it brings back the frequency the radio stood on before and its mode
(an open decoding window keeps its own), each press one further back, up to 20
for each VFO, since the page was opened. Changes less than 2 s apart count as
one; the frequencies of FT8/FT4, JS8 and the scans do not count. It is off during
those and while transmitting, and in a text field it undoes the typing.

**Why:** the operator must know what the radio does. A program that changes
settings by itself (scanning, band hopping, measuring, matching a mode) can
surprise the operator at the radio or far away, and can leave the radio in a
state nobody chose. Each such change is therefore decided by the maintainer
first.

**Consequences:** a feature that would change a radio setting without the
operator's direct action (a scan of stored frequencies, for example) is not
built until the maintainer adds it to this list.

## D63. DX cluster: spots through a separate process

The page shows spots from a DX cluster: a "DX cluster" window with filters by
band and mode, and, with "spots" checked in the waterfall block, the spotted
calls in their own row at the top of the waterfall. A click on a spot tunes
the radio and sets the mode the spot suggests. The spots come from one telnet
connection for the whole station, to a cluster the administrator sets in the
window; the connection is kept by a separate process, `remoteg90ctl-cluster`,
which passes the spots to the server over a Unix socket.

**Why:** classic clusters speak telnet, which a browser cannot do, and the
server must stay on loopback (systemd `IPAddressDeny`). A small separate
process takes the network access, so the server, the guard and the log keep
none.

**Consequences:** the cluster process has no path to the guard, the radio or
transmitting; it only logs in with the callsign and reads. What the cluster
sends is untrusted and is parsed, length-limited and shown as text. A spot
carries no mode: it is taken from words in the comment (as web clusters do),
then from the FT8/FT4 calling frequencies, then from the IARU band plan
segment. Posting spots to the cluster is not part of this decision.
(28.11.2026, maintainer's decision: a mode word in another spot of the same
station within 1 kHz counts as one in the spot's own comment; in an all-mode
segment with no such hint the mode is shown as "?", listed with CW or SSB
ticked and tuned as SSB — in a CW contest CW stations fill those segments.
29.11.2026, maintainer's decision: in a narrow (digital) segment a spot with
no word for a digital mode is CW, not DIGI, as web clusters take it; FT8/FT4
are still told by their calling frequencies. 20.12.2026, maintainer's
decision: WSPR is a mode of its own in the filter, told only by the word in a
comment, not by the frequency; it is tuned as DIGI. 25.12.2026, maintainer's
decision: PSK is a mode of its own too, told by the word in a comment: PSK
without a speed, PSK31 and PSK63, which the PSK window reads (D75); the faster
ones and QPSK stay in DIGI. A click opens the PSK window with reception, at
the speed the comment names, and tunes U-D with the spot on the tone set
there; not during a transmission. 1.01.2027, maintainer's decision: FT2 is a
mode of its own in the filter, told only by the word in a comment; the page
does not decode it, and a click tunes as for DIGI. 25.12.2026, maintainer's
decision: "alert" in the window plays a short sound in the browser for a new spot that passes
the filters, once per station, band and mode on the list; never while the
station transmits or a call is being recorded, as the microphone would pick
it up. 27.12.2026, maintainer's decision: on a paused page a click only tunes
the radio and sets its mode; no decoding window opens and the pause goes on,
as the sound and the decoding are on another device.)

The Propagation window (27.11.2026) shows the solar figures (SFI, A, K) of
the WWV and WCY reports the cluster sends by itself; nothing is asked for
(no `sh/wwv`), and the reports are parsed as untrusted text like the spots.

Changed 28.11.2026 (maintainer's decision): when someone opens the
Propagation window, the cluster process may ask for the solar and geomagnetic
figures with the fixed commands `sh/wwv` and `sh/wcy`, at most once an hour
for the whole station. The server can only ask the process to query now; the
commands are fixed in the process's code and carry no text from any user. The
answers are parsed as untrusted text like everything else from the cluster;
a node that does not know a command is not asked again sooner than an hour
later. **Why:** a cluster may broadcast WWV or WCY rarely or not at all, and
the window should show current figures when it is opened.

Changed 28.11.2026 (maintainer's decision): before it closes a logged-in
session (the cluster changed or turned off, the service stopped), the cluster
process sends the fixed command `bye`. **Why:** a node kept a dead session
after the connection had dropped and refused every new login with the same
callsign ("Existing session preserved"); ending the session properly lets the
node close it at once. The command is fixed in the process's code and carries
no text from any user.

## D62. Reading CW in the browser (a skimmer)

The page finds CW tones in the U-D/L-D passband and decodes up to 8 signals
at once, from the audio before the browser's processing (as D52). A click on
a signal narrows the browser's receive filter around its tone (200, 300 or
500 Hz, the operator's choice); decoded calls are shown over the waterfall.
The code is our own and classical: for each signal an envelope, a threshold
that follows the signal and the noise, the speed tracked by itself, and dots,
dashes and gaps told apart.

**Why:** a neural decoder (DeepCW, MIT) copies better at weak signals, but
needs about 12 MB downloaded when first opened and a new dependency,
`onnxruntime-web`. The maintainer chose a light decoder of our own first;
DeepCW stays an option for later.

**Consequences:** reception only, with no path to transmitting or to CAT; the
radio's filter and mode are not changed. CW transmission stays out of scope.

**The clicked station is read closely** (owner, 2026-12-30): a second decoder
reads the station clicked in the list, or with a right click on the waterfall
(the nearest tone within 50 Hz, also one too weak for the list; as RTTY and PSK
choose their signal), in its own field below the list, while the list stays as
it is. Instead of a threshold it looks for the series of
Morse characters that explains the envelope best (Viterbi over the tree of the
code, with the spread of the lengths and the noise measured beside the tone),
so weak and fading signals, a hand key and a change of speed are read better.
It is tried at every speed from 8 to 50 WPM at the same time, and the speed may
change in any pause between words: two stations in a contact seldom send alike.
A character appears as soon as it is decided, about a second after its end;
there is no delay to set (owner, 2026-12-29). It also reads the 8 s before the
click. What leaks through its filter from a stronger station beside is measured
50 to 170 Hz away and taken off, or it would be read in the chosen station's
pauses (2026-12-31); one much stronger within about 100 Hz still hides the
chosen one. Our own code; it takes a few per cent of one processor core.

## D61. RTTY: reception in the browser, transmission from the server

RTTY at 45.45 baud with a 170 Hz shift, as AFSK in L-D (mark 2125 Hz,
space 2295 Hz, with a REV button). The decoder runs in the browser on the
audio before the browser's processing (as D52); the server generates the
transmitted signal from the text (as D53). The code is our own, modelled on
fldigi and minimodem (both GPL-3.0-or-later).

**Why:** RTTY is simple (Baudot code, two tones), and there is no library for
the browser under a suitable licence; transmit paths are always our own code
(AGENTS.md section 6).

**Consequences:** the same safeguards as FT8 — the page's lease, the operator
watchdog, the duty cycle, the band check — but unlike FT8 no automation of the
contact: macros (for ordinary contacts and for contests) transmit only on the
operator's click.

**Enter sends** (owner, 2026-12-24; RTTY and PSK): Enter in the text field
starts a transmission of what is typed, with a new line at its end;
Shift+Enter is a new line. Enter during a transmission adds the text to it.
Text that comes when the end is already being sent, or that would not fit in
the 180 s, goes once in the next transmission, with its own lease, right after
this one; that start does not count as the operator's activity for the
watchdog. Stop, a hidden page, a lost lease or a refusal starts nothing more:
text the server has not taken returns to the field, the rest is dropped.
Each text is sent because the operator pressed Enter; there is no repetition.
Since 2026-12-26 (owner) such a transmission also begins with a new line, not
doubled when the text has one; text added to a transmission, one that follows
by itself on another, macros and EmComm messages go as they are.

**More macros** (owner, 2026-12-26; RTTY and PSK): "call de", "PSE K", "call",
"QRZ?", "RPT", "info" and "QRL?", and `{RST}` from a report field (599 unless
changed, also the report sent in the log). A list saved before gets them once,
at its end; up to 30 are kept. Each is still one transmission on one click.

**Text sent by a macro** (owner, 2026-12-26; RTTY and PSK): line by line, a
contact typed with Enter has pauses. `{TEXT}` in a macro is therefore what is
typed in the text field: the operator writes the answer beforehand and one
click sends all of it, with the calls and the hand-over ("reply"). An empty
field or a text over the limit is refused before the start and the text stays.
Shift and a click puts a macro in the text field and sends nothing. Enter
sends as before. More macros: "reply", "report", "station", "73 QSL",
"73 short", "name?". Keeping the transmitter on between lines ("hold TX") was
considered and not made: the pauses in the text would remain.

**SNR** (owner, 2027-01-01; RTTY, PSK and Olivia): each window shows the signal to
noise ratio of the station read, against the noise of 2500 Hz as FT8 and WSPR do,
so that the modes compare. It comes from the spectrum averaged over about 2 s: the
noise is the quieter part of what lies 100 to 500 Hz beside the signal. Shown only
while a signal is read; it is not put in a report.

**One list of macros** (owner, 2027-01-01; RTTY, PSK and Olivia): the three
windows share the macros, the name, the QTH and the contest number; a change in
one is there in the others. The call, the report and the typed text stay each
window's own. The lists kept before are put together once: RTTY's first, then the
macros changed or written in the PSK and Olivia windows, one whose name is taken
with the window's name after it; the highest contest number counts. The limit of
30 macros is now 90.

**The macros in rows** (owner, 2027-01-01): in the order of a contact: start,
answers, questions, end, parts, contest and own. A contact goes CQ or answer,
report, info, station, 73. Each macro says one thing: it answers or it asks, never
both; the calls are repeated. "QSO", "73 short", "RPT" and "name?" are gone; the
questions are macros of their own ("RST?", "info?", "station?", "AGN?", "QRZ?").
Nothing goes to the next step by itself. A list saved before becomes the new one,
once; what the operator changed stays, in its place where the macro says the same,
else in the row "own". The row of a macro is chosen under "edit macros".

**Hints** (owner, 2027-01-01): with the checkbox "hints" ticked (off by default,
kept with the macros) the page marks the button of the macro that fits what was
received since the last transmission: a CQ → "answer"; a question about the
report, name/QTH/locator or rig/antenna → "report", "info", "station"; 73 → "73";
a turn to our call without a question → the next of report, info, station, 73 not
yet sent to this station. It only marks and waits for the operator's choice: it
types nothing, sends nothing and asks for no transmission. Only the macros with
these names are marked. It looks for words, so a text with errors or in plain
language can give a wrong mark or none.

**A tap chooses the signal** (owner, 2027-01-01; RTTY, PSK, Olivia and CW): on a
touch screen there is no right click but holding the finger, so while one of these
windows runs a tap within 200 to 2800 Hz of the dial, on the side that is heard,
does what the right click does. The range is counted from the dial, not from the
filter, which the CW window narrows to one station. Elsewhere a tap tunes, as
always; a tap in the range never tunes. The place is moved to the middle of the
strongest signal within about 20 pixels (at most 150 Hz), found in the last 60
waterfall lines; with none clearly above the noise it stays where the finger was.
FT8/FT4 and JS8 took a tap as their tone already, without the move: there a free
place is looked for. The mouse: left tunes, right chooses, as before.

## D60. SSTV reception in the browser

The page decodes SSTV pictures from the receive audio, in the browser, before
the browser's processing, as FT8/FT4 (D52); the server decodes nothing. The
decoder finds the mode by itself (VIS code and line length) and draws the
picture line by line.

A stronger station that comes over a weaker one in the same mode is drawn in
the weaker one's picture when its VIS code was not received. **When the
picture is full and the transmission still goes on, the picture scrolls up**
until the transmission ends (maintainer's order, 2026-12-30); before, the rest
was thrown away. The scrolling starts after 4 sync pulses, so that the end of
an ordinary picture moves nothing. A line without its pulse waits for the next
pulse, so that the noise afterwards does not push the picture away. The end is
8 lines without a pulse, a new VIS code, a retune, or one picture height
scrolled: SSTV has no signal for the end of a picture. Sync pulses count up to
100 Hz off instead of 50. On synthetic signals a stronger Scottie 2 station
is then drawn whole from 0 to 90 Hz too low; at 120 Hz too low or 90 Hz too
high still not.

**Why:** pictures can be watched without a separate program; reception has
no path to transmitting or to CAT.

**Code:** our own TypeScript port of the decoder of `xdsopl/robot36`
(0BSD, Ahmet Inan), with the author, licence and source in the files and in
`docs/third-party.md`.

**Out of this decision:** SSTV transmission; decided in D66.

## D59. LoTW through TQSL on the operator's computer

The operator uploads to LoTW: the page exports the log to ADIF, and TQSL signs
and uploads it on the operator's own computer. The server has no LoTW
service, no certificate and no network access.

**Why:** Debian's `trustedqsl` is a graphical program even in its batch mode:
on the computer by the radio (DietPi) it would pull in 84 packages (GTK, X11,
D-Bus), about 150 MB, and change the system the radio depends on. TQSL on the
operator's computer skips QSOs it has already signed, and LoTW rejects
duplicates, so uploading the whole log is safe and simple.

**Consequences:** no separate LoTW service or user on the server; the
certificate never reaches the computer by the radio; the log shows no
"uploaded" mark per QSO; no upload from a phone (TQSL has no Android version).

## D58. The sound card's output level ("card out") on the page

The DE-19 sound card's output (`amixer` "Speaker", -37..0 dB) is set from the
page ("card out" in the Transmit section): also while transmitting, kept on
the server for the station (`audio-output.json` in the server's state
directory, set again whenever the card opens), by any account with
`transmit`. Before, the program left the level where the system had it (-20 dB
on a fresh DietPi, FT8 drove the ALC to 18 instead of about 60); the drive is
tuned watching the ALC while transmitting.

Consequence for the transmit path: the server's limiter (`audio.tx_peak_dbfs`)
still caps the digital peak, but the absolute drive into the radio is now set
by "card out" (up to the card's 0 dB), which comes after it. Power stays
bounded by the radio's setting and `safety.max_rf_power_w`, time by the guard;
no sound reaches the radio outside a lease (changing the level plays nothing).

## D57. The page stays in the tailnet: no Tailscale identity, no access

Under a name from `server.allowed_hosts` the server answers only requests that
carry `Tailscale-User-Login`. `tailscale serve` adds that header for tailnet
users and removes any copy a client sends; **Tailscale Funnel** serves the same
name to the whole internet without it, as do tagged devices and other proxies.
Without it the answer is `403`, logged as `web_request_refused`. A proxied
request is told by `X-Forwarded-Host`, which `tailscale serve` sets on every
request it passes on, overwriting a client's copy, while it passes the
client's `Host` on unchanged: such a request needs a name from
`allowed_hosts` and the identity, so a client that is not a browser cannot
put `Host: 127.0.0.1:…` through Funnel. A request marked
`Tailscale-Funnel-Request` (Tailscale removes a client's copy) is always
refused. The computer itself (`127.0.0.1`, no proxy headers) is not affected. `server.require_tailnet_identity`
(default `true`) is turned off only deliberately, for tagged devices. The setup
checks `tailscale serve status --json` for `AllowFunnel` and warns loudly.

Why: one command (`tailscale funnel`) would put the page on the internet under
the same name as `tailscale serve`, so the `Host` check (D34, D38) would not
stop it, and the login would be the transmitter's only protection. Tailscale
marks Funnel traffic with `Tailscale-Funnel-Request` and without the identity.
The first version checked the identity only under the tailnet name; a
security review on 14.11.2026 found that a forged `Host` skipped it. A local user of the computer
could forge the header by connecting to `127.0.0.1` directly, but already has
access to the computer, and the station login still applies.

## D56. One-command installation and a setup with the hardware checklist

`curl … | sudo bash` installs the program (Debian, Ubuntu and derivatives,
Raspberry Pi OS 64-bit, DietPi; x86_64 and aarch64). `sudo remoteg90ctl
setup` then finds the DE-19 (its serial adapter, and its sound card as the one
on the same USB hub) and the I/Q card, writes udev rules and the configuration,
and walks the operator through the hardware checklist once per radio port:
VOX off, the DE-19's jack cable in the front panel's IO/User socket (not the
rear COMM), SWR threshold, no keying when USB is plugged in, the
guard's start, the radio's identity, CAT against the display, a 2 s PTT test
and one ended by stopping the server. Transmission goes on only after an
explicit yes at the end. Any item can be skipped by typing SKIP; the skip is
recorded and the page shows a warning until the checklist is done.

The PTT tests use the ordinary `tx-test` lease, on a dummy load or on the
antenna at low power. On the antenna the server allows the CLI's test only in
SSB, with at most 1 W set, and with the whole signal inside a band that all
three ITU regions have (the CLI has no account, so no locator and no region).

## D55. Transmit audio presets

Four presets of the browser's microphone processing — DX, Local and two
operator slots — change only browser settings. They are starting points chosen
without listening tests and will be tuned on the air. Safety is unaffected:
the server's limiter and "audio only during a lease" apply as always.
