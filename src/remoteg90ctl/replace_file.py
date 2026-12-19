# SPDX-License-Identifier: GPL-3.0-or-later
"""Files root writes into directories that a service can write to.

The service may have put a link where the file goes: written through it, root
would overwrite, or change the mode or the owner of, any file of the system
(deployment review 2026-12-19, K4). So root never opens such a path for
writing: the content goes to a new file, made exclusively, which then takes
the name; a link there is replaced, not followed.
"""

import os
import secrets
import shutil
import stat
from pathlib import Path


def replace_file(
    path: Path, data: bytes, mode: int, *, owner: tuple[int, int] | None = None
) -> None:
    """``path`` becomes a new file with ``data``, whole or not at all."""
    tmp = path.with_name(f".{path.name}.{secrets.token_hex(8)}.new")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(data)
            file.flush()
            if owner is not None:
                os.fchown(file.fileno(), *owner)
            os.fchmod(file.fileno(), mode)
            os.fsync(file.fileno())
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def move_file(source: Path, target: Path, mode: int, owner: tuple[int, int] | None = None) -> None:
    """The regular file ``source`` moves to ``target``, which must not exist.

    Copied from the opened file and to a file made exclusively; the owner and
    the mode are set on the open file, never by name. OSError for a link, a
    special file or a file with a second name (a hard link to another's file).
    """
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as old:
        info = os.fstat(old.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise OSError(f"{source} is not an ordinary file")
        new_fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            with os.fdopen(new_fd, "wb") as new:
                shutil.copyfileobj(old, new)
                new.flush()
                if owner is not None:
                    os.fchown(new.fileno(), *owner)
                os.fchmod(new.fileno(), mode)
                os.fsync(new.fileno())
        except BaseException:
            target.unlink(missing_ok=True)
            raise
    source.unlink()
