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

import json
import os
import re
import shlex
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

from oom_first import PROC_ROOT, session_pid

SIGNAL_OPTION = re.compile(r"-(\d+|(SIG)?[A-Z][A-Z0-9]+)")
KILLALL_SIGNAL_OPTIONS = frozenset({"-s", "--signal"})
PKILL_SIGNAL_OPTIONS = frozenset({"--signal"})
PGREP_VALUE_OPTIONS = frozenset({"-d", "--delimiter"})
PGREP_OUTPUT_OPTION = re.compile(r"-e|--echo|-c|--count")
HEREDOC = re.compile(r"(?<!<)(<<-?\s*(['\"]?)(\w+)\2[^\n]*)\n.*?^[ \t]*\3$", re.DOTALL | re.MULTILINE)
WRAPPER_WORDS = frozenset({"sudo", "env", "nohup", "setsid", "timeout", "xargs", "exec", "command", "time"})
WRAPPER_ARGUMENT = re.compile(r"-.*|\d+[smhd]?|\w+=.*")
KILL_WORD = "kill"
SEGMENT_SEPARATORS = frozenset(";|&()")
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


def segments_of(command: str) -> list[list[str]] | None:
    """Split a command into the word lists of its simple commands, or None when `shlex` cannot parse it."""
    unquoted = HEREDOC.sub(r"\1", command).replace("`", ";").replace("\n", ";")
    lexer = shlex.shlex(unquoted, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    try:
        tokens = list(lexer)
    except ValueError:
        return None
    segments: list[list[str]] = [[]]
    skip_target = False
    for token in tokens:
        if skip_target:
            skip_target = False
        elif set(token) <= set("<>&") and set(token) & set("<>"):
            skip_target = True
            if segments[-1] and segments[-1][-1].isdigit():
                segments[-1].pop()
        elif set(token) <= SEGMENT_SEPARATORS:
            segments.append([])
        else:
            segments[-1].append(token)
    return [segment for segment in segments if segment]


def command_of(segment: list[str]) -> tuple[str, list[str]]:
    """Return the command word of a segment, after wrappers like `sudo` and `xargs`, and its arguments."""
    position = 0
    while position < len(segment) - 1 and (
        segment[position] in WRAPPER_WORDS or position and WRAPPER_ARGUMENT.fullmatch(segment[position])
    ):
        position += 1
    return Path(segment[position]).name, segment[position + 1 :]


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
    result = subprocess.run(["pgrep", *arguments], capture_output=True, text=True, check=False)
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


def decide(payload: dict[str, object]) -> str | None:
    """Return the refusal for one Bash event, or None when it passes."""
    own_session = session_pid(os.environ)
    if own_session is None:
        return None
    foreign = foreign_pids(str(payload["tool_input"].get("command", "")), own_session)
    if not foreign:
        return None
    return REFUSAL.format(processes=", ".join(f"{pid} in {working_directory_of(pid)}" for pid in foreign))


def main() -> None:
    reason = decide(json.load(sys.stdin))
    if reason:
        output = {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}
        sys.stdout.write(json.dumps({"hookSpecificOutput": output}))
        sys.stdout.flush()


if __name__ == "__main__":  # pragma: no cover - process entry point, no logic of its own
    main()
