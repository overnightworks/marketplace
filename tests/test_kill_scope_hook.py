from __future__ import annotations

import os
import subprocess
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from hook_fixtures import fire_hook, permission_answer
from json_value import JsonObject
from script_under_test import HOOKS_DIRECTORY, load_script

kill_scope = load_script("kill_scope", HOOKS_DIRECTORY)

HOOK_SESSION = "424242"
OTHER_SESSION = "424243"
SESSION = "session-one"

REFUSED_FORMS = {
    "pkill by full command line": "pkill -f {marker}",
    "pkill with a numeric signal": "pkill -9 -f {marker}",
    "pkill with a named signal": "pkill -KILL -f {marker}",
    "pkill with signal option and value": "pkill --signal TERM -f {marker}",
    "pkill by name": "pkill -x {marker}",
    "pkill with output redirected": "pkill -f {marker} 2>/dev/null || true",
    "pkill after sudo": "sudo pkill -f {marker}",
    "pkill after timeout": "timeout 5 pkill -f {marker}",
    "pkill after env": "env LC_ALL=C pkill -f {marker}",
    "pkill by path": "/usr/bin/pkill -f {marker}",
    "pkill after a first command": "echo stopping; pkill -f {marker}",
    "killall by name": "killall {marker}",
    "kill fed by pgrep substitution": "kill $(pgrep -f {marker})",
    "kill with a signal fed by pgrep in backticks": "kill -9 `pgrep -f {marker}`",
    "kill fed by pgrep through xargs": "pgrep -f {marker} | xargs kill",
    "kill fed by pgrep with a delimiter": "kill $(pgrep -d , -f {marker})",
    "kill fed by pidof": "kill $(pidof {marker})",
    "kill fed by ps and grep": "ps aux | grep {marker} | grep -v grep | awk '{{print $2}}' | xargs kill -9",
}
PASSED_FORMS = {
    "kill by pid": "kill {pid}",
    "kill with a signal by pid": "kill -9 {pid}",
    "kill by job number": "kill %1",
    "kill probe fed by pgrep": "kill -0 $(pgrep -f {marker})",
    "kill by job number after a pgrep": "pgrep -f {marker}; kill %1",
    "pkill restricted to a session that holds no match": "pkill -s 1 -f {marker}",
    "ps and grep -v alone before kill": "ps aux | grep -v grep | xargs kill",
    "pkill inside a heredoc": "cat > /dev/null <<'EOF'\npkill -f {marker}\nEOF",
    "pgrep alone": "pgrep -f {marker}",
    "ps and grep alone": "ps aux | grep {marker}",
    "the word pkill only searched for": "grep pkill {marker}",
    "the word pkill only echoed": "echo pkill -f {marker}",
    "pkill inside a commit message": "git commit -m 'pkill -f {marker}'",
    "pkill inside a nested shell": "bash -c 'pkill -f {marker}'",
    "a command shlex cannot parse": "pkill -f '{marker}",
    "pkill of a pattern that matches nothing": "pkill -f no-such-process-{marker}",
}


class Marker:
    """A real waiting process under a unique name, started with a chosen `CLAUDE_PID`, killed by pid at teardown."""

    def __init__(self, directory: Path) -> None:
        self.name = f"ks{uuid.uuid4().hex[:10]}"
        self.executable = directory / self.name
        self.executable.write_text("#!/bin/sh\nread waiting\n")
        self.executable.chmod(0o755)
        self.children: list[subprocess.Popen[bytes]] = []

    def start(self, claude_pid: str | None) -> int:
        environment = {name: value for name, value in os.environ.items() if name != "CLAUDE_PID"}
        if claude_pid is not None:
            environment["CLAUDE_PID"] = claude_pid
        child = subprocess.Popen([str(self.executable)], env=environment, stdin=subprocess.PIPE)
        self.children.append(child)
        return child.pid


@pytest.fixture
def marker(tmp_path: Path) -> Iterator[Marker]:
    process_marker = Marker(tmp_path)
    yield process_marker
    for child in process_marker.children:
        child.kill()
        child.wait()
        assert child.stdin is not None
        child.stdin.close()


@pytest.fixture
def bash(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> Callable[[str], JsonObject]:
    monkeypatch.setenv("CLAUDE_PID", HOOK_SESSION)

    def run(command: str) -> JsonObject:
        return fire_hook(
            kill_scope, monkeypatch, capsys, "PreToolUse", SESSION, tool_name="Bash", tool_input={"command": command}
        )

    return run


def denial(output: JsonObject) -> str | None:
    answer = permission_answer(output)
    if answer is None:
        return None
    assert answer[0] == "deny"
    return answer[1]


@pytest.mark.parametrize("template", REFUSED_FORMS.values(), ids=REFUSED_FORMS.keys())
@pytest.mark.parametrize("owner", [OTHER_SESSION, None], ids=["another session", "no session"])
def test_a_pattern_kill_of_a_foreign_process_is_refused_with_its_pid_and_directory(bash: Callable[[str], JsonObject], marker: Marker, template: str, owner: str | None):
    pid = marker.start(owner)

    reason = denial(bash(template.format(marker=marker.name)))

    assert reason is not None
    assert f"{pid} in {Path.cwd()}" in reason


@pytest.mark.parametrize("template", REFUSED_FORMS.values(), ids=REFUSED_FORMS.keys())
def test_a_pattern_kill_of_the_sessions_own_process_passes(bash: Callable[[str], JsonObject], marker: Marker, template: str):
    marker.start(HOOK_SESSION)

    assert bash(template.format(marker=marker.name)) == {}


@pytest.mark.parametrize("template", PASSED_FORMS.values(), ids=PASSED_FORMS.keys())
def test_a_command_outside_the_listed_forms_passes_although_a_foreign_process_matches(bash: Callable[[str], JsonObject], marker: Marker, template: str):
    pid = marker.start(OTHER_SESSION)

    assert bash(template.format(marker=marker.name, pid=pid)) == {}


def test_a_pattern_kill_passes_when_the_hook_itself_has_no_session(bash: Callable[[str], JsonObject], marker: Marker, monkeypatch: pytest.MonkeyPatch):
    marker.start(OTHER_SESSION)
    monkeypatch.delenv("CLAUDE_PID")

    assert bash(f"pkill -f {marker.name}") == {}


@pytest.fixture
def exited_pid(marker: Marker) -> int:
    pid = marker.start(OTHER_SESSION)
    marker.children[0].kill()
    marker.children[0].wait()
    return pid


def test_a_pattern_kill_passes_for_a_process_of_another_user(bash: Callable[[str], JsonObject]):
    init_name = Path("/proc/1/comm").read_text().strip()
    if Path("/proc/1").stat().st_uid == os.getuid():
        pytest.skip("process 1 belongs to the calling user")

    assert bash(f"pkill -u 0 -x {init_name}") == {}


def test_the_environment_of_an_exited_process_is_unreadable(exited_pid: int):
    assert kill_scope.environment_of(exited_pid) is None


def test_the_working_directory_of_an_exited_process_is_unknown(exited_pid: int):
    assert kill_scope.working_directory_of(exited_pid) == "?"
