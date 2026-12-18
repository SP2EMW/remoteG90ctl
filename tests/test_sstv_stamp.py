# SPDX-License-Identifier: GPL-3.0-or-later
"""The callsign the server stamps on every SSTV picture (D66; server review S8)."""

import re
from pathlib import Path

import numpy as np

from remoteg90ctl.server import sstv_stamp
from remoteg90ctl.server.sstv_stamp import GLYPHS, stamp

TS = Path(__file__).resolve().parents[1] / "web" / "src" / "sstv-stamp.ts"


def test_the_page_draws_the_same_stamp() -> None:
    """The preview is what goes out: the page's table and layout are the server's."""
    text = TS.read_text()
    glyphs = {
        key.strip('"'): tuple(re.findall(r'"([.#]{5})"', rows))
        for key, rows in re.findall(r'^\s+("?[0-9A-Z/]"?): \[([^\]]*)\],$', text, re.M)
    }
    assert glyphs == GLYPHS
    for name in ("SCALE", "GAP", "PAD", "MARGIN"):
        match = re.search(rf"export const {name} = (\d+);", text)
        assert match is not None, name
        assert int(match[1]) == getattr(sstv_stamp, name), name


def test_the_callsign_is_stamped_and_stamping_again_changes_nothing() -> None:
    picture = np.full((256, 320, 3), 128, dtype=np.uint8)
    once = stamp(picture, "sp2emw")
    assert (picture == 128).all()  # a copy
    assert once[2, 317].tolist() == [0, 0, 0]  # the box, top right
    assert (once[:30, 220:] == 255).any()  # white letters in it
    assert (once[40:, :] == 128).all()  # nothing else touched
    assert (stamp(once, "SP2EMW") == once).all()


def test_unknown_characters_are_left_out() -> None:
    picture = np.zeros((240, 320, 3), dtype=np.uint8)
    assert (stamp(picture, "SP2EMW") == stamp(picture, "SP2EMW!?")).all()
    assert stamp(picture, "") is picture
