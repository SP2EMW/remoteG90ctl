# SPDX-License-Identifier: GPL-3.0-or-later
"""The operator's callsign stamped on every SSTV picture (decisions.md D66).

AGENTS.md section 10 (SSTV): the operator's callsign is always on the picture.
The page puts it there, and draws this same stamp for its preview; the server
stamps every picture again before it is sent, so a page that does not still
cannot send one without it (server review 2026-12-18, S8; owner's decision).
Stamping twice gives the same picture: the box is drawn over, not blended.

The stamp: a black box in the top right corner with the callsign in white, in
a 5x7 pixel font (our own) at twice its size. web/src/sstv-stamp.ts draws the
same; tests/test_sstv_stamp.py checks that the two tables agree.
"""

import numpy as np
import numpy.typing as npt

# Each glyph: 7 rows of 5 columns, "#" lit.
GLYPHS: dict[str, tuple[str, ...]] = {
    "0": (".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."),
    "1": ("..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."),
    "2": (".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"),
    "3": ("####.", "....#", "....#", ".###.", "....#", "....#", "####."),
    "4": ("...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."),
    "5": ("#####", "#....", "####.", "....#", "....#", "#...#", ".###."),
    "6": (".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."),
    "7": ("#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."),
    "8": (".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."),
    "9": (".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."),
    "A": (".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"),
    "B": ("####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."),
    "C": (".###.", "#...#", "#....", "#....", "#....", "#...#", ".###."),
    "D": ("####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."),
    "E": ("#####", "#....", "#....", "####.", "#....", "#....", "#####"),
    "F": ("#####", "#....", "#....", "####.", "#....", "#....", "#...."),
    "G": (".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".###."),
    "H": ("#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"),
    "I": (".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."),
    "J": ("..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."),
    "K": ("#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"),
    "L": ("#....", "#....", "#....", "#....", "#....", "#....", "#####"),
    "M": ("#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"),
    "N": ("#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"),
    "O": (".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."),
    "P": ("####.", "#...#", "#...#", "####.", "#....", "#....", "#...."),
    "Q": (".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"),
    "R": ("####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"),
    "S": (".####", "#....", "#....", ".###.", "....#", "....#", "####."),
    "T": ("#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."),
    "U": ("#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."),
    "V": ("#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."),
    "W": ("#...#", "#...#", "#...#", "#.#.#", "#.#.#", "#.#.#", ".#.#."),
    "X": ("#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"),
    "Y": ("#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."),
    "Z": ("#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"),
    "/": ("....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."),
}
SCALE = 2  # each font pixel is SCALE x SCALE picture pixels
GAP = 1  # font pixels between characters
PAD = 2  # picture pixels of box around the text
MARGIN = 2  # picture pixels from the picture's top and right edges


def stamp(picture: npt.NDArray[np.uint8], callsign: str) -> npt.NDArray[np.uint8]:
    """The picture (height x width x RGB) with the callsign stamped on a copy."""
    text = [c for c in callsign.upper() if c in GLYPHS]
    if not text:
        return picture
    out = np.array(picture, dtype=np.uint8, copy=True)
    width = out.shape[1]
    text_w = (len(text) * (5 + GAP) - GAP) * SCALE
    box_w = min(width - MARGIN, text_w + 2 * PAD)
    box_h = 7 * SCALE + 2 * PAD
    left = width - MARGIN - box_w
    out[MARGIN : MARGIN + box_h, left : left + box_w] = 0
    x = left + PAD
    for char in text:
        for row, bits in enumerate(GLYPHS[char]):
            for col, bit in enumerate(bits):
                px = x + col * SCALE
                if bit == "#" and px + SCALE <= width:
                    y = MARGIN + PAD + row * SCALE
                    out[y : y + SCALE, px : px + SCALE] = 255
        x += (5 + GAP) * SCALE
    return out
