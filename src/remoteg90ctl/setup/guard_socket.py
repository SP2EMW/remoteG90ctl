# SPDX-License-Identifier: GPL-3.0-or-later
"""The guard's socket in its own directory (decisions.md D73), run by the installer.

Until 0.13.0rc4 the guard and the server shared ``/run/remoteg90ctl``, where
the operator's account could connect to the guard and put files. An existing
configuration still names the old place, which the guard's unit can no longer
write to: that one key is changed, everything else stays byte for byte.
"""

import sys
from pathlib import Path

from remoteg90ctl.config import ConfigError, load_config
from remoteg90ctl.config_apply import write_like
from remoteg90ctl.setup.files import set_keys, toml_string

OLD_DIR = Path("/run/remoteg90ctl")
NEW_DIR = Path("/run/remoteg90ctl-guard")


def move_socket(config: Path) -> Path | None:
    """The new socket path, or None when the configuration needs no change."""
    old = load_config(config).guard.socket_path
    if old.parent != OLD_DIR:
        return None
    new = NEW_DIR / old.name
    text = set_keys(config.read_text(), "guard", {"socket_path": toml_string(str(new))})
    write_like(config, text.encode(), config.stat())
    return new


def main() -> int:
    try:
        new = move_socket(Path(sys.argv[1]))
    except ConfigError:
        return 0  # the installer's check, next, names what is wrong
    except OSError as exc:
        sys.stderr.write(f"{exc}\n")
        return 1
    if new is not None:
        sys.stdout.write(f"guard.socket_path is now {new}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
