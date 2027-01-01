# Third-party code and ideas

The project is licensed under GPL-3.0-or-later (`LICENSE`).
Where "GPL-3.0" stands below without "or later", the source does not say that a
later version may be used; our files with such parts are marked
`GPL-3.0-or-later AND GPL-3.0-only`, and the program as a whole is given out
under version 3.
This file records everything taken from other projects: code (with its licence and author) and ideas and facts (without copying code).

## Code copied or adapted

| Our file | Source | Author | Licence | Changes |
|---|---|---|---|---|
| `src/remoteg90ctl/server/ft8_tx.py`, function `chkcall` (whether a word is a standard or compound callsign; put in ft8lib's place at run time; D53) | [ft8lib](https://pypi.org/project/ft8lib/) 1.3.2, `ft8lib.pack.chkcall` — a port of `lib/chkcall.f90` from [WSJT-X](https://wsjt.sourceforge.io/wsjtx.html) | Ellie (ft8lib, as its package metadata names the author); WSJT-X: K1JT, K9AN and others | GPL-3.0-or-later (ft8lib); GPL-3.0 (WSJT-X) | one correction: the two tests of the call area digit (2nd and 3rd character) are independent and the 3rd wins, as in WSJT-X; ft8lib stopped at the 2nd, so calls such as S51A or E73M went as free text |
| `src/remoteg90ctl/server/static/vendor/ft8ts/ft8ts.mjs` (copied by `web/scripts/vendor.mjs` from the npm package `@e04/ft8ts` 0.0.18, unchanged except for a header naming the source, the author and the licence, and the removed source-map reference); licence next to it (`LICENSE`) | [ft8ts](https://github.com/e04/ft8ts) — a port of the FT8/FT4 decoder and encoder from [WSJT-X](https://wsjt.sourceforge.io/wsjtx.html) 3.0.1 (K1JT, K9AN and others) | e04 | GPL-3.0 | unchanged; TypeScript types are our own (`web/src/vendor/ft8ts/ft8ts.d.mts`) (D52) |
| `web/src/fano.ts` (the Fano sequential decoder of WSPR's convolutional code; D77) | [libfec](https://github.com/ka9q/libfec) `fano.c` (2022-09-05), the author's own later version of the file WSJT-X has as `lib/wsprd/fano.c` | Phil Karn KA9Q | LGPL (the package's README; its text is version 2.1), used here under the GPL as its section 3 allows | ported to TypeScript; K = 32 and WSPR's two polynomials; typed arrays in place of the nodes |
| `web/src/wspr.ts` (the WSPR decoder; D77): the search for candidates, the refinement with the sync bits, the detection of blocks of symbols, the subtraction, the passes and their limits, the layout of the messages; the sync vector and the interleaving are **data** of the protocol | WSJT-X `lib/wsprd/wsprd.c`, `wsprd_utils.c`, `nhash.c`, read at [pavel-demin/wsprd](https://github.com/pavel-demin/wsprd) | Joe Taylor K1JT, Steven Franke K9AN; the hash in `nhash.c` (lookup3): Bob Jenkins | GPL-3.0-or-later; lookup3: public domain | written anew in TypeScript after it; FIR filters in place of the FFT downsampling, a formula in place of the simulated metric tables, a message built again from its bits, not its text; no ordered statistics decoder |
| `web/src/sstv.ts` (SSTV demodulator, VIS code, sync pulses, the Martin, Scottie, Robot 36/72, PD and Wraase SC2-180 modes, colour conversion; D60) | [Robot36](https://github.com/xdsopl/robot36), branch `v2`, commit `2af2390954aa`: `Demodulator.java`, `Decoder.java`, `RGBModes.java`, `RGBDecoder.java`, `Robot_36_Color.java`, `Robot_72_Color.java`, `PaulDon.java`, `ColorConverter.java` and the small DSP classes | Ahmet Inan | 0BSD | ported to TypeScript; the Android scope and HF fax left out; lines go to a callback; a picture also starts from the sync pulses alone (joined after the VIS code); no manual mode lock; a VIS header off by up to 150 Hz is taken (robot36: 50 Hz): a second, wider search for its break pulse, checked against the leader tone; a VIS header off by up to 1 kHz found in the spectrum and its picture decoded with the demodulator moved by the offset; a pixel is the mean over its whole width; lines with their sync pulse lost are drawn by the picture's line length (all its lines, and the mode's own); a sync pulse is taken up to 100 Hz off (robot36: 50 Hz); lines that go on after a whole picture are passed on to scroll it; the picture's frequency offset is reported, with a tuning hint |
| `web/src/js8-message.ts` (JS8 frames to text: the 72-bit layout, heartbeat, compound and directed frames, callsigns, grids, commands, Huffman text, JSC decompression; D67) | [JS8Call-improved](https://github.com/JS8Call-improved/JS8Call-improved) `JS8_Main/Varicode.cpp`, `JS8_JSC/JSC.cpp`, `JS8_Mode/DecodedText.cpp` (commit a455f08) | Jordan Sherer KN4CRD and the JS8Call-improved developers | GPL-3.0 (`JSC.cpp`: or later) | Our own TypeScript port of the unpacking only (reception); nothing of the packing for transmission |
| `web/src/js8.ts` (the JS8 decoder: the submodes' timing, the Costas arrays, the LDPC (174,87) parity-check table, the CRC-12, the bit and tone order; D67) | [JS8Call-improved](https://github.com/JS8Call-improved/JS8Call-improved) `JS8_Mode/JS8.cpp`, `JS8_Mode/JS8.h`, `JS8_Include/commons.h` (commit a455f08) | Jordan Sherer KN4CRD, Allan Bazinet W6BAZ and the JS8Call-improved developers | GPL-3.0 | Our own TypeScript decoder: the tables and constants taken over, the search and demodulation the plain ones of its first version (no subtraction, coherent or aided passes); the encoder of `JS8::encode` written again in `web/test/js8.test.mjs` for the tests only |
| `src/remoteg90ctl/server/js8_tx.py` (JS8 transmission; D68): the protocol's tables only — the LDPC (174,87) generator matrix, the CRC-12 (0xC06, augmented, XOR 42), the Costas arrays, the submodes' timing — **data** of the protocol, needed for other stations to decode us | [JS8Call-improved](https://github.com/JS8Call-improved/JS8Call-improved) `JS8_Mode/JS8.cpp`, `JS8_Mode/JS8.h`, `JS8_Include/commons.h` (commit a455f08) | Jordan Sherer KN4CRD and the JS8Call-improved developers | GPL-3.0 | The encoder and the signal are our own code (AGENTS.md section 6: transmit paths are never copied); the functions that read the addressee's call back, for the server's checks, follow the original (below) |
| `web/src/js8-pack.ts` (JS8 messages to frames for transmission; D68): the protocol's data only — the alphabets, the directed commands and their numbers, the group calls, the Huffman code, the frame layouts, the CRC-16/KERMIT checksum of stored messages | JS8Call-improved `JS8_Main/Varicode.cpp`, `JS8_JSC/JSC.cpp` (commit a455f08) | Jordan Sherer KN4CRD and the JS8Call-improved developers | GPL-3.0 (`JSC.cpp`: or later) | How a message becomes frames is our own code; some functions of the packing follow the original closely ("Possibly derived code" below); words are found in the word list by our own longest match |
| `web/src/js8-reply.ts` (JS8 automatic replies; D68): which queries are answered and the form of the answers (SNR, GRID, INFO, STATUS, HEARING with the 4 stations heard last, YES with the SNR and `since()`) — **ideas** only | JS8Call-improved `JS8_Mainwindow/processCommandActivity.cpp`, `JS8_UI/mainwindow.h` (commit a455f08) | Jordan Sherer KN4CRD and the JS8Call-improved developers | GPL-3.0 | Our own code (AGENTS.md section 6: anything that can cause a transmission is never copied) |
| `web/src/js8-mailbox.ts`, `src/remoteg90ctl/server/js8_mailbox.py` (the JS8 mailbox; D68): which messages are kept, the texts of the answers ("YES MSG ID n +k", "MSG ID n" after a heartbeat acknowledgement, "MSG text FROM sender") — **ideas** only | JS8Call-improved `JS8_Mainwindow/processCommandActivity.cpp`, `JS8_UI/mainwindow.cpp` (commit a455f08) | Jordan Sherer KN4CRD and the JS8Call-improved developers | GPL-3.0 | Our own code (AGENTS.md section 6) |
| `web/src/js8-relay.ts`, `src/remoteg90ctl/server/js8_relay.py` (JS8 relay; D68): which messages are passed on, the "B>TEXT *DE* A" form, the path back ("A>B ACK") — **ideas** only | JS8Call-improved `JS8_Mainwindow/processCommandActivity.cpp`, `JS8_UI/mainwindow.cpp` (commit a455f08) | Jordan Sherer KN4CRD and the JS8Call-improved developers | GPL-3.0 | Our own code (AGENTS.md section 6) |
| `src/remoteg90ctl/server/static/js8-words.json` (JSC's word list, 262144 entries; **data**) | JS8Call-improved `JS8_JSC/JSC_map.cpp` (commit a455f08), extracted by `web/scripts/js8-words.mjs`, which also writes the source and the licence next to it (`js8-words.json.license`) | Jordan Sherer KN4CRD and the JS8Call-improved developers | GPL-3.0-or-later | Each entry as JSC::decompress writes it (its first `size` characters) |


## Possibly derived code

| Our code | Similar code | Licence | Note |
|---|---|---|---|
| `fft` in `web/src/rxdsp.ts` (in-place radix-2 FFT) | `fftInPlace` in [no-sdr](https://github.com/gbozo/no-sdr) `client/src/engine/noise-reduction.ts`, by gbozo | GPL-3.0-or-later | The textbook Cooley–Tukey algorithm with the usual bit-reversal loop, but nearly the same as no-sdr's routine line by line; treated as possibly derived from it (found by the check below) |

| `pack72`, `packAlphaNumeric50`, `packCallsign` and `JscEncoder` in `web/src/js8-pack.ts` (JS8 frames for transmission, made in the page) | `Varicode::pack72bits`, `packAlphaNumeric50`, `packCallsign` in JS8Call-improved `JS8_Main/Varicode.cpp`; `JSC::codeword`, `JSC::compress` in `JS8_JSC/JSC.cpp` (commit a455f08; Jordan Sherer KN4CRD and the JS8Call-improved developers) | GPL-3.0 (`JSC.cpp`: or later) | Written to the same format, which settles most of it, but the order of the steps is also the original's; found by reading both side by side on 2026-12-14 |
| `findFreeTone` in `web/src/js8.ts` (a free place for a heartbeat) | `UI_Constructor::findFreeFreqOffset` in JS8Call-improved `JS8_UI/mainwindow.cpp` (commit a455f08) | GPL-3.0 | Nearly the same step by step; found in the same way |
| `_unpack_callsign`, `_unpack_alphanumeric50` in `src/remoteg90ctl/server/js8_tx.py` (the addressee of a frame, for the server's checks; they make no signal) | `Varicode::unpackCallsign`, `unpackAlphaNumeric50` in JS8Call-improved `JS8_Main/Varicode.cpp` (commit a455f08) | GPL-3.0 | The format read in the original's order |

## Patterns and facts (no code copied)

| What | Source | Where it is used |
|---|---|---|
| Measured properties of the G90's I/Q output (48 kHz, `Z = L − jR`, image rejection, DC, the offset model, ground loops) | [AetherSDR RFC #5972](https://github.com/aethersdr/AetherSDR/issues/5972) | [g90-measurements.md](g90-measurements.md) (as hypotheses) |
| The I/Q output carries the signal during TX | [pdn-soundmodem #694](https://github.com/packet-net/pdn-soundmodem/issues/694) | [g90-measurements.md](g90-measurements.md) |
| CI-V speed 19200, address 0x70 | [G90SDR](https://github.com/lukaszs1942/G90SDR) | [g90-measurements.md](g90-measurements.md) |
| CI-V socket on the panel (User) | [g90-workbench](https://github.com/NanamiKite/g90-workbench) | [g90-measurements.md](g90-measurements.md) |
| A list of working CI-V commands (its pattern of sharing the radio through rigctld no longer applies — D29) | [go-g90proxy](https://github.com/logocomune/go-g90proxy) | [g90-measurements.md](g90-measurements.md); `docs/decisions.md` D20 |
| Decoding 0–255 levels with the G90's garbled last BCD digit (idea; code written for this project, not copied) | [Hamlib](https://github.com/Hamlib/Hamlib) `rigs/icom/xiegu.c`, `g90_get_af_quirk` (LGPL-2.1-or-later) | `src/remoteg90ctl/civ/commands.py` (`g90_level_from_bytes`) |
| A playback buffer in an `AudioWorklet` with a start threshold and clock-drift correction (idea; code written for this project, not copied) | [no-sdr](https://github.com/gbozo/no-sdr) `client/src/engine/audio.ts` (GPL-3.0-or-later) | `web/src/audio-worklet.ts` |
| A separate audio stream over WebSocket with `nodelay` (idea; UHRR sends uncompressed 8 kHz PCM) | [UHRR](https://github.com/F4HTB/Universal_HamRadio_Remote_HTML5) (GPL-3.0) | `src/remoteg90ctl/server/audio_service.py` |
| The voice transmit path: microphone in the browser → Opus → WebSocket → server → sound card (idea only; the safety measures and the code were written for this project, not copied) | [UHRR](https://github.com/F4HTB/Universal_HamRadio_Remote_HTML5) (GPL-3.0) | `web/src/audio.ts`, `src/remoteg90ctl/server/tx_audio.py` |
| A summary of Xiegu CI-V commands (command, mode and radio-ID codes, firmware notes) | [Xiegu Radio CI-V Reference](https://xiegu.eu/wp-content/uploads/sites/4/2023/08/XIEGU-RADIO-CI-V-REFERENCE.pdf) | `docs/civ-g90.md` |
| The default CI-V address 0x70 and answers to other addresses, VOX versus PTT over CAT, a command table | [Radioddity, Xiegu G90 CAT and Digital modes V1.0](https://radioddity.s3.amazonaws.com/Radioddity%20-%20Xiegu%20G90,%20CAT%20and%20Digital%20modes%20V1.0_20210623.pdf) | `docs/civ-g90.md`; [g90-measurements.md](g90-measurements.md) |
| The RX filter `1A 05`, commands from firmware 1.8, the `26 01` bug, the COMM socket warning, no remote power-on | [Xiegu G90 User Manual V4.32](https://radioddity.s3.amazonaws.com/Xiegu_G90_User_Manual_V4.32_20240403.pdf) | `docs/civ-g90.md`; the hardware checklist in [install.md](install.md) |
| No TOT, SWR THR protection, menu items | [Xiegu G90 User Manual V4.32](https://radioddity.s3.amazonaws.com/Xiegu_G90_User_Manual_V4.32_20240403.pdf), [G90 cheat sheet V1.79b03](https://xiegu.eu/wp-content/uploads/sites/4/2024/08/XIEGU-G90-Cheat-Sheet-V1.79b03-102622.pdf) | [g90-measurements.md](g90-measurements.md); `docs/decisions.md` D23 |
| An example `26` frame (USB-D) | [dcasati/xiegu-g90](https://github.com/dcasati/xiegu-g90) | `docs/civ-g90.md` |
| Waterfall in the browser: binary WebSocket frames with a type byte, a stack of canvases with one line appended at a time, automatic levels from minimum and maximum, dragging and the wheel to pan and zoom — **ideas only (AGPL-3.0)** | [OpenWebRX](https://github.com/jketterl/openwebrx) | the waterfall |
| FFT: Nuttall/Blackman-Harris window, a fixed number of lines per second, DC removal before the FFT, zoom as a slice of the band taking the maximum of merged bins | [SDR++](https://github.com/AlexandreRouma/SDRPlusPlus) (GPL-3.0) | the waterfall |
| Receive processing: an adaptive predictive filter (LMS) as noise reduction and as an automatic notch; spectral subtraction with a noise-floor estimate — **ideas only; code written for this project, not copied** | [WDSP](https://github.com/TAPR/OpenHPSDR-wdsp) (GPL; Thetis, piHPSDR), [no-sdr](https://github.com/gbozo/no-sdr) (GPL-3.0-or-later), [OpenWebRX+](https://github.com/luarvique/openwebrx) (AGPL-3.0, only the idea and the warning against too strong NR) | `web/src/rxdsp.ts` |
| Sending less when the delay on the link grows (the waterfall on a slow link) — **ideas only; code and numbers written for this project** | LEDBAT, [RFC 6817](https://www.rfc-editor.org/rfc/rfc6817) (IETF) | `src/remoteg90ctl/server/line_flow.py` |
| Logbook: a form filled in from CAT, a duplicate warning, "worked before" — **ideas only** | [Wavelog](https://wavelog.org/) / [Cloudlog](https://magicbug.co.uk/cloudlog/) (MIT) | `web/src/app.ts` (`StationLog`) |
| A logbook in SQLite, mapping modes and submodes — **ideas only** | [QLog](https://github.com/foldynl/QLog) (GPL-3.0) | `src/remoteg90ctl/server/logbook.py` |
| The FT8/FT4 encoder for transmitting — **a dependency**, `ft8lib==1.3.2` (a Python port of WSJT-X); its function `chkcall` is copied, see "Code copied or adapted" | [ft8lib](https://pypi.org/project/ft8lib/) (GPL-3.0-or-later) | `src/remoteg90ctl/server/ft8_tx.py` (D53) |
| The sequence of QSO messages (Tx1–Tx6), the "Tx watchdog", transmitting in the opposite cycles — **ideas only** | [WSJT-X](https://wsjt.sourceforge.io/wsjtx.html) (GPL-3.0) | `web/src/ft8.ts` (`Sequencer`) |
| RTTY reception: a matched filter per tone, a threshold that follows each tone's strength separately (selective fading), unshift on space — **ideas only; code written for this project, not copied** | [fldigi](https://github.com/w1hkj/fldigi) (W1HKJ and others, GPL-3.0-or-later) | `web/src/rtty.ts` (D61) |
| CW reading: an envelope per signal, a threshold between the signal and the noise that follow each by itself, the speed tracked from the lengths of the elements — **ideas only; code written for this project, not copied** | [fldigi](https://github.com/w1hkj/fldigi) (W1HKJ and others, GPL-3.0-or-later) | `web/src/cw.ts` (D62) |
| RTTY framing: start bit checked in its middle, data bits sampled one bit apart, the stop bit must be mark — **ideas only** | [minimodem](https://github.com/kamalmostafa/minimodem) (Kamal Mostafa, GPL-3.0-or-later) | `web/src/rtty.ts` (D61) |
| The Baudot (ITA2) code with the US figures used by amateurs — **data** | ITU-T S.1 (ITA2); the US figures as fldigi and minimodem use them | `web/src/rtty.ts`, `src/remoteg90ctl/server/rtty_tx.py` (D61) |
| The Morse code and the usual prosigns — **data** | ITU-R M.1677-1 | `web/src/cw.ts` (D62) |
| PSK31: BPSK with a phase reversal for a 0 bit and none for a 1, the amplitude following a cosine across a reversal, the Varicode alphabet (characters separated by two 0 bits) — **the mode's definition, data**; the table written from the description, not copied from a program; the same as in Recommendation ITU-R M.2034 | The description of the mode by its author, Peter Martinez G3PLX (with its Varicode table) | `web/src/psk.ts`, `src/remoteg90ctl/server/psk_tx.py` (D75) |
| PSK reception: the symbol timing where the amplitude is highest, the frequency followed from the phase between symbols, a squelch on how clean that phase is — **ideas only; code written for this project, not copied** | [fldigi](https://github.com/w1hkj/fldigi) (W1HKJ and others, GPL-3.0-or-later) | `web/src/psk.ts` (D75) |
| Olivia: 8 tones in the Gray code, blocks of 64 symbols, each character a Walsh function, the bits interleaved over the symbols, the scrambling sequence and its turn by 13 bits — **the mode's definition**; code written for this project from the description, not copied from a program | The description of the mode by its author, Pawel Jalocha SP9VRC, [published by the ARRL](https://www.arrl.org/olivia) | `web/src/olivia.ts`, `src/remoteg90ctl/server/olivia_tx.py` (D78) |
| Land outlines of the Propagation window's map — **data**, public domain | [Natural Earth](https://www.naturalearthdata.com/) 1:110m land (`ne_110m_land.geojson`, [natural-earth-vector](https://github.com/nvkelso/natural-earth-vector) v5.1.2) | `web/src/land-data.ts` (generated by `web/scripts/land-table.mjs`) |
| The continent of a place given by a locator (spots near this station) — **data**, public domain | [Natural Earth](https://www.naturalearthdata.com/) 1:110m countries (`ne_110m_admin_0_countries.geojson`, natural-earth-vector v5.1.2) | `web/src/continents-data.ts` (generated by `web/scripts/continent-table.mjs`), `web/src/continents.ts` |
| The NCDXF/IARU beacons: callsigns, places, locators, the order, the five frequencies and the form of a transmission (callsign at 22 WPM, four one-second dashes with 100, 10, 1 and 0.1 W) — **data**, read 2026-12-07; the scan and the measurement are our own code. remoteG90ctl is not affiliated with or endorsed by the NCDXF or the IARU | [NCDXF/IARU International Beacon Project](https://www.ncdxf.org/beacon/) | `web/src/beacons.ts` |
| Who heard this station ("Heard by") — **data of a service**, read live by the browser, not included and not kept; its [terms](http://mqtt.pskreporter.info/) (read 2026-12-14): free to use in any software without asking, with credit to both | PSK Reporter by Philip Gladstone N1DQ; the MQTT feed mqtt.pskreporter.info by Tom Fanning M0LTE | `web/src/heard-by.ts` (D70) |
| The packets of MQTT 3.1.1 — **a standard**; the client is our own code | [OASIS MQTT 3.1.1](https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/mqtt-v3.1.1.html) | `web/src/mqtt.ts` (D70) |
| The call districts of the largest states (USA, Canada, Russia, Japan, Australia, Brazil, China) and the middle of each — common knowledge, written by hand, approximate | — | `web/src/approx-place.ts` |
| The Sun's position (declination, right ascension, sidereal time) for the grey line — the usual low-precision almanac formulas | Astronomical Almanac, "Low-precision formulas for the Sun" | `web/src/propagation.ts` |
| The country of a callsign, its continent and a point in it: prefixes, whole calls, names, coordinates (`cty.dat`, version 20261130) — **data**, MIT licence ([text](../web/data/cty-LICENSE.txt); the published notice names no year of end or holder) | [Amateur Radio Country Files](https://www.country-files.com/), Jim Reisert AD1C | `web/data/cty.dat`, `web/src/countries-data.ts` (generated by `web/scripts/country-table.mjs`), `web/src/countries.ts` |
| EmComm messages: the preamble and its order, the check, the precedences, what is said by voice, the Q codes, what to do on hearing emergency traffic — **facts and ideas, told in our own words; their texts are not copied** | IARU HF International Emergency Operating Procedure (1998; [IARU Region 1: emergency operating procedures](https://www.iaru-r1.org/about-us/committees-and-working-groups/emcomm/emergency-operating-procedures/)) and its Polish versions, among them [EmCom Polska](https://emcom.net.pl/procedury/) (all rights reserved) | `web/src/emcomm*.ts`, `src/remoteg90ctl/server/emcomm.py` (D69) |
| The IARU's emergency centres of activity in each region — **data**, the page's version of 2026-09-19 | [IARU Region 1: emergency communications frequencies](https://www.iaru-r1.org/about-us/committees-and-working-groups/emcomm/emergency-communications-frequencies/) | `src/remoteg90ctl/server/emcomm_freq.py` (D69) |
| The international and the Polish spelling alphabet — **data** | The IARU procedure above and its Polish version; the Polish words for G, L, W, X and Y from the tables of the Polish Border Guard (2011) and SQ3ME (2024) as [Wikipedia](https://pl.wikipedia.org/wiki/Literowanie_w_fonicznych_%C5%82%C4%85czno%C5%9Bciach_radiowych) lists them | `web/src/emcomm.ts` (D69) |
| The dial frequencies of JS8 (`default_frequency_list`) and the sub-bands drawn on the scale (their edges and colours) — **data** | JS8Call-improved `JS8_Main/FrequencyList.cpp`, `CPlotter.cpp` (commit a455f08, GPL-3.0) | `web/src/js8.ts`, `web/src/app.ts` (D67) |
| Where PSK, RTTY and Olivia are usually heard, for the "frequency" lists of their windows — **facts** only, the texts are ours; the maintainer's selection, kept clear of FT8 and of the CW part of 40 m | PSK: the RSGB's page on PSK31 and NZART's "HF Band Usage 2021" (7070 kHz); RTTY: qsl.net/ew2ww; Olivia 8/250: the calling frequencies as [g7vrd.co.uk/olivia](https://g7vrd.co.uk/olivia) lists them, Region 1 on 160, 80 and 40 m from qsl.net/ew2ww (read 2027-01-01) | `web/src/usual-frequencies.ts` |
| The dial frequencies of FT8 and FT4 — **data** | As in [WSJT-X](https://wsjt.sourceforge.io/wsjtx.html) (GPL-3.0) | `web/src/ft8.ts` (D52) |
| The timing of the SSTV modes sent (Martin 1 and 2, Scottie 1 and 2, Robot 36), the VIS codes and the tones — **data**; compared with the source on 2026-12-14, the same; robot36 (above) has the same timing | JL Barber N7CXI, [Proposal for SSTV Mode Specifications](https://www.darc.de/fileadmin/filemounts/distrikte/q/ortsverbaende/01/images/SSTV/Dayton_Paper.pdf), Dayton SSTV forum, 20 May 2000: offered "for use or publication by anyone who finds them useful" | `src/remoteg90ctl/server/sstv_tx.py` (D66) |
| IARU band plans (segments, usage, notes) — **data** | [IARU R1 HF band plan](https://www.iaru-r1.org/reference/band-plans) (from 16.10.2020), [IARU R2 band plan](https://www.iaru.org/wp-content/uploads/2020/10/IARU-Region-2-Band-plan.pdf) (September 2020), [IARU R3 R3-004 Rev. 2](https://iaru-r3.org/wp-content/uploads/2025/01/R3-004-Band-Plans-IARU-Region-3.pdf) (November 2024) | `src/remoteg90ctl/bandplan.py` (D54) |
| Amateur band allocations in the regions and the ITU region lines A, B, C — **data** | ITU Radio Regulations, article 5 and Nos. 5.3–5.9, footnote 5.96 (through [Wikipedia: Amateur radio frequency allocations](https://en.wikipedia.org/wiki/Amateur_radio_frequency_allocations), [ITU Region](https://en.wikipedia.org/wiki/ITU_Region), [BAKOM: RR footnotes](https://www.bakom.admin.ch/bakom/en/home/frequenzen-antennen/nationaler-frequenzzuweisungsplan/fussnoten-rr.html)) | `src/remoteg90ctl/bandplan.py` (D54) |
| The ADIF 3.1.5 format (fields, `MODE`/`SUBMODE`, FT4 as MFSK), the fields LoTW requires | [ADIF 3.1.5](https://adif.org/315/ADIF_315.htm), [LoTW: Submitting QSOs](https://lotw.arrl.org/lotw-help/developer-submit-qsos/) | `src/remoteg90ctl/server/logbook.py` |

## Libraries used, not included

The installer puts these next to the program; none of their code is in this
repository. The licences are as the packages state them (2026-12-14).

| Library | Used for | Licence |
|---|---|---|
| [pyserial](https://github.com/pyserial/pyserial) | the serial port (guard) | BSD |
| [numpy](https://numpy.org/) | FFT and signals (server) | BSD-3-Clause, with parts under 0BSD, MIT, Zlib and CC0-1.0 |
| [sounddevice](https://github.com/spatialaudio/python-sounddevice), with [PortAudio](https://www.portaudio.com/) | sound cards (server) | MIT; PortAudio: MIT |
| [aiohttp](https://github.com/aio-libs/aiohttp) | HTTP and WebSocket (server) | Apache-2.0 and MIT |
| [libopus](https://opus-codec.org/) | the Opus codec (server; the browser has its own) | BSD-3-Clause |
| [ft8lib](https://pypi.org/project/ft8lib/) | the FT8/FT4 encoder (above) | GPL-3.0-or-later |

## How "not copied" was checked

The code was written by an AI model, which was given the ideas above, not the
other projects' code. The model may still have seen these projects' public
code during its training, so on 12.11.2026 this repository's code
(`src/`, `web/src/`) was compared with the current code of the projects listed
above as ideas: UHRR, no-sdr, OpenWebRX, OpenWebRX+, WDSP, SDR++, Hamlib,
QLog, Wavelog and Cloudlog. The comparison looked for runs of 25 or more
tokens in common, ignoring comments, string contents and whitespace. Apart
from generic idioms (a loop over a sample buffer, a dictionary of strings),
the only finding is the FFT listed under "Possibly derived code". WSJT-X
(Fortran and C++) was not compared; only its QSO sequence is used, as an idea.

On 25.11.2026 the RTTY and CW code (`web/src/rtty.ts`, `web/src/cw.ts`,
`src/remoteg90ctl/server/rtty_tx.py`) was compared the same way with the current
code of fldigi (`src/`) and minimodem (`src/`). Runs of 25 tokens in common were
looked for as they are and also with every name replaced by a placeholder
(to catch code translated from C/C++ and renamed). There were no runs as they
are; with names replaced, the only runs were lists of name pairs separated by
commas (a generic idiom). The Baudot and Morse tables are data from the
standards listed above.

On 14.12.2026 the transmission of JS8 and SSTV (`js8_tx.py`, `js8_mailbox.py`,
`js8_relay.py`, `sstv_tx.py` on the server; `js8-pack.ts`, `js8-reply.ts`,
`js8-mailbox.ts`, `js8-relay.ts`, `js8.ts`, `sstv-send.ts` and the JS8 window in
`app.ts`) was compared the same way: the JS8 files with JS8Call-improved
(commit a455f08), the SSTV files with robot36 (2af2390), PySSTV (c264d6a) and
QSSTV (31c323c). The only runs in common were lists of empty strings (the
contents of strings are ignored). As a control, the declared port `sstv.ts`
gave 22 runs against robot36. The method misses a translation into another
language that changes the notation, so the JS8 packing was also read side by
side with the original: the functions listed under "Possibly derived code"
were found that way. The SSTV encoder, read beside PySSTV's, has only the format
in common with it; robot36 has no encoder.
