"""Make the operator confirm each batch /pc-tidy's trash script would move, showing every path.

The host runs this once per PreToolUse event of `Bash` and passes the event as JSON on stdin. A
command that names the script's file is answered: `ask`, with the count and every path one per line,
when it is one simple command (after `python3` or as an executable) whose every word after the script
is a literal absolute path; `deny` in any other form, such as an expansion, a glob, a substitution,
a redirect, a nested shell, a second command or text `shlex` cannot parse. Any other call gets no answer.
"""

from __future__ import annotations

from pathlib import Path

from command_words import command_of, segments_of
from pre_tool_use import Answer, Permission, run_pre_tool_use

SCRIPT_NAME = "trash_entries.py"
INTERPRETERS = frozenset({"python3", "python"})
# A character the shell could expand or that could join a second command: the prompt would not show what runs.
SHELL_SPECIAL = frozenset("$`<>*?[]{}~;|&()!\\\n")
QUESTION = "Move these {count} entries of the home to the Trash?"
REFUSAL = (
    f"Trash call refused: call {SCRIPT_NAME} only as one command, `python3 <its path> /absolute/path ...`, "
    "every word after it a literal absolute path, so the permission prompt shows each path that would move."
)


def literal_paths(command: str) -> list[str] | None:
    """Return the paths of a literal call of the trash script, or None when the command is no such call."""
    if set(command) & SHELL_SPECIAL:
        return None
    segments = segments_of(command)
    if segments is None or len(segments) != 1:
        return None
    word, arguments = command_of(segments[0])
    if word in INTERPRETERS and arguments:
        word, arguments = Path(arguments[0]).name, arguments[1:]
    if word != SCRIPT_NAME or not all(argument.startswith("/") for argument in arguments):
        return None
    return arguments


def decide(payload: dict[str, object]) -> Answer | None:
    """Return the answer for one Bash event, or None when it does not name the trash script."""
    command = str(payload["tool_input"].get("command", ""))
    if SCRIPT_NAME not in command:
        return None
    paths = literal_paths(command)
    if paths is None:
        return Answer(Permission.DENY, REFUSAL)
    return Answer(Permission.ASK, "\n".join([QUESTION.format(count=len(paths)), *paths]))


def main() -> None:
    run_pre_tool_use(decide)


if __name__ == "__main__":
    main()
