from __future__ import annotations

import contextlib
import ctypes
import os
import shutil
import signal
import socket
import subprocess
import threading
import time
from pathlib import Path

import pytest

from hook_fixtures import install_fake, is_running, wait_for, wait_until_gone
from probe_run_fixtures import (
    INTERRUPTED_STATUS,
    PROBE_RUN,
    end_probe_run,
    free_port,
    live_session_members,
    with_system_tool_ahead,
)

CORES = int(subprocess.run(["nproc"], capture_output=True, text=True, check=True).stdout)
LOAD_LIMIT = 1.5 * CORES
ARGUMENT_ECHO = '#!/bin/sh\nprintf "%s\\n" "$@"\n'
# Drops its own options, the port lists of pasta's -t and -u included, and runs the rest in place; its
# help names the option probe-run checks for.
RUNS_ITS_COMMAND_IN_PLACE = """#!/bin/sh
if [ "$1" = --help ]; then echo --map-user; exit 0; fi
while [ "${1#-}" != "$1" ]; do
  case "$1" in
    --) shift; break ;;
    -t|-u) shift 2 ;;
    *) shift ;;
  esac
done
exec "$@"
"""
MAXIMUM_TOTAL_SECONDS = 1830
BAD_INPUT_STATUS = 2
LOAD_TIMEOUT_STATUS = 75
ENVIRONMENT_ERROR_STATUS = 69


@pytest.fixture
def machine(tmp_path: Path, real_machine: dict[str, str]) -> dict[str, str]:
    """An environment whose timeout prints what it is asked to run and whose load is a file.

    pasta and unshare run their command in place, so no run waits on a real network namespace.
    """
    bin_directory = tmp_path / "bin"
    bin_directory.mkdir()
    install_fake(bin_directory, "timeout", ARGUMENT_ECHO)
    for namespace_tool in ("pasta", "unshare"):
        install_fake(bin_directory, namespace_tool, RUNS_ITS_COMMAND_IN_PLACE)
    install_fake(bin_directory, "sleep", "#!/bin/sh\n")
    return {**real_machine, "PATH": f"{bin_directory}:{real_machine['PATH']}"}


def set_load(machine: dict[str, str], load: float) -> None:
    Path(machine["PROBE_RUN_LOADAVG_FILE"]).write_text(f"{load:.2f} 0.50 0.50 1/100 1\n")


def timeout_arguments(result: subprocess.CompletedProcess[str]) -> list[str]:
    """What the fake timeout was asked to run."""
    return result.stdout.split()


def answer_one_connection(listener: socket.socket) -> None:
    """Read a request from the next client and answer it, as a server does."""
    listener.settimeout(10)
    with contextlib.suppress(OSError):
        connection, _ = listener.accept()
        with connection:
            connection.recv(4)
            connection.sendall(b"ok")


def probe_run(
    machine: dict[str, str], *arguments: str, input: str | None = None
) -> subprocess.CompletedProcess[str]:
    """Runs probe-run as the leader of its own session, so that a failure ends every process it owns."""
    probe = subprocess.Popen(
        [str(PROBE_RUN), *arguments],
        env=machine, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, start_new_session=True,
    )
    try:
        stdout, stderr = probe.communicate(input=input, timeout=30)
    except BaseException:
        end_probe_run(probe)
        raise
    return subprocess.CompletedProcess(probe.args, probe.returncode, stdout, stderr)


def test_starts_the_command_capped_within_the_total_limit_when_the_load_is_below_the_limit(machine: dict[str, str]):
    set_load(machine, LOAD_LIMIT - 0.5)

    result = probe_run(machine, "my-stack", "--flag")

    assert result.returncode == 0
    dash_k, kill_after, cap, command, flag = timeout_arguments(result)
    assert dash_k == "-k"
    kill_after, cap = int(kill_after), int(cap)
    assert kill_after > 0
    assert cap > 0
    assert cap + kill_after <= MAXIMUM_TOTAL_SECONDS
    assert (command, flag) == ("my-stack", "--flag")


def test_starts_the_command_with_the_given_kill_after_and_cap(machine: dict[str, str]):
    set_load(machine, 0.0)

    result = probe_run(machine, "-k", "60", "1700", "--", "my-stack")

    assert timeout_arguments(result) == ["-k", "60", "1700", "my-stack"]


def test_runs_the_command_in_a_network_namespace_of_its_own(real_machine: dict[str, str]):
    starters_namespace = os.readlink("/proc/self/ns/net")

    result = probe_run(real_machine, "readlink", "/proc/self/ns/net")

    assert result.returncode == 0
    assert result.stdout.strip().startswith("net:[")
    assert result.stdout.strip() != starters_namespace


def test_the_command_keeps_the_starters_uid_and_gid(real_machine: dict[str, str]):
    result = probe_run(real_machine, "sh", "-c", "id -u; id -g")

    assert result.returncode == 0, result.stderr
    assert result.stdout.split() == [str(os.getuid()), str(os.getgid())]


def test_a_file_the_command_creates_belongs_to_the_starter_on_the_host(real_machine: dict[str, str], tmp_path: Path):
    created = tmp_path / "created"

    result = probe_run(real_machine, "touch", str(created))

    assert result.returncode == 0, result.stderr
    assert (created.stat().st_uid, created.stat().st_gid) == (os.getuid(), os.getgid())


# A client that tries ::1 first and falls back only when that connection is refused, as curl does
# for localhost.
IPV6_FIRST_CLIENT = """
import socket, sys
for address in ("::1", "127.0.0.1"):
    try:
        connection = socket.create_connection((address, int(sys.argv[1])), timeout=10)
    except OSError:
        continue
    connection.sendall(b"ping")
    sys.exit(0 if connection.recv(2) == b"ok" else 1)
sys.exit(1)
"""


@pytest.mark.parametrize("forwards_a_port", [False, True], ids=["no-port-forwarded", "a-port-forwarded"])
def test_a_client_that_tries_ipv6_localhost_first_exchanges_data_with_a_host_ipv4_listener(
    real_machine: dict[str, str], forwards_a_port: bool
):
    with socket.create_server(("127.0.0.1", 0)) as listener:
        port = listener.getsockname()[1]
        answerer = threading.Thread(target=answer_one_connection, args=(listener,))
        answerer.start()
        forwarding = ("-p", str(free_port())) if forwards_a_port else ()

        result = probe_run(real_machine, *forwarding, "python3", "-c", IPV6_FIRST_CLIENT, str(port))

        answerer.join(timeout=10)

    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    ("missing_tool", "present_tools"),
    [
        ("pasta", ()),
        ("pgrep", ("pasta",)),
        ("unshare", ("pasta", "pgrep")),
        ("unshare", ("pasta", "pgrep", "unshare")),
    ],
    ids=["pasta-missing", "pgrep-missing", "unshare-missing", "unshare-without-map-user"],
)
def test_fails_loud_without_starting_when_a_network_tool_is_missing(
    real_machine: dict[str, str], tmp_path: Path, missing_tool: str, present_tools: tuple[str, ...]
):
    bin_directory = tmp_path / "bare-bin"
    bin_directory.mkdir()
    for tool in ("bash", *present_tools):
        bash = shutil.which("bash")
        assert bash is not None
        (bin_directory / tool).symlink_to(bash)

    result = probe_run({**real_machine, "PATH": str(bin_directory)}, "my-stack")

    assert result.returncode == ENVIRONMENT_ERROR_STATUS
    assert missing_tool in result.stderr
    assert "no probe stack was started" in result.stderr


def test_ends_without_starting_when_the_load_stays_at_the_limit(machine: dict[str, str]):
    set_load(machine, LOAD_LIMIT)

    result = probe_run(machine, "-w", "1", "my-stack")

    assert result.returncode == LOAD_TIMEOUT_STATUS
    assert "no probe stack was started" in result.stderr
    assert result.stdout == ""


def test_starts_once_the_load_falls_below_the_limit_while_it_waits(machine: dict[str, str]):
    set_load(machine, LOAD_LIMIT + 5)
    bin_directory = Path(machine["PATH"].split(":")[0])
    install_fake(bin_directory, "sleep", f"#!/bin/sh\necho '0.10 0 0 1/1 1' > {machine['PROBE_RUN_LOADAVG_FILE']}\n")

    result = probe_run(machine, "my-stack")

    assert result.returncode == 0
    assert result.stdout.split()[-1] == "my-stack"


def test_decides_the_load_without_calling_awk(machine: dict[str, str]):
    set_load(machine, LOAD_LIMIT - 0.5)
    install_fake(Path(machine["PATH"].split(":")[0]), "awk", "#!/bin/sh\necho 'awk: broken' >&2\nexit 2\n")

    result = probe_run(machine, "my-stack")

    assert result.returncode == 0
    assert result.stdout.split()[-1] == "my-stack"


@pytest.mark.parametrize(
    ("load", "starts"),
    [
        pytest.param(f"{LOAD_LIMIT - 0.01:.2f}", True, id="just-below-the-limit"),
        pytest.param(f"{LOAD_LIMIT:.2f}", False, id="at-the-limit"),
        pytest.param(f"{LOAD_LIMIT + 0.001}", False, id="just-above-the-limit"),
        pytest.param(f"00{LOAD_LIMIT - 1:.1f}", True, id="leading-zeros"),
        pytest.param("0", True, id="zero"),
    ],
)
def test_starts_only_when_the_exact_load_is_below_the_limit(machine: dict[str, str], load: str, starts: bool):
    Path(machine["PROBE_RUN_LOADAVG_FILE"]).write_text(f"{load} 0.50 0.50 1/100 1\n")

    result = probe_run(machine, "-w", "1", "my-stack")

    assert (result.returncode == 0) is starts


def test_reads_a_load_with_a_leading_zero_as_decimal(machine: dict[str, str]):
    Path(machine["PROBE_RUN_LOADAVG_FILE"]).write_text("012345678 0.50 0.50 1/100 1\n")

    result = probe_run(machine, "-w", "1", "my-stack")

    assert result.returncode == LOAD_TIMEOUT_STATUS


def test_wait_only_returns_at_once_for_a_load_below_the_limit(machine: dict[str, str]):
    set_load(machine, LOAD_LIMIT / 3)

    result = probe_run(machine, "--wait-only")

    assert result.returncode == 0
    assert result.stdout == ""


def test_wait_only_ends_with_the_load_timeout_status_when_the_load_stays_at_the_limit(machine: dict[str, str]):
    set_load(machine, LOAD_LIMIT)

    result = probe_run(machine, "-w", "1", "--wait-only")

    assert result.returncode == LOAD_TIMEOUT_STATUS
    assert "no probe stack was started" not in result.stderr
    assert result.stdout == ""


def test_wait_only_fails_loud_on_an_unreadable_load(machine: dict[str, str]):
    Path(machine["PROBE_RUN_LOADAVG_FILE"]).write_text("")

    result = probe_run(machine, "--wait-only")

    assert result.returncode == BAD_INPUT_STATUS


@pytest.mark.parametrize(
    "arguments",
    [("--wait-only", "-k", "30", "100"), ("-k", "1", "2", "--wait-only"), ("--wait-only", "-p", "8080")],
    ids=["kill-after-after", "kill-after-before", "port"],
)
def test_wait_only_with_a_stack_option_is_a_usage_error(machine: dict[str, str], arguments: tuple[str, ...]):
    set_load(machine, 0.0)

    result = probe_run(machine, *arguments)

    assert result.returncode == BAD_INPUT_STATUS
    assert "--wait-only" in result.stderr
    assert result.stdout == ""


def test_wait_only_with_a_command_is_a_usage_error(machine: dict[str, str]):
    set_load(machine, 0.0)

    result = probe_run(machine, "--wait-only", "my-stack")

    assert result.returncode == BAD_INPUT_STATUS
    assert "--wait-only" in result.stderr
    assert result.stdout == ""


@pytest.mark.parametrize(
    "content",
    [
        pytest.param("", id="empty"),
        pytest.param("\n", id="blank-line"),
        pytest.param("not-a-number 1 2 3/4 5\n", id="not-a-number"),
        pytest.param("-1.0 0 0 1/1 1\n", id="negative"),
    ],
)
def test_fails_loud_without_starting_when_the_load_reading_is_not_a_number(machine: dict[str, str], content: str):
    Path(machine["PROBE_RUN_LOADAVG_FILE"]).write_text(content)

    result = probe_run(machine, "my-stack")

    assert result.returncode == BAD_INPUT_STATUS
    assert "no valid 1-minute load" in result.stderr or "cannot read a load average" in result.stderr
    assert result.stdout == ""


@pytest.mark.parametrize(
    ("arguments", "complaint"),
    [
        pytest.param((), "no command", id="no-command"),
        pytest.param(("-k", "60"), "-k needs K and CAP", id="kill-after-without-cap"),
        pytest.param(("-k", "60", "1700"), "no command", id="times-without-command"),
        pytest.param(("-k", "x", "1700", "my-stack"), "K must be a positive integer", id="kill-after-not-a-number"),
        pytest.param(("-k", "30", "0", "my-stack"), "CAP must be a positive integer", id="cap-zero"),
        pytest.param(("-k", "30", "-5", "my-stack"), "CAP must be a positive integer", id="cap-negative"),
        pytest.param(("-k", "31", "1800", "my-stack"), "CAP + K must be at most 1830", id="total-over-the-maximum"),
        pytest.param(("-k", "30", "9223372036854775808", "my-stack"), "CAP must be a positive integer", id="cap-overflows"),
        pytest.param(("-k", "9223372036854775808", "1800", "my-stack"), "K must be a positive integer", id="kill-after-overflows"),
        pytest.param(("-p",), "-p needs PORT", id="port-missing"),
        pytest.param(("-p", "0", "my-stack"), "PORT must be a number from 1 to 65535", id="port-zero"),
        pytest.param(("-p", "65536", "my-stack"), "PORT must be a number from 1 to 65535", id="port-above-the-range"),
        pytest.param(("-p", "web", "my-stack"), "PORT must be a number from 1 to 65535", id="port-not-a-number"),
        pytest.param(("-p", "080", "my-stack"), "PORT must be a number from 1 to 65535", id="port-with-a-leading-zero"),
        pytest.param(("-p", "8080"), "no command", id="port-without-command"),
    ],
)
def test_fails_loud_on_malformed_arguments_without_starting_anything(machine: dict[str, str], arguments: tuple[str, ...], complaint: str):
    set_load(machine, 0.0)

    result = probe_run(machine, *arguments)

    assert result.returncode == BAD_INPUT_STATUS
    assert complaint in result.stderr
    assert result.stdout == ""


def test_accepts_the_largest_allowed_cap(machine: dict[str, str]):
    set_load(machine, 0.0)

    result = probe_run(machine, "-k", "30", "1800", "my-stack")

    assert result.returncode == 0


# pasta reaps every child that ended whenever one of its port-forwarding helpers ends, so it can take
# its command's end and run on.
OUTLIVES_ITS_COMMAND = '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\n"$@"\nexec /bin/sleep 3600\n'


def test_a_run_under_the_machine_fixture_never_waits_on_the_systems_pasta(machine: dict[str, str], tmp_path: Path):
    set_load(machine, 0.0)
    system_bin = tmp_path / "system-bin"
    system_bin.mkdir()
    install_fake(system_bin, "pasta", OUTLIVES_ITS_COMMAND)
    fixture_bin, system_path = machine["PATH"].split(":", 1)

    result = probe_run({**machine, "PATH": f"{fixture_bin}:{system_bin}:{system_path}"}, "my-stack")

    assert result.returncode == 0
    assert timeout_arguments(result)[-1] == "my-stack"


# The real pasta, which also gives the command its user namespace, followed by the lingering.
LINGERS_AFTER_THE_REAL_PASTA = '#!/bin/sh\nPATH=${PATH#*:}\npasta "$@"\nexec /bin/sleep 3600\n'


@pytest.mark.parametrize(
    "environment", [pytest.param({}, id="bash-default"), pytest.param({"POSIXLY_CORRECT": "1"}, id="bash-posix-mode")]
)
def test_reports_the_commands_status_when_pasta_outlives_its_command(
    real_machine: dict[str, str], tmp_path: Path, environment: dict[str, str]
):
    machine = with_system_tool_ahead(real_machine, tmp_path, "pasta", LINGERS_AFTER_THE_REAL_PASTA)
    machine = {**machine, **environment}

    probe = subprocess.Popen(
        [str(PROBE_RUN), "sh", "-c", "exit 7"], env=machine, stderr=subprocess.PIPE, text=True, start_new_session=True
    )
    try:
        probe.communicate(timeout=30)
        left_running = live_session_members(probe.pid)
    finally:
        end_probe_run(probe)

    assert probe.returncode == 7
    assert left_running == []


def test_removes_the_status_directory_after_a_run_with_a_lingering_pasta(real_machine: dict[str, str], tmp_path: Path):
    temporary_directory = tmp_path / "tmp"
    temporary_directory.mkdir()
    machine = with_system_tool_ahead(real_machine, tmp_path, "pasta", LINGERS_AFTER_THE_REAL_PASTA)

    result = probe_run({**machine, "TMPDIR": str(temporary_directory)}, "sh", "-c", "exit 0")

    assert result.returncode == 0
    assert list(temporary_directory.iterdir()) == []


def test_reports_pastas_own_status_when_it_ends_without_the_commands_status(real_machine: dict[str, str], tmp_path: Path):
    machine = with_system_tool_ahead(real_machine, tmp_path, "pasta", "#!/bin/sh\nexit 1\n")

    result = probe_run(machine, "sh", "-c", "exit 7")

    assert result.returncode == 1
    assert "pasta ended without the command's status" in result.stderr


@pytest.mark.parametrize(
    "value",
    [
        pytest.param("0", id="zero"),
        pytest.param("-1", id="negative"),
        pytest.param("x", id="not-a-number"),
        pytest.param("", id="empty"),
        pytest.param("1.5", id="fraction"),
        pytest.param("12345", id="too-large"),
    ],
)
def test_fails_loud_on_a_malformed_poll_value(machine: dict[str, str], value: str):
    set_load(machine, 0.0)

    result = probe_run({**machine, "PROBE_RUN_POLL_SECONDS": value}, "my-stack")

    assert result.returncode == BAD_INPUT_STATUS
    assert "PROBE_RUN_POLL_SECONDS" in result.stderr
    assert result.stdout == ""


def count_polls(machine: dict[str, str], tmp_path: Path) -> Path:
    """Makes the fake sleep record each poll, so a test reads how long probe-run waited."""
    polls = tmp_path / "polls"
    install_fake(Path(machine["PATH"].split(":")[0]), "sleep", f"#!/bin/sh\necho \"$1\" >> {polls}\n")
    return polls


@pytest.mark.parametrize("mode", [(), ("--wait-only",)], ids=["with-a-command", "wait-only"])
def test_a_wait_bound_ends_the_wait_with_the_load_timeout_status_and_its_reason(machine: dict[str, str], tmp_path: Path, mode: tuple[str, ...]):
    set_load(machine, LOAD_LIMIT)
    polls = count_polls(machine, tmp_path)
    environment = {**machine, "PROBE_RUN_POLL_SECONDS": "5"}
    arguments = ("-w", "20", *mode) if mode else ("-w", "20", "my-stack")

    result = probe_run(environment, *arguments)

    assert result.returncode == LOAD_TIMEOUT_STATUS
    assert "within 20s" in result.stderr
    assert len(polls.read_text().split()) == 4


def test_a_wait_bound_that_is_no_multiple_of_the_poll_ends_the_wait_on_the_bound(machine: dict[str, str], tmp_path: Path):
    set_load(machine, LOAD_LIMIT)
    polls = count_polls(machine, tmp_path)

    result = probe_run({**machine, "PROBE_RUN_POLL_SECONDS": "5"}, "-w", "7", "my-stack")

    assert result.returncode == LOAD_TIMEOUT_STATUS
    assert polls.read_text().split() == ["5", "2"]


def test_a_wait_bound_lets_a_command_start_once_the_load_falls_within_it(machine: dict[str, str]):
    set_load(machine, LOAD_LIMIT + 5)
    bin_directory = Path(machine["PATH"].split(":")[0])
    install_fake(bin_directory, "sleep", f"#!/bin/sh\necho '0.10 0 0 1/1 1' > {machine['PROBE_RUN_LOADAVG_FILE']}\n")

    result = probe_run(machine, "-w", "30", "-k", "30", "1800", "my-stack")

    assert result.returncode == 0
    assert result.stdout.split()[-1] == "my-stack"


def test_the_wait_bound_is_at_most_an_hour(machine: dict[str, str]):
    set_load(machine, 0.0)

    assert probe_run(machine, "-w", "3600", "my-stack").returncode == 0
    result = probe_run(machine, "-w", "3601", "my-stack")

    assert result.returncode == BAD_INPUT_STATUS
    assert "-w must be" in result.stderr
    assert result.stdout == ""


@pytest.mark.parametrize(
    "value",
    [
        pytest.param("0", id="zero"),
        pytest.param("-1", id="negative"),
        pytest.param("x", id="not-a-number"),
        pytest.param("", id="empty"),
        pytest.param("1.5", id="fraction"),
        pytest.param("12345", id="too-large"),
    ],
)
def test_fails_loud_on_a_malformed_wait_bound(machine: dict[str, str], value: str):
    set_load(machine, 0.0)

    result = probe_run(machine, "-w", value, "my-stack")

    assert result.returncode == BAD_INPUT_STATUS
    assert "-w must be" in result.stderr


def test_fails_loud_on_a_wait_bound_without_a_value(machine: dict[str, str]):
    result = probe_run(machine, "-w")

    assert result.returncode == BAD_INPUT_STATUS
    assert "-w needs WAIT" in result.stderr


@pytest.mark.parametrize("flag", ["-h", "--help"])
def test_prints_its_own_usage_for_help_without_waiting_or_starting(machine: dict[str, str], flag: str):
    set_load(machine, LOAD_LIMIT + 5)

    result = probe_run(machine, flag)

    assert result.returncode == 0
    assert result.stdout.startswith("Run a probe stack's drive")
    assert "usage: probe-run" in result.stdout
    assert "Exit status" in result.stdout


def test_hands_help_after_the_command_on_to_the_command(machine: dict[str, str]):
    set_load(machine, 0.0)

    result = probe_run(machine, "my-stack", "--help")

    assert result.stdout.split()[-2:] == ["my-stack", "--help"]


SLEEPS_AFTER_ANNOUNCING = "#!/bin/sh\ntouch {announcement}\nexec /bin/sleep {seconds}\n"


def test_ends_a_wait_without_starting_once_the_process_that_started_it_is_gone(machine: dict[str, str], tmp_path: Path):
    set_load(machine, LOAD_LIMIT + 5)
    announcement, output = tmp_path / "waiting", tmp_path / "orphan.out"
    install_fake(
        Path(machine["PATH"].split(":")[0]), "sleep", SLEEPS_AFTER_ANNOUNCING.format(announcement=announcement, seconds=0.05)
    )
    starter = subprocess.Popen(
        ["sh", "-c", f"{PROBE_RUN} my-stack > {output} 2>&1 & echo $!; wait"], env=machine, stdout=subprocess.PIPE, text=True
    )
    assert starter.stdout is not None
    orphan = int(starter.stdout.readline())

    try:
        wait_for(announcement.exists, "probe-run to wait for the load")
        starter.kill()
        starter.communicate(timeout=30)
        wait_until_gone(orphan)
    finally:
        starter.kill()
        starter.wait()
        if is_running(orphan):
            os.kill(orphan, signal.SIGKILL)

    assert "ended during the wait" in output.read_text()
    assert "my-stack" not in output.read_text().splitlines()


ENDS_ITS_STARTER_BEFORE_ARMING = """#!/bin/sh
starter=$PPID
kill -9 "$starter"
while [ -e "/proc/$starter" ] && ! grep -q '^State:.Z' "/proc/$starter/status"; do /bin/sleep 0.01; done
exec {real_setpriv} "$@"
"""
PR_SET_CHILD_SUBREAPER = 36


def test_ends_without_starting_when_the_starter_ends_before_the_signal_is_armed(machine: dict[str, str], tmp_path: Path):
    set_load(machine, 0.0)
    install_fake(
        Path(machine["PATH"].split(":")[0]),
        "setpriv",
        ENDS_ITS_STARTER_BEFORE_ARMING.format(real_setpriv=shutil.which("setpriv")),
    )
    output, marker = tmp_path / "orphan.out", tmp_path / "command-ran"
    libc = ctypes.CDLL(None, use_errno=True)
    libc.prctl(PR_SET_CHILD_SUBREAPER, 1)
    try:
        starter = subprocess.Popen(
            ["sh", "-c", f'{PROBE_RUN} sh -c "touch {marker}" > {output} 2>&1 & echo $!; wait'],
            env=machine, stdout=subprocess.PIPE, text=True,
        )
        assert starter.stdout is not None
        orphan = int(starter.stdout.readline())
        starter.wait(timeout=30)
        _, status = os.waitpid(orphan, 0)
    finally:
        libc.prctl(PR_SET_CHILD_SUBREAPER, 0)

    assert os.waitstatus_to_exitcode(status) == 4
    assert "ended before the command started" in output.read_text()
    assert not marker.exists()


def test_ends_a_wait_at_once_on_sigint_without_starting_the_command(machine: dict[str, str], tmp_path: Path):
    set_load(machine, LOAD_LIMIT + 5)
    bin_directory = Path(machine["PATH"].split(":")[0])
    (bin_directory / "timeout").unlink()
    announcement, marker = tmp_path / "waiting", tmp_path / "command-ran"
    install_fake(bin_directory, "sleep", SLEEPS_AFTER_ANNOUNCING.format(announcement=announcement, seconds=30))
    probe = subprocess.Popen(
        [str(PROBE_RUN), "sh", "-c", f"touch {marker}"], env=machine, stderr=subprocess.PIPE, text=True
    )

    try:
        wait_for(announcement.exists, "probe-run to wait for the load")
        probe.send_signal(signal.SIGINT)
        _, stderr = probe.communicate(timeout=10)
    finally:
        if probe.poll() is None:
            probe.kill()
            probe.wait()

    assert probe.returncode == INTERRUPTED_STATUS
    assert "no probe stack was started" in stderr
    assert not marker.exists()


def test_runs_the_command_under_timeout_while_the_starter_lives(machine: dict[str, str], tmp_path: Path):
    set_load(machine, 0.0)
    (Path(machine["PATH"].split(":")[0]) / "timeout").unlink()
    marker = tmp_path / "command-ran"

    result = probe_run(machine, "sh", "-c", f"touch {marker}")

    assert result.returncode == 0
    assert marker.exists()


def test_hands_its_stdin_to_the_command(real_machine: dict[str, str]):
    result = probe_run(real_machine, "cat", input="a piped scenario\n")

    assert result.returncode == 0
    assert result.stdout == "a piped scenario\n"


def test_starts_the_command_with_interrupt_and_quit_handled_by_default(real_machine: dict[str, str]):
    result = probe_run(real_machine, "grep", "^SigIgn:", "/proc/self/status")

    ignored = int(result.stdout.split()[1], 16)
    assert ignored & ((1 << (signal.SIGINT - 1)) | (1 << (signal.SIGQUIT - 1))) == 0


def gate_stamp(machine: dict[str, str]) -> Path:
    return Path(machine["PROBE_RUN_GATE_DIRECTORY"]) / "stamp"


def set_release_age(machine: dict[str, str], seconds: float) -> None:
    """Dates the last release `seconds` before now; a negative age puts it in the future."""
    stamp = gate_stamp(machine)
    stamp.parent.mkdir(exist_ok=True)
    stamp.touch()
    released = time.time() - seconds
    os.utime(stamp, (released, released))


def test_one_of_several_waiters_that_start_together_is_released(real_machine: dict[str, str]):
    set_release_age(real_machine, 3600)
    waiters: list[subprocess.Popen[str]] = []

    try:
        for _ in range(5):
            waiters.append(
                subprocess.Popen(
                    [str(PROBE_RUN), "-w", "1", "--wait-only"],
                    env=real_machine, stderr=subprocess.PIPE, text=True, start_new_session=True,
                )
            )
        for waiter in waiters:
            waiter.communicate(timeout=60)
    finally:
        for waiter in waiters:
            end_probe_run(waiter)

    assert sorted(waiter.returncode for waiter in waiters) == [0] + [LOAD_TIMEOUT_STATUS] * 4


@pytest.mark.parametrize(
    ("age", "released"),
    [
        pytest.param(0, False, id="just-released"),
        pytest.param(15, False, id="released-within-the-settling-time"),
        pytest.param(60, True, id="released-before-the-settling-time"),
        pytest.param(-15, False, id="slightly-in-the-future"),
        pytest.param(-3600, True, id="far-in-the-future-counts-as-old"),
    ],
)
def test_a_waiter_is_released_only_a_settling_time_away_from_the_last_release(
    machine: dict[str, str], age: int, released: bool
):
    set_release_age(machine, age)
    before = gate_stamp(machine).stat().st_mtime

    result = probe_run(machine, "-w", "1", "--wait-only")

    assert result.returncode == (0 if released else LOAD_TIMEOUT_STATUS), result.stderr
    assert (gate_stamp(machine).stat().st_mtime == before) is not released
    assert ("turn" in result.stderr) is not released


@pytest.mark.parametrize(
    ("first", "second"),
    [(("--wait-only",), ("my-stack",)), (("my-stack",), ("--wait-only",))],
    ids=["wait-only-then-command", "command-then-wait-only"],
)
def test_wait_only_and_a_command_take_the_same_turn(
    machine: dict[str, str], first: tuple[str, ...], second: tuple[str, ...]
):
    assert probe_run(machine, *first).returncode == 0

    result = probe_run(machine, "-w", "1", *second)

    assert result.returncode == LOAD_TIMEOUT_STATUS
    assert "turn" in result.stderr
    assert result.stdout == ""


def test_a_waiter_held_for_its_turn_stays_held_when_the_load_has_risen_by_the_time_it_comes(machine: dict[str, str]):
    set_release_age(machine, 0)
    age_the_release_and_raise_the_load = (
        f"#!/bin/sh\ntouch -d '1 hour ago' {gate_stamp(machine)}\n"
        f"echo '{LOAD_LIMIT} 0 0 1/1 1' > {machine['PROBE_RUN_LOADAVG_FILE']}\n"
    )
    install_fake(Path(machine["PATH"].split(":")[0]), "sleep", age_the_release_and_raise_the_load)

    result = probe_run(machine, "-w", "30", "my-stack")

    assert result.returncode == LOAD_TIMEOUT_STATUS
    assert "1-minute load" in result.stderr
    assert result.stdout == ""


def test_a_load_that_rose_between_the_first_reading_and_the_turn_releases_nobody(machine: dict[str, str]):
    raise_the_load_then_lock = (
        f"#!/bin/sh\necho '{LOAD_LIMIT} 0 0 1/1 1' > {machine['PROBE_RUN_LOADAVG_FILE']}\n"
        f'exec {shutil.which("flock")} "$@"\n'
    )
    install_fake(Path(machine["PATH"].split(":")[0]), "flock", raise_the_load_then_lock)

    result = probe_run(machine, "-w", "1", "--wait-only")

    assert result.returncode == LOAD_TIMEOUT_STATUS
    assert "1-minute load" in result.stderr
    assert not gate_stamp(machine).exists()


# Stands in for a tool probe-run calls while it holds the lock, and keeps it held.
ANNOUNCES_AND_HANGS = "#!/bin/sh\n: > {announcement}\nexec /bin/sleep 600\n"


def test_a_waiter_killed_while_it_holds_the_lock_holds_nobody_up(real_machine: dict[str, str], tmp_path: Path):
    announcement = tmp_path / "holding"
    hanging = with_system_tool_ahead(real_machine, tmp_path, "touch", ANNOUNCES_AND_HANGS.format(announcement=announcement))
    holder = subprocess.Popen(
        [str(PROBE_RUN), "--wait-only"], env=hanging, stderr=subprocess.PIPE, text=True, start_new_session=True
    )
    try:
        wait_for(announcement.exists, "probe-run to hold the lock")
        while_held = probe_run(real_machine, "-w", "1", "--wait-only")
    finally:
        end_probe_run(holder)

    after_the_kill = probe_run(real_machine, "-w", "1", "--wait-only")

    assert while_held.returncode == LOAD_TIMEOUT_STATUS
    assert "turn" in while_held.stderr
    assert after_the_kill.returncode == 0, after_the_kill.stderr


def test_the_started_command_holds_no_lock(machine: dict[str, str]):
    (Path(machine["PATH"].split(":")[0]) / "timeout").unlink()
    lock = Path(machine["PROBE_RUN_GATE_DIRECTORY"]) / "lock"

    result = probe_run(machine, "flock", "--nonblock", str(lock), "true")

    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize("interrupted", ["the-process-group", "only-the-tool-of-the-check"])
def test_an_interrupt_during_the_turn_check_ends_as_interrupted(
    real_machine: dict[str, str], tmp_path: Path, interrupted: str
):
    announcement = tmp_path / "checking"
    flock = (
        ANNOUNCES_AND_HANGS.format(announcement=announcement)
        if interrupted == "the-process-group"
        else "#!/bin/sh\nkill -INT $$\n"
    )
    probe = subprocess.Popen(
        [str(PROBE_RUN), "--wait-only"],
        env=with_system_tool_ahead(real_machine, tmp_path, "flock", flock),
        stderr=subprocess.PIPE, text=True, start_new_session=True,
    )
    try:
        if interrupted == "the-process-group":
            wait_for(announcement.exists, "probe-run to check for its turn")
            os.killpg(probe.pid, signal.SIGINT)
        _, stderr = probe.communicate(timeout=30)
    finally:
        end_probe_run(probe)

    assert probe.returncode == INTERRUPTED_STATUS, stderr
    assert "interrupted during the wait" in stderr


@pytest.mark.parametrize(
    "broken",
    ["the-directory-cannot-be-made", "the-lock-cannot-be-opened", "the-stamp-cannot-be-written"],
)
def test_ends_with_the_bad_input_status_naming_a_gate_that_cannot_be_used(
    machine: dict[str, str], tmp_path: Path, broken: str
):
    gate = Path(machine["PROBE_RUN_GATE_DIRECTORY"])
    if broken == "the-directory-cannot-be-made":
        gate.write_text("a file where the directory belongs")
    elif broken == "the-lock-cannot-be-opened":
        (gate / "lock").mkdir(parents=True)
    else:
        gate.mkdir()
        gate_stamp(machine).symlink_to(tmp_path / "missing" / "stamp")

    result = probe_run(machine, "my-stack")

    assert result.returncode == BAD_INPUT_STATUS
    assert f"gate {gate}" in result.stderr
    assert "no probe stack was started" in result.stderr
    assert result.stdout == ""


def test_ends_with_the_bad_input_status_when_flock_is_missing(real_machine: dict[str, str], tmp_path: Path):
    bin_directory = tmp_path / "bare-bin"
    bin_directory.mkdir()
    for tool in ("bash", "nproc", "mkdir", "stat", "touch"):
        found = shutil.which(tool)
        assert found is not None
        (bin_directory / tool).symlink_to(found)

    result = probe_run({**real_machine, "PATH": str(bin_directory)}, "--wait-only")

    assert result.returncode == BAD_INPUT_STATUS
    assert "flock" in result.stderr
    assert f"gate {real_machine['PROBE_RUN_GATE_DIRECTORY']}" in result.stderr
