# SPDX-License-Identifier: GPL-3.0-or-later
"""What a callsign looks like (owner's decision 2026-12-11).

The same shape as the page's test (web/src/callsign.ts): a prefix (K, SP,
3DA, 4U, E7), one to four digits (special event calls: HF100PZK,
DR2026XMAS), one to seven letters (DM4RLENE), optionally a prefix before "/"
and a part after it (/P, /4). The page also wants the prefix in the ITU's
table of call series; the server checks the shape only. Decoding errors such
as 5MURAVO5F do not pass.
"""

import re

_PREFIX = r"(?:[A-Z]{1,2}|\d[A-Z]{1,2}|[A-Z]\d)"
_CALLSIGN = re.compile(rf"(?:[A-Z0-9]{{1,4}}/)?{_PREFIX}\d{{1,4}}[A-Z]{{1,7}}(?:/[A-Z0-9]{{1,4}})?")


def looks_like_callsign(call: str) -> bool:
    return _CALLSIGN.fullmatch(call.strip().upper()) is not None
