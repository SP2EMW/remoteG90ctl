# DX cluster process protocol (version 1)

`remoteg90ctl-cluster` keeps one telnet connection to the DX cluster the
administrator set and passes the spots to the server (decisions.md D63,
`AGENTS.md` section 10). It is the only remoteG90ctl process with network
access beyond loopback; it has no path to the guard, the radio, the station
log or transmitting.

## Socket

A Unix stream socket, `/run/remoteg90ctl-cluster.sock` by default (the
server's `[cluster] socket_path`). Under systemd it belongs to
`remoteg90ctl-cluster.socket` (owner `remoteg90ctl`, mode 0600: only the
server's user may connect) and the process, started on the first connection,
runs as a user of its own (`DynamicUser`) and reads no configuration. Without
systemd it binds `--socket PATH` itself.

One client at a time: the server. A new connection replaces the old one.
JSON Lines, one object per line, each with `"v": 1`.

## Server → process

| `type` | Fields | |
|---|---|---|
| `configure` | `host` (a host name or IP address), `port` (1–65535), `call` (a callsign, optionally `-N`) | connect to this cluster and log in with `call`; replaces the cluster before |
| `configure` | `host`: `null` | no cluster: disconnect |
| `query_solar` | — | ask the cluster for the solar figures: the process sends the fixed commands `sh/wwv` and `sh/wcy`, at most once an hour for the station (the time of the last query is kept in `--state-dir`, so a restart does not reset it), and only while logged in; otherwise nothing |

Nothing else can be passed; `query_solar` carries no text. The server sends `configure` on every connection
and when the administrator changes the cluster.

## Process → server

| `event` | Fields | |
|---|---|---|
| `status` | `state` (`off`, `connecting`, `connected`, `retrying`), `message` | on connection and on every change |
| `spot` | `spotter`, `freq_khz`, `dx`, `comment` (≤ 64 printable characters), `utc` (`HHMM`, as the cluster gives it), `locator` (or `null`), `received_ms` (Unix time) | for each whole spot line |
| `solar` | `kind` (`WWV` or `WCY`), `source`, `hour` (UTC, as the cluster gives it), `sfi`, `a`, `k` (each a number or `null`), `exp_k`, `sa`, `au` (WCY only: the expected K 0-9, the solar activity word of two to four letters as sent, aurora true/false; else `null`), `report_ms` (the time the report is for), `received_ms` | for each WWV or WCY report the cluster announces, and each row of its answer to `sh/wwv` and `sh/wcy` |
| `error` | `message` | a request that was refused (bad JSON, version, type, host, port or callsign) |

## The cluster's side

The process sends the cluster the callsign once, after the login prompt
(`login:`, `call:`, `callsign:`) or 5 s after connecting, and besides it only
the fixed `sh/wwv` and `sh/wcy`, at most hourly, when the server asks, and
the fixed `bye` before it closes a logged-in session (D63):
no other commands, no spots or messages. Telnet negotiation from the cluster is read and
dropped. Lines are at most 512 characters (a longer one is dropped whole) and
only lines that parse whole as `DX de SPOTTER: FREQ DXCALL COMMENT HHMMZ
[LOCATOR]` become spots, and `WWV de …` / `WCY de …` lines with SFI, A or K
become solar reports, whether the cluster sends them by itself or after
`sh/wwv` and `sh/wcy`. A lost connection is tried again after 5, 10, 30, 60,
120 and then every 300 s; a cluster silent for 15 minutes is connected to
again. The cluster is read at most 100 lines a second on average (300 at
once); more waits at its end of the connection.

A cluster that asks for the callsign again or for a password is not logged
in to: the state is `retrying` with the reason, and nothing more is sent.

When only the server stops, the process stays logged in to the cluster and
its spots are dropped until the server is back; stopping the process ends the
session.
