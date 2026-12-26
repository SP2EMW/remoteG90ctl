# SPDX-License-Identifier: GPL-3.0-or-later
"""The installation scripts parse, are executable and carry the licence header.

They cannot run here (they change the system), so this mostly guards against a
broken script reaching a clean machine; shellcheck runs on them by hand. The
first stage of ``install.sh`` (which code to fetch, and whether its installer
can take over) runs here on a local repository.
"""

import os
import re
import shutil
import signal
import subprocess
import sys
import time
import tomllib
from pathlib import Path

import pytest

from remoteg90ctl.checklist_record import RECORD
from remoteg90ctl.config import load_config
from remoteg90ctl.server import (
    accounts,
    calibration,
    cluster,
    emcomm,
    emcomm_freq,
    js8_mailbox,
    js8_relay,
    logbook,
    mixer,
    speaker,
)
from remoteg90ctl.setup.guard_socket import move_socket

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = sorted([ROOT / "install.sh", ROOT / "uninstall.sh", *(ROOT / "deploy").glob("*.sh")])


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.name)
def test_script_parses_and_is_executable(script: Path) -> None:
    bash = shutil.which("bash")
    assert bash is not None
    subprocess.run([bash, "-n", str(script)], check=True)  # noqa: S603  (our own script)
    assert os.access(script, os.X_OK)
    assert "SPDX-License-Identifier: GPL-3.0-or-later" in script.read_text().splitlines()[1]


def test_installer_never_starts_a_new_installation() -> None:
    """The hardware checklist comes first on a new computer (docs/install.md 5)."""
    text = (ROOT / "install.sh").read_text()
    assert not re.search(r"enable\b.*remoteg90ctl", text)
    assert 'install.sh" --start' not in text
    # Only an existing installation is restarted, after an update.
    update = text.index("if ! $FRESH")
    # Nor by the part that installs the program, unless asked to with --start:
    # only the cluster's socket and the watch for an uploaded configuration.
    for script in (ROOT / "install.sh", ROOT / "deploy" / "install.sh"):
        code = script.read_text().split("\ncat <<EOF")[0]  # not the advice at the end
        starts = re.findall(
            r"^ *(?:[\w|& ]*)systemctl (?:start|restart|enable --now)[^\n]*", code, re.M
        )
        for line in starts:
            harmless = ("chrony", "cluster.socket", "config.path", '"${running[@]}"')
            assert any(word in line for word in harmless), line
    part = (ROOT / "deploy" / "install.sh").read_text()
    assert part.count("restart_checked") == 1  # in --restart, as is one restart_apart
    assert part.count("restart_apart") == 2
    assert part.index("if $START; then") < part.rindex("restart_apart")
    assert text.index('install.sh" --restart') > update


PROTOCOL = "# installer-protocol: 1"


def _git(cwd: Path, *args: str) -> str:
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "t",
        "GIT_AUTHOR_EMAIL": "t@example.invalid",
        "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@example.invalid",
        "GIT_CONFIG_GLOBAL": os.devnull,
    }
    return subprocess.run(  # noqa: S603
        ["git", *args],  # noqa: S607
        cwd=cwd,
        env=env,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


@pytest.fixture
def upstream(tmp_path: Path) -> Path:
    """Releases v0.4.0rc1 (an installer that cannot take over), v0.5.0rc1 and
    main (both can)."""
    repo = tmp_path / "upstream"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "main")
    script = repo / "install.sh"
    for tag, marker in (("v0.4.0rc1", False), ("v0.5.0rc1", True)):
        script.write_text(f"#!/bin/bash\n# {tag}\n" + (PROTOCOL + "\n" if marker else ""))
        _git(repo, "add", "-A")
        _git(repo, "commit", "-qm", tag)
        _git(repo, "tag", tag)
    script.write_text(f"#!/bin/bash\n# main\n{PROTOCOL}\n")
    _git(repo, "commit", "-qam", "main")
    return repo


def _fetch(
    tmp_path: Path, upstream: Path, release: str = "", branch: str = ""
) -> subprocess.CompletedProcess[str]:
    bash = shutil.which("bash")
    assert bash is not None
    program = (
        f'source "{ROOT / "install.sh"}"; set +e; '
        'as_owner() { "$@"; }; record() { :; }; set -e; '
        f'REPO="{upstream}"; RELEASE="{release}"; BRANCH="{branch}"; '
        f'SRC="{tmp_path / "checkout"}"; fetch_code'
    )
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull}
    env.pop("REMOTEG90CTL_RELEASE", None)
    env.pop("REMOTEG90CTL_BRANCH", None)
    return subprocess.run(  # noqa: S603  (our own script on a local repository)
        [bash, "-c", program], env=env, capture_output=True, text=True, check=False
    )


def _installed(tmp_path: Path) -> str:
    return (tmp_path / "checkout" / "install.sh").read_text().splitlines()[1]


def test_installer_marks_itself_as_able_to_take_over() -> None:
    assert PROTOCOL in (ROOT / "install.sh").read_text().splitlines()


def test_the_newest_release_is_fetched(tmp_path: Path, upstream: Path) -> None:
    result = _fetch(tmp_path, upstream)
    assert result.returncode == 0, result.stderr
    assert _installed(tmp_path) == "# v0.5.0rc1"
    assert _git(tmp_path / "checkout", "describe", "--tags", "--exact-match") == "v0.5.0rc1"


def test_a_release_without_a_suffix_wins_over_a_newer_candidate(
    tmp_path: Path, upstream: Path
) -> None:
    _git(upstream, "tag", "v0.5.0", "v0.5.0rc1")
    _git(upstream, "tag", "v0.6.0rc1", "main")
    result = _fetch(tmp_path, upstream)
    assert result.returncode == 0, result.stderr
    assert _git(tmp_path / "checkout", "describe", "--tags", "--exact-match").startswith("v0.5.0")
    assert "candidate" not in result.stdout


def test_a_fresh_install_of_a_release_too_old_leaves_nothing(
    tmp_path: Path, upstream: Path
) -> None:
    result = _fetch(tmp_path, upstream, release="v0.4.0rc1")
    assert result.returncode != 0
    assert "too old for this installer" in result.stderr
    assert not (tmp_path / "checkout").exists()


def test_a_release_too_old_to_take_over_is_refused_before_anything_changes(
    tmp_path: Path, upstream: Path
) -> None:
    assert _fetch(tmp_path, upstream).returncode == 0
    result = _fetch(tmp_path, upstream, release="v0.4.0rc1")
    assert result.returncode != 0
    assert "too old for this installer" in result.stderr
    assert _installed(tmp_path) == "# v0.5.0rc1"  # the installed release is untouched


def test_an_unknown_release_is_refused(tmp_path: Path, upstream: Path) -> None:
    result = _fetch(tmp_path, upstream, release="v9.9.9")
    assert result.returncode != 0
    assert "no release v9.9.9" in result.stderr


def test_a_checkout_following_a_branch_keeps_following_it(tmp_path: Path, upstream: Path) -> None:
    assert _fetch(tmp_path, upstream, branch="main").returncode == 0
    assert _installed(tmp_path) == "# main"
    (upstream / "install.sh").write_text(f"#!/bin/bash\n# main 2\n{PROTOCOL}\n")
    _git(upstream, "commit", "-qam", "main 2")
    result = _fetch(tmp_path, upstream)  # no branch or release asked for
    assert result.returncode == 0, result.stderr
    assert _installed(tmp_path) == "# main 2"
    assert _git(tmp_path / "checkout", "rev-parse", "--abbrev-ref", "HEAD") == "main"


def _installer(command: str, **env: str) -> subprocess.CompletedProcess[str]:
    """A command after install.sh's functions are loaded."""
    clean = {k: v for k, v in os.environ.items() if not k.startswith("REMOTEG90CTL_")}
    return subprocess.run(  # noqa: S603  (our own script, functions only)
        ["bash", "-c", f'source "{ROOT / "install.sh"}"; {command}'],  # noqa: S607
        env={**clean, **env},
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.mark.parametrize(
    ("recorded", "env", "expected"),
    [
        (True, {}, "fetch"),  # the installer's own clone: there to be updated
        (True, {"REMOTEG90CTL_RELEASE": "v0.5.0rc1"}, "fetch"),
        (True, {"REMOTEG90CTL_FETCHED": "/home/me/remoteG90ctl"}, "install"),  # second stage
        (False, {}, "install"),  # a checkout of the user's own
        (False, {"REMOTEG90CTL_RELEASE": "v0.5.0rc1"}, "refused"),  # never ignored silently
        (False, {"REMOTEG90CTL_BRANCH": "main"}, "refused"),
    ],
)
def test_run_from_its_own_clone_the_installer_updates_it(
    tmp_path: Path, recorded: bool, env: dict[str, str], expected: str
) -> None:
    """ "sudo ~/remoteG90ctl/install.sh" installed the same code again and said
    "up to date" (deployment review 2026-12-19, W3)."""
    if recorded:
        (tmp_path / "changes").write_text("owner me\nclone /home/me/remoteG90ctl\n")
    result = _installer(
        f"RECORD_DIR={tmp_path}; SRC=/home/me/remoteG90ctl; "
        "if must_fetch; then echo fetch; else echo install; fi",
        **env,
    )
    if expected == "refused":
        assert result.returncode != 0
        assert "curl" in result.stderr
    else:
        assert (result.returncode, result.stdout.strip()) == (0, expected), result.stderr


def test_the_code_step_fetches_once_and_hands_over(tmp_path: Path, upstream: Path) -> None:
    """The whole "Code" step, from the installer's clone at an old release: the
    new release's install.sh runs, told not to fetch again."""
    assert _fetch(tmp_path, upstream, release="v0.5.0rc1").returncode == 0
    checkout = tmp_path / "checkout"
    (upstream / "pyproject.toml").write_text("")
    (upstream / "install.sh").write_text(
        f'#!/bin/bash\n{PROTOCOL}\necho "new installer, fetched: $REMOTEG90CTL_FETCHED, args: $*"\n'
    )
    (upstream / "install.sh").chmod(0o755)
    _git(upstream, "add", "-A")
    _git(upstream, "commit", "-qm", "v0.6.0rc1")
    _git(upstream, "tag", "v0.6.0rc1")
    (tmp_path / "changes").write_text(f"clone {checkout}\n")
    text = (ROOT / "install.sh").read_text()
    step = text[text.index('say "Code"') : text.index('say "Packages"')]
    here = f"{checkout / 'install.sh'}"
    step = step.replace("script=${BASH_SOURCE[0]:-}", f"script={here}").replace(
        "-f $here/pyproject.toml && ", ""
    )
    result = _installer(
        'as_owner() { "$@"; }; '
        f'RECORD_DIR="{tmp_path}"; REPO="{upstream}"; OWNER=me; ARGS=(--restore x.tgz)\n{step}',
        GIT_CONFIG_GLOBAL=os.devnull,
    )
    assert result.returncode == 0, result.stderr
    assert "release v0.6.0rc1" in result.stdout
    assert f"new installer, fetched: {checkout}, args: --restore x.tgz" in result.stdout


def _place_code(
    tmp_path: Path, checkout: Path, *, tag: str = ""
) -> subprocess.CompletedProcess[str]:
    """deploy/install.sh's place_code, with "sudo -u USER -H --" doing nothing."""
    text = (ROOT / "deploy" / "install.sh").read_text()
    function = text[text.index("place_code() {") :]
    function = function[: function.index("\n}\n") + 3]
    tools = tmp_path / "tools"
    tools.mkdir(exist_ok=True)
    (tools / "sudo").write_text('#!/bin/bash\nshift 4\nexec "$@"\n')
    (tools / "sudo").chmod(0o755)
    commit = _git(checkout, "rev-parse", "HEAD")
    program = (
        'set -euo pipefail; die() { echo "$*" >&2; exit 1; }; '
        f'INVOKER=me SRC="{checkout}" PREFIX="{tmp_path / "opt"}" COMMIT={commit} TAG="{tag}"\n'
        f"{function}\nplace_code"
    )
    return subprocess.run(  # noqa: S603  (a part of our own script)
        ["bash", "-c", program],  # noqa: S607
        env={
            **os.environ,
            "GIT_CONFIG_GLOBAL": os.devnull,
            "PATH": f"{tools}:{os.environ['PATH']}",
        },
        capture_output=True,
        text=True,
        check=False,
    )


def test_the_program_is_the_checkouts_commit_wherever_it_came_from(
    tmp_path: Path, upstream: Path
) -> None:
    """/opt kept fetching from the first installation's directory (deployment
    review 2026-12-19, W4)."""
    opt = tmp_path / "opt"
    assert _place_code(tmp_path, upstream).returncode == 0
    (opt / "venv").mkdir()  # what is not in the repository stays
    other = tmp_path / "other"
    _git(tmp_path, "clone", "-q", str(upstream), str(other))
    (other / "install.sh").write_text("#!/bin/bash\n# newer\n")
    _git(other, "commit", "-qam", "newer")
    moved = _place_code(tmp_path, other)
    assert moved.returncode == 0, moved.stderr
    assert _git(opt, "rev-parse", "HEAD") == _git(other, "rev-parse", "HEAD")
    assert "# newer" in (opt / "install.sh").read_text()
    # Back to an older release, and the release's tag with it.
    _git(other, "-c", "advice.detachedHead=false", "checkout", "-q", "v0.5.0rc1")
    back = _place_code(tmp_path, other, tag="v0.5.0rc1")
    assert back.returncode == 0, back.stderr
    assert _git(opt, "describe", "--tags", "--exact-match") == "v0.5.0rc1"
    assert (opt / "venv").is_dir()


class Installed:
    """/opt, the units and a systemctl in ``tmp_path``, for deploy/install.sh's
    way back (deploy/previous.sh; deployment review 2026-12-19, W5)."""

    def __init__(self, tmp_path: Path, upstream: Path) -> None:
        self.root = tmp_path
        self.upstream = upstream
        self.opt = tmp_path / "opt"
        self.units = tmp_path / "units"
        self.calls = tmp_path / "calls"
        self.units.mkdir()
        self.etc = tmp_path / "etc"
        self.etc.mkdir()
        (self.etc / "config.toml").write_text("old")
        tools = tmp_path / "tools"
        tools.mkdir()
        # A service is up when the installed program is not marked as broken.
        (tools / "systemctl").write_text(
            f"""#!/bin/bash
echo "$*" >>"{self.calls}"
[[ $1 == show ]] || exit 0
if grep -q broken "{self.opt}/venv/version"; then
    echo "NRestarts=$(wc -l <"{self.calls}")"; echo ActiveState=active
else
    echo NRestarts=0; echo ActiveState=active
fi
"""
        )
        (tools / "journalctl").write_text("#!/bin/bash\n")
        (tools / "sudo").write_text('#!/bin/bash\nshift 4\nexec "$@"\n')
        for tool in tools.iterdir():
            tool.chmod(0o755)
        self.env = {
            **os.environ,
            "GIT_CONFIG_GLOBAL": os.devnull,
            "PATH": f"{tools}:{os.environ['PATH']}",
            **dict.fromkeys(("UP_WAIT_S", "UP_STEADY_S", "UP_RETRY_S"), "0"),
        }

    def environment(self, version: str, *, guard: bool = True) -> None:
        """As "uv sync" leaves it: the environment of one version."""
        bin_dir = self.opt / "venv" / "bin"
        bin_dir.mkdir(parents=True, exist_ok=True)
        (self.opt / "venv" / "version").write_text(version)
        answer = "serial port:    open" if guard else "guard:          NOT CONNECTED"
        for name in ("python", "remoteg90ctl"):
            (bin_dir / name).write_text(f"#!/bin/bash\necho '{answer}'\n")
            (bin_dir / name).chmod(0o755)

    def run(
        self, command: str, *, start_new_session: bool = False
    ) -> subprocess.CompletedProcess[str]:
        program = (
            'set -euo pipefail; die() { echo "$*" >&2; exit 1; }\n'
            f'PREFIX="{self.opt}" VENV="{self.opt}/venv"\n'
            f'UNIT_DIR="{self.units}" CONFIG_DIR="{self.etc}"\n'
            "UNITS=(guard.service server.service)\n"
            "ALL_UNITS=(guard.service server.service new.path)\n"
            f'. "{ROOT / "deploy" / "previous.sh"}"\n{command}'
        )
        return subprocess.run(  # noqa: S603  (our own script on test files)
            ["bash", "-c", program],  # noqa: S607
            start_new_session=start_new_session,
            env=self.env,
            capture_output=True,
            text=True,
            check=False,
        )

    def state(self) -> tuple[str, str, str, dict[str, str]]:
        assert [p.name for p in self.etc.iterdir()] == ["config.toml"]
        return (
            _git(self.opt, "rev-parse", "HEAD"),
            (self.etc / "config.toml").read_text(),
            (self.opt / "venv" / "version").read_text(),
            {p.name: p.read_text() for p in self.units.iterdir()},
        )

    def update(self, version: str, *, guard: bool = True) -> None:
        """What deploy/install.sh changes between save_previous and the restart."""
        (self.opt / "install.sh").write_text(version)
        _git(self.opt, "commit", "-qam", version)
        self.environment(version, guard=guard)
        (self.etc / "config.toml").write_text(version)  # e.g. the guard's socket (D73)
        for name in ("guard.service", "server.service", "new.path"):
            (self.units / name).write_text(version)


@pytest.fixture
def installed(tmp_path: Path, upstream: Path) -> Installed:
    made = Installed(tmp_path, upstream)
    _git(tmp_path, "clone", "-q", str(upstream), str(made.opt))
    made.environment("old")
    for name in ("guard.service", "server.service"):
        (made.units / name).write_text("old")
    return made


def test_an_update_that_comes_up_stays(installed: Installed) -> None:
    assert installed.run("save_previous").returncode == 0
    installed.update("new")
    before = installed.state()
    result = installed.run("restart_checked")
    assert result.returncode == 0, result.stderr
    assert installed.state() == before
    assert not (installed.opt / "previous").exists()  # a small disk


@pytest.mark.parametrize(("version", "guard"), [("broken", True), ("no guard", False)])
def test_an_update_that_does_not_come_up_goes_back(
    installed: Installed, version: str, guard: bool
) -> None:
    """Restarting by itself, or running without its guard."""
    before = installed.state()
    assert installed.run("save_previous").returncode == 0
    installed.update(version, guard=guard)
    result = installed.run("restart_checked")
    assert result.returncode != 0
    assert "the earlier version is running again" in result.stderr
    assert installed.state() == before
    calls = installed.calls.read_text()
    assert calls.count("restart guard.service server.service") == 2
    assert "disable --now --quiet new.path" in calls  # the earlier version had none


def test_a_new_installation_that_does_not_start_says_so(installed: Installed) -> None:
    installed.environment("broken")
    result = installed.run("restart_checked")
    assert result.returncode != 0
    assert "did not come up" in result.stderr


def test_a_copy_that_does_not_fit_changes_nothing(installed: Installed) -> None:
    before = installed.state()
    result = installed.run("cp() { [[ $1 != -a ]]; }; save_previous")
    assert result.returncode != 0
    assert "nothing was changed" in result.stderr
    assert installed.state() == before
    assert not list(installed.opt.glob("previous*"))


@pytest.mark.parametrize("saved", ["", "1"])
def test_an_installation_that_fails_puts_the_earlier_version_back(
    installed: Installed, saved: str
) -> None:
    """The part of deploy/install.sh from the copy on, with a new version that
    refuses the configuration; also its second run in one installation."""
    text = (ROOT / "deploy" / "install.sh").read_text()
    part = text[text.index("if [[ -z ${REMOTEG90CTL_PREVIOUS_SAVED:-} ]]") :]
    part = part[: part.index("place_code\n")]
    before = installed.state()
    if saved:
        assert installed.run("save_previous").returncode == 0
        installed.update("new")
    result = installed.run(
        f"REMOTEG90CTL_PREVIOUS_SAVED={saved}\n{part}\n"
        f'echo new >"{installed.opt}/venv/version"; echo new >"{installed.units}/guard.service"\n'
        'die "configuration is invalid"'
    )
    assert result.returncode == 1
    assert "putting the earlier version back" in result.stderr
    assert installed.state() == before


GONE = "exec > >(exit 0) 2>&1; sleep 0.3\n"


def test_an_installation_whose_terminal_is_gone_goes_back(installed: Installed) -> None:
    """A dropped SSH session: the first echo ends the script with $? = 0, and
    every message of the way back goes nowhere."""
    text = (ROOT / "deploy" / "install.sh").read_text()
    part = text[text.index("if [[ -z ${REMOTEG90CTL_PREVIOUS_SAVED:-} ]]") :]
    part = part[: part.index("place_code\n")]
    before = installed.state()
    result = installed.run(
        f"{part}\n"
        f'echo new >"{installed.opt}/venv/version"; echo new >"{installed.units}/guard.service"\n'
        f'{GONE}echo one; echo two; echo never >"{installed.units}/server.service"'
    )
    assert result.returncode != 0
    assert installed.state() == before


@pytest.mark.parametrize("name", ["HUP", "TERM", "INT", "PIPE"])
def test_the_way_back_is_not_broken_off(installed: Installed, name: str) -> None:
    before = installed.state()
    assert installed.run("save_previous").returncode == 0
    installed.update("new")
    # The signal comes in the middle: the environment is away, the units are not back.
    installed.run(f'mv() {{ command mv "$@"; kill -{name} $$; }}\n{GONE}roll_back')
    assert installed.state() == before


def _checkout(installed: Installed, body: str) -> Path:
    """A checkout whose deploy/install.sh does ``body``."""
    script = installed.root / "checkout" / "deploy" / "install.sh"
    script.parent.mkdir(parents=True)
    script.write_text(f"#!/bin/bash\n{body}")
    script.chmod(0o755)
    return script.parent.parent


@pytest.mark.parametrize("log", ["", "install.log"])
def test_the_restart_runs_apart_from_the_terminal(installed: Installed, log: str) -> None:
    src = _checkout(
        installed,
        'echo "$1 $SUDO_USER $REMOTEG90CTL_APART"\n'
        '[[ $(ps -o sid= -p $$) -eq $$ ]] && echo "own session"\nexit 3\n',
    )
    name = f"{installed.root}/{log}" if log else ""
    if log:
        Path(name).write_text("before\n")
    result = installed.run(f'REMOTEG90CTL_LOG="{name}" INVOKER=operator SRC="{src}"; restart_apart')
    assert result.returncode == 3  # what happened there is what the installer says
    assert "--restart operator 1\nown session\n" in result.stdout
    assert "before" not in result.stdout
    kept = Path(name) if log else installed.opt / "update.log"
    assert kept.read_text().endswith("--restart operator 1\nown session\n")


def test_the_restart_goes_on_when_the_installer_is_gone(installed: Installed) -> None:
    """A dropped SSH session: SIGHUP to everything on that terminal."""
    done = installed.root / "done"
    src = _checkout(installed, f'sleep 1\necho "the result"; echo x >"{done}"\n')
    result = installed.run(
        f'INVOKER=operator SRC="{src}"; (sleep 0.5; kill -HUP 0) &\nrestart_apart',
        start_new_session=True,
    )
    assert result.returncode == -signal.SIGHUP
    deadline = time.monotonic() + 10
    while not done.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert done.exists()
    assert "the result" in (installed.opt / "update.log").read_text()


def test_the_installer_needs_no_dbus() -> None:
    """DietPi has none (seen on the S740, 2026-12-19)."""
    needs = re.compile(
        r"systemd-run|\b(busctl|dbus-send|gdbus|timedatectl|hostnamectl|localectl|loginctl"
        r"|machinectl)\b|systemctl .*--(user|machine|wait)\b"
    )
    scripts = [*ROOT.glob("*.sh"), *(ROOT / "deploy").glob("*.sh")]
    assert len(scripts) >= 6
    for script in scripts:
        for line in script.read_text().splitlines():
            assert line.lstrip().startswith("#") or not needs.search(line), f"{script}: {line}"


@pytest.mark.parametrize(
    ("target", "manager", "desktop"),
    [
        ("graphical.target", True, True),
        ("graphical.target", False, False),  # Debian's default, also on DietPi
        ("multi-user.target", True, False),
    ],
)
def test_a_desktop_has_a_display_manager(
    tmp_path: Path, target: str, manager: bool, desktop: bool
) -> None:
    if manager:
        (tmp_path / "display-manager.service").write_text("")
    result = _installer(
        f'systemctl() {{ echo {target}; }}; has_desktop "{tmp_path}" && echo desktop || echo none'
    )
    assert result.stdout.strip().endswith("desktop" if desktop else "none")


def test_the_server_does_not_need_the_guards_first_start() -> None:
    """Seen in a trial update (2026-12-19): with Requires= a guard that failed
    once kept the server from starting, although the guard came up later."""
    server = _unit("remoteg90ctl-server.service")
    assert server["Wants"] == server["After"] == ["remoteg90ctl-guard.service"]
    assert not {"Requires", "BindsTo", "Requisite"} & set(server)


def test_removals_never_reach_outside_with_an_empty_name() -> None:
    """As root, in a script that removes directories named by variables."""
    text = (ROOT / "deploy" / "previous.sh").read_text()
    targets = re.findall(r"^\s*rm -r?f (.+)$", text, re.M)
    assert len(targets) >= 6
    for target in targets:
        assert re.match(r'"\$\{\w+:\?\}', target), target


def test_root_runs_no_git_in_the_users_checkout() -> None:
    """Its configuration can name programs to run (deployment review W10)."""
    text = (ROOT / "deploy" / "install.sh").read_text()
    commands = [
        line.strip()
        for line in re.findall(r"^.*(?<![\w./-])git \S.*$", text, re.M)
        if not line.lstrip().startswith("#") and "die " not in line
    ]
    assert len(commands) >= 5
    for line in commands:
        ours = re.search(r'(?<![\w./-])git (-C|init --quiet) "\$PREFIX"', line)
        assert ours or "as_invoker git" in line, line


def test_an_update_keeps_the_cards_the_setup_found(tmp_path: Path) -> None:
    """Deployment review 2026-12-19, W6: 91 and 92 are the setup's."""
    into = tmp_path / "rules.d"
    into.mkdir()
    command = f'SRC="{ROOT}"; install_udev_rules "{into}"'
    assert _installer(command).returncode == 0
    assert sorted(p.name for p in into.iterdir()) == sorted(
        p.name for p in (ROOT / "deploy" / "udev").iterdir()
    )
    (into / "92-remoteg90ctl-audio.rules").write_text("this computer's card")
    (into / "90-remoteg90ctl-serial.rules").write_text("old")
    assert _installer(command).returncode == 0
    assert (into / "92-remoteg90ctl-audio.rules").read_text() == "this computer's card"
    assert "1a86" in (into / "90-remoteg90ctl-serial.rules").read_text()


@pytest.mark.parametrize(
    ("mode", "transmits_for", "warned"),
    [("USB", 0, False), ("L-D", 2, False), ("CW", 0, True), (None, 0, True)],
)
def test_an_update_waits_for_a_transmission_and_names_the_mode(
    tmp_path: Path, mode: str | None, transmits_for: int, warned: bool
) -> None:
    """Deployment review 2026-12-19, D11."""
    cli, asked = tmp_path / "cli", tmp_path / "asked"
    asked.write_text("")
    cli.write_text(
        f"""#!/bin/bash
[[ $1 == status ]] || {{ {"exit 1" if mode is None else f"echo {mode}; exit 0"}; }}
echo x >>"{asked}"
(($(wc -l <"{asked}") > {transmits_for})) && echo "transmitting:   no" && exit 0
echo "transmitting:   YES, 3.0 s, 177.0 s to hard limit, source web"
"""
    )
    cli.chmod(0o755)
    result = _installer(f'sleep() {{ :; }}; CLI="{cli}"; before_restart')
    assert result.returncode == 0, result.stderr
    assert len(asked.read_text().splitlines()) == transmits_for + 1
    assert ("waiting until it ends" in result.stdout) is (transmits_for > 0)
    assert ("short carrier" in result.stderr) is warned


def test_what_root_builds_with_has_exact_versions() -> None:
    """Deployment review 2026-12-19, W10."""
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())
    pinned = project["build-system"]["requires"]
    pinned += project["tool"]["uv"]["build-constraint-dependencies"]
    assert all(re.fullmatch(r"[a-z-]+==[0-9.]+", p) for p in pinned), pinned
    assert {p.split("==")[0] for p in pinned} >= {"hatchling", "packaging", "pathspec", "pluggy"}


def test_every_recorded_change_is_undone_by_the_uninstaller() -> None:
    """uninstall.sh reads every kind of change install.sh records."""
    kinds = set(re.findall(r"\brecord (\w+)", (ROOT / "install.sh").read_text()))
    assert kinds >= {"owner", "package", "masked", "uv", "tailscale", "clone"}
    uninstaller = (ROOT / "uninstall.sh").read_text()
    for kind in kinds:
        assert f"recorded {kind}" in uninstaller, kind


def _uninstaller(tmp_path: Path, command: str, **tools: str) -> subprocess.CompletedProcess[str]:
    """A command after uninstall.sh's functions are loaded; ``tools``: stand-ins."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    for name, body in tools.items():
        tool = bin_dir / name.replace("_", "-")
        tool.write_text(f"#!/bin/bash\n{body}\n")
        tool.chmod(0o755)
    return subprocess.run(  # noqa: S603  (our own script, functions only)
        ["bash", "-c", f'source "{ROOT / "uninstall.sh"}"; {command}'],  # noqa: S607
        env={**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}"},
        capture_output=True,
        text=True,
        check=False,
    )


def test_the_uninstaller_takes_no_program_of_the_users_with_it(tmp_path: Path) -> None:
    """Deployment review 2026-12-19, W8: a package installed since may need one
    the installer added."""
    apt = (
        '[[ $1 == -s ]] || { echo "really run: $*" >&2; exit 1; }\n'
        'for p in "${@:4}"; do echo "Remv $p [1.0]"; done\n'
        '[[ " $* " != *" libopus0 "* ]] || echo "Remv firefox [1.0] (1.1 Ubuntu)"\n'
        '[[ " $* " != *" git curl "* ]] || [[ -z ${TOGETHER:-} ]] || echo "Remv both [1]"'
    )
    result = _uninstaller(tmp_path, "removable git libopus0 curl", apt_get=apt)
    assert result.returncode == 0, result.stderr
    assert result.stdout.split() == ["git", "curl"]
    assert "libopus0 stays" in result.stderr
    assert "firefox" in result.stderr
    together = _uninstaller(tmp_path, "TOGETHER=1 removable git curl", apt_get=apt)
    assert (together.returncode, together.stdout) == (0, "")
    assert "both" in together.stderr


@pytest.mark.parametrize(
    ("entries", "called"),
    [
        ("|-- / proxy http://127.0.0.1:8078", "reset"),
        ("|-- / proxy http://127.0.0.1:8078\n|-- /x proxy http://127.0.0.1:3000", ""),
        ("|-- / proxy http://127.0.0.1:3000", ""),
        ("No serve config", ""),
    ],
)
def test_the_uninstaller_keeps_other_tailscale_entries(
    tmp_path: Path, entries: str, called: str
) -> None:
    calls = tmp_path / "calls"
    result = _uninstaller(
        tmp_path,
        "serve_off 8078",
        tailscale=f"[[ $2 == status ]] && echo '{entries}' && exit; echo \"$2\" >>'{calls}'",
    )
    assert result.returncode == 0, result.stderr
    assert (calls.read_text().strip() if calls.exists() else "") == called
    assert ("left as it is" in result.stderr) is ("3000" in entries and "8078" in entries)


def test_the_uninstaller_keeps_a_checkout_with_work_in_it(tmp_path: Path, upstream: Path) -> None:
    clone = tmp_path / "clone"
    sudo = 'shift 4; exec "$@"'

    def own_work() -> bool:
        result = _uninstaller(tmp_path, f'has_own_work "{clone}"', sudo=sudo)
        assert result.stderr == ""
        return result.returncode == 0

    _git(tmp_path, "clone", "-q", str(upstream), str(clone))
    _git(clone, "-c", "advice.detachedHead=false", "checkout", "-q", "v0.5.0rc1")
    assert not own_work()  # as the installer leaves it
    (clone / "notes.txt").write_text("mine")
    assert own_work()
    _git(clone, "checkout", "-q", "-b", "mine")
    _git(clone, "add", "-A")
    _git(clone, "commit", "-qm", "not pushed")
    assert own_work()


def test_the_uninstaller_removes_the_code_only_without_own_work() -> None:
    text = (ROOT / "uninstall.sh").read_text()
    removal = text[text.index('say "Code"') :]
    kept, removed = removal.split("    else\n", 1)
    assert 'if has_own_work "$clone"; then' in kept
    assert "rm -rf" not in kept
    assert 'rm -rf "${clone:?}"' in removed
    assert text.count("{clone:?}") == 1


def test_stopping_the_services_first_stops_the_uploads() -> None:
    """An uploaded config.toml would start them again (deployment review D4)."""
    text = (ROOT / "deploy" / "services.sh").read_text()
    stop = text[text.index("    --stop)") : text.index("    --start)")]
    units = re.findall(r'systemctl disable --now --quiet "\$(\w+)"', stop)
    assert units == ["CONFIG_PATH", "SERVER", "CLUSTER", "GUARD"]


def test_the_uninstaller_goes_on_without_the_account(tmp_path: Path) -> None:
    result = _uninstaller(tmp_path, 'home=$(home_of no-such-user-here); echo "[$home]"')
    assert (result.returncode, result.stdout.strip()) == (0, "[]")


def test_tailscale_goes_last() -> None:
    """It may carry the connection the uninstaller runs over (review D7)."""
    text = (ROOT / "uninstall.sh").read_text()
    last = text.index("tailscale logout")
    for step in ('uninstall.sh" --purge', 'rm -rf "$RECORD_DIR"', "apt-get remove -y", "{clone:?}"):
        assert text.index(step) < last, step


def _unit(name: str) -> dict[str, list[str]]:
    """A unit's settings; a setting may be given more than once."""
    found: dict[str, list[str]] = {}
    for key, value in re.findall(
        r"^(\w+)=(.*)$", (ROOT / "deploy" / "systemd" / name).read_text(), re.M
    ):
        found.setdefault(key, []).extend(value.split())
    return found


def test_the_server_and_the_operator_cannot_reach_into_the_guard() -> None:
    """decisions.md D73 (deployment review 2026-12-19, K2, K3): users of their
    own, the guard's state closed, its socket for the server only."""
    guard, server = _unit("remoteg90ctl-guard.service"), _unit("remoteg90ctl-server.service")
    cluster = _unit("remoteg90ctl-cluster.service")
    assert (guard["User"], guard["Group"]) == (["remoteg90ctl-guard"],) * 2
    assert (server["User"], server["Group"]) == (["remoteg90ctl"],) * 2
    command = guard["ExecStart"]
    assert command[command.index("--client-user") + 1] == server["User"][0]
    assert guard["StateDirectoryMode"] == guard["LogsDirectoryMode"] == ["0700"]
    # The server enters the socket's directory by its group; the operator's
    # account is added to group remoteg90ctl alone.
    assert guard["RuntimeDirectory"] == guard["Group"]
    assert guard["RuntimeDirectoryMode"] == ["0750"]
    assert guard["Group"][0] in server["SupplementaryGroups"]
    installer = (ROOT / "deploy" / "install.sh").read_text()
    assert re.findall(r"usermod .*", installer) == ['usermod -aG "$APP_USER" "$INVOKER"']
    example = load_config(ROOT / "config" / "example.toml")
    assert example.guard.socket_path.parent == Path("/run") / guard["RuntimeDirectory"][0]
    # Nobody but the server puts files into its own directory (W9).
    assert server["RuntimeDirectory"] == ["remoteg90ctl"]
    assert server["RuntimeDirectoryMode"] == ["0750"]
    assert "-/var/lib/remoteg90ctl" in server["InaccessiblePaths"]
    for unit in (guard, server, cluster):
        assert unit["SystemCallFilter"] == ["@system-service"]  # no ptrace
        assert unit["CapabilityBoundingSet"] == []
        assert unit["NoNewPrivileges"] == ["yes"]


def test_the_units_keep_what_the_rules_ask() -> None:
    """Deployment review 2026-12-19, section 5: each of these could go without
    a test noticing."""
    guard, server = _unit("remoteg90ctl-guard.service"), _unit("remoteg90ctl-server.service")
    # Rule 12: the watchdog, fed by the guard's own loop.
    assert (guard["Type"], guard["NotifyAccess"]) == (["notify"], ["main"])
    assert 0 < int(guard["WatchdogSec"][0]) <= 5
    assert guard["Restart"] == ["always"]
    # Every start keys the radio for an instant: ever less often (D1).
    assert int(guard["RestartSteps"][0]) >= 1
    assert guard["RestartMaxDelaySec"]
    # What a cluster that floods it may take from the station's computer.
    cluster = _unit("remoteg90ctl-cluster.service")
    assert cluster["CPUQuota"]
    assert cluster["MemoryMax"]
    assert cluster["TasksMax"]
    # Rule 1: the serial port is the guard's only; rule 11: it has no network.
    assert "dialout" in guard["SupplementaryGroups"]
    assert guard["DeviceAllow"] == ["char-ttyUSB", "rw", "char-ttyACM", "rw"]
    assert guard["RestrictAddressFamilies"] == ["AF_UNIX"]
    assert "dialout" not in server["SupplementaryGroups"]
    assert server["DeviceAllow"] == ["char-alsa", "rw"]
    # Rule 15: the server reaches loopback only.
    assert server["IPAddressDeny"] == ["any"]
    assert server["IPAddressAllow"] == ["localhost"]
    for unit in (guard, server):
        assert unit["DevicePolicy"] == ["closed"]
        assert unit["ProtectSystem"] == ["strict"]
        assert unit["ProtectHome"] == ["yes"]


def test_the_udev_rules_open_no_device_and_keep_the_systems_sound_off() -> None:
    rules = {p.name: p.read_text() for p in (ROOT / "deploy" / "udev").iterdir()}
    for name, text in rules.items():
        assert not re.search(r"\b(MODE|OWNER|GROUP|RUN|TAG)\b *[+:]?=", text), name
    for name in ("91-remoteg90ctl-iq.rules", "92-remoteg90ctl-audio.rules"):
        assert 'ENV{ACP_IGNORE}="1", ENV{PULSE_IGNORE}="1"' in rules[name]


@pytest.mark.parametrize(
    ("path", "allowed"),
    [
        ("/var/lib/remoteg90ctl/tx.jsonl", True),
        ("/var/log/remoteg90ctl/tx.jsonl", True),
        ("/var/lib/remoteg90ctl/lockout.json", False),  # a file of the guard's state
        ("/var/lib/remoteg90ctl/sub/tx.jsonl", False),
        ("/etc/cron.d/tx", False),
    ],
)
def test_a_restore_writes_the_tx_log_only_where_it_belongs(path: str, allowed: bool) -> None:
    """The path comes from the archive's configuration, the writer is root."""
    text = (ROOT / "deploy" / "restore.sh").read_text()
    names = re.findall(r"^(?:GUARD_STATE|LOG_DIR|GUARD_FILES)=.*$", text, re.M)
    assert len(names) == 3
    function = text[text.index("tx_log_allowed() {") :]
    function = function[: function.index("\n}\n") + 3]
    assert re.search(r'^tx_log_allowed "\$TX_LOG" \|\| die', text, re.M)
    result = subprocess.run(  # noqa: S603  (a part of our own script)
        ["bash", "-c", "\n".join([*names, function, f'tx_log_allowed "{path}"'])],  # noqa: S607
        check=False,
    )
    assert (result.returncode == 0) is allowed


def test_the_config_helper_has_time_to_go_back() -> None:
    """Cut off in the middle it would leave the new file (review D2)."""
    from remoteg90ctl.config_apply import STEADY_S, WAIT_S  # noqa: PLC0415

    guard, server = _unit("remoteg90ctl-guard.service"), _unit("remoteg90ctl-server.service")
    restart = sum(int(u["TimeoutStopSec"][0]) for u in (guard, server))
    restart += int(guard["TimeoutStartSec"][0])
    needed = 2 * (restart + WAIT_S + STEADY_S)
    assert int(_unit("remoteg90ctl-config.service")["TimeoutStartSec"][0]) > 1.5 * needed


def test_an_old_configuration_gets_the_new_socket_and_nothing_else(tmp_path: Path) -> None:
    config = tmp_path / "config.toml"
    example = (ROOT / "config" / "example.toml").read_text()
    old = example.replace("/run/remoteg90ctl-guard/guard.sock", "/run/remoteg90ctl/guard.sock")
    assert old != example
    config.write_text(old)
    config.chmod(0o640)
    assert move_socket(config) == Path("/run/remoteg90ctl-guard/guard.sock")
    assert config.read_text() == example
    assert config.stat().st_mode & 0o777 == 0o640
    assert move_socket(config) is None  # once


def test_purge_removes_every_directory_of_the_services() -> None:
    """deploy/uninstall.sh --purge leaves none of the units' state, log or runtime directories."""
    uninstaller = (ROOT / "deploy" / "uninstall.sh").read_text()
    roots = {"StateDirectory": "/var/lib", "LogsDirectory": "/var/log", "RuntimeDirectory": "/run"}
    found = 0
    for unit in (ROOT / "deploy" / "systemd").glob("*.service"):
        for key, value in re.findall(r"^(\w+Directory)=(.+)$", unit.read_text(), re.M):
            for entry in value.split():
                path = f"{roots[key]}/{entry.split('/')[0]}"
                assert f"={path}\n" in uninstaller, (unit.name, path)
                found += 1
    assert found >= 4


def test_the_installer_records_a_change_once(tmp_path: Path) -> None:
    bash = shutil.which("bash")
    assert bash is not None
    program = (
        f'source "{ROOT / "install.sh"}"; RECORD_DIR="{tmp_path}"; '
        "record package chrony; record package chrony; record masked brltty.service enabled"
    )
    subprocess.run([bash, "-c", program], check=True)  # noqa: S603  (our own script)
    assert (tmp_path / "changes").read_text().splitlines() == [
        "package chrony",
        "masked brltty.service enabled",
    ]


def test_a_long_step_shows_progress_and_its_output_only_on_failure() -> None:
    bash = shutil.which("bash")
    assert bash is not None
    good = subprocess.run(  # noqa: S603  (our own script)
        [bash, "-c", f'source "{ROOT / "install.sh"}"; busy "step" sh -c "echo noise"'],
        capture_output=True,
        text=True,
        check=False,
    )
    assert good.returncode == 0
    assert "step … done" in good.stdout
    assert "noise" not in good.stdout + good.stderr
    bad = subprocess.run(  # noqa: S603
        [bash, "-c", f'source "{ROOT / "install.sh"}"; busy "step" sh -c "echo why; exit 3"'],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad.returncode != 0
    assert "why" in bad.stderr
    assert "step failed" in bad.stderr


def test_both_installers_show_progress_the_same_way() -> None:
    def busy(path: Path) -> str:
        text = path.read_text()
        start = text.index("busy() {")
        return text[start : text.index("\n}\n", start)]

    assert busy(ROOT / "install.sh") == busy(ROOT / "deploy" / "install.sh")


def test_a_long_step_keeps_its_whole_output_in_the_log(tmp_path: Path) -> None:
    bash = shutil.which("bash")
    assert bash is not None
    log = tmp_path / "install.log"
    result = subprocess.run(  # noqa: S603  (our own script)
        [bash, "-c", f'source "{ROOT / "install.sh"}"; busy "step" sh -c "echo noise"'],
        env={**os.environ, "REMOTEG90CTL_LOG": str(log)},
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0
    assert "noise" not in result.stdout
    assert "noise" in log.read_text()


def test_the_repository_address_is_shown_without_a_token() -> None:
    bash = shutil.which("bash")
    assert bash is not None
    shown = subprocess.run(  # noqa: S603  (our own script)
        [bash, "-c", f'source "{ROOT / "install.sh"}"; echo "$REPO_SHOWN"'],
        env={
            **os.environ,
            "REMOTEG90CTL_REPO": "https://x-access-token:TOKEN@example.com/o/r.git",
        },
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert shown == "https://example.com/o/r.git"


def test_the_installed_python_is_one_that_ci_tests() -> None:
    """deploy/install.sh limits uv to the Python versions in the CI matrix."""
    ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text()
    matrix = re.search(r"python: \[([^\]]+)\]", ci)
    assert matrix is not None
    versions = sorted(int(v.strip(' "').split(".")[1]) for v in matrix.group(1).split(","))
    wanted = f'PYTHON_VERSIONS=">=3.{versions[0]},<3.{versions[-1] + 1}"'
    assert wanted in (ROOT / "deploy" / "install.sh").read_text()


# deploy/restore.sh takes only regular files from the archive (security review
# 2026-11-14, Z2): a link or a device would let an archive reach outside.


def _restore(tmp_path: Path, command: str) -> subprocess.CompletedProcess[str]:
    bash = shutil.which("bash")
    assert bash is not None
    script = f'source "{ROOT / "deploy/restore.sh"}"; {command}'
    return subprocess.run(  # noqa: S603  (our own script, functions only)
        [bash, "-c", script], cwd=tmp_path, capture_output=True, text=True, check=False
    )


def test_restore_refuses_an_archive_with_links(tmp_path: Path) -> None:
    good = tmp_path / "good"
    (good / "guard").mkdir(parents=True)
    (good / "config.toml").write_text("")
    (good / "guard" / "lockout.json").write_text("{}")
    subprocess.run(["tar", "-C", str(good), "-czf", str(tmp_path / "good.tgz"), "."], check=True)  # noqa: S603, S607  (tar on our test files)
    assert _restore(tmp_path, "check_archive good.tgz").returncode == 0
    (good / "guard" / "running.json").symlink_to("/etc/shadow")
    subprocess.run(["tar", "-C", str(good), "-czf", str(tmp_path / "bad.tgz"), "."], check=True)  # noqa: S603, S607  (tar on our test files)
    assert _restore(tmp_path, "check_archive bad.tgz").returncode != 0


def test_restore_takes_only_regular_files(tmp_path: Path) -> None:
    (tmp_path / "plain.json").write_text("{}")
    (tmp_path / "link.json").symlink_to(tmp_path / "plain.json")
    (tmp_path / "dir.json").mkdir()
    plain = _restore(tmp_path, "staged_file plain.json")
    assert (plain.returncode, plain.stdout.strip()) == (0, "plain.json")
    absent = _restore(tmp_path, "staged_file absent.json")
    assert (absent.returncode, absent.stdout) == (0, "")
    for name in ("link.json", "dir.json"):
        refused = _restore(tmp_path, f"staged_file {name}")
        assert refused.returncode != 0, name
        assert "not a regular file" in refused.stderr


def test_restore_writes_only_to_the_services_directories() -> None:
    text = (ROOT / "deploy/restore.sh").read_text()
    assert "GUARD_STATE=/var/lib/remoteg90ctl\n" in text
    assert "SERVER_STATE=/var/lib/remoteg90ctl-server\n" in text
    assert '[[ $GUARD_DIR == "$GUARD_STATE" && $SERVER_DIR == "$SERVER_STATE" ]]' in text


def test_restore_and_backup_read_one_path_per_line() -> None:
    """Audit 2026-11-15, A1: three paths on one line let a newline in one of
    them hide the rest from the checks."""
    for script in ("restore.sh", "backup.sh"):
        text = (ROOT / "deploy" / script).read_text()
        assert "read -r GUARD_DIR TX_LOG SERVER_DIR" not in text, script
        assert "mapfile -t PATHS" in text, script
        assert "(( ${#PATHS[@]} == 3 ))" in text, script


def test_restore_reads_three_paths_or_stops(tmp_path: Path) -> None:
    for lines, code in (("/a\n/b\n/c", 0), ("/a /b /c", 1), ("/a\n/b\n/c\n/d", 1)):
        command = f"paths() {{ printf '{lines}\\n'; }}; STAGE=. read_paths; echo $TX_LOG"
        result = _restore(tmp_path, command)
        assert result.returncode == code, (lines, result.stderr)
        if code == 0:
            assert result.stdout.strip() == "/b"


class Station:
    """backup.sh and restore.sh run whole, as the installer runs them, with
    their directories and root's tools redirected into ``tmp_path``."""

    def __init__(self, tmp_path: Path) -> None:
        self.root = tmp_path
        self.guard = tmp_path / "lib" / "guard"
        self.server = tmp_path / "lib" / "server"
        self.config = tmp_path / "etc" / "config.toml"
        self.tx_log = self.guard / "tx.jsonl"
        bin_dir = tmp_path / "venv" / "bin"
        tools = tmp_path / "tools"
        for directory in (self.guard, self.server, self.config.parent, bin_dir, tools):
            directory.mkdir(parents=True)
        (bin_dir / "python").write_text(f'#!/bin/sh\nexec {sys.executable} "$@"\n')
        # No root here: the owner options are dropped, the services are stopped.
        fakes = {
            "install": 'args=(); while (($#)); do case $1 in -o|-g) shift 2;; *) args+=("$1");'
            ' shift;; esac; done; exec /usr/bin/install "${args[@]}"',
            "systemctl": "exit 3",
            "id": "echo 1000",
            "chown": "exit 0",
            "findmnt": "echo ext4",
        }
        for name, body in fakes.items():
            (tools / name).write_text(f"#!/bin/bash\n{body}\n")
        for tool in (bin_dir / "python", *tools.iterdir()):
            tool.chmod(0o755)
        self.env = {**os.environ, "PATH": f"{tools}:{os.environ['PATH']}"}
        self.env.pop("SUDO_USER", None)

    def write_config(self, *, transmit: bool) -> None:
        text = (ROOT / "config/example.toml").read_text()
        for old, new in (
            ("/var/lib/remoteg90ctl/tx.jsonl", str(self.tx_log)),
            ('"/var/lib/remoteg90ctl"', f'"{self.guard}"'),
            ('# state_dir = "/var/lib/remoteg90ctl-server"', f'state_dir = "{self.server}"'),
        ):
            assert old in text
            text = text.replace(old, new)
        if transmit:
            for key in ("allow_transmit", "allow_atu_tune"):
                assert f"{key} = false" in text
                text = text.replace(f"{key} = false", f"{key} = true")
        self.config.write_text(text)

    def run(self, script: str, *args: str) -> subprocess.CompletedProcess[str]:
        text = (ROOT / "deploy" / script).read_text()
        for old, new in (
            ('[[ $EUID -eq 0 ]] || die "run with sudo"\n', ""),
            ("PREFIX=/opt/remoteg90ctl\n", f"PREFIX={self.root}\n"),
            ("/etc/remoteg90ctl", str(self.config.parent)),
            ("GUARD_STATE=/var/lib/remoteg90ctl\n", f"GUARD_STATE={self.guard}\n"),
            ("SERVER_STATE=/var/lib/remoteg90ctl-server\n", f"SERVER_STATE={self.server}\n"),
        ):
            assert old in text or script == "backup.sh", old
            text = text.replace(old, new)
        copy = self.root / script
        copy.write_text(text)
        return subprocess.run(  # noqa: S603  (our own script on test files)
            ["bash", str(copy), *args],  # noqa: S607
            env=self.env,
            cwd=self.root,
            capture_output=True,
            text=True,
            check=False,
        )

    def everything(self) -> dict[str, str]:
        return {
            str(p.relative_to(self.root)): p.read_text()
            for base in (self.guard, self.server, self.config.parent)
            for p in base.rglob("*")
            if p.is_file() and ".sqlite" not in p.name
        }


@pytest.fixture
def station(tmp_path: Path) -> Station:
    """A station that has transmitted, with transmitting on and its checklist done."""
    made = Station(tmp_path)
    made.write_config(transmit=True)
    made.tx_log.write_text('{"event": "tx_start"}\n')
    (made.guard / "lockout.json").write_text('{"locked": true}')
    (made.guard / "tx_history.json").write_text("{}")
    (made.server / "accounts.json").write_text('{"accounts": []}')
    (made.server / "sessions.json").write_text('{"sessions": []}')
    (made.server / RECORD).write_text('{"result": "passed"}')
    logbook.Logbook(made.server).close()
    return made


def _backup_and_move(station: Station) -> Path:
    """The backup of ``station``, whose files are then gone: a new computer."""
    archive = station.root / "b.tgz"
    made = station.run("backup.sh", str(archive))
    assert made.returncode == 0, made.stderr
    assert archive.stat().st_mode & 0o777 == 0o600  # password hashes and sessions
    for base in (station.guard, station.server):
        for path in base.iterdir():
            path.unlink()
    station.config.unlink()
    return archive


def test_a_backup_comes_back_whole_with_transmitting_off(station: Station) -> None:
    """The TX log was in the archive, not restored, and said to be (deployment
    review 2026-12-19, K1); a moved station kept transmitting on and its
    checklist passed, on another computer (W1)."""
    before = station.everything()
    archive = _backup_and_move(station)
    restored = station.run("restore.sh", str(archive))
    assert restored.returncode == 0, restored.stderr
    after = station.everything()
    record, config = f"lib/server/{RECORD}", "etc/config.toml"
    # The sessions stay behind: one ended since would be valid again (final
    # review 2026-12-19, R6).
    sessions = f"lib/server/{accounts.SESSIONS_FILE}"
    assert sessions in before
    assert set(after) == set(before) - {record, sessions}
    assert "passwords" in restored.stdout
    assert station.tx_log.read_text() == '{"event": "tx_start"}\n'
    said = restored.stdout.split("restored:")[1]  # after the archive's manifest
    for name in set(after) - {config}:
        assert after[name] == before[name], name
        assert name in said, name
    assert record not in said
    assert (station.server / logbook.LOGBOOK_FILE).is_file()
    safety = load_config(station.config).safety
    assert (safety.allow_transmit, safety.allow_atu_tune) == (False, False)
    assert "not restored" not in restored.stderr
    assert "OFF" in restored.stdout


def test_a_restore_says_what_it_leaves_in_the_archive(station: Station) -> None:
    (station.guard / "new-in-a-later-version.json").write_text("{}")
    station.tx_log.unlink()
    archive = _backup_and_move(station)
    restored = station.run("restore.sh", str(archive))
    assert restored.returncode == 0, restored.stderr
    assert "guard/new-in-a-later-version.json" in restored.stderr
    assert "holds no TX log" in restored.stderr
    assert str(station.tx_log) not in restored.stdout.split("restored:")[1]


@pytest.mark.parametrize("check", [True, False], ids=["check", "restore"])
@pytest.mark.parametrize("kept", ["guard/lockout.json", "guard/tx.jsonl", "server/accounts.json"])
def test_a_restore_never_replaces_state(station: Station, kept: str, check: bool) -> None:
    """Above all a lockout set since the backup (rule 13). Each file alone: one
    check must not hide that another is missing."""
    archive = _backup_and_move(station)
    (station.root / "lib" / kept).write_text('{"locked": true, "reason": "later"}')
    before = station.everything()
    refused = station.run("restore.sh", *(["--check"] if check else []), str(archive))
    assert refused.returncode != 0
    assert "exists" in refused.stderr
    assert station.everything() == before


def test_a_check_changes_nothing(station: Station) -> None:
    archive = _backup_and_move(station)
    checked = station.run("restore.sh", "--check", str(archive))
    assert checked.returncode == 0, checked.stderr
    assert "can be restored here" in checked.stdout
    assert station.everything() == {}


def test_a_refused_restore_leaves_the_services_running(tmp_path: Path) -> None:
    """The installer's restore step (deployment review 2026-12-19, W11): checked
    before the services stop; failing later, those that ran start again."""
    text = (ROOT / "install.sh").read_text()
    step = text[text.index("if [[ -n $RESTORE ]]; then\n    say") : text.index("if ! $FRESH; then")]
    deploy = tmp_path / "deploy"
    deploy.mkdir()
    calls = tmp_path / "calls"
    (deploy / "install.sh").write_text("#!/bin/bash\nexit 0\n")
    prelude = (
        'set -euo pipefail; die() { echo "$*" >&2; exit 1; }; say() { :; };'
        f'systemctl() {{ echo "$*" >>{calls}; }};'
        f"SRC={tmp_path} RESTORE=b.tgz OWNER=me UV=uv\n"
    )
    for fails_at, last in (("--check", None), ("b.tgz", "start"), ("never", "stop")):
        calls.write_text("")
        (deploy / "restore.sh").write_text(f'#!/bin/bash\n[[ $1 != "{fails_at}" ]]\n')
        for script in deploy.iterdir():
            script.chmod(0o755)
        result = subprocess.run(  # noqa: S603  (a part of our own script)
            ["bash", "-c", prelude + step],  # noqa: S607
            capture_output=True,
            text=True,
            check=False,
        )
        assert (result.returncode == 0) is (fails_at == "never"), result.stderr
        changes = [c for c in calls.read_text().splitlines() if not c.startswith("is-active")]
        assert (changes[-1].split()[0] if changes else None) == last, (fails_at, changes)


def test_restore_unpacks_only_the_files_a_backup_has(tmp_path: Path) -> None:
    """Dependency audit 2026-11-15 (GNU tar CVE-2026-5704): entries hidden from
    the listing must not be unpacked, so only the known names are."""
    src = tmp_path / "src"
    (src / "guard").mkdir(parents=True)
    (src / "server").mkdir()
    for name in ("manifest.txt", "config.toml", "guard/lockout.json", "server/accounts.json"):
        (src / name).write_text("x")
    (src / "evil.sh").write_text("x")
    (src / "guard" / "other.json").write_text("x")
    subprocess.run(["tar", "-C", str(src), "-czf", str(tmp_path / "b.tgz"), "."], check=True)  # noqa: S603, S607  (tar on our test files)
    (tmp_path / "out").mkdir()
    result = _restore(tmp_path, "extract_known b.tgz out")
    assert result.returncode == 0, result.stderr
    found = sorted(
        str(p.relative_to(tmp_path / "out")) for p in (tmp_path / "out").rglob("*") if p.is_file()
    )
    assert found == ["config.toml", "guard/lockout.json", "manifest.txt", "server/accounts.json"]


def test_restore_knows_every_file_the_server_keeps() -> None:
    """The JS8 mailbox, the relay choice and the cluster were left out until 2026-12-13."""
    kept = {
        accounts.ACCOUNTS_FILE,
        cluster.CONFIG_FILE,
        emcomm.EMCOMM_FILE,
        emcomm_freq.FREQUENCIES_FILE,
        js8_mailbox.MAILBOX_FILE,
        calibration.CALIBRATION_FILE,
        js8_relay.RELAY_FILE,
        speaker.SPEAKER_FILE,
        logbook.LOGBOOK_FILE,
        mixer.OUTPUT_FILE,
    }
    files = (ROOT / "deploy/restore.sh").read_text().split("SERVER_FILES=(")[1].split(")")[0]
    assert set(files.split()) == kept
    # A new file in the server's modules must be added above, or here.
    remade = {cluster.SOLAR_FILE, cluster.SPOTS_FILE, accounts.SESSIONS_FILE}
    named = set()
    for module in (ROOT / "src/remoteg90ctl/server").glob("*.py"):
        named |= set(re.findall(r'^[A-Z0-9_]+_FILE = "([^"]+)"', module.read_text(), re.M))
    assert named <= kept | remade


def test_the_backup_of_a_database_in_use_is_complete(tmp_path: Path) -> None:
    """The server's part of backup.sh, run while the databases are open."""
    server, stage, venv = tmp_path / "state", tmp_path / "stage", tmp_path / "venv"
    (stage / "server").mkdir(parents=True)
    (venv / "bin").mkdir(parents=True)
    (venv / "bin" / "python").symlink_to(sys.executable)
    box = js8_mailbox.Mailbox(server)
    box.add("store", "SP1ABC", "DL1ABC", "SP9ZZZ", "FOR YOU")
    log = emcomm.EmcommLog(server)
    log.add("SP1ABC", "sent", {"form": "free", "text": "QRV"})
    (server / cluster.CONFIG_FILE).write_text("{}")
    script = (ROOT / "deploy/backup.sh").read_text()
    part = script[script.index("if [[ -d $SERVER_DIR ]]; then") : script.index("cat >")]
    subprocess.run(  # noqa: S603  (our own script on test files)
        ["bash", "-euo", "pipefail", "-c", part],  # noqa: S607
        check=True,
        env={**os.environ, "SERVER_DIR": str(server), "STAGE": str(stage), "VENV": str(venv)},
    )
    assert sorted(p.name for p in (stage / "server").iterdir()) == [
        "cluster.json",
        "emcomm.sqlite",
        "js8-mailbox.sqlite",
    ]
    assert len(js8_mailbox.Mailbox(stage / "server").messages("SP1ABC")) == 1
    assert emcomm.EmcommLog(stage / "server").messages()[1] == 1


def test_the_installer_updates_an_old_uv() -> None:
    """Dependency audit 2026-11-15: uv < 0.13.4 trusts a compromised CA."""
    text = (ROOT / "install.sh").read_text()
    assert "UV_MIN=0.13.4" in text
    assert '"$UV" self update' in text
