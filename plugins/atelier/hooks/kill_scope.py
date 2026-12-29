"""Refuse a kill by name or pattern that would reach a process of another session.

The host runs this once per PreToolUse event of `Bash` and passes the event as JSON on stdin. The
command is tokenised with `shlex`; a word in command position that kills by pattern (the `KILL_FORMS`
table; a `kill -0` probe and a `kill %n` are no pattern kill) is turned into the `pgrep` call that
selects the same processes. A selected process of the calling user is the session's own when its
environment holds the `CLAUDE_PID` of the hook; one with another or no `CLAUDE_PID` makes the hook
print a deny naming it. A command the hook cannot parse, a nested `bash -c` and a process whose
environment cannot be read pass.
"""

from __future__ import annotations

import os
import re
from collections.abc import Callable

import child_process
from command_words import command_of, segments_of
from json_value import Json
from oom_first import PROC_ROOT, session_pid
from pre_tool_use import run_pre_tool_use, tool_input_of

SIGNAL_OPTION = re.compile(r"-(\d+|(SIG)?[A-Z][A-Z0-9]+)")
KILLALL_SIGNAL_OPTIONS = frozenset({"-s", "--signal"})
PKILL_SIGNAL_OPTIONS = frozenset({"--signal"})
PGREP_VALUE_OPTIONS = frozenset({"-d", "--delimiter"})
PGREP_OUTPUT_OPTION = re.compile(r"-e|--echo|-c|--count")
KILL_WORD = "kill"
REFUSAL = (
    "Kill refused: this command kills by name or pattern and would reach processes of another session "
    "(or of none): {processes}. Stop only what you started, by the pid you kept (`kill <pid>`)."
)


def without_options(arguments: list[str], with_value: frozenset[str], bare: re.Pattern[str]) -> list[str]:
    """Return the arguments without the options that take a value and the bare options that match `bare`."""
    kept: list[str] = []
    skip_value = False
    for argument in arguments:
        if skip_value:
            skip_value = False
        elif argument in with_value:
            skip_value = True
        elif not bare.fullmatch(argument):
            kept.append(argument)
    return kept


def names_only(arguments: list[str]) -> list[list[str]]:
    """Return one exact-name `pgrep` call for each process name among the arguments."""
    names = without_options(arguments, KILLALL_SIGNAL_OPTIONS, SIGNAL_OPTION)
    return [["-x", name] for name in names if not name.startswith("-")]


def pattern_of_grep(arguments: list[str]) -> list[list[str]]:
    """Return the full-command-line `pgrep` call for a `grep` that filters `ps` output.

    A `grep -v` selects nothing.
    """
    if "-v" in arguments:
        return []
    return [["-f", argument] for argument in arguments if not argument.startswith("-")][:1]


# The command word of a segment -> the `pgrep` argument lists that select what it would kill.
# `selects_alone` forms kill themselves; the others select pids a `kill` word of the same command consumes.
KILL_FORMS: dict[str, tuple[bool, Callable[[list[str]], list[list[str]]]]] = {
    "pkill": (True, lambda arguments: [without_options(arguments, PKILL_SIGNAL_OPTIONS, SIGNAL_OPTION)]),
    "killall": (True, names_only),
    "pgrep": (False, lambda arguments: [without_options(arguments, PGREP_VALUE_OPTIONS, PGREP_OUTPUT_OPTION)]),
    "pidof": (False, lambda arguments: [["-x", name] for name in arguments if not name.startswith("-")]),
}


def is_no_pattern_kill(arguments: list[str]) -> bool:
    """Return whether a `kill` is a `-0` probe or stops a job (`%n`), which consume no pid list."""
    return "-0" in arguments or any(argument.startswith("%") for argument in arguments)


def selections_of(command: str) -> list[list[str]]:
    """Return the `pgrep` argument lists that select the processes this command would kill by pattern."""
    segments = segments_of(command)
    if segments is None:
        return []
    commands = [command_of(segment) for segment in segments]
    kills = any(word == KILL_WORD and not is_no_pattern_kill(arguments) for word, arguments in commands)
    selections: list[list[str]] = []
    for index, (word, arguments) in enumerate(commands):
        if word in KILL_FORMS and (KILL_FORMS[word][0] or kills):
            selections += KILL_FORMS[word][1](arguments)
        elif word == "grep" and kills and index and commands[index - 1][0] == "ps":
            selections += pattern_of_grep(arguments)
    return selections


def matched_pids(arguments: list[str]) -> list[int]:
    result = child_process.run(["pgrep", *arguments])
    return [int(line) for line in result.stdout.split() if line.isdecimal()]


def environment_of(pid: int) -> dict[str, str] | None:
    """Return the environment of a process of the calling user, or None when it is another user's or unreadable."""
    try:
        if (PROC_ROOT / str(pid)).stat().st_uid != os.getuid():
            return None
        raw = (PROC_ROOT / str(pid) / "environ").read_bytes()
    except OSError:
        return None
    pairs = (entry.decode(errors="replace").partition("=") for entry in raw.split(b"\0") if entry)
    return {name: value for name, _, value in pairs}


def working_directory_of(pid: int) -> str:
    try:
        return os.readlink(PROC_ROOT / str(pid) / "cwd")
    except OSError:
        return "?"


def foreign_pids(command: str, own_session: int) -> list[int]:
    """Return the pids of calling-user processes the command would kill that belong to another session or none."""
    foreign: set[int] = set()
    for arguments in selections_of(command):
        for pid in matched_pids(arguments):
            environment = environment_of(pid)
            if pid != os.getpid() and environment is not None and session_pid(environment) != own_session:
                foreign.add(pid)
    return sorted(foreign)


def decide(payload: Json) -> str | None:
    """Return the refusal for one Bash event, or None when it passes."""
    own_session = session_pid(os.environ)
    if own_session is None:
        return None
    foreign = foreign_pids(str(tool_input_of(payload).get("command", "")), own_session)
    if not foreign:
        return None
    return REFUSAL.format(processes=", ".join(f"{pid} in {working_directory_of(pid)}" for pid in foreign))


def main() -> None:
    run_pre_tool_use(decide)


if __name__ == "__main__":
    main()
