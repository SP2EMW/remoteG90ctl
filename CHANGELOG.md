# Changelog

All notable changes to remoteG90ctl are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/) with the rules in `AGENTS.md`
section 11:

- `0.x` is a development version, until `1.0.0` (what it still needs:
  `AGENTS.md` section 10).
- A release without a pre-release suffix is made only after the hardware
  checklist ([docs/install.md](docs/install.md) section 5) has been passed on
  a real G90. Until then releases are candidates (`rcN`).
- Every release that touches the guard, transmit leases, PTT or any other
  transmit safety rule has a **Safety** section.

## [Unreleased]

### Added

- Propagation: the window has two tabs, **Scans** (band conditions, the scans,
  the spots) and **Heard by**, each with its map, band choice and lists. "Heard
  by" no longer takes the map from the scans when it goes on: its reports are
  collected and wait in their tab.
- "Heard by" shows the reports of every digital mode sent from here: FT8, FT4,
  JS8, RTTY, PSK31, PSK63, Olivia and SSTV (decisions.md D70), with a checkbox for each.
  It goes on and off with Start and Stop of JS8 decoding too, with the consent
  given before; for RTTY, PSK, Olivia and SSTV press **Connect** in the tab
  (**Disconnect** ends it). Stations
  report FT8, FT4 and JS8 often, the other modes seldom.
- Propagation: the tooltip of a station on the map gives its mode, in both tabs;
  for a cluster spot when it is known.
- **Touch screens: a tap on the waterfall chooses the signal** while the RTTY, PSK,
  Olivia or CW window runs, within 200-2800 Hz of the dial on the side that is
  heard; elsewhere, and without such a window, a tap tunes as before. The place goes
  to the middle of the signal beside the finger, if one stands out. A tap on a
  cluster spot still goes to the spot. The mouse works as before.
- **Dialogs can be moved** (login, account, log QSO, the scans and the others): drag
  the heading. The browser remembers the place of each; a double click on the
  heading puts it back in the middle. Questions shown by the browser itself (OK /
  Cancel) cannot be moved by the page.
- CW window: a **zoom** button, as in the RTTY and PSK windows: the waterfall
  shows the 3.2 kHz beside the dial, sharper; pressed again, the view from
  before.
- CW window: the station clicked in the list, or with a right click on the
  waterfall, is also read by a second, closer decoder, in a field below the
  list. It copes better with weak signals, slow fading, a hand key and two
  stations in turn at different speeds (decisions.md D62), and does not take a
  stronger station beside for the chosen one in its pauses. The field closes with
  **wide**, **clear** and a retune.

- The windows open when the page was last used open again with it, each in its
  place and size, also a window that filled the page. Every browser keeps its
  own; a tab keeps its own over a reload, and a new tab starts from the last
  one used. RTTY, PSK, CW and SSTV set the radio's mode and start receiving, as
  when opened by hand (decisions.md D64); FT8/FT4 and JS8 reception waits for
  Start. The browser lets the sound out after the first click on the page
  ("click the page for sound"); decoding runs before it. Nothing transmits.
- **Olivia 8/250** (decisions.md D78): a window of its own, as PSK's. A right click
  in the middle of a signal on the waterfall chooses it; with the AFC on, a station
  up to 35 Hz off is found and followed. The text comes 3 characters every 2
  seconds, and signals well below the noise are read. Transmitting what you type
  (Enter) and macros; about 250 characters fit in one transmission. A list of the
  calling frequencies and usual places. Opening the window sets the radio to U-D.
  The station log knows the mode.
- RTTY, PSK and Olivia windows show the **SNR** of the station read, in dB against
  the noise of 2500 Hz, as FT8 and WSPR give it, averaged over about 2 seconds.
  The RTTY window says "no signal" when there is none.
- **Ctrl + Z** goes back to the previous frequency and its mode; pressed again, one
  further back (up to 20 for each VFO, since the page was opened). Tuning step by
  step counts as one change: it goes back to where the radio stood for 2 s or
  more. Off during FT8/FT4 and JS8 reception, band scans and transmission; in a
  text field it undoes the typing as before.
- DX cluster window: **FT2 is a mode of its own** in the filter, no longer part
  of DIGI: spots with FT2 in the comment, and spots without a mode of the same
  station within 1 kHz. Where DIGI was hidden, FT2 starts hidden too. A click
  only tunes the radio, as for DIGI: the page does not decode FT2.

### Safety

- Olivia transmission goes the way of RTTY and PSK: a lease of the page, renewed by
  it, the operator watchdog, the duty cycle, the band check, the limiter, the whole
  signal within 200-2800 Hz. A hidden page, Stop or a lost connection releases PTT
  and drops what waits. Nothing changed in the guard (AGENTS.md section 10).

### Changed

- RTTY, PSK and Olivia share **one list of macros**, with the name, the QTH and the
  contest number: a change in one window is there in the others. Your lists are
  put together once: RTTY's first, then what you changed or wrote in the PSK and
  Olivia windows ("QSO (PSK)" when the name is taken). The RTTY window shows a
  macro's text as it was typed; it is still sent in capitals.
- The macros of these windows stand **in rows, in the order of a contact**: start,
  answers, questions, end, parts, contest, own. Each says one thing, an answer or a
  question: CQ or answer, report, info (name, QTH, locator), station, 73. Yours
  stay: a changed one in its place or in the row "own"; the row can be changed
  under "edit macros". Check the power and the antenna in "station" and "LOTW" in
  "73 QSL" before using them.
- With **hints** ticked (off at first) the RTTY, PSK and Olivia windows mark the
  button of the macro that fits the received text: "answer" after a CQ, "info"
  after "NAME?", "73" after 73, or the next step of the contact. You choose and
  send; nothing is sent by itself. Errors in the text can give a wrong mark or none.
- RTTY, PSK and CW windows: pointing at a green callsign in the received text
  shows its country in a tooltip. The CW window's list has no "Country" column
  any more; the text has its place.
- The yellow bar over the waterfall says "Very low signal (S0)" and lists the
  possible causes: no propagation or a quiet band, the antenna disconnected or
  not tuned, RF gain turned down, or the radio transmitting. It used to say that
  the radio may be transmitting, which S0 alone does not show. The red warning,
  from the radio's power meter, is unchanged.
- The spots and the decoded calls over the waterfall are written a quarter
  larger.
- Receive audio in LSB, USB, L-D and U-D: the filter ("from", "to") has steep
  edges, so a station beside is heard much less: 100 Hz beyond an edge it is
  some 50 dB down. It adds 11 ms, shown in "processing" (decisions.md D49).

### Fixed

- Touch screens: lifting the finger after holding it on the waterfall (the right
  click) no longer tunes the radio, and a trembling finger is still a tap.
- Station log: an ADIF import no longer breaks off with "database is locked" when
  a QSO is saved at the same moment; the save waits a fraction of a second.
- Propagation: when the connection to the server broke during a scan (FT8, WSPR
  or beacons), the radio stayed on the scan's frequency, in U-D and with RF
  gain 50 %. Now it goes back as it was before the scan once the connection
  returns, unless it was changed meanwhile (decisions.md D64).
- A full disk on the server's computer no longer keeps the operator out: logging
  in and out works (a login made then lasts until the server restarts), and an
  account or password change that cannot be saved is refused with the reason and
  undone.
- Saving a long I/Q recording no longer holds up the server for a moment, which
  could have ended a transmission under way.
- A server started before its sound cards appear finds them when they do; it
  needed a restart. With only one of the two cards missing at the start, the
  restart is still needed.
- CW: the skimmer reads stations on a real band much better and writes far fewer
  letters that nobody sent. A strong station no longer raises its own threshold,
  noise no longer takes the places of stations, a station is read from its first
  letter, words that are not dots and dashes are left out, and fading and a
  change of speed are followed. The beacon scan follows fading better too.
- CW window: the automatic notch is held off while it is open, as with the
  digital modes. In U-D/L-D it took the CW signals out of what is heard and
  recorded.
- SSTV: when a stronger station came over a weaker one, its picture was cut off
  where the weaker one's ended. Now the picture scrolls up until the
  transmission ends ("256 lines +110"), and a station up to about 90 Hz off is
  drawn with its own timing and colours (decisions.md D60).
- RTTY, PSK and CW windows: after the waterfall is zoomed by hand (the wheel, two
  fingers) the **zoom** button goes out and the view stays as it is; the next
  press zooms to the 3.2 kHz again. It stayed lit, and two presses were needed.
- The receive filter on the waterfall (the light band):
  - in U-D and L-D it was missing after the page was loaded, until the mode or
    the frequency changed, and the audio filter was off with it;
  - a filter narrowed in the CW window stayed for good when the page was
    reloaded with it (press **default** once if yours is still narrow);
  - a change is drawn at once, not with the next line of the waterfall;
  - while JS8 decodes, the band shows the range the decoder searches
    (200-2900 Hz), as with FT8/FT4, not the receive filter it does not use.
- The TX tone over the waterfall: JS8's no longer vanishes at Start or on a
  change of band, and FT8/FT4's is there from Start, not from the first decode.
- The audio filters (receive, and the microphone's low cut and high cut) raised
  the sound at their edges by about 2 dB and cut late; now they are 3 dB down
  there and fall by 24 dB/octave, as described. A transmitted voice may sound
  slightly different.

## [0.15.0rc2] — 2026-12-29

A release candidate after 0.15.0rc1: a WSPR band scan, one picture of the
propagation from all the scans, a limit of repeated calls in FT8/FT4, and
transmit safety: PTT is released before anything is written to the disk, and
the power set on the radio itself is checked against the limit.

**When you update:**

- Use the `curl` command (docs/install.md, section 0); have the radio in SSB:
  the restart keys it for an instant.
- **Reload every open page**, on the phone too.
- With `safety.max_rf_power_w` set: turn the radio's power down to the limit,
  or the page refuses to transmit and to tune the antenna.
- FT8/FT4 now stops after 6 calls without an answer; "max repeats" in its
  window changes that.

**Checked only on the simulator**, not on a radio.

### Added

- Propagation: **Scan WSPR**. On each band chosen (160-10 m) the radio listens
  for one to five 2-minute WSPR slots (three by default, about 6 minutes a
  band) in U-D with PRE and ATT off and RF gain 50 %, and afterwards goes back
  as it was. The stations heard, most of them beacons with a few watts or
  less, go on the map (diamonds), in a row of the band table and in a list with
  the locator, the distance and the power they say they send. Decoded in the
  browser; nothing is transmitted or reported to WSPRnet.

- Propagation: checkboxes **FT8**, **WSPR** and **beacons** above the map choose
  the scans shown on it. With one band chosen, the coloured field is worked out
  from all those checked together, as one picture of the propagation: how
  strong a 20 W station would be heard from there. For FT8, whose stations do
  not say their power, it is rough (50 W assumed). Until now the field showed
  the FT8 scan's SNR as heard. **spots** shows or hides the crosses of the DX
  cluster spots, which have no level and are not in the field.

- FT8/FT4 window: **max repeats** (1-20, 6 by default) is how many times in a row
  the same message goes to a station that does not answer; then transmitting
  stops, as with Halt TX, and the page says why. An answer or a click on a
  message starts the count again. A CQ is not counted: it still stops after
  6 minutes without a click or key on the page.

### Safety

- At the 180 s limit the guard now releases PTT first and writes the lockout to
  the disk afterwards. Until now it waited for the write, so a disk that hung
  could keep the radio transmitting past the limit. A guard that dies before the
  lockout is written still starts locked (AGENTS.md rule 13, decisions.md D12).

- FT8/FT4, JS8, RTTY, PSK and SSTV audio stops at the sound card the moment the
  guard's lease runs out, as the voice already did. Until now a little more of
  it could reach the card before the server heard that the lease had ended; PTT
  was already released, so it mattered only with VOX on.

- With `safety.max_rf_power_w` set, the page no longer transmits or tunes the
  antenna while the radio itself is set to more power, or while the setting
  cannot be read; the message names both values, also when the power is turned
  up at the very start of a transmission. If the power is turned up above
  the limit during a transmission from the page, the transmission ends, usually
  within a second or two. The program does not turn the power down. Until now
  the limit bounded only the power set from the program (and SSTV). Without a
  limit nothing changes (decisions.md D44).

### Changed

- DX cluster: on a paused page a click on a spot only tunes the radio and sets
  its mode; no decoding window opens and the pause goes on. For the cluster on
  a tablet while another device plays the sound: the tablet tried to receive
  there and reported an error.
- Receive audio: after gaps the buffer goes back to its start sooner: after a
  minute without a gap by 10 ms every 5 s, it was 10 ms a minute. From 250 to
  100 ms it took a quarter of an hour, now a little over two minutes. On a link
  with gaps every few minutes there may be slightly more silence for the
  shorter delay; the first value of "buffer" keeps it larger.
- Propagation: in a wide window (e.g. filling the page) the lists of "Heard by"
  and of the scans are beside the map, which gets the whole height.

### Fixed

- Propagation: the map no longer shrinks as the lists fill up. In a narrow window
  a list under the map has its full height from the start and scrolls.
- Propagation: a scan started while another scan was running brought back RF
  gain 50 % at its end, not the value from before the first one.

## [0.15.0rc1] — 2026-12-26

A release candidate after 0.14.0rc2: PSK31 and PSK63 reception and
transmission, more macros in RTTY and PSK with Enter to send, calibration of
the waterfall on a carrier, a waterfall that no longer holds the audio back on
a slow link, and a guard that keeps its records when the disk fails.

**When you update:**

- Use the `curl` command (docs/install.md, section 0); have the radio in SSB:
  the restart keys it for an instant.
- **Reload every open page**, on the phone too.
- RTTY and PSK: check the power, the antenna and "LOTW" in the new macros
  before you use them.

**Tried on the radio** (one G90, remote station): PSK reception,
sending with Enter in RTTY and PSK, and the waterfall's "calibrate". The rest
was checked only on the simulator.

### Added

- PSK31 and PSK63 reception (decisions.md D75): a "PSK" window decodes one
  signal, chosen with a right click on the waterfall (or its tone), followed
  by the AFC up to 30 Hz (PSK31) or 60 Hz (PSK63) off; with zoom, as RTTY.
  Opening it sets the radio to U-D, closing it brings back the band's voice
  mode. In tests PSK31 is read to about -10 dB in 3 kHz, PSK63 to about
  -8 dB.
- PSK31 and PSK63 transmission (D75), in the PSK window as in RTTY: what you
  type and macros (call, level, TX, RX, Stop, log as PSK31 or PSK63). The
  server keys it on the set tone within the page's lease: about a second of
  reversals, the text, reversals while you type slowly, then a short plain
  tone. The whole signal must lie within 200-2800 Hz (tone 250-2750 Hz for
  PSK31, 300-2700 Hz for PSK63).
- EmComm: **sending by PSK** ("Send by PSK…", D69, D75), as by RTTY: through
  the PSK window, at its speed and tone, after a preview of exactly what goes
  out, with the procedure's "=" and "+" as they are (PSK carries all of
  ASCII), and "To EmComm" in the PSK window for a message received. The PSK
  window can be moved and resized as the others, and its button stays in the
  EmComm view.
- EmComm: PSK in the station's own list of frequencies; "Set radio" sets U-D
  with the signal on the tone set in the PSK window.
- Waterfall: **"calibrate"** (administrator, D76) puts its frequency scale in
  line with the audio: with one steady carrier heard in U-D or L-D the server
  compares its place in both for 10 s, shows how far the waterfall is off and
  corrects it on "Apply", at once and for every band and mode; "Reset" goes
  back to the configuration's scale. The radio is not changed and nothing is
  transmitted.
- The server's log has more about gaps in the audio: a gap in a signal the
  server makes (FT8/FT4, JS8, RTTY, PSK, SSTV: `tx_signal_gap`), receive audio
  lost before the page got it (`rx_audio_lost`: the card, the server, the
  link), how often the radio's sound card ran out of sound
  (`card_underruns` in `tx_audio_stopped`) and stops of the server from 0.1 s
  (`loop_stall`, was 0.5 s). `tx_audio_resumed` now counts all the voice that
  came and was dropped after a gap, and leaves out of `silent_ms` what the
  card still played.
- RTTY and PSK: **Enter sends** what is typed, with a new line at its end;
  Shift+Enter is a new line. Enter during a transmission adds the text to it;
  text that comes too late, or does not fit in the 180 s, goes in the next
  one. After Stop the text the server had not taken is back in the field.
- RTTY and PSK windows: a **frequency list** of where the mode is usually
  heard (a custom, not an allocation). A choice tunes the radio: for PSK the
  dial in U-D, for RTTY in L-D so that the listed frequency falls on the mark
  tone set. Nothing is tuned during a transmission.
- DX cluster window: **PSK is a mode of its own** in the filter, no longer part
  of DIGI: spots with PSK, PSK31 or PSK63 (also BPSK) in the comment, and spots
  without a mode of the same station within 1 kHz. Where DIGI was hidden, PSK
  starts hidden too. A click opens the PSK window with reception, at the speed
  the comment names, and tunes U-D so that the spot falls on the tone set there.
  Nothing is tuned during a transmission.
- DX cluster window: **"alert"** plays three short rising tones in the browser when
  a new spot passes the band and mode filters, also with the window closed. A station
  already on the list on that band in that mode does not sound again; at most
  one sound in 3 s, none while the station transmits or a call is being
  recorded. Off until checked; kept on the account.
- **CW, CW-R, AM and FM can be chosen in the "mode" list.** As with USB and LSB,
  the page then says that the DE-19 carries audio only in U-D and L-D and asks
  whether to stay or switch (L-D below 10 MHz, U-D above); for these four it
  also says to go back to SSB before the station is restarted, as starting the
  guard would send a short carrier. The page neither plays nor transmits audio
  in them, and a band change brings back the band's voice mode.
- **"mute speaker" in Receive audio:** mutes the speaker of the radio itself, for
  the whole station (D64). While checked, the server sets the speaker volume to
  0, also after it was turned up at the radio (within 30 s) and after a restart.
  Unchecked, the volume from before comes back, if it is known. The choice is kept
  on the server; until it is used, `radio.mute_speaker` counts. Refused during a
  transmission or a tuning. Listening in the browser does not change.
- RTTY and PSK windows: seven more macros ("call de", "PSE K", "call", "QRZ?",
  "RPT", "info", "QRL?") and a "report" field, `{RST}` in macros; it goes to
  the log as the report sent and is back to 599 after "log". Saved lists get
  the new macros once, at the end; your own texts stay, and a QSO macro you
  have not changed now sends the report from the field. Check the power and
  the antenna in "info" before using it. Up to 30 macros are kept (was 12).
- RTTY and PSK: a transmission of what you type begins with a new line, as most
  macros do, so at the other end it does not follow what was read from noise.
- RTTY and PSK: `{TEXT}` in a macro is what you typed in the text field, so an
  answer written beforehand goes out in one transmission with the calls and the
  hand-over around it (new macro "reply"). If the transmission does not start,
  the text is back in the field. Shift and a click on a macro puts it in the
  text field instead of sending it, to be changed or added to.
- Six more macros: "reply", "report" (you answered a CQ), "station", "73 QSL",
  "73 short" and "name?", added to saved lists once, at the end. Check the
  power, the antenna and "LOTW" in them before use.
- Every window except the error window can fill the page: the button beside ×
  in its title (or a double click on the title to go back), e.g. for one window
  on each of several monitors. It is kept in that browser tab, also over a
  reload; the window's own place and size come back.
- FT8 band scan: the dialog shows how long the bands and periods chosen take in
  all, and Start waits for at least one band. The time left during the scan now
  counts the wait after tuning on each band too; it was too short.
- `free TX` in the FT8/FT4 and JS8 windows sets the TX tone to the middle of the
  widest quiet place heard in the last cycles, signals not decoded included; in
  FT8/FT4 in the cycles we transmit in. With nothing free it takes the least
  busy place and says so. It does not transmit.

### Safety

- **Guard: nothing is forgotten when the disk fails and works again later**
  (D31, D43; found by a new test matrix of every way to transmit, end, fail and
  restart). A guard being stopped tries once more to save a transmission
  history it could not save; if the history file could not even be emptied, the
  next start is locked until `tx_unlock`. An antenna tuning is written to the
  guard's state before it starts (refused when that fails), so the lockout of a
  tuning that does not end within 30 s outlives a restart also when nothing
  could be written. After a crash of the guard during a tuning, a start more
  than 30 s after the tuning began is now locked until `tx_unlock`.
- RTTY and PSK: text sent with Enter too late for one transmission starts
  **one more transmission right after it**, with its own lease and all the
  limits. That start does not count as the operator's activity for the
  6-minute watchdog. Stop, a hidden page or a lost lease starts nothing more.
- **Voice after the end of the lease:** when a stall of the link outlasted the
  lease (2 s), the voice held back by it could reach the radio's sound card
  for a few milliseconds after the guard had released PTT, before the server
  heard of it. The server now plays the page's voice only as long as the
  guard's own confirmation of the lease lasts.
- RTTY, PSK and SSTV: **a page hidden while the lease was being asked for
  went on to transmit**, to the end of the text or picture (a tab changed or a
  phone locked right after TX). It now stops there too, and a lease that comes
  for a transmission already stopped is given back at once. Stop and TX again
  before the server answered sent the first text and showed the second as
  refused; the second is now the one that goes.
- RTTY and PSK: a text longer than one transmission may last (180 s, or the
  shorter limit configured) is refused before it starts, with its time; the
  guard cut it in the middle and locked transmitting.
- PSK transmission (D75) takes the RTTY path in the server: a browser's
  digital lease only, the limiter, sound to the radio only during the lease,
  one keyed signal at a time (RTTY, PSK, FT8/FT4, JS8 or SSTV), the queue
  dropped when the lease ends, a generator error ends the lease. The page's
  operator watchdog (6 minutes), a hidden page and a lost connection end it.

### Fixed

- RTTY and PSK: all macros can be edited again: what does not fit in the window
  scrolls, and a macro's name and text are in one line. In RTTY a new line
  written `\N`, as the field shows it, no longer sends the letter N.
- **Waterfall scale in new installations:** the example configuration's
  `[iq.center_offset_hz]` was about 21.5 Hz too low in every mode; now USB and
  LSB 0, CW -800, CW-R +800, AM and FM +100 Hz. An existing configuration is not
  changed: a station calibrated on the page needs nothing, and changing these
  values drops its calibration.
- **On a slow link the waterfall no longer holds the audio back.** Its lines
  piled up on the way and the audio waited behind them, at 64 kbit/s for over
  20 s, as did the server's answer to PTT, so transmitting did not start. The
  page now tells the server which lines came, and the server sends no more of
  them than the link carries: the waterfall slows down, the audio does not
  wait. On a link that is fast enough nothing changes.
- Gaps in the audio no longer click, in what is heard and on the air: the
  sound fades out before a gap and in after it.
- Transmit audio: after a gap the delay goes back to the buffer's size in a
  second or two; up to 60 ms more stayed to the end of the transmission. The
  buffer, grown after gaps, now also shrinks (20 ms a minute) in the time
  between transmissions; with short ones it never did.
- Exporting a large station log (10,000 QSOs) held the whole server up for a
  third of a second, with the audio and the lease renewals; it now runs beside
  them.
- The simulator's sound card takes sound at a card's pace: every voice
  transmission on the simulator had gaps.
- PSK: a bare carrier is shown as "carrier, no PSK" after about 2 s; it was
  "signal 99 %" with no text, as if the decoder had stopped.
- PSK reception of weak signals: in a fade the AFC stays on the station (it
  jumped to the noise, up to 20 Hz off); it goes to another one at once when
  that is clear, else after about a second of it at one place; a click takes
  it at once. The squelch no
  longer cuts the first good characters after a fade; the text shows about
  0.4 s later (PSK63: 0.2 s).
- PSK: turning the AFC off no longer loses the station: the tone stays where
  the AFC found it (it went back to the one set before, and the text ended).
  With the AFC off, a right click on the waterfall looks once for the station
  there and sets the tone on it: a waterfall column is wider than the 2-3 Hz
  needed. Transmission is on the tone shown, so on the station's.
- PSK reception: the AFC lost the beginning of the text, mostly the callsigns,
  in up to half of the tries when the station was 5 to 11 Hz (PSK31) or about
  14 to 31 Hz (PSK63) off the set tone; it found the same offset twice. Now
  read from the first word anywhere within its 30 Hz (PSK31) or 60 Hz (PSK63).
- "To EmComm" in the PSK window: a selected message in small letters went
  into the form as one piece of text; its number, address and signature are
  now recognised.
- The tip on the macros in the RTTY and PSK windows said that a click during a
  transmission adds the macro to it; it sends nothing then.
- After a transmission the S-meter shows its last reading again at once; it
  showed "TX" until the next reading, which the server sends only when the
  level changes (a steady signal kept "TX").
- A browser that translates the page (Chrome's "Translate") leaves the radio's
  names alone: NB, ATU, AGC, RF, split, Tune, A>B, the modes, the frequency and
  its unit, the window buttons FT8, JS8, RTTY, CW, SSTV and the equaliser's
  "flat" (they became e.g. "NÓTESE BIEN", "Melodía" and "departamento").
- Tuning, or changing the mode, the noise blanker or the preamp/attenuator,
  while the server was reading that setting from the radio brought the old value
  back on the page for a moment; if the last page was closed just then, the old
  frequency was saved on the account and set again at the next login. Such a
  late reading is now dropped.

## [0.14.0rc2] — 2026-12-22

A release candidate after 0.14.0rc1, for a link with gaps (LTE, a VPN):
the operator sets the audio buffers, the waterfall uses less data and can
pause while transmitting, and the server's log says how long the gaps in the
audio were.

**When you update:**

- Use the `curl` command (docs/install.md, section 0); have the radio in SSB:
  the restart keys it for an instant.
- **Reload every open page**, on the phone too.

**Tried on the radio** (one G90, remote station): the gap entries in the
server's log (`tx_audio_resumed`, `rx_audio_gap`). The rest was checked only
on the simulator.

### Added

- RTTY window: "zoom" shows the radio's passband (3.2 kHz beside the dial) on
  the waterfall, as for FT8/FT4, with 4096 points per line; again: the view
  from before. Closing the window ends it.
- Waterfall: "pause on TX" (off by default) sends no lines while transmitting
  or tuning, so the link carries less then; the radio's I/Q output does not
  show the transmitted signal anyway.
- Receive audio: "fewer packets" (off by default) sends 3 frames of 20 ms in
  one message, about 17 packets a second instead of 50, for a mobile network;
  up to 40 ms more delay.
- "buffer" under Receive audio and under Transmit audio: the operator sets
  where each buffer starts and how far it may grow after gaps, to suit the
  link (receive 60-250 up to 500 ms, default 100-250; transmit 0-500 ms,
  default 160-200). Kept on the account; transmit from the next transmission.
- Waterfall: "levels" sets the step between the levels (colours), from 0.5 to
  11.3 dB; a coarser step uses less data. From 7.5 dB the noise looks coarser
  and seek can miss a weak station.

### Changed

- "step" moved from the Waterfall block to the Radio block, with ◀ and ▶
  beside it that tune down and up by the step; it is there without the I/Q
  input too.
- RTTY reception gets the audio at 48 kbit/s, as FT8/FT4 and JS8: at -5 dB
  about half the wrong characters of 24 kbit/s (measured on test signals).
- Voice from the browser: frames waiting to be sent are skipped only past the
  transmit "buffer"'s most (default 200 ms, at least 100), no longer past a
  fixed 100 ms, so after a short stall of the link the voice the server waits
  for is not lost in the browser.
- Voice from the browser: the server's margin starts at 160 ms (was 80): over
  LTE the voice was held back 100-160 ms at a time and had gaps on the air. It
  still grows after a gap up to `[audio] tx_jitter_ms` (200 by default); the
  voice reaches the radio about 80 ms later.
- The waterfall uses less data: the levels are sent in steps of 3.8 dB (was
  0.5 dB; "levels" brings it back), nearly half less, and a screen at most
  a quarter wider than 1024 or 2048 pixels takes that many points instead of
  twice as many while the whole band is in view (most phones: about half the
  data). Zoomed in, the picture has the points it had.
- Resources window: the network figures are what the link really carried, after
  the compression; they were counted before it, so a coarser "levels" or a
  better compressed waterfall did not show. The parts (waterfall, audio, other)
  are still before the compression and say so.
- The server's log says how long each gap in the voice sent to the radio was
  (`tx_audio_resumed`: `silent_ms`, how much of it the network held the voice
  back, `late_ms`, and how many frames then came at once), to choose the
  margin for a link with gaps.
- The server's log also has the gaps in what is heard (`rx_audio_gap`): the
  page tells the server, at most every 5 s, how many gaps there were, how long
  they lasted together and the longest, the playback buffer and the delay; the
  log adds the waterfall's speed. The server itself cannot see a stalled link:
  tailscaled takes the audio at once and holds it.
- FT8/FT4 and JS8: while they receive, the waterfall has 4096 points per line
  (was 2048 on most screens), so their 3.2 kHz of the band are sharper, for
  about 2 kB/s more.
- FT8/FT4: "CQ in" (1st/2nd) changed while CQ is being called takes effect from
  the next CQ; it needed another press of CQ. At least one cycle is listened to
  between the last CQ in the old cycles and the first in the new ones. A QSO
  under way keeps its cycles.
- DX cluster window: WSPR is a mode of its own in the filter, no longer part of
  DIGI: spots with "WSPR" in the comment, and spots without a mode of the same
  station within 1 kHz. Where DIGI was hidden, WSPR starts hidden too.

### Fixed

- Without the I/Q input (`[iq] source = "none"`) the setting blocks no longer
  leave an empty column where the hidden Waterfall block was: Radio, Receive
  audio and Transmit audio close up into three columns, with their own widths
  set by the bars between them.

## [0.14.0rc1] — 2026-12-20

A release candidate after 0.13.0rc4: every part of the program was reviewed
and what the reviews found was repaired. The guard now has a system user of
its own, a radio that does not answer is left alone while it starts, and an
update that does not work goes back by itself.

**When you update:**

- **Use the `curl` command** (docs/install.md, section 0).
  `sudo ~/remoteG90ctl/install.sh` of 0.13.0rc4 and earlier does not update.
  Have the radio in SSB: the restart keys it for an instant.
- **Reload every open page**, on the phone too (server protocol version 2).
- Reading the TX log now needs `sudo`.
- On a computer with a desktop run `sudo remoteg90ctl setup` once more: it
  keeps the system's sound off the radio's sound card.
- If you moved a station with an earlier release, take `tx.jsonl` from the old
  backup before you delete it: the restore left it there (docs/install.md 8.4).
- Going back to an older release means no transmitting for 10 minutes once
  (it cannot read the new duty history).

**Tried on the radio** (one G90, remote station): the update itself, FT8, FT4
and JS8, voice and antenna tuning. **Not tried on the radio yet:** **radio is
on** after switching the radio off and on, JS8 stopped by a hidden page, the
callsign stamp on SSTV pictures, and a `config.toml` uploaded from the page.

### Safety

The guard:

- **The guard has a user of its own** (decisions.md D73): the server can no
  longer write the guard's lockout, duty history or TX log, nor signal it, and
  the guard serves the server's user only. Until now any program of the
  operator's account could connect to it while the server was down. The
  installer moves an existing station over and goes back by itself if the
  services do not come up.
- **The duty history survives a step of the wall clock** (D31;
  `tx_history.json` format 2): a clock stepped forward, followed by a restart
  of the guard, could forget the window and allow more than 420 s in 600 s.
- **Antenna tuning** (D43): refused when the duty history cannot be saved;
  until now it still went out. A guard restart during a tuning blocks
  transmitting, changes of the radio and the next tuning until the end of its
  30 s, not for a whole window. (Both found by ALIGN-Tony in a fork; fixed
  here with our own code.) The lockout after a tuning longer than 30 s, the 10 s
  between tunings and the end of an interrupted tuning in the TX log survive a
  restart or a failed write; a tuning no longer drops earlier transmissions
  from the history.
- After repeated failures the guard's restarts come ever less often (2 s to
  60 s, systemd 254 or newer): every start keys the radio for an instant.

Transmitting:

- **A radio that does not answer is left alone** (D74): after five questions in
  a row without an answer the server sends it nothing more and refuses to
  transmit or tune, since CI-V traffic while the G90 starts can upset it. When
  the radio has started, click **radio is on** on the page or run
  `remoteg90ctl radio-on`.
- **The band check sees where the radio really is** (D54): a change of
  frequency, mode, VFO or split under way when a transmission or tuning starts
  now reaches the radio first. A tuning could go out outside the band.
- **A hidden page transmits no JS8** (D68): another browser tab or a locked
  phone stops a message under way and clears HB and AUTO, as the other modes
  already stopped.
- **A lease says what it is for** (D53): voice or digital. The page's audio
  cannot carry a ready-made digital signal past the server's checks of the
  clock and the tone.
- **A failure ends the transmission** instead of keeping the radio keyed
  without sound: an error in a signal's generator, a sound card that does not
  open, a microphone that goes away, an error while a transmission starts. A
  login session that has ended cannot transmit.
- **The server stamps the callsign on every SSTV picture** (D66), in the top
  right corner; the preview shows it.
- **PTT from the keyboard only outside text fields** and dialogs (left Ctrl +
  left Alt is AltGr in Windows); another key pressed meanwhile ends the
  transmission. The operator watchdog counts only real clicks and key presses.
- **Nothing holds back a renewal of the lease:** not a flood from the DX
  cluster, a large ADIF import, a QSO saved during one, or a sound card that
  does not answer.
- **No sound server takes the radio's sound cards** (PipeWire, PulseAudio), so
  that no sound of the system can reach the radio.
- The FT8/FT4 TX tone and level stay within their limits also when they come
  from stored or imported settings.

Accounts, configuration and installation:

- **Only the administrator changes a QTH locator** (D54), which sets the bands
  an account may transmit in: in the Account window or with `remoteg90ctl user
  locator CALLSIGN LOCATOR`.
- **A `config.toml` from the page** (D72) cannot switch transmitting or tuning
  on, only off, nor change the radio's port, PTT line, identity and backend,
  where the state, logs and sockets are, or who may reach the page. It is taken
  only from the server itself.
- The guard and the server refuse to start with their state in memory or under
  `/tmp` or `/run`, also through a link, and with two equal socket paths.
  `radio.port` must name a device in `/dev/serial/by-id/` itself.
- **A restored backup brings the TX log, and never transmitting switched on.**
  It said it had restored the log, and had not. The checklist's result and the
  login sessions stay behind; the passwords are those of the copy.
- **The setup leaves no program running with transmitting on**, however its
  test transmissions end, and as root follows no links.
- **Security headers on every answer** (D34): only the server's own scripts
  run, and no other site can show the page in a frame.
- The services may use only the system calls an ordinary service needs.

### Added

- **An update that does not work goes back by itself:** when the new version
  refuses the configuration, or the guard and the server do not run with it,
  the installer puts the earlier version back. The restart and the check go on
  when the SSH session breaks; the result is in `~/remoteg90ctl-install.log`.
- **withdraw consent** beside "Heard by" (D70): ends the connection to PSK
  Reporter and forgets the account's consent. A settings file no longer
  carries it.

### Changed

- **Server protocol version 2** (docs/server-protocol.md): a lease's purpose,
  and the locator set by the administrator only. An older page is told to
  reload.
- The ADIF export holds ASCII only, as the specification asks ("Łódź" →
  "Lodz", D30). An import reads a file that is not UTF-8 as CP1250. An import
  that breaks off keeps the QSOs added so far; the same file again skips them.

### Fixed

- **An open page no longer floods the server and the radio when the radio does
  not answer:** each failed read asked for seven more, without end.
- **Decoders:** the CW window lists a strong station once, not up to seven
  times; FT8, FT4 and JS8 go on at once after the station's clock was set back;
  FT8/FT4 audio is filtered before decoding, as JS8 was; the JS8 decoder starts
  again after it could not be loaded.
- **The page:** split and ATU go back to what the radio has after a refusal;
  FT8/FT4 decodes of the band just left no longer appear under the new one;
  clicks on the CW and DX cluster lists are not lost; a refused deletion of a
  QSO says so; the band scans count a band only once the radio is there, and
  stop if it does not report it within 15 s; `/R` is no longer European Russia;
  the band list follows the account's ITU region; the error window gives UTC.
- **DX cluster:** a welcome ending in "call" no longer drops the login, a
  request for a password is shown as a failed login, and a cluster that sends
  too much is read slowly.
- **`sudo ~/remoteG90ctl/install.sh` updates the program**, installs exactly
  the chosen version, keeps the sound cards' rules, and waits for a
  transmission to end. It runs git as you, not as root.
- The uninstaller leaves programs, `tailscale serve` entries and changed
  checkouts of yours alone.
- The server starts also when the guard fails its first start.
- A request on which the server fails gets an error answer (`internal_error`),
  and later ones are still answered. Text that is not valid Unicode is refused
  instead of failing.
- A `config.toml` from the page is written whole or not at all, also on a
  nearly full disk.
- Failed logins sent at once no longer slip past the growing delay.
- **Documentation:** the README said that the configuration caps the power. It
  caps what the program sets; the power set on the radio itself goes on the
  air.

## [0.13.0rc4] — 2026-12-17

A release candidate after 0.13.0rc3: the administrator can download and upload
`config.toml` from the page, the page's settings can be exported and imported,
the Resources window lists the open pages, and "Heard by" goes with FT8/FT4
reception. Run `install.sh` once more: it installs the helper units the upload
needs.

### Safety

- **config.toml from the page** (decisions.md D72): the administrator uploads
  a new configuration; it is checked by the rules of the start (the limits of
  rule 4 included) by the server and again by a root helper
  (`remoteg90ctl-config.path` / `.service`), which keeps a copy, replaces the
  file and restarts the guard and the server. If either is not active 20 s
  later, or 5 s after that is no longer active or has restarted by itself, the
  copy goes back. Refused while transmitting; from the upload to the restart
  the server refuses new transmissions (`config_changing`). A staged file
  older than 90 s, or left from before the server started, is never applied.
  The upload window says that restarting the guard keys the radio for a
  fraction of a second (have it in SSB, D23).
- The account's **QTH locator can be changed**, only by importing a settings
  file (decisions.md D54): checked as for a new account, refused while the
  account transmits, logged; the ITU region and so the bands it may transmit
  in follow it. Until now it was set only when the account was made.

### Added

- Resources window: **download config.toml** and **upload config.toml**
  (administrator only, D72), with the changes shown before anything is sent
  and the outcome after the restart. Run `install.sh` once more to install
  the helper units.
- Account window: **Export settings** and **Import settings**: a JSON file
  with the page's settings, this browser's window layout and the QTH locator,
  to move them to another device or keep a copy. The import says what it will
  change and asks first. The radio's settings are not in it.
- Resources window: the **open pages** (administrator only): which account,
  which browser, how long connected and how much was sent and received.

### Changed

- **"Heard by" goes with FT8/FT4 reception** (decisions.md D70): Start of
  FT8/FT4 decoding switches it on and Stop switches it off. The first time it
  still asks for your consent to connect to PSK Reporter's feed; a "Heard by"
  switched on with its button stays on after Stop.

### Fixed

- Importing settings: the page settings go first and the QTH locator last,
  checked before anything is sent, so a refusal no longer leaves a new
  locator with the old settings.
- EmComm no longer says the server's clock is not synchronised on a server
  without `[audio]`: the clock is watched without it too.
- A transmission ended by its very first lease renewal (the operator
  watchdog) no longer leaves an idle renewal timer running.
- The JS8 and EmComm previews name the guard's own duty-cycle window instead
  of a fixed 10 minutes.

## [0.13.0rc3] — 2026-12-15

A release candidate after 0.13.0rc2: the duty cycle allows 420 s of
transmission in 10 minutes instead of 300 s, a transmission is no longer cut at
its start on a slow link before the first renewal arrives, and the Propagation
window shows who heard your FT8 and FT4 signals ("Heard by"). The EmComm help
has examples of our own, and vendored files name their sources and licences.

### Safety

- **Duty cycle raised** (decisions.md D71, owner's decision): the guard now
  allows at most **420 s** of transmission in any 600 s instead of 300 s; a
  configuration above 420 s is refused. Not based on a measurement of the
  radio's temperature. An existing installation keeps its value: set
  `duty_max_tx_s = 420` in `/etc/remoteg90ctl/config.toml` to use it. The JS8
  and EmComm previews show the guard's own limit instead of a fixed 300 s.
- The page renews a transmit lease **at once** when it gets it, then every
  0.5 s as before (voice, FT8/FT4, JS8, RTTY, SSTV). Until now the first
  renewal waited 0.5 s, so on a slow link (LTE) a transmission could end with
  `lease_expired` before any renewal arrived. The renewals still come only from
  the page; the 2 s without a renewal that release PTT, the other limits, the
  server and the guard are unchanged.

### Added

- Propagation window: **"Heard by"** (decisions.md D70): the stations that
  reported your FT8 and FT4 signals to PSK Reporter in the last 12 minutes, on
  the map with a field coloured by how strong they heard you, and in a list
  with the country, distance, band and time. Your browser connects for it to
  mqtt.pskreporter.info, a service run by Tom Fanning M0LTE with the data of PSK
  Reporter by Philip Gladstone: only after you agree, only while the button is
  on (closing the window does not switch it off), and only for your own
  callsign. The server does not take part, nothing is kept and nothing is
  transmitted.

### Changed

- The examples in the EmComm help and the message guide (and the test data)
  are new ones of our own: a station reporting readiness to a municipal office.
- Licence notices: the vendored ft8ts and the JS8 word list now name their
  source, author and licence in or next to the file; the comment in the receive
  processing names no-sdr's licence correctly (GPL-3.0-or-later) and the FFT
  possibly derived from it; the README says the project is not affiliated with
  Xiegu.

## [0.13.0rc2] — 2026-12-14

A release candidate after 0.13.0rc1: "Country" next to calls comes from
`cty.dat` and names islands and territories on their own, and the files based
on other projects' code name their authors and licences in full. Nothing
changes in how the program transmits, except which calls the JS8 automations
answer by themselves (Safety, below).

### Safety

- JS8 automations (heartbeat acknowledgements, AUTO) answer calls whose prefix
  is in `cty.dat` instead of the ITU's table of call series (owner's decision
  2026-12-14). Answered now: 3D2, S0, Z6, 1A, U0 to U9, L1, SS, H5, S4, V9. No
  longer: series not in use, such as DE, DI and Y2 to Y9, most of 2A to 2Z, and
  some special Canadian ones (CI3, XJ3…). By hand anything may still be sent,
  and the server's check is unchanged.

### Changed

- "Country" next to calls comes from `cty.dat` (Amateur Radio Country Files by
  Jim Reisert AD1C, MIT licence) and names islands and territories on their
  own: KH6 Hawaii, EA8 Canary Islands, GM Scotland, UA9 Asiatic Russia. Whole
  calls listed there go before the prefix; the tooltip says where else a
  prefix is used (3D2: Fiji, Conway Reef or Rotuma); stations at sea or in the
  air (/MM, /AM) are in no country and not on the map. The rough place of a
  station without a locator and the continent of a spotter come from the same
  file. The same test of a callsign reads CW and RTTY text.

### Fixed

- Authors and licences: the packing of JS8 messages into frames, the reading of
  a frame's addressee on the server and the choice of a heartbeat's tone are
  based on JS8Call-improved (GPL-3.0), and their files now say so, with the
  authors; before, two of them called the code our own. `docs/third-party.md`
  lists the sources that were missing. The program as a whole is under version 3
  of the GPL (README, "about").

## [0.13.0rc1] — 2026-12-14

A release candidate with the EmComm view, for emergency nets (decisions.md
D69): the station's message log, messages in the form of the IARU emergency
procedure, reading them by voice, sending them by RTTY and JS8, the stations
in the net, the IARU's emergency frequencies and a guide in Polish and
English. It works without internet, and no rule is loosened for an emergency.
Sending has been tried; that another station receives these messages whole has
not been checked on the air yet.

### Safety

- EmComm messages by RTTY and JS8 (decisions.md D69, owner's approval
  2026-12-13): a message goes out only on the operator's click on "Transmit",
  after a preview of the exact text, the time on the air and the share of the
  duty cycle, through the mode's own window with its leases, limits and Stop
  (JS8: each frame a lease of its own). Everything is checked again at that
  click. Refused before anything is sent: an incomplete message; one longer
  than the guard's limits leave room for; signs the mode does not carry, or
  words it takes for separators; the mode's window not running; the radio not
  in L-D (RTTY) or off the band's JS8 frequency; the server's clock not
  synchronised (JS8). Nothing is queued or repeated. The guard and the
  server's transmit path are unchanged.
- Rules for the EmComm view (decisions.md D69, D64 point 12, AGENTS.md section
  10): the message log has no path to transmitting, and "Set radio" at a
  frequency only tunes, on a click.

### Added

- **EmComm view** (decisions.md D69): the "Radio / EmComm" switch in the header
  puts it in place of the waterfall and the setting blocks; the radio's bar and
  PTT stay. A large UTC clock by the server's clock, with a warning when this
  device's differs or the server's is not synchronised; an EXERCISE switch that
  marks every new message; a "?" beside every field that says what to type
  there, in Polish with the Polish template, otherwise in English.
- EmComm: the **message log**, one for the station, with search, print and
  export (text, CSV). Messages in the form of the IARU emergency procedure (full
  or quick preamble, or free text), written, or written down as received, in
  capitals, with the words counted against the check. Each has its history:
  when, with which station, on what frequency, by which account. A correction
  keeps the first version, and only drafts can be deleted. The backup and
  restore scripts include it.
- EmComm: **"Read"** shows a message in large type, part by part, with the words
  to say in English or Polish, spelling on a click and the time on the air; the
  operator transmits with the ordinary PTT.
- EmComm: **sending by RTTY and JS8** ("Send by RTTY…", "Send by JS8…"): letters
  the mode has no code for are replaced, visibly. By JS8 a message goes as a MSG
  with JS8Call's checksum, to a station or, with a warning, to a group
  (@R1EMCOR). One sent in full is written to the log as sent, one cut short as
  "interrupted" with the reason, also when the connection broke or the page was
  closed. A message received can be passed on the same way.
- EmComm: **"To EmComm"** in the RTTY and JS8 windows and the JS8 mailbox puts
  received text into the form of a message received, its fields filled in as
  far as they can be told; you check and save it.
- EmComm: **stations in the net**: who is checked in, where, on what power, and
  the last contact, the longest silent first on a click; stations heard in the
  JS8 window are offered. "Hand over" writes down who takes over the duty.
- EmComm: **emergency frequencies** (D64 point 12): the IARU's centres of
  activity for the region of your locator, with their source, and the station's
  own list kept by the administrator. "Set radio" tunes to one; they are marked
  on the waterfall's scale and the spectrum too.
- EmComm: a **guide** in Polish and English: what to do on hearing emergency
  traffic, passing and receiving a message step by step, working without
  internet, both spelling alphabets and the Q codes.

### Changed

- `config/example.toml`: comments for every setting and section that had none:
  each `[js8]` automation with what it needs, the allowed values, and which
  service to restart after a change. No value changed; an existing
  configuration is not touched by an update.

### Fixed

- Backup and restore: `restore.sh` also brings back the JS8 mailbox, the JS8
  relay choice and the DX cluster's settings, which it left out, and
  `backup.sh` copies the JS8 mailbox consistently while the server runs.
- JS8: a word list that could not be loaded is loaded again when it is needed,
  and the window says so; before, sending did nothing until the page was
  loaded again.
- README (EN and PL): JS8 was missing from the digital modes listed under
  what the program can't do.

## [0.12.0rc1] — 2026-12-13

A release candidate with JS8, received and transmitted in its own window:
the decoder runs in the browser, the server makes the signal, and each
period goes out within a lease of the page (D67, D68). Heartbeats, automatic
replies and the mailbox are off until the `[js8]` configuration keys allow
them; relay asks the operator by default. Also: the NCDXF beacon scan, a
Propagation map that zooms and shows what the scans heard, approximate
places from callsigns, and your own waterfall colors.

### Safety

- JS8, as JS8Call-improved (code review 2026-12-12): automations wait while
  the operator has text in the text field or a message to this station is
  still coming in; heartbeat acknowledgements are not made while a callsign
  is in "to" or a message is coming in. A message passed on or handed out
  by itself that cannot go (waited a minute, refused, AUTO cleared) now
  waits for the operator's Forward or Deliver instead of being lost.

- JS8 relay (owner's decisions 2026-12-11): the administrator chooses
  `off`, `ask` or `auto` in the JS8 window for the whole station, never
  above `[js8] relay` (`auto` after a warning about ITU RR No. 25.3); the
  server sends an automatic frame beginning with ">" (a message passed on,
  an answer along a relay path) and hands out kept messages by itself only
  with `auto`; with `off` nothing is kept for others.
- JS8 mailbox (owner's decisions 2026-12-11): new automatic frames, each
  checked by the server — ACK after a MSG or MSG TO: and "YES MSG ID n"
  after QUERY MSGS as automatic replies (`auto_reply`, AUTO), "MSG ID n"
  after a heartbeat acknowledgement only with `[js8] mailbox`, and a kept
  message handed out by itself (`auto: "delivery"`) only with `mailbox` and
  `relay = "auto"`; otherwise it goes only on the operator's Deliver.
- JS8 to compound and special event calls (owner's decision 2026-12-11):
  messages, heartbeat acknowledgements and automatic replies can go to calls
  that do not fit JS8's standard 28 bits — DL/SP2EMW, or up to 9 characters
  such as HF100PZK — as in JS8Call-improved: a compound frame with our call
  and grid, then a compound-directed frame. The server accepts that pair for
  an automation, checks the addressee in the second frame, and refuses a
  compound frame alone or anything after an acknowledgement.
- JS8 automations answer only what looks like a callsign (owner's decision
  2026-12-11): heartbeat acknowledgements and automatic replies go to calls
  such as SP2EMW, HF100PZK or DR2026XMAS, never to a decoding error such as
  5MURAVO5F; the server refuses an automatic frame whose addressee does not
  look like one. By hand anything may still be sent.
- JS8: a heartbeat sent on the operator's click starts the 30 minutes of
  the automatic heartbeat again, on the page and on the server; no automatic
  heartbeat follows right after a manual one (owner's decision 2026-12-11).
- JS8 (code review 2026-12-11): the window sends nothing off the band's
  JS8 frequency in U-D — checked before every frame, as FT8/FT4 — and then
  clears HB and AUTO; reception pauses there until the radio is back. The
  server accepts a further frame of an automatic reply only from the page
  that began it and in one of the two periods after its previous frame (a
  reply cut short is not continued later). Changes of the radio during a
  transmission stay refused by the guard (now also tested for JS8).
- JS8 automatic replies (decisions.md D68): queries to this station or its
  groups (@R1EMCOR and those added; never @ALLCALL) are answered as in
  JS8Call-improved — SNR?, GRID?, INFO?, STATUS?, HEARING?, QUERY CALL —
  at the operator's tone. The reply is sent only with `[js8] auto_reply` on
  (off by default), the new AUTO checkbox in the JS8 window ticked, JS8
  reception on and the operator active in the last 6 minutes; Stop clears
  the checkbox and it is off after every page load. Without AUTO the reply
  only fills an empty text field. The server refuses a reply frame while the
  key is off, a first frame that is not a reply, and a further frame when no
  reply is under way.
- JS8: only a heartbeat and its acknowledgement must lie below 1000 Hz; a
  CQ (the same frame type) goes at the operator's tone, as in
  JS8Call-improved (owner's approval 2026-12-10). The server refused a CQ
  above 1000 Hz as a heartbeat. The 200-2800 Hz limit is unchanged.
- JS8 heartbeats and heartbeat acknowledgements (decisions.md D68): the HB
  checkbox in the JS8 window sends a heartbeat every 30 minutes and answers
  heartbeats heard (one acknowledgement a station in 30 minutes), below
  1000 Hz, each in its own lease. Only with `[js8] heartbeat` / `hb_ack` on
  in the server configuration (off by default), JS8 reception on and the
  operator active in the last 6 minutes; an automatic send does not count as
  activity. The server refuses an automatic frame whose key is off or which
  is not of its kind, and an automatic heartbeat sooner than 30 minutes
  after the last. `status` gives the `[js8]` keys; the page shows them.
- JS8 automations (decisions.md D68, AGENTS.md section 10): heartbeats and
  heartbeat acknowledgements also need the HB checkbox in the JS8 window and
  JS8 reception on; Stop of JS8 reception clears the checkbox, it is off
  after every page load, and a
  `[js8]` key set to `false` cannot be overridden from the page. Relay may
  be set in the window by the administrator only, for the station, never
  above `[js8] relay`.
- JS8 transmission, on the server (decisions.md D68; the page follows): a
  frame goes out only within the page's lease for its period, from the
  submode's start delay, through the limiter; refused without a synchronised
  clock, too late in the period, or with any part of the signal outside
  200–2800 Hz; one FT8/FT4 or JS8 signal at a time. The encoder is our own
  code; the guard's limits are unchanged.

### Changed

- JS8: our own transmissions show "-" in the dB column instead of 0
  (owner's request 2026-12-12).
- The FT8 and JS8 buttons turn green while FT8/FT4 or JS8 receives, as
  their Start, also with the window closed (owner's request 2026-12-12);
  JS8 with HB or AUTO stays orange.
- One test of what a callsign looks like for CW, RTTY and JS8 (owner's
  decision 2026-12-11): special event calls with several digits (HF100PZK,
  DR2026XMAS) and prefixes such as 3DA0 are highlighted everywhere, and
  decoding errors no longer are.
- JS8: our own message cut short (Stop, a refusal, a frame not confirmed,
  the operator watchdog, the radio tuned away) is marked on its line at once,
  e.g. "[sent 2/4 frames: stopped]", and its tooltip has the whole text that
  was to go out (owner's request 2026-12-11).
- JS8 (code review 2026-12-11): the JS8 button reads "JS8 HB", "JS8 AUTO"
  or "JS8 HB AUTO" on orange while those automations are ticked, also with
  the window closed; the report given to us that Log takes is forgotten when
  the window changes band; a click on the waterfall outside the allowed tones
  no longer changes the JS8 or FT8/FT4 tone.
- JS8: the HB button is red while a heartbeat or a heartbeat acknowledgement
  (also an automatic one) waits for its period and while it goes out.
- The JS8 window works as the FT8/FT4 window (decisions.md D64 point 11,
  D67): opening or closing it changes nothing in the radio; its Start tunes
  to the band's JS8 frequency in U-D and Stop brings back the frequency and
  mode from before; reception goes on with the window closed, and Pause waits
  for its Stop.
- The FT8/FT4 and JS8 lists show a line with the band, the dial frequency and
  the time where reception starts or moves to another band.
- While FT8/FT4 or JS8 decodes, the waterfall runs at 1 line/s (owner's
  request 2026-12-09): less data and less work for the browser. The speed
  list is locked meanwhile, and your own choice comes back when decoding
  stops; a waterfall switched off stays off.
- Propagation window: the FT8 band scan and the beacon scan switch the
  attenuator and the preamp off and set RF gain to 50 % for the scan (owner's
  decision 2026-12-09, D64 points 9 and 10; the FT8 scan switched the
  attenuator on before). Afterwards RF gain comes back too, with the
  frequency, the mode and PRE/ATT; a scan does not start while the radio's
  RF gain is not known.
- SSTV window: a range in the frequency list (3730–3740 kHz, 7035–7045 kHz)
  tunes to its middle (3735 and 7040 kHz), not to its start.
- FT8/FT4 window: the cycle list is labeled "CQ in" (it was "TX"): it is the
  choice for your own CQ only. The cycles a transmission really goes out in
  are shown beside the next message ("TX in 1st, next: …"): an answer goes
  out in the cycles opposite to the station called.
- Radio block: a list of units beside the frequency field: the frequency is
  typed and shown in MHz, kHz or Hz (owner's request 2026-12-07; kept on the
  account, MHz by default).
- FT8 band scan: the periods decoded on each band are chosen in the scan's
  dialog, 1 to 4 ("periods on a band"; four as before by default, kept on
  the account). Fewer periods make a quicker scan that hears fewer stations.
- Receive audio: what is left in the buffer above its target leaves it in
  seconds (100 ms in about 13 s): one sample in 128 is skipped from 20 ms
  above the target, not only above twice the target as before. The delay
  after a spell of jitter comes down by itself.

### Removed

- Radio block: the "fine" tuning slider (owner's request 2026-12-07). Fine
  steps stay on the arrow keys, the waterfall and the frequency field.

### Fixed

- Documentation: the server protocol lists `accounts_unavailable`,
  `atu_mismatch` and `unknown_message` and says that a JS8 heartbeat or its
  acknowledgement above 1000 Hz is refused; the guard's `status` lists
  `tuning`; the README (EN and PL) describes the JS8 automations (HB, AUTO,
  the `[js8]` keys).
- JS8, as JS8Call-improved (code review 2026-12-12): QUERY MSGS counts only
  the asker's own messages, and asked as a group that group's (not every
  group's); a message handed out names the next one waiting ("NEXT MSG ID
  n"); SNR? is answered with the SNR of the message's first frame. A
  heartbeat acknowledgement sent by hand goes below 1000 Hz, where the
  server takes it (before it was refused at a higher tone); new macro HB
  ACK.
- JS8: editing the text of a message that waits for its first frame stops
  it; Send or Enter sends it as edited (owner's report and decision
  2026-12-11). Before, a corrected typo still went out uncorrected.
  A message stopped while it waits for its period can no longer go out
  after all when Send starts another one meanwhile.
- JS8 and the beacon scan: after a retuning, the first period or slot no
  longer holds audio from before it (code review 2026-12-11).
- The approximate place from a callsign (code review 2026-12-11): Japanese
  7J-7N calls in their own call district (7K1 is Kanto), every KL digit in
  Alaska, and the KH1, KH3, KH4, KH5 and KH9 islands at their place instead
  of a mainland district.
- RTTY: the AFC no longer wanders with no signal when the radio's filter is
  narrower than the audio band: the noise floor is taken around the tones
  (±250 Hz), not over 200–2900 Hz, and the AFC moves only after 2 s of
  averaging.
- RTTY window and System log: the text follows its end again. A status line
  wrapping above the RTTY text (or the window resized) made the field
  shorter, and it stopped following for good; now only scrolling back stops
  it, and scrolling to the end starts it again.
- Receive audio: the notches work in U-D/L-D again (owner's decision, D49):
  with the DE-19 those modes carry voice. The automatic notch is held off
  only while FT8/FT4, RTTY or SSTV decodes; in CW and CW-R it stays off.

### Added

- Server log, diagnostics only (a JS8 frame cut by `lease_expired` on
  2026-12-12): at every end of a transmission `tx_renewals` gives the
  client's renewals, the longest pause between them, the time since the last
  one and the slowest forwarding to the guard; `loop_stall` is logged when the
  server's event loop was blocked longer than 0.5 s. Transmitting works as
  before.
- JS8 window: **relay** as in JS8Call-improved (decisions.md D68): a
  request to pass a message on waits for Forward in the mailbox (by itself
  with relay `auto` and AUTO); a message that came through others is
  answered back along its path; the administrator's relay choice.
- JS8 window: a **mailbox** (decisions.md D68). A MSG to you goes into
  your account's inbox; a MSG TO: from another station is kept for the
  station it names (with `[js8] mailbox` and AUTO), 7 days unless handed
  out; QUERY MSGS and QUERY MSG n are answered as in JS8Call-improved; Read,
  Reply, Deliver and Delete in the window; macros MSG, MSG TO: and QUERY
  MSGS. Groups chosen in the mailbox (e.g. @SPEMCOMM): a MSG to one goes
  into your inbox, a MSG TO: one is kept for every station that asks, each
  once (owner's decision 2026-12-11).
- JS8 window: **AGN?** macro, and AGN? from another station (to this station
  only, not to a group) puts our last message and its addressee in the
  empty text field; it is never sent automatically, Send repeats it
  (decisions.md D68).
- JS8 window: **Log** opens the station log for the station in "to", with
  its locator, the report sent (the SNR it was last heard at, "-05") and the
  report it gave you, and the mode JS8; the log has JS8 as a mode (ADIF
  `MODE` MFSK, `SUBMODE` JS8, as JS8Call-improved writes it) (decisions.md
  D67).
- JS8 window: in the messages the sender is green, the station addressed
  blue, groups violet and your own callsign bold on yellow; a click on any of
  them puts it in "to". The "to" list offers JS8Call's groups, @R1EMCOR and
  your own groups (kept on your account with "add @NAME" and dropped with
  "del @NAME" next to "to", which is wider and turns what you type into
  capitals; a group JS8Call does not number is sent as a compound callsign,
  as JS8Call does). Macros: SNR?, GRID?, INFO?, STATUS?, HEARING?, Answer (the SNR the
  station in "to" was last heard at, "SNR -05" as JS8Call writes it), GRID,
  ACK, RR and 73; a macro, and CQ ("CQ CQ CQ" with your grid, "to"
  cleared), only fill the text field, and Send transmits; HB sends at once
  (decisions.md D68).
- JS8 window, as in JS8Call-improved: the text field is as wide as the
  message list, turns what you type into capitals and keeps only what JS8
  carries (Ą becomes A, Ł is dropped); under it, the text as the other
  stations will read it. While JS8 receives, a click on the waterfall or
  the scale sets the TX tone (marked "TX"), which cannot change while a
  message is being sent, and the scale shows JS8Call's sub-bands (grey
  0-4000 Hz, yellow 500-3000 Hz, green 1000-2500 Hz above the dial; the WSPR
  range on 30 m in orange). The 200-2800 Hz limit of the server stays.
- **JS8 transmission** in the JS8 window (decisions.md D68): a message to a
  station or a group ("to"; a click on a station heard fills it in), a
  command (SNR?, SNR -12, ACK, 73, HEARING?, MSG … with JS8Call's checksum)
  or free text, a heartbeat (HB) or CQ with your grid, compound calls too;
  packed as JS8Call packs them and sent by the server one frame a period in
  the submode chosen ("TX"), at the tone and level set, each period within a
  lease of its own. Before sending, the window shows the frames, the time on
  the air and the share of the duty cycle; Stop ends it at once; after 6
  minutes without a click or key nothing more is sent. Your frames show in
  orange in the list. A heartbeat goes below 1000 Hz, as in JS8Call-improved: on
  your tone when it is at most 1000 Hz, else on a free place in 500–1000 Hz
  (nothing heard there in the last 30 s); the server refuses a heartbeat or
  its acknowledgement above 1000 Hz. The list of stations heard holds the
  senders only, never your own call; with no receive audio (the page
  paused) the window says it is not decoding.
- Propagation window: the map zooms (up to 8 times) and drags (owner's
  request 2026-12-09): the mouse wheel or two fingers zoom about where they
  are, the mouse or one finger drags, a double click or the ⤢ button shows
  the whole map again; + and − buttons in its corner. A tap or a click
  without moving still shows the bubble; the marks keep their size.
- Stations heard without a locator are placed roughly by their callsign
  (owner's request 2026-12-09): the middle of their country (Natural Earth),
  or of their call district in the largest countries (USA, Canada, Russia,
  Japan, Australia, Brazil, China; Hawaii, Alaska, Puerto Rico by prefix).
  On the Propagation map they are empty squares, with "approx." and the
  area in the bubble, and count half in the SNR field; in the JS8 window's
  station list the locator column shows "~JO72", with the area in the
  tooltip. DX cluster spots of the last 30 minutes are small crosses on the
  Propagation map, by band, placed the same way; in the DX cluster window
  the country's tooltip gives the area. The list under the map ("Stations not on the
  map") keeps only the stations that could not be placed at all.
- **JS8 reception** (decisions.md D67, D64 point 11): the "JS8"
  button opens its window, whose Start tunes the radio to the band's JS8
  frequency in U-D (JS8Call's list, 160 to 10 m) and decodes every whole
  period of Normal (15 s), Fast (10 s), Turbo (6 s) and Slow (30 s) in this
  browser, on the audio before any processing; each submode can be switched
  off. Messages are joined frame by frame (heartbeats, CQs, directed
  messages, text), with the time, the submode, the SNR and the tone, as
  JS8Call does: a message whose first frame was not decoded is shown as a
  fragment ("… HELLO"), one whose last frame does not come within two
  periods as incomplete; the same frame decoded on several tones is shown
  once. The stations heard are listed with their grid and the strongest
  SNR. Stop puts the
  radio back as it was. Our own decoder after JS8Call-improved (GPL-3.0);
  JS8Call's word list (2.4 MB) is loaded only when the window decodes.
- Propagation window: what the last scans heard, drawn on the map (owner's
  requests 2026-12-07 and 2026-12-08). A switch right above the map shows
  one band or all. Beacon scan: a line along the great circle to each beacon
  heard, in the band's color; the weaker the dash still heard, the thicker;
  dashed when the callsign was not read. FT8 band scan, with one band
  chosen: a field around its stations colored by the SNR heard, like a
  hypsometric map: 5 dB bands from blue at -20 dB to red at +10 dB, opaque
  where many stations were heard, a faint glow around a lone one, empty
  where nobody was heard. With "all": the stations, beacons and lines of every
  band, without the field.
- Propagation window: the **NCDXF beacon scan** ("Scan beacons"; decisions.md
  D64 point 10, owner's decisions 2026-12-07). On each beacon band chosen
  (14.100, 18.110, 21.150, 24.930, 28.200 MHz) the radio listens 1 kHz below
  the beacon in U-D, with PRE and ATT off, for one 3-minute cycle (all 18
  beacons). In each 10-second slot the beacon's one-second dashes (100, 10,
  1, 0.1 W) are found in the receive audio and its callsign is read by the CW
  decoder. On the map each beacon gets a circle for each band scanned, in
  the band's color: filled when heard with the callsign read, a ring when
  heard without it, a grey dot when not heard; the larger, the weaker the
  dash still heard; the bubble gives the power, the level of each dash
  heard above the noise (100 W and the weaker ones) and the time. Under the map, the
  whole result as a table: a row for each beacon, a column for each band
  scanned. In the band table, a "beacons" row: the beacons heard on each
  band and the weakest power heard. Results stay for 3 hours. Nothing is transmitted; the scan
  is started only by its button, and is stopped, with the radio put back as
  it was, as the FT8 band scan is (PTT, a call, a tuning, another decoding
  window, a setting changed after a question, a closed page).
- Waterfall: your own colors (owner's requests 2026-12-06). The "colors"
  button in the Waterfall block opens the "Waterfall colors" window: six
  colors, from the noise to the strongest signal, with smooth steps between
  them and the palette shown under them; a change colors the new lines,
  "default" brings the default back. Kept on the account. The colors lie
  at 0, 20, 45, 65, 85 and 100% of the scale, as in the palette the waterfall
  always had (dark where the noise lies), which is the default.

## [0.11.0rc1] — 2026-12-06

A release candidate that sends SSTV pictures: Martin 1 and 2, Scottie 1 and
2, Robot 36, from the SSTV window, within the page's lease, with a power
limit and a pause between pictures (D66). SSTV reception decodes pictures up
to about 1 kHz off, sharper and less noisy, and a click on the waterfall
tunes to a picture. Also: recording of receive audio, listening in the
background on a phone, the band's mode remembered per band, and settings
kept per account across devices.

### Safety

- SSTV transmission (decisions.md D66), on the server: a picture goes out only
  within the page's lease and through the limiter; the server refuses it when
  the radio is set above the installation's limit (`safety.max_rf_power_w`,
  or the G90's full 20 W without one; owner's decision 2026-12-06), and
  before 2 minutes plus the last picture's
  length have passed since its end. The guard's limits are unchanged.
- SSTV transmission also in Martin 2 and Scottie 2 (D66, owner's decision
  2026-12-06): the same checks, pauses and power limit as the other modes;
  shorter pictures (about 58 s and 71 s).

### Changed

- SSTV reception: sharper and less noisy pictures. A pixel is the mean over
  its whole width (before: one sample at its start), and a picture whose sync
  pulses are lost in noise no longer runs off sideways: those lines are drawn
  by the line length of the whole picture, not of its last four lines
  (owner's choice 2026-12-06).
- The other VFO's frequency is read once a second instead of twice, with the
  radio's other settings: two CAT exchanges a second fewer (code review
  2026-12-04).
- SSTV: a picture whose sync pulses are gone for 8 lines (the signal faded or
  stopped) gives way to another transmission joined without its VIS code,
  which starts its own picture; before, it waited until the lost picture had
  been drawn to its end by the timing (up to about 2 minutes in Martin 1). The
  same transmission coming back after a fade goes on in its picture (owner's
  request 2026-12-05).
- The band's mode comes back whenever you move to another band from the page,
  not only from the band list: a typed frequency, a click or a drag on the
  waterfall, the arrow keys or Seek (owner's request 2026-12-05). A band never
  used gets the mode usual on it: L-D below 10 MHz, U-D above. A DX cluster
  spot and the decoding windows still set their own mode; a band changed at the
  radio itself changes nothing (decisions.md D64).

### Added

- SSTV: a picture off by up to about 1 kHz is decoded without retuning: its
  VIS header is found in the spectrum and the decoder moves to it; the tuning
  hint shows how far to tune (before: up to 150 Hz). Off upwards, the radio's
  filter may cut the white part of the picture (owner's request 2026-12-06).
- SSTV window: a click on the waterfall or the scale tunes the radio so that
  the sync line (1200 Hz) falls on the clicked place, to 10 Hz whatever the
  tuning step; with FT8/FT4 reception running, the click still sets its TX
  tone (owner's request 2026-12-06).
- SSTV window: a "log" button, as in the RTTY window: the station log opens
  with the mode SSTV and the call taken from the reply under Send (owner's
  request 2026-12-06).
- Station log: the mode SSTV (ADIF `MODE` SSTV), with 595 as the default
  report (owner's request 2026-12-06).
- SSTV: tuning lines over the spectrum and the waterfall while the SSTV
  window is open: "sync" (1200 Hz, orange), "black" (1500 Hz) and "white"
  (2300 Hz, green) with the picture's band between them, above the radio's
  frequency in U-D and below it in L-D; they follow the tuning (owner's
  request 2026-12-06).
- SSTV: sending pictures from the SSTV window ("Send", decisions.md D66):
  Martin 1, Scottie 1 or Robot 36; the logo with the program's version, a
  file, the phone's camera or the received picture shown, cut to fill the
  frame; at the top a CQ text or a reply (one of them), at the bottom "de" and
  your callsign (with "73" after a reply); a preview of exactly what goes out.
  A warning from 10 W, no sending above the installation's power limit, with
  the reason; the time to
  the next picture is shown; a confirmation before the first picture, the
  progress and Stop while it goes out; the decoder ignores our own picture.
- SSTV transmission on the server (decisions.md D66; the page follows):
  Martin 1, Scottie 1 and Robot 36, our own encoder, checked by the page's
  decoder in the tests. `POST /api/sstv/picture` takes the picture, and
  `sstv_start` sends it within the page's lease (docs/server-protocol.md).
- System log: when a page's connection ends, the server writes why
  (`page_closed`): `client_closed` (the page closed it, with its close code),
  `no_pong` (no answer to the server's ping within 10 s: a frozen page or a
  cut network), `send_timeout`/`send_error` (with what could not be sent:
  messages, audio or waterfall), `connection_lost`, `connection_error`,
  `server_closed` (logout, takeover, end of the session) or `bad_message`,
  and how long it was connected. To tell why a phone's page drops when it
  goes to the background (owner's request 2026-12-02).
- Receive audio: a "background" switch (owner's decisions 2026-12-02 and
  2026-12-03) lets the receive audio keep playing in the background (screen
  locked or another app open): while listening, the browser's media player
  also plays a silent loop, with a player notification (frequency and mode;
  pause and play stop and start listening), so a phone keeps the page going.
  The radio's audio goes the usual way, without extra delay. Off by default;
  transmitting and the decoders are unchanged.
- Receive audio: **● Record** (owner's order 2026-12-03) records what you
  hear, after the processing (filters, notch, noise reduction, equaliser) and
  before the volume, to a WAV file downloaded to your device (24 kHz, 16 bit,
  mono; the name gives the start in UTC, the frequency and the mode). It ends
  on Stop, after 5 minutes or when listening stops. Nothing goes to the
  server or the radio; it has nothing to do with Rec in Transmit audio.

- SSTV window: when a picture's tones are 20 Hz or more off, the state line
  shows by how much and how far to tune (e.g. "offset +60 Hz → tune +60 Hz";
  the direction follows the sideband). Display only: the radio is not tuned.

### Fixed

- SSTV: a transmission joined without its VIS code sometimes started no
  picture at all (about 40% of Robot 36 pictures, 13% of Martin 1): pulses in
  step with the timing of the last transmission, which ran on long after it,
  were taken for that old transmission. They count as its own now only while
  it is still heard. After a retune, the same transmission starts a new
  picture (marked "joined late") instead of none until its next VIS code
  (owner's choice 2026-12-05).
- Two devices logged in to the same account no longer overwrite each
  other's settings: a page sends only the settings it changed and the server
  adds them to those kept; the band memory (frequency and mode) is kept per
  band (owner's request 2026-12-05). Settings changed on another device show
  after a reload.
- A DX cluster spot of another digital mode (WSPR, PSK, JS8…) no longer
  leaves its U-D as the band's mode: back on the band later, your voice mode
  comes back (owner's report 2026-12-05).
- The screen no longer flashes white for a moment before the page loads
  (owner's report 2026-12-04): the page declares a dark colour scheme and a
  black background before its stylesheet.
- SSTV: a picture whose signal is off by more than 50 Hz (a slightly
  mistuned radio or sender) was not started from its VIS code, so most
  pictures showed "(joined late)" (owner's report 2026-12-03). The header is
  now taken up to 150 Hz off; the break pulse is found by a second, wider
  search and checked against the leader tone. In tests (Robot 36 through
  Opus 16 kbit/s, with noise) the VIS code is found from -120 to +120 Hz
  where before only to about ±45 Hz, with no loss at 0 Hz and no false
  pictures from noise alone.
- RTTY and CW windows: special event callsigns with a suffix of up to 7
  letters (e.g. DM4RLENE) are highlighted and picked up; before, at most 4.

### Removed

- Taking over the settings a browser kept before accounts existed: an account
  with no settings now starts from the defaults. The single custom transmit
  audio preset of the first version is no longer read; Custom 1 and Custom 2
  are kept (code review 2026-12-04).

## [0.10.1rc1] — 2026-12-01

A bug-fix release candidate after the code review of 2026-11-30. An FT8 band
scan no longer lets anything transmit while it runs; closing FT8/FT4 or the
end of a scan puts the radio's mode back correctly; the DX cluster cannot end
the server and keeps more spots; the Propagation window estimates the bands
closer to what an FT8 scan hears and shows the stations on its map in a
bubble; the notch is off in U-D/L-D. Not yet checked with the hardware
checklist on the radio.

### Safety

- FT8 band scan (code review 2026-11-30, owner's decision 2026-11-30): while
  it runs, PTT, an automatic call and antenna tuning only stop it and put the
  radio back (frequency, mode, PRE/ATT), and transmit nothing; the next press
  transmits. Before, an automatic call went on transmitting on the scan's FT8
  calling frequencies, and PTT could key on the scan's frequency in U-D with
  the attenuator, leaving the radio there. A scan does not start while the
  page transmits or calls.

### Changed

- Propagation window: the list under the map is titled "Stations without a
  locator" (the stations with one are on the map).
- Propagation window: pointing at a station on the map (a touch on a phone)
  shows a bubble with the stations there: band, call, country, locator, SNR,
  time and distance from this station's locator.
- Documentation: the README (English and Polish) describes SSTV reception,
  the DX cluster, the Propagation window and the FT8 band scan, and no longer
  says FT8/FT4 are the only digital modes; the installation guide names the
  third service, `remoteg90ctl-cluster`.
- Propagation window, the band estimate: the daylight of the path is the
  average of the eight directions around the station, not the lightest one,
  so after sunset in winter the high bands close as an FT8 scan hears them
  (before, a point 1500 km west kept a full day's MUF for two hours); solar
  activity (act, eru, maj) lowers the bands only while the Sun is up at the
  station.
- Propagation window: the band estimate is also worked out at once when a new
  solar report comes in, and still every minute; the cluster and FT8 scan rows
  follow the spots and the scan.

### Fixed

- DX cluster (code review 2026-11-30):
  - a message from the cluster process with a frequency too big for a float
    no longer ends the server; no message from that process can end it now;
  - spots from AR-Cluster and CC Cluster nodes with the spotter's state after
    the time (`0012Z PA`) are no longer dropped;
  - rows of an old `sh/wwv`/`sh/wcy` answer (older than six hours) are not
    taken as the current solar report; the Propagation window ages a report
    by the time it is for, not when it came in;
  - `bye` goes only to a session the cluster logged in (not after a refused
    login, where it would be typed as a callsign).
- Propagation window: the SFI and K trend arrows compare reports of the same
  kind (WWV with WWV, WCY with WCY).
- FT8/FT4: changing "CQ to" only keeps it for the next CQ; it no longer
  stops a QSO or transmission under way.
- RTTY: text typed while a transmission finishes stays in the field for the
  next one (it was dropped), and a macro clicked then says it was not sent;
  text typed while a transmission started stays in the echo.
- The page (code review 2026-11-30):
  - closing FT8/FT4 and the end of an FT8 band scan put the frequency and
    mode back through the page's radio state, so a window opening at the
    same moment (CW, SSTV, a spot) sets its own mode correctly; before, the
    radio could stay in LSB/USB (no audio through the DE-19) or in the wrong
    sideband, remembered for the band;
  - FT8 band scan: one scan at a time (two could start while listening
    started); it needs the radio's PRE/ATT read first, so the attenuator is
    always put back; a page closed during the scan tries to put the radio
    back; decodes of a scan just ended no longer count in a new one; a real
    change of the frequency within 5 s of a "go on" is noticed;
  - closing the CW window puts back the receive filter from before the
    skimmer narrowed it, also for a mode changed while the window was open;
  - CW, RTTY and SSTV windows closed while listening was starting no longer
    go on decoding unseen (nor leave a second timer or decoder);
  - RTTY: "Log", a macro edit or a name/QTH change no longer resets the
    decoder and AFC; a right click on the other side of the dial no longer
    sets mirrored tones;
  - FT8/FT4: a CQ with a one-letter modifier (`CQ E …`) shows its sender,
    its country, and counts in the band scan.
- Receive audio: in U-D/L-D (FT8, FT4, RTTY, SSTV) both the automatic and the
  manual notch are off and cleared; neither can be set until the mode
  changes. Before, only CW turned the automatic notch off, although
  `AGENTS.md` section 10 asks for it in the digital modes too.

## [0.10.0rc1] — 2026-11-29

A release candidate with new receive and operating features: RTTY
transmission, reading CW (a skimmer), SSTV pictures, DX cluster spots in a
window and over the waterfall, and a Propagation window (solar figures, grey
line map, band conditions, an FT8 band scan). FT8/FT4 can call a directed CQ.
The page's layout is kept per browser. Not yet checked with the hardware
checklist on the radio.

### Added

- FT8/FT4: a "CQ to" field next to CQ for a directed call, e.g. DX, JA, VK,
  NA, POTA or 3 digits: CQ then sends "CQ DX SP2EMW JO93"; empty, a plain CQ
  as before (owner's request 2026-11-29). Anything else, or a nonstandard own
  call (no room for it), is refused with a message and nothing is sent. The
  lease, limits, operator watchdog and checks are unchanged.
- An FT8 band scan that ends before its last band says why, after its
  results ("stopped: no receive audio for 10 s, on 20m", PTT, the PTT keys,
  a frequency or setting changed, another decoding window, Stop scan, the
  window closed), also in the browser's console (owner's report 2026-11-29: a
  scan ended after its first band without a word).
- The SSTV window has a list of the frequencies where SSTV is usual (80 m
  3730-3740 EU / 3845 NA, 40 m 7035-7045 narrow / 7165 EU / 7171 NA, 30 m
  10132, 20 m 14230 / 14233 / 14240, 17 m 18117 / 18160, 15 m 21337 / 21340,
  12 m 24927 / 24940 / 24975, 10 m 28677 / 28680 kHz; a range is tuned at its
  start); picking one tunes the radio in the window's mode, and pictures are
  still received on any other frequency (owner's request 2026-11-29).
- A DX cluster spot in a narrow (digital) segment of the band plan with no
  word for a digital mode is CW, not DIGI (owner's decision 2026-11-29): in
  the CQ WW CW contest the CW stations around 1839, 3571 and 7043 kHz were
  shown as DIGI. FT8/FT4 are still told by their calling frequencies, other
  digital modes by a word in the comment.
- DX cluster spots tell their mode better (owner's decision 2026-11-28): a
  mode word in another spot of the same station within 1 kHz counts (e.g.
  "CW 28 WPM" from a skimmer); a spot in an all-mode segment with nothing to
  tell CW from SSB shows "?" instead of "SSB", appears with CW or SSB ticked
  and tunes as SSB. In the CQ WW CW contest the CW stations around 7055 kHz
  were all shown as SSB.
- The RTTY window highlights callsigns in the received text in green, as the
  CW window does; a click on one puts it in the call field (owner's request
  2026-11-28).
- The band estimate uses more of the reports (owner's request 2026-11-28, as
  close to reality as a rough estimate can be): A 20+ and 30+ lower the MUF
  as K 4 and 5+ do (the ionosphere recovers more slowly than K); solar
  activity on a daylit path lowers the bands below 15 MHz a step (act, eru),
  a major flare the bands below 21 MHz and below 10 MHz to poor; a new row
  "long path": a step below the short path, and with aurora (Au=yes) below
  14 MHz poor and above another step down. The tooltips say what lowered a
  grade.
- More from the WCY and WWV reports in the Propagation window (owner's
  request 2026-11-28, texts approved): an arrow at SFI and K for the trend
  against the report before (↑ ↓ →); from the newest WCY report, warnings
  "Geomagnetic storm likely: expected K 5 (now 2)" (expected K 4 or more and
  above K; the band estimate then uses it), "Solar activity: eru — sudden
  fade-outs possible on the daylit side" (act, eru, maj) and "Aurora: paths
  near the poles (e.g. to North America, Japan) may be weak". The server keeps
  the reports of the last six hours.
- Opening the Propagation window asks the DX cluster for the solar figures
  (owner's request 2026-11-28, D63): the cluster process sends the fixed
  commands `sh/wwv` and `sh/wcy`, at most once an hour for the whole station
  (the time of the last query survives a restart), and reads the rows of the
  answer like the announcements; the newest report is shown.
- The DX cluster's spots of the last hour survive a restart of the server
  (owner's request 2026-11-27): saved every five minutes when new ones came
  and when the server stops; older ones are dropped, so after a longer break
  the list is empty.
- Band conditions in the Propagation window (owner's request 2026-11-27): a
  table of the bands with the spots heard by spotters on the station's
  continent (from its QTH locator; the spotter's continent from the locator
  its spot carries, else from its call) in the last 30 minutes (from the DX
  cluster, no new connection), the stations heard and
  their median SNR (best and weakest in the tooltip) in the last FT8 band
  scan, both coloured green (10+), yellow
  (3-9) or red (0-2), and a rough estimate from SFI, K, the season and day or
  night about 1500 km away, with the F2 layer lagging the Sun (not a
  measurement), in the same colours but dimmer.
- FT8 band scan in the Propagation window (owner's request 2026-11-27,
  decisions.md D64 point 9): "Scan FT8 bands" asks for the bands, then on each
  one tunes the FT8 calling frequency in U-D with the attenuator on, decodes
  four full 15 s periods and puts the stations heard on the map (coloured by
  band; those without a locator in a list with their country). At the end, or
  when stopped, the frequency, mode and PRE/ATT from before come back.
  Another decoding window, a DX cluster spot or any change of a radio setting
  from the page asks whether to stop (on "go on" the change is not sent); PTT
  and audio that stops flowing (a sleeping phone) stop it; a hidden page goes
  on; closing the window warns first. The results
  stay until the next scan, at most three hours (in this browser). Nothing
  transmits.
- Propagation window (owner's request 2026-11-27): the "Propagation" button
  opens a window with the solar figures (SFI, A, K) of the last WWV or WCY
  report the DX cluster sent by itself (nothing is asked of the cluster; the
  report is kept six hours, also across restarts, unless a newer one comes), the
  UTC time, and a map of day, night and the grey line with the Sun overhead
  and this station's locator. Land outlines from Natural Earth (public
  domain), shipped with the program. Display only. SFI, A and K are coloured
  green (good), yellow (fair) or red (poor) for HF: SFI 120+ / 80-119 / below
  80; A below 10 / 10-29 / 30+; K 0-2 / 3-4 / 5+. Each has a sign (☀ SFI,
  ◎ A, ϟ K) and a tooltip saying what it measures.
- "Country" next to calls (owner's request 2026-11-27): a column in the DX
  cluster window, the FT8/FT4 list (the sender) and the CW window (the call
  read last), and in the tooltip of a spotted call over the waterfall. The
  country is the state the call's series is allocated to in the ITU's table
  of call sign series (Radio Regulations, Appendix 42), shipped with the
  program, whatever the station log holds. It is not a DXCC entity: KH6 shows
  the United States, VP8 the United Kingdom, BV China; calls the table cannot
  place (1A, 3D2) show nothing. The column shows a short name (United
  Kingdom, Russia, United States, Aruba); the full ITU name is in its tooltip.
- DX cluster, server side (decisions.md D63): a new process,
  `remoteg90ctl-cluster`, keeps one telnet connection to the DX cluster the
  administrator sets and passes the spots to the server; it is the only
  process with network access, runs as a user of its own and reads nothing of
  the station. It sends the cluster only the callsign at login. Installed and
  enabled by the installer (`remoteg90ctl-cluster.socket`). Server requests
  `cluster_subscribe`, `cluster_config` and `cluster_set`
  ([docs/cluster-protocol.md](docs/cluster-protocol.md),
  [docs/server-protocol.md](docs/server-protocol.md)).
- DX cluster on the page (D63): the "DX cluster" button opens a window with
  the spots of the last hour, filtered by band (160-10 m) and mode (CW, SSB,
  FT8, FT4, RTTY, SSTV, DIGI; the mode from a word in the comment, else the FT8/FT4
  calling frequencies, else the IARU band plan segment). A click on a spot
  tunes the radio and sets the mode, always U-D or L-D (the DE-19 carries the
  radio's audio in them alone): CW in L-D below 10 MHz and U-D above, with the
  tone at 700 Hz; SSB on the spot, L-D below 10 MHz and U-D above; FT8/FT4 on the calling frequency in U-D; RTTY in L-D with
  the RTTY window's mark tone on the spot; SSTV on the spot, L-D below 10 MHz
  and U-D above; other digital modes in U-D with the signal at 1.5 kHz. An
  FT8/FT4, RTTY, CW or SSTV spot also opens its window and starts reception
  (an FT8/FT4 window already on that mode and band only shows); an SSB spot
  closes the decoding window open, with its decoding. The administrator sets the
  cluster (host, port, callsign) in the window. "spots" in the waterfall block
  writes the calls of the last 15 minutes, as filtered, at the top of the
  spectrum, also beside FT8/FT4, RTTY and CW; a click on one tunes to it.
- SSTV reception (decisions.md D60): the "SSTV" button opens a window that
  shows each picture line by line as it is received, decoded in the browser
  from the audio before any processing. The mode is found by itself, from the
  VIS code or, when joined later, from the sync pulses: Martin 1/2, Scottie
  1/2/DX, Robot 36/72, PD 50-290 and Wraase SC2-180. The last 12 pictures stay
  in a list for the page; "save PNG" saves the one shown. Reception only;
  the decoder is a port of Robot36 by Ahmet Inan (0BSD).
- CW skimmer (decisions.md D62): the "CW" button opens a window that finds
  CW signals in the U-D/L-D passband and reads up to 8 at once in the browser,
  from the audio before any processing (tone, radio frequency, speed and the
  text of each; the last call read in green, and over the waterfall). A click
  on a signal narrows the browser's receive filter around it (200, 300 or
  500 Hz), and so does a right click on the waterfall, around the clicked
  place (while RTTY runs, its tones keep the right click); a new width in the window applies at once, to the filter and its
  band on the waterfall; a retune starts the list over (the calls do not move
  with the scale); "wide" brings the filter from before back. Our own decoder: the
  speed of each word is taken from its own elements, and each signal's filter
  narrows with its speed (half a dot: about 33 Hz at 20 WPM), so weak signals
  read better; noise peaks give their channel up to a stronger signal. Uneven
  keying, as by hand (elements 20 % off, dashes 2.7-3.3 dots), reads as
  well as even keying. Long gaps between characters (slow senders, Farnsworth
  spacing) are learnt per signal, so the words and the call come out right;
  speeds down to 4 WPM are followed.
- RTTY reception (45.45 baud, 170 Hz shift; decisions.md D61): the "RTTY"
  button opens a window with the received text. Decoded in the browser from
  the audio before any processing. The mark tone is set in the window or by a
  right click on the waterfall (the pair goes around the click; a left click
  tunes the radio as always); "REV" swaps mark and space; the two tones are
  orange lines over the spectrum and the waterfall. A squelch keeps noise
  from printing between the transmissions: text is shown only while one tone
  clearly stands over the other. "AFC" (on by default) follows a station up
  to about 80 Hz off the set tones and a shift other than 170 Hz (200 by
  some); the orange lines show the tones decoded and the window the offset
  found. Transmission stays on the set tones.
- RTTY transmission (D61): "TX" sends what is typed in the RTTY window and
  ends the transmission after it, as a macro does (no idle carrier while
  nothing is typed), "RX" sends what still waits and stops, "Stop" stops
  at once; macros for ordinary contacts and contests (CQ, answer, QSO, BTU,
  73, CQ TEST, exchange with a contest number, TU, AGN, my call; editable,
  kept on the account) transmit only on a click. "log" opens the station log
  with the call and RTTY (new log mode, ADIF `RTTY`).
- The about window ends with a note on how the program was made: the
  author's idea, requirements, safety rules and tests on a G90; the code
  written by an AI model (Claude, Anthropic) following those rules.

### Changed

- The page's layout (the place and size of the floating windows, the
  waterfall's height, the column widths) is kept in the browser, not on the
  account, so a phone and a computer each keep their own (owner's request
  2026-11-29); a browser without one starts from the layout the account had.
  The settings inside the windows stay on the account.
- The RTTY, CW and SSTV windows set the mode usual on the band and keep it on
  every band change while they are open: RTTY L-D on every band, CW and SSTV
  L-D below 10 MHz and U-D above. That mode is not remembered for the band;
  closing the window brings back the voice mode remembered there. A CW spot
  opens the CW window, as RTTY and SSTV spots open theirs; an SSTV spot below
  10 MHz tunes in L-D.
- The station log's form shows the QSO's date and UTC time all the time
  (date and HH:MM:SS); they follow the clock every second until typed in,
  and again after Save or Clear. The QSO gets what the fields show.
- Only one of the FT8/FT4, RTTY, CW and SSTV windows at a time: opening one
  (button or F8/F4) closes the other, with its reception and any
  transmission of its own; FT8/FT4 gives the radio back its frequency and
  mode from before, as its "Stop" does.

### Safety

- RTTY transmission goes the FT8/FT4 way (D53, D61): the page holds an
  ordinary lease and renews it; the server makes the signal and feeds it to
  the radio only through the voice path's limiter and only within that lease
  (`rtty_start`, `rtty_text`, `rtty_end`; browser only). A released or
  expired lease, a silent page or a stuck card stop the sound at once and
  drop what waits; idle characters are sent only within the lease. The page
  stops after 6 minutes without the operator's activity, and when it is
  hidden; macros transmit only on a click. Guard limits unchanged.

### Fixed

- The DX cluster shows "connected" only once the cluster has answered the
  callsign (a welcome, a spot, its prompt); until then "logging in", and the
  solar query is not sent. No answer within 30 s, or a new request for the
  callsign, ends the attempt with that reason and it is tried again later.
  Before, a node that took the callsign and then stayed silent looked
  connected, and `sh/wwv` went to it as a callsign.
- The DX cluster process says `bye` before it closes a logged-in session
  (another cluster set, the cluster turned off, the service stopped), so a
  node does not keep a dead session and refuse the next login with the same
  callsign ("Existing session preserved"). A session the cluster closed gets
  nothing more (D63).
- DX cluster: when the cluster closes the connection, its last line (e.g. why
  it refused the login) is in the log and the window's status, shortened and
  as text; after a session that lasted, the retry delays start over; the
  process no longer logs an error on stop about the socket systemd owns.
- The FT8 band scan showed the SNR with all its decimals (13.327366449884387);
  it is now whole dB with its sign (+13), and the band table shows the
  median.
- FT8 band scan: a change of frequency made outside the page (the radio's
  knob, another program) went unnoticed and the scan went on off its band;
  it now asks, and "go on" tunes back to the band.
- The mode remembered for each band: a click on a DX cluster spot on another
  band, and closing FT8/FT4 after its band was changed, stored the new mode
  for the wrong band (the mode was sent before the frequency, and the radio
  reported it on the band left behind). The frequency is now sent first.
- Movable windows no longer grow by their padding and border each time they
  are moved or their corner is caught: the size kept is the size shown.
- The station log takes long special event calls (e.g. PH40EUDXF): up to 15
  characters in each part of a call, 20 in all.
- The SSTV button no longer widens the first column of settings: Log, FT8,
  RTTY, CW, SSTV and PTT stand in one row above the columns.
- `docs/third-party.md`: fldigi's licence is GPL-3.0-or-later (it said
  GPL-3.0); the Baudot and Morse tables are listed as data from their
  standards; the check that the RTTY and CW code was not copied is recorded.

## [0.9.2rc1] — 2026-11-24

A release candidate: the page installs as an app, works better on a phone
(windows that fit the screen, reconnecting after the phone is unlocked), and
receive audio over a slow link has a larger buffer. FT8/FT4 shows the whole
transmitted band. LoTW upload is done with TQSL on the operator's computer.
No change to the transmit path.

### Added

- The page installs as an app on phones and computers (a web app manifest
  with 192 and 512 px icons): an icon and a window without the browser's bar.
  Manifest only, no service worker, so the page always comes from the server.
  The about window has an "install as app" button when the browser offers
  installing (Chrome, Edge), and otherwise says how to do it from the menu.

### Changed

- LoTW: the operator uploads the log's ADIF export with TQSL on their own
  computer; the server never talks to LoTW and holds no certificate
  (decisions.md D59, replacing the planned upload service on the server).
  README says how.
- FT8/FT4: the TX mark shows the band the transmitted signal takes above the
  TX tone (FT8 50 Hz, FT4 83 Hz), shaded on the spectrum and over the
  waterfall, instead of a single line. Display only.
- Receive audio over a slow link: the playback buffer may grow to 250 ms
  (was 200 ms), by 20 ms after each dropout up to 200 ms and by 5 ms above
  it; the whole delay from the radio to the speaker is kept within 350 ms
  (was 250 ms). Fewer dropouts in the evening, a little more delay.
- Sliders and check boxes are grey, the page's text colour, in every browser
  and in the installed app (they had the browser's default colour).

### Fixed

- The about window lists the PTT shortcut (left Ctrl + left Alt, held).
- Floating windows are never taller than the screen; their content scrolls
  inside. On a phone the top of the about window was off the screen.
- After a phone was unlocked the page showed the login, although the session
  was still valid: the first check of the session came before the phone's
  network was back, and no answer counted as logged out. Now no answer means
  trying again later; only the server saying "not logged in" shows the login.

## [0.9.1rc1] — 2026-11-22

A release candidate with a new layout of the page: PTT with the microphone
meter and the receive and transmit audio state above the settings, the
settings in four columns whose widths are set by dragging, number fields with
arrows instead of sliders for the filters and values in dB, and documentation
fixes. No change to the transmit path.

### Fixed

- Documentation: the System log needs the `admin` permission (the server
  protocol said `receive`); the installer example names a release that
  exists; the installation guide describes the page as it is now (filter
  fields, the "Receive audio" section, no power meter in the header); the
  README says that CW can be received but not transmitted, and where the
  hardware checklist has been passed; references to internal development
  stages removed.

### Added

- README: how to reach the page from another computer in the home network
  (SSH tunnel or your own HTTPS proxy), marked as not yet tested.

### Changed

- Web page: the PTT button, the microphone meter and the transmit state moved
  up beside Log and FT8, so they are in reach without scrolling; the
  "Transmit" section is now called "Transmit audio".
- Web page: the filter sliders (receive filter, transmit low and high cut) and
  every slider in dB (waterfall min and max, microphone gain, card out, gate,
  compressor threshold, make-up) are now number fields with arrows, like RF
  gain. The arrows apply at once; a typed value on Enter or when leaving the
  field; Escape puts back the last value. The equaliser keeps its sliders.
- Web page: the filter controls sit right of their spectrum — the receive
  filter beside the receive audio spectrum, low and high cut beside the
  transmit spectrum.
- Web page: right of PTT and its meter, a fixed two-line field with the
  receive (RX: delay, buffer, drops) and transmit (TX: delay, margin, gaps,
  skips) audio state; the receive state left the Receive audio section. More
  room between FT8 and PTT.
- Web page: the four setting blocks (Radio, Waterfall, Receive audio,
  Transmit audio) stand in columns of equal height under Log, FT8 and PTT.
  The bars between them change the column widths, like the handle below the
  waterfall; the controls in each block rearrange themselves, the widths are
  kept in the browser, a double click on a bar restores the defaults. Below
  1100 px the blocks wrap as before. Both audio spectra are the same size,
  PTT is a third wider, and "remove artefacts" is now "DC fix".

## [0.9.0rc4] — 2026-11-21

The release candidate for publication. Since 0.9.0rc3: fixes from the
pre-publication audit and the dependency audit, audio delay kept near 250 ms
each way with fewer gaps over slow links, FT8/FT4 with nonstandard callsigns,
DXpedition messages and band changes, and a week of fixes from use on the air.

### Added
- While transmitting voice, the page shows the voice path next to the meter: `delay ~190 ms · margin 80 · 2 gaps · 0 skip` (estimated microphone-to-radio delay, the server's margin, times the voice ran out, frames the browser left out). The server sends it with each lease renewal (`audio` in the `tx_renew` answer).

### Safety
- When the guard ends a transmission by itself (lease expiry, hard limit, lost port, lost guard), the server no longer plays the rest of the queued browser audio (up to 200 ms) into the radio's sound card after PTT is released; only a plain release by the page, while the guard still holds PTT, plays the tail of the last word (not a server-side end with a reason, which may race the guard's expiry).
- FT8/FT4 automatic transmissions stop when the radio leaves the chosen FT8/FT4 frequency or U-D (tuning, seek, another band or mode); they start again only with Enable TX and its confirmation. This is a stop on the page; the server does not check the FT8/FT4 frequency (it still checks the band, rule 17, and refuses radio changes during a transmission).

### Security
- The installer updates `uv` when it is older than 0.13.4 (it trusted a root CA whose intermediate keys were stolen, GHSA-hq85-5cpj-mr62), or stops.
- `restore.sh` unpacks only the files a backup has: GNU tar may unpack entries its listing does not show (CVE-2026-5704).
- A path in the configuration may no longer contain control characters, and `backup.sh` and `restore.sh` read the configuration's paths one per line: a newline in a path from a restored archive could hide the other paths from the restore's checks.

### Changed
- The page's blocks are fewer: Tuning and Radio are one block (Radio: tuning in its first row, the radio's settings in the second), and Listen and Receive audio are one (listening first, then the processing).

### Fixed
- Stopping FT8/FT4 no longer leaves the radio in U-D on 80 and 40 m: when the mode at the start was U-D (often FT8/FT4's own, after a page was closed while it ran), the band's remembered voice mode is set instead, or L-D below 10 MHz and U-D above.
- The receive audio spectrum is not drawn during FT8/FT4 reception, leaving the CPU to the decoder.
- Fewer lost audio frames for FT8/FT4 decoding: the server keeps up to 2 s of audio for a browser through a stall of the link (was 0.5 s) and 2.5 s of the card's blocks (1 s since the 20 ms blocks); the FT8/FT4 window says how much of a cycle's audio was missing.
- The listening state fits its place: `delay 216 ms · buf 120/80 · 3 drop` (delay, buffer now and its target, dropouts), with a fixed explanation on hover; it was cut off and its changing tooltip never showed.
- Audio delay kept near 250 ms each way (owner's decision 2026-11-21). Receive: the DE-19 card is read in 20 ms blocks with low PortAudio latency; the browser's buffer adapts (100 ms, up to 200 ms after dropouts, back down on a steady link) and a burst after a stall is cut so that the whole delay stays within 250 ms; the page shows the measured delay from the radio to the speaker. Transmit: the browser skips voice frames when over 100 ms of them wait to be sent; the server's margin adapts (80 ms, up to `[audio] tx_jitter_ms`, now 200 by default) and drops the oldest frames after a burst; the card is written with low PortAudio latency. The cards' latencies are logged (`alsa_input_opened`, `alsa_output_opened`).
- After an update the browser gets the new page at once: the page and its scripts are served with `Cache-Control: no-cache` (checked each time, a short 304 when unchanged); an old audio script could stay for hours. The audio worklet is also loaded fresh each time listening starts.
- Voice sent from the browser no longer has gaps on the air when frames arrive late (LTE, a relay): the server collects 250 ms of it before playing (`[audio] tx_jitter_ms`, 0 to 500), and again after the queue runs dry. The voice goes out 250 ms later; FT8/FT4 is not delayed.
- Received audio no longer lags by a second or more after a stall of the link (LTE, a relay): when the buffer grows past 400 ms it goes back to 150 ms at once, crossfaded; it used to take minutes.
- The error window shows a message repeated in a row once, with a count, instead of a line for each copy.
- The mode remembered for a band no longer takes FT8/FT4's U-D: a voice QSO on 80 or 40 m after FT8 came back in U-D.
- On a phone, a frequency, power or RF gain typed into its field is set when the field is left (the phone's keyboard often has no Enter for numbers or moves on to the next field); it went back to the old value. With a mouse and keyboard, Enter sets it as before.
- FT8/FT4: a DXpedition's double message ("SP2EMW RR73; F4NPE <YO2LIM> -22") ends our QSO (or, for the second station, is its report); the page kept sending R+report.
- The administrator's take-over logs out only the account using the station, no longer every other account with a remembered login.
- A wrong listening request (bitrate, codec or complexity) is refused without ending the listening it would have replaced.
- The sound card's output level is set in whole decibels; a value near zero was written as `-1e-05dB`, which `amixer` refuses.
- A band change remembers the band's mode only after the radio reports the mode sent, no longer after a fixed 2 s: a slow radio could store the old band's mode for the new one.
- A button clicked earlier with the mouse keeps the focus when it is later used with the keyboard.
- The "card out" slider is hidden where the sound card has no such control.
- FT8/FT4: a station with a nonstandard callsign (SX200H, HF10SQ8W, F4ELU/QRP) is called with its hash, `<SX200H> SP2EMW JO93`, as WSJT-X does; the server refused the full call, which the encoder would have shortened. An own nonstandard call calls CQ without the grid.
- FT8/FT4: clicking the partner's answer to push a QSO on no longer starts it afresh: the report received, the grid and the report sent stay, so the QSO is logged with them (they were missing). A QSO left for more than four cycles starts afresh; free text addressed to us is not answered. An orange `TX:` row is no longer added for a transmission halted while the server was starting it.
- FT8/FT4: callsigns with digits as the 2nd and 3rd character (S51A, A71AB, E73M, P40A…) are sent as standard calls; the encoder (ft8lib 1.3.2) took them for free text and the server refused the message.
- FT8/FT4: an answer decoded up to 1 s into our FT8 cycle (FT4: 0.3 s) is still sent in it; the server sends a late request only while it can still be decoded (FT8 1.5 s, FT4 0.8 s late, was 2 s for both).
- FT8/FT4: a band chosen on the page (band list, Alt + arrows) while FT8/FT4 reception runs moves the reception to that band's FT8/FT4 frequency in U-D, instead of the band's last frequency and mode, with the FT8 window still on the old band.

## [0.9.0rc3] — 2026-11-13

The first public release candidate. Since 0.9.0rc2: an antenna tuning lasts
until the power meter reads zero, lease renewals no longer wait behind other
requests, the page refuses Tailscale Funnel, the first account is the
administrator, and the page gains seek, keyboard shortcuts, an about window
and a server restart button.

### Safety
- A tuning in which the radio's power meter never showed power ends with a red warning on the page: the radio did not tune, the antenna is not tuned, and a G90 with its screen blanked tunes (transmits the carrier) only when the screen comes on. The guard sends the end of every tuning to the server (`atu_tune_end`, with `emitted`), and the page now also shows a tuning that did not end within 30 s. A warning only: nothing is locked (owner's decision).
- The drive into the radio can now be raised from the page ("card out", the sound card's output level), by any account with the transmit permission and also while transmitting (owner's decision, D58). The server's limiter (`audio.tx_peak_dbfs`) still caps the digital peak, but the absolute drive is set by "card out", which comes after it (up to the card's 0 dB). Power stays bounded by the radio's setting and `safety.max_rf_power_w`, time by the guard; no sound reaches the radio outside a lease.
- A page's lease renewals (and releases) are answered at once, no longer behind its other requests: a request waiting for the radio (each CAT exchange may wait up to 1 s, in a queue shared with the server's own readings) could hold the renewals back past the 2 s lease timeout, and the server ended a live page's FT8 transmission as `client_silent` (seen on the S740). Renewals still come only from the page (rule 5).
- An antenna tuning now lasts, for the guard, until the radio's power meter reads zero twice in a row (at least 3 s), instead of a fixed 3 s: measured on the S740, a tuning with a poorly matched antenna took about 9 s at more than 2 W whatever the power setting, and the meter showed it throughout. The guard reads the meter replies the server asks for; until the end no other transmission starts and nothing changes the radio. A tuning still going after 30 s locks transmitting until `tx_unlock`. 30 s must fit into the duty cycle before a tuning starts, then the real duration counts; the next tuning is allowed 10 s after the end of the previous one. TX log: `atu_tune` (`max_s`) and `atu_tune_end`; `atu_tune` answers `max_s` and `min_interval_s` (was `counted_s`, `next_in_s`); guard status `tuning` (D43).

### Security
- The "System log" window and I/Q recording are the administrator's (and the CLI's): the server's log shows who logged in and when, and a recording fills the disk. A failed login logs what was typed as the callsign only if it looks like one, so a password typed into that field never reaches the log. Without a session the page learns only that the station is in use, not by which account (security review 2026-11-14).
- ADIF import: at most 20 000 records per file and 100 000 QSOs per account; refused while another account uses the station (the import holds the server for seconds); a field length of thousands of digits or a `FREQ` of `inf` is a bad record, no longer a server error (security review 2026-11-14).
- Two requests to create the first account at the same moment made two accounts, and the slower one became the administrator; now the check is made under the accounts lock and the second is refused (security review 2026-11-14).
- `deploy/restore.sh` (also `install.sh --restore`) restores only into the services' state directories, only the known regular files, and refuses archives with links or special files: before, the archive's configuration could name any directory, and a file there (or a link to one elsewhere) was installed as root (security review 2026-11-14). Restore only your own backups.
- Tailscale Funnel could still reach the page with a forged `Host: 127.0.0.1:…` from a client that is not a browser: `tailscale serve` passes the client's `Host` on unchanged. A request is now known as proxied by `X-Forwarded-Host`, which `tailscale serve` always sets; it needs the tailnet name and the identity, and a request marked `Tailscale-Funnel-Request` is always refused (security review 2026-11-14, D57).
- The page answers requests under its tailnet name (`server.allowed_hosts`) only when they carry Tailscale's identity header (`Tailscale-User-Login`, which `tailscale serve` adds for tailnet users and strips from clients). Tailscale Funnel serves the same name to the public internet without it, so such requests are refused with 403 (D57). New key `server.require_tailnet_identity` (default `true`), to be turned off only for tagged devices. `remoteg90ctl setup` warns when Funnel is on.

### Added
- Listening: an 8 kbit/s quality for slow links, and a "complexity" list (0-10) for the server's Opus encoder: lower costs the server less CPU and sounds somewhat worse. FT8/FT4 reception always uses 48 kbit/s and complexity 10.
- The filters can be set on the audio spectra with the mouse: a click sets the lower edge there, Shift + click the upper edge (receive: the passband; transmit: low cut and high cut). The notch on the receive spectrum moves to the right button (it was the click). Listed in the about window.
- A band change brings back the mode last used on that band (LSB, USB, L-D or U-D), next to the frequency last used there; both are kept on the account.
- When the radio is in USB or LSB (set at the radio, back after a power loss, or chosen on the page), the page asks whether the radio's own microphone and speaker will be used (USB/LSB stays) or this computer (the radio is switched to U-D/L-D, the only modes in which the DE-19 carries the audio). Asked again only after the mode has left USB/LSB.
- "card out" in the Transmit section: the output level of the radio's sound card, which drives the radio after the server's limiter (its ALC), for voice and FT8/FT4. It may be changed while transmitting, watching the ALC; the server keeps it for the station and sets it again whenever the card opens (before, the system's level stayed: -20 dB on a fresh DietPi). Any account with the transmit permission.
- A "pause" button next to the callsign: it stops listening and the waterfall, so no audio or spectrum crosses the link (on a mobile connection, or while away), and the same button starts them again. Not during FT8/FT4 reception, which starting ends a pause; seek is off while paused (it would find stations in the spectrum from before the pause).
- Seek: "◀ seek" and "seek ▶" next to the frequency (keys < and >, also , and . without Shift, or Alt + PgDn / PgUp) tune to the next station down or up, found in the waterfall's spectrum (the highest level of the last 3 s, at least 10 dB over the noise and 200 Hz wide), placed in the receive passband of the mode. With none in view the radio moves 40 kHz and looks again, also outside the amateur bands, until 0.5 or 30 MHz; pressing again, tuning elsewhere or starting FT8/FT4 reception stops it. Off during FT8/FT4 reception. Receiving only: transmitting is still refused outside the bands.
- A "restart server" button in the resources window, after a confirmation: the server program exits and systemd starts it again; the page reconnects by itself. Not the guard. Refused while a lease is active or the radio transmits (`server_restart`, the administrator only: permission `admin`).
- An "about" window: version, author (SP2EMW), links to the source code, issues and private security reports, the licence and the third-party components, and the keyboard shortcuts.
- FT8/FT4: the CQ button stays lit (red, like "TX enabled") while CQ is being called, until a station answers or transmitting is halted.
- Keyboard shortcuts (not while typing in a field): ← → tune by the waterfall's step, Alt + ← → by 10 Hz, Shift + ← → by 100 Hz; Alt + ↑ ↓ the next band; F8 / F4 FT8 / FT4 reception on the current band; L the station log; P / A / N preamp / attenuator / neither; Alt + A the next AGC setting; Alt + N the noise blanker; + / − RF gain by 5 %. None uses Ctrl, so tuning never touches the PTT keys (left Ctrl + left Alt), and none transmits.
- The resources window shows Tailscale's daemon (`tailscaled`) next to the server and the guard while it runs, and the CPU temperature (orange from 85 °C).

### Changed
- The keyboard shortcuts no longer stop working after a control was used with the mouse: a list gives the focus back to the page after its choice, a slider when released, a check box or a button after the click (text and number fields keep it, and so does anything reached with Tab). Escape leaves any field.
- The waterfall costs less per line: the automatic levels come from a count of the line's values instead of sorting them, the visible bins are computed once per line and the buffers are reused, the frequency scale is redrawn only when the centre, span, zoom or size changes, the spectrum above the waterfall is redrawn at most about 12 times a second (the waterfall still takes every line), and nothing is drawn while the tab is hidden (the lines are kept and drawn when it is shown again).
- The page uses less CPU while nothing changes: the receive and transmit audio spectra are drawn at most 15 times a second and only while there is something to show (listening; sending, or playing a recording), their canvases are resized only when their size changes, and the connection dot blinks in two steps on a timer instead of a smooth endless animation, so the browser and the desktop no longer present a new frame at display rate all the time. What the page shows does not change, except the spectra's frame rate.
- The first account is the **administrator**. Only it sees and may use "restart server" (new permission `admin`, also the CLI's). One account uses the station at a time: while another works, the administrator can log in, and its page shows who uses the station, since when and whether it transmits, with "Close …'s page and take over" (after a confirmation: that account is logged out and its transmission ends; the administrator's other sessions stay) and "Wait". Logging in or reconnecting throws nobody out, and no other account can log the administrator out.
- The installer fetches from the project's public repository `SP2EMW/remoteG90ctl` by default.
- The server uses less CPU for the waterfall (measured on the S740 with the waterfall at 20 lines/s and audio at 16 kbit/s: 36 % of one core before, 22 % after with speech encoded at Opus complexity 5; complexity 10, used now, adds about 5 points). The waterfall is computed in single precision (a double-precision window had turned every block and FFT into complex128), the power without a square root, and the bins are pooled by pairs; the I/Q card delivers 50 ms blocks instead of 20 ms (one per waterfall line; the waterfall is 30 ms later). The Opus encoder now sets complexity 10 explicitly at every bitrate. The picture and the sound do not change.

### Fixed
- A click on the receive audio spectrum now sets the filter edge also when the passband had been slid across the dial (it then widened both ways on Shift + click and did nothing on a click): the side above or below the dial comes from the mode.
- FT8/FT4: the log form after a QSO now has the station's grid also when the station did not send it in the QSO (it answered a CQ with a report straight away, or we called it after its own QSO): the page remembers the grids heard in every decode since it opened, and failing that takes the grid of an earlier QSO in the log. A priori decodes are not used for it.
- "card out" failed on every change ("the sound card's level could not be set") and the kept level was not restored: amixer took a negative level such as "-20dB" for options. The level now follows "--".
- FT8/FT4 decoding stopped while the audio played on: after the page reconnected, after Start with the listening already on, after Stop and Start, or slowly when audio frames were lost on the way. The page dated the audio by the Opus decoder's timestamps, and Chrome's decoder takes only the first one and counts on by itself, so the audio drifted away from the server's clock until the receiver dropped it. The page now keeps the server's frame numbers itself and resets the decoder for each new subscription.
- The ALC reading vanished during a transmission when the ALC held still (an FT8 tone driving the ALC to its end): the "TX" mark that comes with the start of a transmission covered it, and the server sends the ALC again only when it changes. The last reading now stays shown.
- The confirmation after adding an account ("Account … added.") appeared under the red "Error" heading. The message window now has an information variant: green, headed "Info", unless an error is listed too.
- The tuning confirmation and the Tune button's hint give the measured times (1–1.5 s with a matched antenna, about 10 s with a poor one) and say that the next tuning comes 10 s after the end of the previous one.

## [0.9.0rc2] — 2026-11-12

The installer and the uninstaller after the first installation on a clean
DietPi (Fujitsu Futro S740). No change to the program itself.

### Added
- The installer shows that it is working: each long step (the package list, packages, uv, Tailscale, the code, Python and its libraries) has a line with a running time and ends with "done (Ns)"; a failing step shows the last lines of its output instead of passing them by silently.
- The installer keeps a log in `~/remoteg90ctl-install.log` (mode 0600): everything shown, and the whole output of every long step; a token in the repository address is left out.
- `uninstall.sh` in the repository root removes remoteG90ctl completely and undoes what the installer and `remoteg90ctl setup` changed, so another installation starts as on a clean computer: the program and all its data (after one `yes`, or `--yes`), the udev and WirePlumber rules, `tailscale serve`, and — following the installer's new record in `/var/lib/remoteg90ctl-installer/changes`, only what it changed — the units it masked, DietPi's clock and swap settings, the packages it installed (systemd-timesyncd back in chrony's place), uv, Tailscale and the cloned code. `--all` for an installation without a record.

### Fixed
- `remoteg90ctl setup` ended with "open the page: http://127.0.0.1:8078" also on a computer without a screen; it now shows the tailnet address set up in step 5 first, and the local one (with the configured port) as "on this computer".
- On a computer without Python (DietPi) the installer let uv download the newest Python (3.15), for which `ft8lib` has no ready-made package, so the installation stopped needing a C compiler. It now uses only the Python versions CI tests (3.12–3.13): the system's, or 3.13 downloaded.
- The installer went on when uv's or Tailscale's own installer could not be downloaded (a failed download piped into `sh` ran an empty script and "succeeded") and only stopped later with "uv not found"; a failed download now stops the step, and the installer checks that uv and Tailscale are really there.
- `deploy/uninstall.sh --purge` left the server's state behind (`/var/lib/remoteg90ctl-server`: accounts, the station log, recordings); it is removed too.

## [0.9.0rc1] — 2026-11-12

Stages 5 to 9 (the remaining CI-V commands, FT8/FT4 reception and
transmission, audio processing in the browser, the station log), login to
the web page from stage 10, and the one-command installer with the hardware
checklist. Used on the owner's G90 (firmware 1.81), including FT8/FT4 on the
air and the hardware checklist with its test transmissions at 1 W;
a candidate, because the checklist has not yet been passed on the final
remote setup.

### Added
- `remoteg90ctl setup` speaks English or Polish: the first question chooses (Enter takes the system's language); answers y/t/tak and n/nie work in both, skipping takes SKIP (or its Polish word).
- `remoteg90ctl setup` offers access from other devices through Tailscale: it logs the computer in (`tailscale up`) if needed, adds its tailnet name to `server.allowed_hosts` and runs `tailscale serve` for HTTPS, then prints the address. The server still listens on loopback only.
- `sudo remoteg90ctl setup`, the hardware setup the installer runs on a new computer (part 1): it finds the DE-19 (its serial port, and its sound card as the one on the same USB hub), offers the other stereo USB cards as the I/Q card (or none: scale only), writes the udev rules naming the cards from what it found, keeps a desktop's PipeWire away from the I/Q card and writes the configuration (hardware, the port, the cards) with transmission off on a new radio or computer. It starts and transmits nothing; the old configuration is kept when it changes.
- One-command installer (`install.sh` in the repository root, for `curl … | sudo bash`): Debian 12/13, Ubuntu 22.04+, Raspberry Pi OS (64-bit) and DietPi on x86_64 or aarch64. It prepares the system (packages, chrony, no brltty, ModemManager kept off the radio's serial port, no sleep, DietPi's swap off, a Huawei HiLink modem's interface), installs the newest release (a tag; while there is no release without a suffix, the newest candidate; `REMOTEG90CTL_RELEASE` picks another, `REMOTEG90CTL_BRANCH` follows a branch instead, and an installation following a branch keeps following it; the fetched release's own `install.sh` then does the installation, and a release too old for that is refused before anything changes) and, run again, updates it; a new installation is never started before the hardware setup. `deploy/dietpi-setup.sh` now calls it.
- Project logo (a small HF transceiver in front of a globe, in the colours of the web page): `docs/assets/logo.svg` and a 512 px PNG, shown in the README; the page has a browser tab icon (`favicon.svg`) and an icon for the home screen of phones (`apple-touch-icon.png`).
- The page header shows the logo at the top left, above the name; the name is coloured like the logo ("remote" light grey, "G90" green as the screen, "ctl" amber as the knob).
- Work without the I/Q card: `[iq] source = "none"` (or no `[iq]` section) runs no waterfall; the page shows the frequency scale alone, with the band plan, the dial, the receive passband and tuning by clicking or tapping it.
- Why the I/Q input does not run (for example "no ALSA card named 'G90IQ'") is shown over the waterfall instead of in the header, and the page asks the server again every 5 s until the waterfall comes back.
- While FT8/FT4 runs, a click or tap on the waterfall or scale sets the TX tone there (as in WSJT-X) instead of tuning the radio away from the dial; the tone is kept within 200 to 2716 Hz.
- While FT8/FT4 runs, the passband on the waterfall shows the range the decoder searches (100 to 3000 Hz above the dial) instead of the receive filter; Stop brings the filter back. The radio and the audio filter are not changed.
- FT8/FT4 window: an "only CQ" checkbox shows only the CQ calls and the messages with your callsign (and your own transmissions); the other decodes are kept and come back when it is unticked. The choice is remembered.
- FT8/FT4 decoding depth 3 (the deepest, with a7 for FT8) is the default for a browser that has not chosen one; weak signals around -20 dB were missed at depth 2.
- FT8/FT4 window: the dB, DT and Hz headings are right-aligned over their numbers, and the message column takes the spare width, so the columns no longer drift apart in a wide window.
- A 6-band graphic equaliser for the received audio (100 Hz to 3.2 kHz, ±12 dB, no added delay) under "Receive audio", after the noise reduction, so the audio spectrum shows its effect; "flat" resets it, and it is kept with the account's other receive settings.
- Movable, resizable windows: the station log, FT8/FT4, the system log, the resources and the error window are dragged by their title bar and resized from the bottom right corner; the one touched comes to the front, and one that opens too. A double click on the title puts a window back where it was by default. Place and size are kept on the account and always fitted so that the title bar stays on the screen.
- Transmit audio presets (D55): a `preset` list (DX, Local, Custom 1, Custom 2) with Save 1 and Save 2 buttons in the Transmit section. DX — narrow 300–2700 Hz, lows cut, gate and heavy compression, for the most range; Local — the full band with a deep low end and a gentle compressor, a broadcast voice; Custom 1 and 2 — empty (the neutral chain) until a Save puts the current settings in the slot. After a manual change the list reads "edited". Kept on the account; the microphone gain and the monitor are not part of a preset. The values are starting points set without listening.
- `deploy/backup.sh` and `deploy/restore.sh`: the configuration, accounts, settings, the station log (a consistent SQLite copy), the guard's state and the TX log in one archive (0600), to move to another computer or keep a copy; restoring never overwrites existing state and moves a TX log path on tmpfs to the guard's state directory.
- The Resources window shows the free space on the disk with the server's state (orange below 500 MB) and whether the server's clock is synchronised (FT8/FT4 transmits only then).
- Band plan on the waterfall (D54): a strip over the frequency scale with the IARU band plan of the ITU region of the account's locator (CW, narrow band and digital modes, all modes, beacons, satellites, FM), the region's amateur bands marked (outside them dimmed with a red line), and a description on hover. New request `get_bandplan`.
- FT8/FT4 transmission (stage 7, D53): in the FT8 window, TX Hz, level, the cycles for CQ (1st/2nd), CQ, Enable TX and Halt TX; a click on a decoded message answers its station. The page runs the QSO as WSJT-X (grid, report, R-report, RR73, 73) in the cycles opposite to the other station and then offers the QSO in a dialog to save in the log. Our messages show in the list in orange and the TX tone over the waterfall. New request `ft8_transmit` and event `ft8_sent`; dependency `ft8lib` (encoder only). Decoding now starts 13.6 s (FT8) / 6.0 s (FT4) into the cycle, so that an answer goes out in the next one.
- FT8/FT4 reception (stage 6, D52): an "FT8" button opens a window with the mode, band, decoding depth and Start/Stop. Start tunes the radio to the band's FT8 or FT4 frequency in U-D, listens at Opus 48 kbit/s and decodes every whole cycle in this browser (ft8ts, a TypeScript port of WSJT-X, in a Web Worker), on the audio before the page's processing; the automatic notch is off meanwhile. Decodes are listed (UTC, dB, DT, Hz, message; CQ in green, messages with the account's callsign in red) and the senders' calls are written over the waterfall at their signals. Stop brings back the frequency, mode and quality. A warning shows when the server's clock is not synchronised.
- Receive audio: a clock frame (`0x04`) once a second gives the UTC time of the audio by the server's clock; `status.audio.clock_synchronized`.
- Web page: the Transmit and Transmit audio sections are one; a recorder (● Rec up to 15 s of the processed microphone, ▶ Play in this browser only, ■ Stop) and an automatic call (Call, every 5–120 s, default 15 s) that sends the recording again and again (D51). The transmit spectrum shows the recording during a call, and a local playback in grey marked "playback — not sent"; the Call button is red.
- Station log (stage 9, D50): a "Log" button opens a window with the QSO form — frequency and mode from the radio, time of saving (UTC), reports 59/599 by mode, "worked before" while typing the call — and the account's own log below it, with search, editing, deleting, dupe marking, and ADIF 3.1.5 export and import. SQLite in the server's state directory. New permission `log` (every account).
- Transmit audio processing in the browser (stage 8, D49): a "Transmit audio" section with low cut and high cut (24 dB/octave), a 6-band graphic equaliser (100–3200 Hz, ±12 dB), a noise gate, a compressor with threshold, ratio and make-up gain, a monitor of the processed microphone (headphones), and the spectrum of what is sent — empty outside a transmission. The processing delay is shown; settings are kept on the account. The microphone gain now acts at the start of this chain. The server's limiter is unchanged.
- Receive audio processing in the browser (stage 8, D49): a "Receive audio" section with the spectrum of what is heard (0–4 kHz), a manual notch set by a click on it, an automatic notch (off in CW), and noise reduction — LMS (no delay) or spectral (about 21 ms) with a strength slider; the processing delay is shown. The audio band follows the Filter sliders under the waterfall (24 dB/octave). Settings are kept on the account.
- Settings on the account (D48): the radio settings (VFO, frequency, mode, split, PRE/ATT, AGC, NB, RF gain, ATU, power) are saved while logged in and set again in the radio at login — through the ordinary requests, so never during a transmission and never above `safety.max_rf_power_w`; the page settings (waterfall, filter, audio, band memory, …) are kept on the account instead of in the browser, taken over from the browser at the first login. `GET`/`PUT /api/settings`, event `radio_settings_restored`.
- Login to the web page (decisions.md D48): station accounts (callsign as the login, QTH locator, password). The first account is created on the page of a fresh installation and is the only one that adds and deletes accounts; an account menu under the callsign in the header (change password, add account, log out). Sessions last 30 days. `remoteg90ctl user list|passwd|delete` on the server. New config key `server.state_dir` (default `/var/lib/remoteg90ctl-server`).
- Web page: a fine tuning slider in the Radio section: up to ±500 Hz in 10 Hz steps, the offset growing exponentially from the middle to the ends from the radio's frequency when grabbed, back to the middle when released (the radio stays where it was tuned); arrow keys tune ±10 Hz.
- Web page: a band list (160m to 10m, IARU Region 1 edges) among the radio controls; picking a band tunes to the last frequency used on it in this browser, or to the middle of the band. It shows the current band, or "—" outside the bands.
- Web page: a "system log" button and window with the server's recent log (the last 500 lines of level INFO and above, then new ones while the window is open; warnings in orange). `log_subscribe` / `log_unsubscribe` and the `log_line` event on the WebSocket.
- Web page: a yellow bar "The radio may be transmitting (S-meter muted)" when the S-meter falls from S1 or more to below its scale for 1 s while the program does not transmit. The G90 mutes the S-meter while transmitting, also when nothing is emitted (microphone PTT in U-D or without speech), which the power meter cannot see. Event `radio_tx_suspected`; informational only.
- VFO A/B and split (CI-V `07`, `0F`, `25`, `26 01`, measured on the radio): `get_vfo`, `set_vfo`, `set_split`, `radio_vfo`, `remoteg90ctl vfo` and `remoteg90ctl split`. The page shows the selected VFO's letter by its (slightly smaller) frequency and the other VFO below it — in orange as "TX" in split; a SPLIT badge at the top; a split checkbox and an A>B / B>A button among the radio controls. With `radio.ssb_data_mode`, USB/LSB become U-D/L-D on either VFO.
- Web page: microphone gain slider in the "Transmit" section (−20 to +20 dB, double-click resets to 0 dB), applied in the browser before the level meter and before sending, remembered per browser. The operating system's microphone level cannot be changed from a web page. The server's limiter is unchanged.
- ALC meter (CI-V `15 13`): read every 0.5 s during a transmission and shown in the S-meter's place on the page as the number on the radio's display (converted with a scale measured on a steady sound; the raw 0–255 level in the tooltip); `get_alc` request, `radio_alc` event and `remoteg90ctl alc`.
- Web page: a 500 Hz tuning step.
- Web page: a separate bit rate for the microphone audio sent to the server ("Transmit" section), remembered in the browser; it no longer follows the "Listen" setting.

- Preamplifier and attenuator (stage 5, CI-V `16 02` and `11`, measured on
  the owner's G90): an "input" selector on the page (off / PRE / ATT −12 dB),
  a PRE/ATT badge next to the ATU badge, `remoteg90ctl frontend
  [off|pre|att]`, requests `get_front_end` / `set_front_end` and the event
  `radio_front_end`. The state follows the radio's front panel while a
  browser is connected.
- AGC (stage 5, CI-V `16 12`, measured on the owner's G90: 00 off, 01 fast,
  02 slow, 03 auto): an "AGC" selector and an AGC-F / AGC-S / AGC-A / AGC--
  badge on the page, `remoteg90ctl agc
  [off|fast|slow|auto]`, requests `get_agc` / `set_agc` and the event
  `radio_agc`.
- Noise blanker (stage 5, CI-V `16 22` and its level `14 12`, menu steps
  0-10, measured on the owner's G90; its width cannot be set over CAT): an
  "NB" switch with a level selector and an NB badge on the page,
  `remoteg90ctl nb [on|off|level N]`, requests `get_nb` / `set_nb` and the
  event `radio_nb`.
- RF gain (stage 5, CI-V `14 02`, 1-100 %, measured on the owner's G90):
  an "RF … %" field on the page and "RF gain: … %" at the top,
  `remoteg90ctl rfgain [PERCENT]`, requests
  `get_rf_gain` / `set_rf_gain` and the event `radio_rf_gain`.
- S-meter (stage 5, CI-V `15 02`, read only): S0-S9+60 with a bar at the
  top of the page, read every 0.5 s with the VFO in receive; the G90's
  non-linear scale measured on the owner's radio (S1 22 … S9 136 … S9+40
  174, 242 below the scale). `remoteg90ctl smeter`, request `get_s_meter`,
  event `radio_s_meter`.

### Changed
- `docs/install.md` section 8: the machine by the radio is now a Fujitsu Futro S740 with DietPi on Debian 13 (it replaces the Dell Wyse 3040 planned before), with chrony for the clock, online through a Huawei E3276 LTE modem in HiLink mode (no ModemManager, which could key the radio by probing the CH340 port).; `deploy/dietpi-setup.sh` prepares a fresh DietPi (packages, chrony, udev rules, no ModemManager, swap and sleep off, the LTE interface, uv, Tailscale) and installs the program, optionally with the state from `deploy/backup.sh` (`--restore`).
- The setting blocks under the waterfall fill each row: at any page zoom or window width they wrap and stretch to the full width, instead of leaving a ragged gap on the right.
- FT8/FT4 window: the cycle number is shown — live by the server's clock ("cycle 2nd (3/4)": the 1st or 2nd cycle, the even or odd ones, as the TX choice names them, and its place in the minute) and on the line that starts each cycle in the decode list.
- FT8/FT4: when a mode is switched on (and when its mode or band is changed) the waterfall zooms to the signals' range, from the dial up 3.2 kHz, as soon as the radio is on the dial; your own zoom or drag cancels it, and Stop brings back the zoom from before.
- `radio.mute_speaker` now also checks every 30 s: the speaker volume is read (CI-V `14 01`) and set to 0 again if it is not (a knob turned at the radio, a power cycle that lost the setting). Not during a transmission or a tuning. A log line `speaker_unmuted` shows when it was found up.
- The waterfall's spectrum is computed only while a browser watches it; without one the I/Q input only measures the level (`status.iq.idle`), saving CPU on a small computer by the radio.
- Installation on a small computer with DietPi (then planned: a Dell Wyse 3040): `deploy/install.sh` puts a Python that uv downloads (Debian 12 has 3.11) under `/opt/remoteg90ctl/python`, keeps no package cache, and checks PortAudio, libopus and `amixer` at once; `docs/install.md` section 8 (system, TX log on persistent storage, moving the state from another computer, measuring the load).
- The account's radio settings are saved every 30 s when they changed (was 2 s) and whenever the account's last page closes: fewer writes with fsync on the eMMC of a small computer.
- The TX log is by default in the guard's state directory, `/var/lib/remoteg90ctl/tx.jsonl` (was `/var/log/remoteg90ctl/`), and `deploy/install.sh` refuses a TX log on tmpfs: DietPi keeps `/var/log` in RAM and clears it hourly. Existing configurations keep their path.
- The clock check falls back to systemd-timesyncd's `/run/systemd/timesync/synchronized` where `timedatectl` cannot answer (no D-Bus on DietPi), so FT8/FT4 can transmit there.

- Web page: the filter sliders moved into the "Receive audio" section (the Filter section is gone); the artefact removal status is a dot — grey off, blinking green while learning, green removing, a green ring when on with nothing to remove — with a tooltip.
- Server: a frequency change (fine slider, waterfall click, MHz field, band) goes before the reads waiting for the CAT bus (follow loop, power meter), so tuning is not queued behind them.
- Web page layout: the header fits one line (smaller gaps, power/RF gain/S-meter a little smaller); the controls form three rows of pairs — Tuning (MHz, fine, band, mode, VFO, split) with Listen, Radio (power, RF, input, AGC, NB, ATU) with Transmit, Waterfall (now with the click step) with Filter; the listening buffer text has a fixed width.
- Web page: the power and RF gain fields are sent on Enter only (no longer after a pause while typing or when leaving the field); Escape or leaving the field without Enter puts back the radio's value.
- Web page: errors (refused settings, refused or ended transmissions, listening refused, unsupported browser) open a window in the middle of the page, marked red, that stays until closed and lists the latest messages. The transmit status text next to the quality list and the radio error text are gone; the confirmation dialog says to press PTT again.
- Web page: in split, while the radio transmits, the two frequency lines change places, so the top line shows the transmit VFO (in orange) and the line below the receive VFO.
- Web page: transmitting is shown by a red bar above the waterfall instead of the TX badge in the header and the "TRANSMITTING" text; the bar stays on for the whole transmit lease (the `radio_transmitting` event now also follows the lease), not only while the power meter shows output. The warnings and the bar lie over the top of the spectrum, so they no longer push the waterfall down (which also cleared it).
- Web page: the mode list offers only LSB, USB, L-D and U-D; the other modes are greyed out but still shown when set on the radio.
- Waterfall fully zoomed out: 10 kHz at each edge of the band (made
  unreadable by the I/Q card's filter) is left out of the view, and the view
  can be dragged to reach them; before, it could not be moved at all.
- The web page is in English (labels, hints, messages and dialogs).
- Waterfall speeds are shown as lines per second, with two new ones:
  2 and 1 line/s (`speed` `slower` and `slowest`).
- Top of the page: "Power:" before the power setting; "I/Q ok" is gone
  (the I/Q input is shown only when it has a problem); the connection state
  is a green / red dot, as tall as the badges, with the words in its tooltip;
  it blinks while data arrives, one blink per second per 100 kbit/s
  (0.5-6 per second).
- While a browser is connected, the radio's settings (tuner, preamp /
  attenuator, AGC, noise blanker, RF gain) are read every 1 s instead of every 0.5 s; frequency and
  mode still every 0.5 s.

### Fixed
- FT8/FT4: while transmitting is on, the cycle right before each of our transmissions is decoded at depth 2 at most (depth 3 took about 1.8 s, so its decodes came after our next message had gone out and every answer was a cycle late); the other cycles keep the chosen depth, and the status line says when depth 2 was used.
- FT8/FT4: the log dialog opened twice in one QSO. When the partner's R-report was decoded only after our next message had already gone out, the end of that transmission finished the QSO before RR73 was sent; now only a transmitted RR73 or 73 finishes it.
- FT8/FT4 decoding no longer stops after the audio is subscribed anew (Start/Stop, a quality change): late frames of the earlier stream, numbered from its own start, were dated minutes ahead and held back all later audio until the page reconnected. (The cause was found later: see 0.9.0rc3.) A decoder that does not answer for two cycles is also replaced by a new one.
- A browser's transmission that the guard or the port ended while it was starting is refused as `unknown_lease`, not as "the sound card did not open". The page's wait for the FT8/FT4 signal's confirmation counts from the signal's real start (up to 2 s late) and allows the server's 1 s for a stuck card.
- FT8/FT4 reception silenced the listening for good about 15 s after Start: the first cycle was handed to the decoder worker by transfer, which empties the array, and the next cycle's buffer was sized from it (length 0), so every audio frame then threw before it reached the player. The cycle length is kept apart, and a fault in the FT8/FT4 receiver can no longer stop the playback.
- FT8/FT4: the radio could be keyed without sound until the hard limit (180 s, then a lockout) when the sound card's queue was full or the card did not open, because a broken playback did not end the lease and the page waited for ever. Now the server ends the lease (`tx_ended`, reason `ft8_playback_failed`), a full queue is waited out for up to a second before that, the pace uses the monotonic clock (a step of the wall clock no longer matters), and the page gives the lease back when the server does not confirm the signal a few seconds after it should have ended. The same for a browser's voice lease when the sound card does not open (`audio_unavailable`).
- The automatic call stopped only after some refusals of its transmit request; now after every one. Ctrl+Alt (keyboard PTT) also stops the FT8/FT4 sequence.
- A full or failing disk no longer ends the server (the saving of the account's radio settings is a task of the whole server) nor skips the clean-up of a closing page, which left the account "logged in" and the transmission to the guard's 2 s silence timeout; the lease is now ended first.
- A session that had expired no longer kept its page open (and able to transmit); the open page ends with it (AGENTS.md rule 16).
- ADIF import of a file between 1 and 5 MB was refused (aiohttp's 1 MiB default); the limit is 5 MB, read as a stream.
- The accounts store is safe against its use from the event loop and worker threads at once (a clash could leave `accounts.json` unusable, which blocks every login); wrong logins no longer fail with an `OverflowError` after about 1000 in a row, and the list of guessed callsigns is bounded.
- `TxAudio.stop()` waited a whole second and left its thread behind when the card's queue was full; it now uses an event, plays what is queued and lets the thread close the card.
- Requests the web transport answers itself (the waterfall, audio, resource and log subscriptions) now go through the permission check too.
- The station log's `-wal` and `-shm` files are created private (0600) like the database; they were readable by the service group.
- Antenna tuner on/off: the G90 toggles the tuner on `1C 01 00` and `1C 01 01` alike (seen 2026-11-08), so restoring the settings at every page refresh flipped it. The server now reads the state, sends the command only when it differs and reads it back (`atu_mismatch`); the simulator toggles the same way.
- The yellow "may be transmitting" bar no longer appears after changing to a silent band: the muted S-meter check starts over after every change of frequency.
- TX log: an antenna tuning in split is logged with the selected (receive) VFO's frequency, where the G90 tunes (measured), not the transmit VFO's.
- A false "transmitting without a lease" warning right after a short transmission from the page: the power meter, read once a second, still showed output just after PTT was released. Output within 2 s after the server's own lease ends is now counted as that lease's (`LEASE_TAIL_S`).

### Safety
- The CLI's PTT test may use the antenna: `remoteg90ctl tx-test --antenna-low-power`, allowed by the server only in SSB, with at most 1 W set and with the whole signal in a band every ITU region has, checked before the lease is granted and again right after (decisions.md D56). `remoteg90ctl setup` offers it next to the dummy load.
- `remoteg90ctl setup` runs the hardware checklist once per radio port and switches transmission on only after an explicit yes at its end (decisions.md D56). Any item can be skipped by typing SKIP; the skip is recorded in the server's state directory, the server warns at start, and the page keeps a warning up (`status.hardware_checklist`). The PTT tests use the ordinary `tx-test` and need a dummy load (D15).
- FT8/FT4 transmission needs the clock's actual error to be at most 0.2 s, read from chrony (`chronyc -c tracking`: |offset| + root delay / 2 + root dispersion); before, only the system's "synchronised" flag counted, and a laptop clock 2.3 s off went unnoticed. Without chrony the flag from `timedatectl`, and without D-Bus the systemd-timesyncd file, count as before. chrony is recommended on the machine by the radio.
- When the guard cannot save its transmission history (`tx_history.json`), it refuses new transmissions and tunings until a save succeeds (tried again at each request, also after the window), and empties the file, so that a restart in the meantime sees a full window instead of the older file without the latest transmissions (AGENTS.md rule 4, review of 2026-11-10, point 10d). Before, only the running guard blocked the window.
- When the playing thread is stuck in the sound card past the stop's wait, what is still queued is thrown away and the card closed from the stop itself: nothing reaches the radio after the lease (a regression of the event-based stop, review of 2026-11-10).
- The radio is held while a transmission or an antenna tuning starts: `set_frequency`, `set_mode`, `set_vfo` and `set_split` are refused (`tx_busy`) between the band and mode check and the keying, and a browser's lease is checked once more after the grant, when the guard refuses every change; an out-of-band, not-U-D/L-D or unreadable radio ends the lease at once (rule 17; before, a change from a second page or from the restore after login could slip in between).
- The guard refuses commands that change the radio's state for 3 s after an `atu_tune`, as during a lease: the radio sends its carrier meanwhile and the tuning cannot be stopped (D43).
- FT8/FT4 and voice leases end when the playback breaks or the sound card does not open (see Fixed); a stopping lease no longer holds up the radio's return to receive for a second.
- A browser transmits only inside the amateur bands of the ITU region of its account's locator (regional ITU allocations, no national footnotes; D54): `tx_request` is refused with `out_of_band` unless the whole signal (3 kHz from the transmit frequency, the other VFO in split) is inside one band, and so is `atu_tune` for the tuning carrier; no locator or no frequency reading also refuses. The CLI dummy-load test is not affected.
- The TX log (AGENTS.md rule 7) defaults to persistent storage next to the guard's lockout state; installing with a TX log on tmpfs is refused.
- FT8/FT4 transmission (D53): every window is an ordinary lease of the page, renewed every 0.5 s; the server makes the signal from the message text and plays it only within that lease, through the limiter, and refuses it without a synchronised clock, with a tone outside 200–2800 Hz, a message that does not fit, or a late cycle. The page stops transmitting after 6 minutes without operator activity (cannot be turned off), on Halt TX, PTT, a hidden page, a lost connection, any refusal or ended lease; enabling transmission is confirmed in a dialog each time.

- Automatic call (D51): each call is an ordinary transmission — its own lease renewed by the page, every guard limit, the TX log, the server's limiter, its own approval every time it is started (frequency, power, length, pause shown). It stops after 2 minutes without the operator touching the page (cannot be turned off), and on Stop, PTT, a hidden or closed page, a lost connection or session, any refusal and any lease ended by the server or the guard. The recording stays in the page.
- Browsers need a logged-in account for everything (AGENTS.md rule 16): without a session there is only the login. The exceptions for browsers without login end — antenna tuning (D43) and transmitting from any browser in the tailnet (D46). One account at a time may have pages open; logging out, a new password, a deleted account or an expired session closes its pages and so ends their transmit lease. Passwords are scrypt hashes, session tokens are kept only as SHA-256 hashes, failed logins are slowed down, POST without Origin is refused, and an unreadable accounts file locks the browser out instead of offering a new first account. The TX log's source names the account.
- Guard: the serial port's descriptor is in the guard's selector, so a reply from the radio wakes the loop at once instead of after up to 50 ms (every CI-V exchange took about 52 ms, the bus was nearly saturated and tuning lagged). Safety loop unchanged: still at least every 50 ms, watchdog only after a full pass (rule 12). If the descriptor cannot be added, or keeps waking the loop with nothing to read (50 times in a row), the guard falls back to reading on its timeout for that open of the port. Owner's decision 2026-11-08.
- Split: the radio transmits on the other VFO, in that VFO's mode (measured). Before every transmission the server reads split from the radio; in split the TX log gets the other VFO's frequency (rule 7), and a browser may transmit only when that VFO is in U-D/L-D. Guard allowlist: `07 00`/`07 01` (select VFO) and `0F 00`/`0F 01` (split) are settings refused during a transmission; `0F`, `25 00`/`25 01` and `26 01` are read only. VFO swap (`07 B0`) is not allowed.
- Guard allowlist: `15 13` (ALC meter, read only, sub-command alone) added; allowed during a transmission like the other meters. `15 15` (supply voltage) stays off the list: the G90 always answers 255.
- Guard allowlist: read and set the preamplifier (`16 02`), the attenuator
  (`11`), the AGC (`16 12`), the noise blanker (`16 22`, level `14 12`) and
  the RF gain (`14 02`), category B, and reading the S-meter (`15 02`). Setting is refused during a
  transmission; none of them transmits.

## [0.4.0rc1] — 2026-11-07

Stage 4 (voice transmit from the browser). Checked on the owner's G90
(firmware 1.81), on the antenna at low power.

### Added

- Voice transmit from the browser (stage 4): a hold-to-talk PTT button
  ("Nadawanie"); the microphone with the browser's speech processing off,
  20 ms frames encoded with WebCodecs (Opus 16-48 kbit/s, or raw on
  localhost) and sent only while the page holds a lease, renewed every 0.5 s.
  The server decodes them with libopus, passes them through its own peak
  limiter (`audio.tx_peak_dbfs`) and plays them to the DE-19.
  PTT also from the keyboard (left Ctrl + left Alt held together); a
  microphone level meter (value twice a second, bar from -25 dBFS four times
  a second) once the microphone is open.

### Safety

- Browsers in the tailnet get the `transmit` permission until login (stage 10,
  an exception in D46 until login); lease, hard limit, duty cycle and TX log
  apply unchanged.
- No sound reaches the radio outside a lease (AGENTS.md section 3): the DE-19
  playback stream is opened when a browser's lease starts and closed when it
  ends, whatever ends it (every change of the active transmission goes through
  one place); frames outside a lease or from another session are dropped.
- A browser may transmit only with the radio in U-D/L-D (`not_data_mode`
  otherwise): in USB the radio would send its own microphone.
- On hardware a browser confirms transmitting on the antenna once per session
  (`antenna_confirmed`) instead of a dummy load; the confirmation only unlocks
  PTT, a new press is needed to transmit.

## [0.3.0rc1] — 2026-11-07

Stage 3 (receive audio in the browser), data modes U-D/L-D, speaker volume,
network usage. Checked on the owner's G90 (firmware 1.81).

### Added

- Network usage in the resource window: this browser's and the whole
  server's WebSocket traffic, split into waterfall, audio and other messages,
  as a current rate, a total since connecting and an estimate per month at
  the current rate (for metered mobile links).
- Receive audio in the browser (stage 3). The server opens the DE-19's own
  sound card (`[audio]`, capture only, stable name `G90AUDIO` from
  `deploy/udev/92-remoteg90ctl-audio.rules`), sets its capture gain and
  switches its AGC off, cuts 20 ms frames at 48 kHz and sends them to one
  browser at a time (a second gets `audio_busy`) as Opus at 16, 24, 32 or
  48 kbit/s, or as raw PCM for use on localhost. Opus is encoded through the
  system libopus (ctypes) and decoded by the browser's WebCodecs; playback in an
  AudioWorklet with a 150 ms buffer and clock-drift correction, flushed when the
  radio is retuned. A listening box: listen/stop, quality, volume, buffer state.
  The G90 sends audio to the DE-19 only in U-D/L-D (`radio.ssb_data_mode`).
- Data modes U-D and L-D (CI-V `26 00`): the mode is read with its data flag,
  so the browser header shows U-D/L-D, and the mode list offers them. With
  `radio.ssb_data_mode = true` choosing USB or LSB sets U-D or L-D, because
  only then does the G90 send receive audio to the DE-19 (measured). The I/Q
  offset and passband of USB/LSB apply to U-D/L-D.
- Speaker volume over CAT (`14 01`): `remoteg90ctl af [0-255]`, `get_af` and
  `set_af` requests. With the new `radio.mute_speaker = true` the server sets
  the volume to 0 whenever it connects to the guard, so a remote station does
  not play into the room.

### Safety

- The allowlist gains `26 00`: read (sub-command alone) and set with exactly
  mode, data flag and filter, refused during TX. It changes the mode only; no
  transmission.
- The allowlist gains `14 01` read (sub-command alone) and write (2 bytes,
  refused during TX): the speaker volume, category B, no transmission.

## [0.2.0rc1] — 2026-11-04

Stages 0 and 1. Verified only against the built-in simulator; nothing has been
run against a real radio yet.

### Added

- Configuration loading and validation (TOML), structured logging.
- CI-V frame codec (BCD frequency, modes) and a G90 radio simulator.
- PTT guard process: exclusive owner of the serial port, CI-V allowlist,
  transmit lease, persistent lockout, TX log, systemd watchdog.
- Server process: CAT (frequency, mode) and transmit lease relay.
- `remoteg90ctl` CLI: `status`, `freq`, `mode`, `tx-test`, `tx-unlock`,
  `port-open`, `--version`.
- systemd units and install, uninstall and service scripts.
- Program version in every TX log record, in the guard and server `status`
  responses and in `remoteg90ctl status`, which warns when the CLI, server and
  guard versions differ.
- CI on GitHub Actions: tests, lint, format and type checks.
- Documentation: G90 CI-V command reference (`docs/civ-g90.md`), install guide
  with hardware checklist, protocol descriptions, design decisions.

- I/Q input for the waterfall (stage 2a): an `[iq]` section with a synthetic,
  ALSA or WAV-file source; I/Q mapping, DC removal and balance/phase
  correction; spectrum lines at a fixed rate (Nuttall window, dBFS). The
  server opens the I/Q card by its udev name only (decisions.md D35) and
  reports the input in `status`.
- `remoteg90ctl iq status | record | analyze`: recordings through the server
  and their offline analysis (level, DC, balance, noise floor, strongest
  signals, image rejection) for the measurements of `AGENTS.md` section 8.
- Per-request permissions (receive, control, transmit) with a `forbidden`
  error; Unix-socket clients keep every permission until stage 5.
- `deploy/udev/` and `deploy/wireplumber/` templates for the I/Q card.
- Waterfall in the browser (stage 2b): `aiohttp` web server on the loopback
  addresses of `server.listen` (`http://127.0.0.1:8078`); spectrum, frequency
  scale following the VFO (read every 0.5 s while a browser watches), zoom and
  pan with mouse and touch, automatic or manual levels. Binary waterfall
  frames and the WebSocket protocol are in `docs/server-protocol.md`.
- The web server accepts only its own `Host` and `Origin` (decisions.md D34);
  browser sessions can watch and tune but never transmit.
- `radio_state` event when the known frequency or mode changes.
- Passband sliders in the browser: they move the shaded passband of the
  current mode to match the filter set in the radio (display only, stored in
  the browser per mode; the radio's filter cannot be read or set over CAT).
  `radio_state` carries the configured `passband_hz`.
- Receive passband of the current mode shaded on the spectrum and waterfall,
  from `[iq.passband_hz]` (the G90 does not report its filter over CAT).
- Example configuration samples the I/Q card at 96 kHz (8192 bins): the G90's
  I/Q output reaches about ±40 kHz, measured on the radio.
- `[iq.center_offset_hz]`: the I/Q centre offset per mode (measured on the
  G90: CW/CW-R move by the CW pitch, AM/FM by 100 Hz).
- The I/Q service reopens a source that stays open but delivers no data for
  2 s (seen after a USB reset of the card), instead of reporting it as running.
- Tuning from the browser (stage 2c): click or tap on the spectrum or
  waterfall tunes the radio there, snapped to a step (auto: 10 Hz in CW,
  100 Hz otherwise; 10 Hz, 100 Hz or 1 kHz to choose); a frequency field and a
  mode selector. The server coalesces bursts of `set_frequency` requests: one
  CAT command at a time, the newest target always sent.
- Waterfall lines taken while this server transmits, and for 0.5 s after (the
  I/Q output clicks), are flagged as blanked, drawn dimmed and left out of the
  automatic levels.
- A "remove artefacts" switch in the browser: removes the steady line at the
  centre of the spectrum and waterfall (0 Hz of the I/Q), display only.
  Switching it on learns the line under the current conditions for about two
  seconds; it keeps adapting slowly, ignores signals passing through and
  blanked (TX) lines, and keeps a real signal at the centre that is stronger
  than the line. The cleaned bins take the background noise of the same line
  (from 1-2 kHz off the centre), so they match the level and texture of the
  band instead of a dark strip. A signal sitting on the centre is not learned
  as the line: the line's model learns slowly and only from values close to
  its usual level, and a bin counts as a signal by how much the line itself
  flickers (at least 3 dB) and only after two consecutive lines, so the line's
  single-line jumps (about once a second on the G90) do not leave dots.
  Remembered per browser. Frontend tests run in CI (`npm test`).
- Resource window in the browser ("zasoby" button): CPU and memory of the
  server and the guard, plus CPU, load and memory of the machine, every 2 s.
  The server reads `/proc` only while a window is open (`system_subscribe` /
  `system_unsubscribe` on the WebSocket, `system_stats` events); closing the
  window stops the monitoring.

- Waterfall speed for slow links (decisions.md D40): `waterfall_subscribe`
  takes an optional `speed` — `fast` (every line, as before), `medium` (half the
  lines) or `slow` (a quarter); merged lines keep the per-bin maximum, so short
  signals stay visible. A "tempo" selector in the browser, remembered per
  browser.

- RF power and TX from the radio's power meter (CI-V `15 11`, decisions.md
  D33), read every second whether or not a browser is open:
  - the browser header shows the power, in watts when
    `radio.power_meter_watts` holds calibration points measured on the radio,
    otherwise the meter value;
  - `radio_power` and `radio_transmitting` events, a TX badge, and a warning
    (log `tx_without_lease`, red banner) when the radio emits power without a
    lease from the server, e.g. microphone PTT, TUNE or VOX;
  - a transmission ends 3 s after the last reading with power, so pauses in
    speech do not split it; waterfall lines during it are dimmed;
  - a "high SWR" banner (log `high_swr`) after two readings in a row at the
    end of the SWR meter's scale while emitting, i.e. SWR about 2 or more;
  - the browser header shows the RF power setting in watts (`14 0A`); the
    power meter only tells that the radio emits, as it ends its scale at
    about 3 W;
  - `remoteg90ctl power [--watch]` and the `get_power_meter` request give the
    meter level, watts, raw reply and the power setting (`14 0A`). The G90
    sends 0-255 levels with a wrong last BCD digit (decoded as Hamlib does);
    measured on the radio: 0 in receive and with PTT but no modulation, 171 at
    1 W, 241 at 2 W and the end of the scale (255) from about 3 W, so above
    2 W the browser shows "> 2.0 W" next to the power setting.

- Antenna tuner from the browser and the CLI: an "ATU" switch and a
  "Strojenie" button (with a confirmation) in the radio controls,
  `remoteg90ctl atu state|on|off|tune`, `get_atu`, `set_atu` and `atu_tune`
  requests and the `radio_atu` event.

- An "off" setting in the waterfall speed selector: the page unsubscribes, so
  the server sends no spectrum lines at all and the link is spared; the
  frequency, mode and tuner state still follow the radio (read every 0.5 s while
  any browser is connected, no longer only while one shows the waterfall).
- ATU badge above the waterfall: green when the radio's antenna tuner is on,
  crossed out when off, dashed until the radio has answered. Read when the
  page connects and with the VFO while a browser watches.

### Changed

- The server unit may use ALSA devices (group `audio`) instead of
  `PrivateDevices=yes`, may use IP on localhost only (instead of
  `PrivateNetwork=yes`) for the browser, and has a recordings directory
  (`/var/lib/remoteg90ctl-server/recordings`). New dependencies: `numpy`,
  `sounddevice` (needs the system `libportaudio2`), `aiohttp`; the frontend is
  built with TypeScript (development only, `web/`).

- `config/example.toml`: `radio_address = 0x70` and notes on 19200 baud and
  RTS as the PTT line, as measured on the owner's G90 (firmware 1.81) with the
  DE-19.
- `docs/install.md`: results of the first hardware checklist run, laptop
  suspend blocking, ModemManager and brltty handling for the DE-19 (CH340), and
  starting the guard only with the radio in SSB.

### Removed

- TX detection from the I/Q level (decisions.md D33), with its
  `radio_transmitting` event, `tx_without_lease` warning, browser banner and
  `iq.tx_detect_drop_db`. On the radio it took band changes and other level
  changes for transmissions (issue #30); the radio's power meter replaces it. **Remove `tx_detect_drop_db` from an installed
  configuration before upgrading**: an unknown key stops the server.

### Fixed

- Setting the RF power set 1 W less than asked for every value but 1 and 20 W
  (`rf_power_mismatch`, e.g. 5 W gave 4 W). The G90 sets whole watts and
  rounds a written level down (53 is 4.95 W, so 4 W), then reports the level
  of those watts, also rounded down. The server now writes the smallest level
  of the requested watts (5 W: 54, read back as 53) and compares watts, not
  levels. Only whole watts are accepted, and the browser's power field steps
  by 1 W and sets the radio as soon as it changes (arrows at once, typing
  after a 0.6 s pause; Enter no longer needed). The simulator models the
  measured behaviour.
- A frequency reply or broadcast whose field is not exactly 5 bytes is now
  rejected as a bad reply. On the G90 a byte was seen to go missing on the
  CI-V bus, and a shortened field used to decode silently to a wrong frequency.
- `tx-test` reports a lockout or another blocker before printing the
  "the radio will TRANSMIT" warning.
- Setting the mode now sends the filter byte the radio reported (read with
  0x04 just before). The G90 (firmware 1.81) refuses a mode without it, so
  `remoteg90ctl mode LSB` failed with `radio_rejected` on the real radio. The
  simulator now refuses a mode without the filter byte as well.
- `tx-test` reports why the system ended the transmission (e.g.
  `server_shutdown`) even when its renewal crossed the end and was answered
  with `unknown_lease` before the `tx_ended` event arrived.

### Safety

- **Setting the RF power (decisions.md D44).** `set_rf_power` (browser:
  "moc" field; CLI: `remoteg90ctl power --set W`) sets `14 0A`, which is now
  on the allowlist with exactly 2 data bytes and refused during a transmission.
  The guard does not read the value: the limit is the new optional
  `safety.max_rf_power_w` (1-20 W), checked by the server; without it setting
  the power is refused. How the G90 decodes a written level is UNVERIFIED, so
  the server reads the setting back: on a mismatch the request fails, and a
  setting above the limit is lowered to the minimum at once.
- **Antenna tuning (decisions.md D43, owner's exception to D26).** A tuning
  (`1C 01 02`) transmits a carrier for about 1.5 s that cannot be stopped. It
  exists only as the guard's `atu_tune`: the conditions of `tx_request` (no
  lease or lockout, confirmed identity, duty cycle) with its own switch
  `safety.allow_atu_tune` instead of `allow_transmit` (default false), at
  most one tuning per 10 s, counted 3 s towards the duty cycle, blocking any
  other transmission for those 3 s, and logged in the TX log before the frame
  is sent. The allowlist gains only the exact frames `1C 01` (read),
  `1C 01 00` and `1C 01 01` (tuner off, on); `1C 01 02` and PTT `1C 00` stay
  refused. Browser sessions get a narrow `tune` permission until stage 5
  (still no PTT), and the page asks before tuning.
- The guard's allowlist gains one read-only entry: `15 11`, the RF power
  meter, as the sub-command alone with no data (owner's decision, 2026-11-03).
  It is allowed during TX. It replaces the I/Q level as the way to see
  transmissions the guard did not key (decisions.md D33). The server reads it
  every second; this is informational and no safety path depends on it.
- A read-only entry for `15 12`, the SWR meter (sub-command alone), read
  every second with the power meter. Its scale ends at about SWR 2 on the
  G90 (measured: level 100 at 1.1, 220 at 1.5, 255 at 2.0), so it only feeds
  a "high SWR" warning; informational, no safety path depends on it.
- A second read-only entry: `14 0A`, the RF power setting, as the sub-command
  alone. With data it would set the power, so any longer body is refused.
  Shown next to the meter, which ends its scale at about 3 W on the G90.
- `server.allowed_hosts` (decisions.md D38): names under which a loopback
  HTTPS proxy such as `tailscale serve` presents the page; accepted only with
  an `https://` Origin. The server still listens on loopback only (rule 15)
  and browser sessions still cannot transmit. The page uses `wss` over HTTPS.
- Menu items on the allowlist (decisions.md D37): for `1A 05` the 2-byte item
  number is part of the sub-command, and each item's read and write are
  separate entries. No item is allowed: the RX filter item (`1A 05 00 10`) is
  answered NG by the G90 (firmware 1.81) both when read and when written.
- The guard enforces a duty cycle (decisions.md D31): at most
  `safety.duty_max_tx_s` (≤ 300 s) of transmission within any
  `safety.duty_window_s` (≥ 600 s). Reaching it ends the transmission
  (`duty_limit`); new requests are refused until the window has room, without
  `tx_unlock`. The history survives restarts (`tx_history.json`); an
  unreadable or unsaved history, or one from the future, means a full window.
  A transmission interrupted by a crash counts until the restart. **Both keys
  are required: add them to an existing configuration before upgrading.**
  Renewal responses report the time left to the nearer of the hard limit and
  the duty cycle; `remoteg90ctl status` shows the duty cycle.
- The guard checks the radio identity after every safe port open (decisions.md
  D32): it sends `1D 19` and compares the body of the answer with the new
  optional `radio.identity` (`"190090"` on the owner's G90, firmware 1.81). Until the answer matches, transmitting is blocked; CAT
  keeps working. Without `radio.identity` the guard starts with transmit
  blocked and reports what the radio answered. `remoteg90ctl status` shows the
  identity state.
- Transmit is keyed only by the guard, on the DTR or RTS line; PTT over CI-V
  is not implemented and `ptt_line = "civ"` starts with transmit blocked.
- DTR and RTS are set inactive before the port is opened, checked on every
  loop iteration and lowered on every exit path; HUPCL is set.
- Transmit lease: renewal every 0.5 s, release after 2 s without renewal,
  hard limit of 180 s followed by a persistent lockout cleared only by
  `tx-unlock`.
- A restart never resumes transmission; an unclean restart during transmit
  leaves transmit locked.
- Every CI-V message must be exactly one well-formed frame on the allowlist
  (read and set frequency and mode only).
- The G90 has no transmit time-out timer and its VOX bypasses the guard; both
  are covered by the hardware checklist.
