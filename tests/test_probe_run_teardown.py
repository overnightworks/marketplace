from __future__ import annotations

import contextlib
import os
import signal
import subprocess
import time
from pathlib import Path

import pytest

from hook_fixtures import install_fake, is_running, wait_for, wait_until_gone
from probe_run_fixtures import (
    INTERRUPTED_STATUS,
    PROBE_RUN,
    SHORT_KILL_AFTER,
    Stack,
    end_probe_run,
    in_own_process_group,
    live_session_members,
    start_stack_under_probe_run,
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
HOLDS_ITS_TEARDOWN_UNTIL_RELEASED = """#!/bin/sh
tear_down() {{
    touch {terms}
    while [ ! -e {released} ]; do /bin/sleep 0.05; done
    touch {torn_down}
    exit 0
}}
trap tear_down TERM
touch {ready}
while true; do /bin/sleep 0.05; done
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
# A stop to the process group ends probe-run's sleeps; this stand-in makes sure of it whatever a
# sleep was told to ignore.
DIES_OF_A_STOP_SIGNAL = """#!/bin/sh
exec env --default-signal=HUP,TERM /bin/sleep "$@"
"""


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
def test_tears_the_stack_down_on_a_signal_and_reports_it_without_a_job_report(
    real_machine: dict[str, str], tmp_path: Path, signal_number: signal.Signals, status: int, to_process_group: bool
):
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    machine = with_system_tool_ahead(real_machine, tmp_path, "sleep", DIES_OF_A_STOP_SIGNAL)
    probe = start_stack_under_probe_run(machine, stack)

    try:
        if to_process_group:
            os.killpg(probe.pid, signal_number)
        else:
            probe.send_signal(signal_number)
        _, error_output = probe.communicate(timeout=10)
        wait_for(lambda: not live_session_members(probe.pid), "every process of probe-run to end", DEATH_SIGNAL_WINDOW)
    finally:
        end_probe_run(probe)

    assert probe.returncode == status
    assert stack.torn_down.exists()
    # Bash's report of a killed job names the command it ran.
    assert "sleep" not in error_output


HIDES_CHILDREN_UNTIL_VISIBLE = """#!/bin/sh
[ -e {visible} ] || {{ touch {asked}; exit 1; }}
exec /usr/bin/pgrep "$@"
"""


def test_a_term_before_pasta_has_a_visible_child_still_reaches_the_command(real_machine: dict[str, str], tmp_path: Path):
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
        wait_for(asked.exists, "the relay to ask for pasta's children")
        visible.touch()
        probe.communicate(timeout=10)
        wait_for(lambda: not live_session_members(probe.pid), "every process of probe-run to end", DEATH_SIGNAL_WINDOW)
    finally:
        end_probe_run(probe)

    assert stack.torn_down.exists()


ENDS_ONCE_RELEASED = """#!/bin/sh
echo "$PPID" > {relay}
touch {ready}
while [ ! -e {released} ]; do /bin/sleep 0.05; done
"""
SHOWS_NO_CHILDREN = """#!/bin/sh
touch {asked}
exit 1
"""
# The first sleep the relay takes once it has looked for pasta's children lasts until a signal ends it.
HOLDS_ONE_SLEEP_OF_THE_RELAY = """#!/bin/sh
if [ -e {asked} ] && [ ! -e {held} ] && [ "$PPID" = "$(cat {relay})" ]; then
  touch {held}
  exec env --default-signal=HUP /bin/sleep 60
fi
exec /bin/sleep "$@"
"""


@pytest.mark.parametrize(
    ("hung_up_too", "status"),
    [
        pytest.param(False, TERMINATED_STATUS, id="term"),
        pytest.param(True, HUNG_UP_STATUS, id="term-then-hangup-to-the-process-group"),
    ],
)
def test_a_term_ends_probe_run_when_pasta_ends_before_it_starts_the_command(
    real_machine: dict[str, str], tmp_path: Path, hung_up_too: bool, status: int
) -> None:
    """The stand-in pasta never starts the command. It ends once the relay, which the TERM reached,
    looks for the command inside it, or once a hangup has ended the relay's sleep between two looks."""
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    relay, asked, held = tmp_path / "relay", tmp_path / "relay-asked-for-children", tmp_path / "relay-sleeps"
    released = tmp_path / "pasta-may-end" if hung_up_too else asked
    temporary = tmp_path / "temporary"
    temporary.mkdir()
    machine = with_system_tool_ahead(
        real_machine, tmp_path, "pasta", ENDS_ONCE_RELEASED.format(relay=relay, ready=stack.ready, released=released)
    )
    install_fake(tmp_path / "bin", "pgrep", SHOWS_NO_CHILDREN.format(asked=asked))
    if hung_up_too:
        install_fake(tmp_path / "bin", "sleep", HOLDS_ONE_SLEEP_OF_THE_RELAY.format(relay=relay, asked=asked, held=held))
    kill_after = str(DEATH_SIGNAL_WINDOW)
    probe = start_stack_under_probe_run({**machine, "TMPDIR": str(temporary)}, stack, kill_after, LONG_CAP)

    try:
        probe.send_signal(signal.SIGTERM)
        if hung_up_too:
            wait_for(held.exists, "the relay to sleep between two looks")
            os.killpg(probe.pid, signal.SIGHUP)
            released.touch()
        probe.communicate(timeout=DEATH_SIGNAL_WINDOW)
        wait_for(lambda: not live_session_members(probe.pid), "every process of probe-run to end", DEATH_SIGNAL_WINDOW)
    finally:
        end_probe_run(probe)

    assert probe.returncode == status
    assert list(temporary.iterdir()) == []


RUNS_UNTIL_SIGNALLED = """#!/bin/sh
echo "$PPID $$" > {processes}
touch {ready}
while true; do /bin/sleep 0.05; done
"""


# Bash misses the end only in some runs, about one in three, so the arrangement repeats.
@pytest.mark.parametrize("attempt", range(25))
def test_a_term_ends_probe_run_when_pasta_ends_together_with_it(
    real_machine: dict[str, str], tmp_path: Path, attempt: int
) -> None:
    """The stopped relay finds pasta's end and the TERM pending at once when it continues."""
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    processes = tmp_path / "relay-and-pasta"
    temporary = tmp_path / "temporary"
    temporary.mkdir()
    machine = with_system_tool_ahead(
        real_machine, tmp_path, "pasta", RUNS_UNTIL_SIGNALLED.format(processes=processes, ready=stack.ready)
    )
    probe = start_stack_under_probe_run({**machine, "TMPDIR": str(temporary)}, stack)

    try:
        relay, pasta = map(int, processes.read_text().split())
        os.kill(relay, signal.SIGSTOP)
        os.killpg(probe.pid, signal.SIGTERM)
        wait_until_gone(pasta)
        os.kill(relay, signal.SIGCONT)
        probe.communicate(timeout=3)
        wait_for(lambda: not live_session_members(probe.pid), "every process of probe-run to end", DEATH_SIGNAL_WINDOW)
    finally:
        end_probe_run(probe)

    assert probe.returncode == TERMINATED_STATUS
    assert list(temporary.iterdir()) == []


def namespace_first_process(session: int) -> int:
    listing = subprocess.run(
        ["ps", "-s", str(session), "-o", "pid=,ppid=,comm="], capture_output=True, text=True, check=False
    )
    rows = [line.split() for line in listing.stdout.splitlines()]
    pasta = next(int(pid) for pid, _, name in rows if name.startswith("pasta"))
    return next(int(pid) for pid, parent, _ in rows if int(parent) == pasta)


def test_a_first_process_killed_after_the_start_ends_probe_run_with_pastas_status(real_machine: dict[str, str], tmp_path: Path):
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
def test_sends_one_term_however_many_stop_signals_arrive(real_machine: dict[str, str], tmp_path: Path, stop: str):
    """A timeout forwards every TERM it gets, so the one it is sent must stay one."""
    stack = Stack(tmp_path, COUNTS_TERM_FOR_TWO_SECONDS)
    machine = with_system_tool_ahead(
        real_machine, tmp_path, "timeout", in_own_process_group(stack.script.read_text())
    )
    probe = start_stack_under_probe_run(machine, stack)

    try:
        if stop == "process-group":
            os.killpg(probe.pid, signal.SIGTERM)
        elif stop == "pid-then-hangup":
            probe.send_signal(signal.SIGINT)
            wait_for(stack.terms.exists, "the stack to count a TERM")
            probe.send_signal(signal.SIGHUP)
        else:
            first_process = namespace_first_process(probe.pid)
            probe.send_signal(signal.SIGTERM)
            wait_for(stack.terms.exists, "the stack to count a TERM")
            os.kill(first_process, signal.SIGTERM)
        probe.communicate(timeout=20)
    finally:
        end_probe_run(probe)

    assert stack.terms.read_text().splitlines() == ["term"]


def test_waits_for_the_teardown_however_many_terms_reach_the_process_group(
    real_machine: dict[str, str], tmp_path: Path
) -> None:
    stack = Stack(tmp_path, HOLDS_ITS_TEARDOWN_UNTIL_RELEASED)
    probe = start_stack_under_probe_run(real_machine, stack, str(DEATH_SIGNAL_WINDOW), LONG_CAP)

    try:
        os.killpg(probe.pid, signal.SIGTERM)
        wait_for(stack.terms.exists, "the teardown to start")
        # Nothing shows when probe-run has begun to wait for the teardown, so several TERMs follow.
        for _ in range(5):
            os.killpg(probe.pid, signal.SIGTERM)
            with contextlib.suppress(subprocess.TimeoutExpired):
                probe.wait(timeout=0.3)
                break
        ended_during_the_teardown = probe.poll() is not None
        stack.released.touch()
        probe.communicate(timeout=DEATH_SIGNAL_WINDOW)
    finally:
        end_probe_run(probe)

    assert not ended_during_the_teardown
    assert stack.torn_down.exists()
    assert probe.returncode == TERMINATED_STATUS


def test_tears_the_stack_down_and_ends_it_when_the_cap_expires(real_machine: dict[str, str], tmp_path: Path):
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    probe = start_stack_under_probe_run(real_machine, stack, "2", "1")

    try:
        probe.communicate(timeout=20)
    finally:
        end_probe_run(probe)

    assert probe.returncode == CAP_EXPIRED_STATUS
    assert stack.torn_down.exists()


def test_kills_a_stack_that_ignores_term_only_after_the_kill_delay(real_machine: dict[str, str], tmp_path: Path):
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


def test_tears_the_stack_down_once_the_process_that_started_probe_run_is_gone(real_machine: dict[str, str], tmp_path: Path):
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    pid_file = tmp_path / "probe-run.pid"
    starter = subprocess.Popen(
        ["sh", "-c", f"{PROBE_RUN} -k {SHORT_KILL_AFTER} {LONG_CAP} {stack.script} & echo $! > {pid_file}; wait"],
        env=real_machine,
    )
    probe_run_pid = None
    try:
        wait_for(lambda: pid_file.exists() and pid_file.read_text().endswith("\n"), "probe-run's pid")
        probe_run_pid = int(pid_file.read_text())
        stack.wait_until_ready()
        starter.kill()
        starter.wait(timeout=10)
        wait_for(stack.torn_down.exists, "the stack to tear down", DEATH_SIGNAL_WINDOW)
        wait_until_gone(probe_run_pid)
    finally:
        if starter.poll() is None:
            starter.kill()
            starter.wait()
        if probe_run_pid is not None and is_running(probe_run_pid):
            os.kill(probe_run_pid, signal.SIGKILL)


def test_a_killed_probe_run_tears_the_stack_down_and_leaves_nothing_of_its_own_running(real_machine: dict[str, str], tmp_path: Path):
    stack = Stack(tmp_path, TEARS_DOWN_ON_EXIT_AND_TERM)
    probe = start_stack_under_probe_run(real_machine, stack, SHORT_KILL_AFTER, LONG_CAP)

    try:
        probe.kill()
        probe.wait(timeout=10)
        wait_for(stack.torn_down.exists, "the stack to tear down", DEATH_SIGNAL_WINDOW)
        wait_for(lambda: not live_session_members(probe.pid), "every process of probe-run to end", DEATH_SIGNAL_WINDOW)
    finally:
        end_probe_run(probe)
