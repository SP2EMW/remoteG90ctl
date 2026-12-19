#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# The way back when an update does not work (deployment review 2026-12-19, W5):
# functions for deploy/install.sh, which sources this file. A station by a
# remote radio must not be left without a program because a new version refuses
# its configuration or does not start.
#
# Before anything changes, save_previous copies what the update replaces to
# $PREFIX/previous: the commit, the Python environment, the systemd units and the
# configuration, which an update may adapt (decisions.md D73: the guard's socket).
# The owner of the guard's state follows the unit's User= by itself: systemd
# gives a StateDirectory= to the user the service starts as.
# roll_back puts it back without the internet. restart_checked restarts the
# services, sees that they came up, and rolls back when they did not;
# restart_apart does that where a lost terminal cannot stop it.
#
# The caller sets PREFIX, VENV, UNIT_DIR, CONFIG_DIR, ALL_UNITS (every unit it installs)
# and UNITS (the guard and the server); for restart_apart also SRC and INVOKER. Every removal stops the script when one
# of them is empty ("${NAME:?}"), rather than reach outside.

PREVIOUS=${PREFIX:?}/previous

save_previous() {
    [[ -d $PREFIX/.git && -x $VENV/bin/python ]] || return 0 # a first installation
    local new=${PREFIX:?}/previous.new unit
    rm -rf "${PREFIX:?}/previous.new"
    install -d -m 0700 "$new" "$new/units"
    git -C "$PREFIX" rev-parse HEAD >"$new/commit"
    for unit in "${ALL_UNITS[@]}"; do
        if [[ -e $UNIT_DIR/$unit ]]; then cp -p "$UNIT_DIR/$unit" "$new/units/"; fi
    done
    if [[ -e $CONFIG_DIR/config.toml ]]; then cp -p "$CONFIG_DIR/config.toml" "$new/config.toml"; fi
    # A copy, not a move: the running services still read their files.
    if ! cp -a --reflink=auto "$VENV" "$new/venv"; then
        rm -rf "${PREFIX:?}/previous.new"
        die "no room for a copy of the program in $PREFIX; nothing was changed"
    fi
    rm -rf "${PREFIX:?}/previous"
    mv "$new" "$PREVIOUS" # whole or not at all
}

# Whether there is something to go back to.
has_previous() { [[ -s $PREVIOUS/commit && -x $PREVIOUS/venv/bin/python ]]; }

roll_back() {
    local unit commit
    # To the end, also when the terminal is gone (a dropped SSH session): half
    # an earlier version is worse than either.
    trap '' HUP INT TERM PIPE
    has_previous || return 1
    commit=$(<"$PREVIOUS/commit")
    git -C "$PREFIX" -c advice.detachedHead=false checkout --quiet --force --detach "$commit" ||
        return 1
    rm -rf "${VENV:?}"
    mv "$PREVIOUS/venv" "$VENV" || return 1
    for unit in "${ALL_UNITS[@]}"; do
        if [[ -e $PREVIOUS/units/$unit ]]; then
            cp -p "$PREVIOUS/units/$unit" "$UNIT_DIR/$unit" || return 1
        elif [[ -e $UNIT_DIR/$unit ]]; then # the earlier version had none
            systemctl disable --now --quiet "$unit" 2>/dev/null || true
            rm -f "${UNIT_DIR:?}/${unit:?}"
        fi
    done
    if [[ -e $PREVIOUS/config.toml ]] &&
        ! cmp -s "$PREVIOUS/config.toml" "$CONFIG_DIR/config.toml"; then
        cp -p "$PREVIOUS/config.toml" "$CONFIG_DIR/.config.toml.back" &&
            mv "$CONFIG_DIR/.config.toml.back" "$CONFIG_DIR/config.toml" || return 1
    fi
    systemctl daemon-reload
    rm -rf "${PREFIX:?}/previous"
    echo "back at the earlier version ($(git -C "$PREFIX" rev-parse --short HEAD))" || true
}

unit_states() {
    local unit
    for unit in "${UNITS[@]}"; do
        systemctl show -p ActiveState -p NRestarts "$unit" | sort | tr '\n' ' '
        echo
    done
}

# Active, still active a little later without a restart of their own in
# between (a service failing at start looks active for a moment), and the
# server has its guard.
came_up() {
    local first _
    sleep "${UP_WAIT_S:-20}"
    first=$(unit_states)
    sleep "${UP_STEADY_S:-5}"
    [[ $first == "$(unit_states)" ]] || return 1
    [[ $(grep -c 'ActiveState=active ' <<<"$first") == "${#UNITS[@]}" ]] || return 1
    for _ in 1 2 3 4 5; do
        if timeout 5 "$VENV/bin/remoteg90ctl" status 2>/dev/null | grep -q '^serial port:'; then
            return 0
        fi
        sleep "${UP_RETRY_S:-2}"
    done
    return 1
}

# restart_checked in a session of its own: a dropped SSH session (the restart
# may be what drops it) must not stop it between the new version and the way
# back. It writes to a file, never to the terminal: to install.sh's log, or to
# $PREFIX/update.log without one. No systemd-run: to wait for a unit it needs
# D-Bus, which DietPi does not have (seen on the S740, 2026-12-19).
restart_apart() {
    local status=0 log=${REMOTEG90CTL_LOG:-} show=1 from=0
    if [[ -n $log ]]; then
        # Shown on the terminal itself (fd 3): the installer's output is copied
        # to the same log, which would then hold it twice.
        if [[ ${REMOTEG90CTL_PROGRESS:-} == 1 ]] && { true >&3; } 2>/dev/null; then show=3; fi
    else
        log=$PREFIX/update.log
        : >"$log"
    fi
    echo "restarting the services and watching them (about half a minute, longer when the earlier version goes back)"
    echo "this goes on also when the connection breaks; the result: $log"
    from=$(stat -c %s "$log")
    SUDO_USER=$INVOKER REMOTEG90CTL_APART=1 setsid --wait \
        "$SRC/deploy/install.sh" --restart </dev/null >>"$log" 2>&1 3>&- &
    wait "$!" || status=$?
    tail -c "+$((from + 1))" "$log" >&"$show" || true
    return "$status"
}

restart_checked() {
    local unit
    echo "restarting the services and watching them for ${UP_WAIT_S:-20} s"
    systemctl restart "${UNITS[@]}" || true
    if came_up; then
        rm -rf "${PREFIX:?}/previous"
        echo "the services are running"
        return 0
    fi
    for unit in "${UNITS[@]}"; do journalctl --no-pager -n 10 -u "$unit" >&2 || true; done
    if ! has_previous; then
        die "the services did not come up: journalctl -u remoteg90ctl-guard -u remoteg90ctl-server -n 50"
    fi
    echo "the new version did not come up: putting the earlier one back" >&2
    roll_back || die "the earlier version could not be put back; what is left of it is in $PREVIOUS"
    systemctl restart "${UNITS[@]}" || true
    if came_up; then
        die "the update did not work; the earlier version is running again"
    fi
    die "the update did not work, and the services do not run with the earlier version either: journalctl -u remoteg90ctl-guard -u remoteg90ctl-server -n 50"
}
