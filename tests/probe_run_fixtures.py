from __future__ import annotations

import contextlib
import os
import signal
import socket
import subprocess
import time
from pathlib import Path

from hook_fixtures import install_fake

PROBE_RUN = Path(__file__).resolve().parents[1] / "scripts" / "probe_run.sh"
SHORT_KILL_AFTER, SHORT_CAP = "2", "20"
INTERRUPTED_STATUS = 130


def free_port() -> int:
    with socket.create_server(("127.0.0.1", 0)) as holder:
        return holder.getsockname()[1]


def live_session_members(session: int) -> list[int]:
    listing = subprocess.run(
        ["ps", "-s", str(session), "-o", "pid=,stat="], capture_output=True, text=True, check=False
    )
    members = (line.split() for line in listing.stdout.splitlines())
    return [int(pid) for pid, status in members if not status.startswith("Z")]


class Stack:
    """A command under the system timeout that announces itself and may tear down."""

    def __init__(self, tmp_path: Path, script: str) -> None:
        self.ready, self.torn_down = tmp_path / "ready", tmp_path / "torn-down"
        self.terms = tmp_path / "terms"
        self.script = tmp_path / "stack.sh"
        self.script.write_text(script.format(ready=self.ready, torn_down=self.torn_down, terms=self.terms))
        self.script.chmod(0o755)

    def wait_until_ready(self) -> None:
        wait_for(self.ready.exists)


def wait_for(condition, seconds: float = 20) -> None:
    deadline = time.monotonic() + seconds
    while not condition() and time.monotonic() < deadline:
        time.sleep(0.05)


def start_stack_under_probe_run(
    real_machine: dict[str, str], stack: Stack, *times: str, forwarded_ports: tuple[int, ...] = ()
) -> subprocess.Popen[str]:
    """Starts probe-run as the leader of its own session, so that ending it ends every process it owns."""
    forwarding = [argument for port in forwarded_ports for argument in ("-p", str(port))]
    probe = subprocess.Popen(
        [str(PROBE_RUN), "-k", *(times or (SHORT_KILL_AFTER, SHORT_CAP)), *forwarding, "--", str(stack.script)],
        env=real_machine, text=True, stderr=subprocess.PIPE, start_new_session=True,
    )
    try:
        stack.wait_until_ready()
    except BaseException:
        end_probe_run(probe)
        raise
    return probe


def end_probe_run(probe: subprocess.Popen[str]) -> None:
    """Kills every process of probe-run's session and reaps it.

    timeout and the stack run in a process group of their own, so only the session reaches them.
    """
    with contextlib.suppress(ProcessLookupError):
        os.killpg(probe.pid, signal.SIGKILL)
    for member in live_session_members(probe.pid):
        with contextlib.suppress(ProcessLookupError):
            os.kill(member, signal.SIGKILL)
    probe.communicate(timeout=30)


def with_system_tool_ahead(real_machine: dict[str, str], tmp_path: Path, name: str, script: str) -> dict[str, str]:
    bin_directory = tmp_path / "bin"
    bin_directory.mkdir()
    install_fake(bin_directory, name, script)
    return {**real_machine, "PATH": f"{bin_directory}:{real_machine['PATH']}"}


def in_own_process_group(script: str) -> str:
    """The real timeout leaves the process group it was started in, so a TERM to probe-run's group
    never reaches it; the script given does the same before it runs."""
    shebang, body = script.split("\n", 1)
    relaunch = (
        '[ -n "$IN_OWN_GROUP" ] || IN_OWN_GROUP=1 exec python3 -c '
        "'import os, sys; os.setpgid(0, 0); os.execv(sys.argv[1], sys.argv[1:])' \"$0\" \"$@\"\n"
    )
    return f"{shebang}\n{relaunch}{body}"
