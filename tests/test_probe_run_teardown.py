from __future__ import annotations

import os
import signal
import subprocess
import time

import pytest

from hook_fixtures import is_running
from probe_run_fixtures import (
    INTERRUPTED_STATUS,
    PROBE_RUN,
    SHORT_KILL_AFTER,
    Stack,
    end_probe_run,
    live_session_members,
    start_stack_under_probe_run,
    wait_for,
    with_system_tool_ahead,
)

TEARS_DOWN_ON_EXIT_AND_TERM = """#!/bin/sh
trap 'touch {torn_down}; exit 0' EXIT TERM
touch {ready}
while true; do /bin/sleep 0.05; done
"""
COUNTS_TERM_FOR_TWO_SECONDS = """#!/bin/sh
trap 'echo term >> {terms}' TERM
touch {ready}
for _ in $(seq 40); do /bin/sleep 0.05; done
"""
# The real timeout leaves the process group it was started in, so a TERM to probe-run's group never
# reaches it; the stand-in does the same before it counts.
LEAVES_ITS_PROCESS_GROUP = """#!/bin/sh
[ -n "$IN_OWN_GROUP" ] || IN_OWN_GROUP=1 exec python3 -c 'import os, sys; os.setpgid(0, 0); os.execv(sys.argv[1], sys.argv[1:])' "$0" "$@"
"""
IGNORES_TERM = """#!/bin/sh
trap '' TERM
touch {ready}
while true; do /bin/sleep 0.05; done
"""
HUNG_UP_STATUS = 129
TERMINATED_STATUS = 143
CAP_EXPIRED_STATUS = 124
KILLED_STATUS = 137
# A cap far beyond DEATH_SIGNAL_WINDOW, so that only a death signal can end the stack inside it.
LONG_CAP = "120"
DEATH_SIGNAL_WINDOW = 10


@pytest.mark.parametrize(
    ("signal_number", "status", "to_process_group"),
    [
        pytest.param(signal.SIGINT, INTERRUPTED_STATUS, False, id="interrupt-to-the-pid"),
        pytest.param(signal.SIGINT, INTERRUPTED_STATUS, True, id="interrupt-to-the-process-group"),
        pytest.param(signal.SIGHUP, HUNG_UP_STATUS, False, id="hangup-to-the-pid"),
        pytest.param(signal.SIGHUP, HUNG_UP_STATUS, True, id="hangup-to-the-process-group"),
        pytest.param(signal.SIGTERM, TERMINATED_STATUS, False, id="term-to-the-pid-is-not-the-cap"),
        pytest.param(signal.SIGTERM, TERMINATED_STATUS, True, id="term-to-the-process-group"),
    ],
)
def test_tears_the_stack_down_on_a_signal_and_reports_it(
    real_machine, tmp_path, signal_number, status, to_process_group
):
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    probe = start_stack_under_probe_run(real_machine, stack)

    try:
        if to_process_group:
            os.killpg(probe.pid, signal_number)
        else:
            probe.send_signal(signal_number)
        probe.communicate(timeout=10)
        wait_for(lambda: not live_session_members(probe.pid), DEATH_SIGNAL_WINDOW)
        left_running = live_session_members(probe.pid)
    finally:
        end_probe_run(probe)

    assert probe.returncode == status
    assert stack.torn_down.exists()
    assert left_running == []


HIDES_CHILDREN_UNTIL_VISIBLE = """#!/bin/sh
[ -e {visible} ] || {{ touch {asked}; exit 1; }}
exec /usr/bin/pgrep "$@"
"""


def test_a_term_before_pasta_has_a_visible_child_still_reaches_the_command(real_machine, tmp_path):
    """The TERM must not end pasta, which would leave the command running until the cap."""
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    visible = tmp_path / "children-visible"
    asked = tmp_path / "relay-asked-for-children"
    machine = with_system_tool_ahead(
        real_machine, tmp_path, "pgrep", HIDES_CHILDREN_UNTIL_VISIBLE.format(visible=visible, asked=asked)
    )
    probe = start_stack_under_probe_run(machine, stack)

    try:
        probe.send_signal(signal.SIGTERM)
        wait_for(asked.exists)
        assert asked.exists()
        visible.touch()
        probe.communicate(timeout=10)
        wait_for(lambda: not live_session_members(probe.pid), DEATH_SIGNAL_WINDOW)
        left_running = live_session_members(probe.pid)
    finally:
        end_probe_run(probe)

    assert left_running == []
    assert stack.torn_down.exists()


def namespace_first_process(session: int) -> int:
    listing = subprocess.run(
        ["ps", "-s", str(session), "-o", "pid=,ppid=,comm="], capture_output=True, text=True, check=False
    )
    rows = [line.split() for line in listing.stdout.splitlines()]
    pasta = next(int(pid) for pid, _, name in rows if name.startswith("pasta"))
    return next(int(pid) for pid, parent, _ in rows if int(parent) == pasta)


def test_a_first_process_killed_after_the_start_ends_probe_run_with_pastas_status(real_machine, tmp_path):
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    probe = start_stack_under_probe_run(real_machine, stack)

    try:
        os.kill(namespace_first_process(probe.pid), signal.SIGKILL)
        _, error_output = probe.communicate(timeout=DEATH_SIGNAL_WINDOW)
        left_running = live_session_members(probe.pid)
    finally:
        end_probe_run(probe)

    assert probe.returncode == KILLED_STATUS
    assert "pasta ended without the command's status" in error_output
    assert left_running == []


@pytest.mark.parametrize("stop", ["pid-then-hangup", "process-group", "pid-then-first-process"])
def test_sends_one_term_however_many_stop_signals_arrive(real_machine, tmp_path, stop):
    """A timeout forwards every TERM it gets, so the one it is sent must stay one."""
    stack = Stack(tmp_path, COUNTS_TERM_FOR_TWO_SECONDS)
    machine = with_system_tool_ahead(
        real_machine, tmp_path, "timeout", LEAVES_ITS_PROCESS_GROUP + stack.script.read_text().removeprefix("#!/bin/sh\n")
    )
    probe = start_stack_under_probe_run(machine, stack)

    try:
        if stop == "process-group":
            os.killpg(probe.pid, signal.SIGTERM)
        elif stop == "pid-then-hangup":
            probe.send_signal(signal.SIGINT)
            wait_for(stack.terms.exists)
            probe.send_signal(signal.SIGHUP)
        else:
            first_process = namespace_first_process(probe.pid)
            probe.send_signal(signal.SIGTERM)
            wait_for(stack.terms.exists)
            os.kill(first_process, signal.SIGTERM)
        probe.communicate(timeout=20)
    finally:
        end_probe_run(probe)

    assert stack.terms.read_text().splitlines() == ["term"]


def test_tears_the_stack_down_and_ends_it_when_the_cap_expires(real_machine, tmp_path):
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    probe = start_stack_under_probe_run(real_machine, stack, "2", "1")

    try:
        probe.communicate(timeout=20)
    finally:
        end_probe_run(probe)

    assert probe.returncode == CAP_EXPIRED_STATUS
    assert stack.torn_down.exists()


def test_kills_a_stack_that_ignores_term_only_after_the_kill_delay(real_machine, tmp_path):
    stack = Stack(tmp_path, IGNORES_TERM)
    probe = start_stack_under_probe_run(real_machine, stack, "2", "1")

    try:
        started = time.monotonic()
        probe.communicate(timeout=20)
        elapsed = time.monotonic() - started
    finally:
        end_probe_run(probe)

    assert probe.returncode == KILLED_STATUS
    assert elapsed >= 2


def test_tears_the_stack_down_once_the_process_that_started_probe_run_is_gone(real_machine, tmp_path):
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    pid_file = tmp_path / "probe-run.pid"
    starter = subprocess.Popen(
        ["sh", "-c", f"{PROBE_RUN} -k {SHORT_KILL_AFTER} {LONG_CAP} {stack.script} & echo $! > {pid_file}; wait"],
        env=real_machine,
    )
    probe_run_pid = None
    try:
        stack.wait_until_ready()
        probe_run_pid = int(pid_file.read_text())
        starter.kill()
        starter.wait(timeout=10)
        wait_for(stack.torn_down.exists, DEATH_SIGNAL_WINDOW)
        wait_for(lambda: not is_running(probe_run_pid), DEATH_SIGNAL_WINDOW)
    finally:
        if starter.poll() is None:
            starter.kill()
            starter.wait()
        if probe_run_pid is not None and is_running(probe_run_pid):
            os.kill(probe_run_pid, signal.SIGKILL)

    assert stack.torn_down.exists()
    assert not is_running(probe_run_pid)


def test_a_killed_probe_run_tears_the_stack_down_and_leaves_nothing_of_its_own_running(real_machine, tmp_path):
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    probe = start_stack_under_probe_run(real_machine, stack, SHORT_KILL_AFTER, LONG_CAP)

    try:
        probe.kill()
        probe.wait(timeout=10)
        wait_for(stack.torn_down.exists, DEATH_SIGNAL_WINDOW)
        wait_for(lambda: not live_session_members(probe.pid), DEATH_SIGNAL_WINDOW)
        remaining = live_session_members(probe.pid)
    finally:
        end_probe_run(probe)

    assert stack.torn_down.exists()
    assert remaining == []
