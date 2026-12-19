# SPDX-License-Identifier: GPL-3.0-or-later
"""Whether a path would be lost at a restart (data review 2026-12-18, Z1).

The guard's duty history and lockout (AGENTS.md rules 4 and 13), its TX log
(rule 7) and the server's accounts must survive a restart of the service and
of the machine. A directory in memory (tmpfs, ramfs) or one systemd empties
(``/tmp`` with ``PrivateTmp``, ``/run``) would silently start them afresh:
the guard unlocked with an empty history, the page offering the first
account again. The guard and the server refuse to start on such a path.

Standard library only: the guard imports it (AGENTS.md rule 11).
"""

import os
from pathlib import Path

VOLATILE_TYPES = frozenset({"tmpfs", "ramfs"})
# Emptied by systemd or the boot whatever their file system.
# Names of places, never written to here (S108 is about creating temp files).
VOLATILE_DIRS = (Path("/tmp"), Path("/var/tmp"), Path("/run"), Path("/dev/shm"))  # noqa: S108
MOUNTINFO = Path("/proc/self/mountinfo")


def _unescape(field: str) -> str:
    """Mount points in mountinfo have spaces and the like as octal escapes."""
    out, i = [], 0
    while i < len(field):
        if field[i] == "\\" and field[i + 1 : i + 4].isdigit() and len(field[i + 1 : i + 4]) == 3:
            out.append(chr(int(field[i + 1 : i + 4], 8)))
            i += 4
        else:
            out.append(field[i])
            i += 1
    return "".join(out)


def _mounts(mountinfo: str) -> list[tuple[Path, str]]:
    found = []
    for line in mountinfo.splitlines():
        parts = line.split(" - ", 1)
        left = parts[0].split()
        if len(parts) != 2 or len(left) < 5 or not parts[1].split():
            continue
        found.append((Path(_unescape(left[4])), parts[1].split()[0]))
    return found


def volatile(path: Path, mountinfo: str | None = None) -> str | None:
    """Why ``path`` would not survive a restart, or None when it would."""
    path = Path(path)
    if not path.is_absolute():
        return None  # the configuration requires absolute paths anyway
    # Links in the part that exists already are followed; the rest is where
    # the path will be made.
    existing = path
    while not existing.exists() and existing != existing.parent:
        existing = existing.parent
    probe = Path(os.path.normpath(existing.resolve() / path.relative_to(existing)))
    # As written and where it leads: a link or ".." may go to /tmp (final
    # review 2026-12-19, R8).
    for directory in VOLATILE_DIRS:
        if any(p == directory or directory in p.parents for p in (path, probe)):
            return f"under {directory}, which is emptied at a restart"
    if mountinfo is None:
        try:
            mountinfo = MOUNTINFO.read_text()
        except OSError:
            return None  # no /proc: nothing more can be told
    best: tuple[Path, str] | None = None
    for point, fstype in _mounts(mountinfo):
        if (probe == point or point in probe.parents) and (
            best is None or len(point.parts) > len(best[0].parts)
        ):
            best = (point, fstype)
    if best is not None and best[1] in VOLATILE_TYPES:
        return f"on {best[1]} (memory) at {best[0]}"
    return None
