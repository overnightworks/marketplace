"""Make the operator confirm each batch /pc-tidy's trash script would move, with every path shown.

The host runs this once per PreToolUse event of `Bash` and passes the event as JSON on stdin. A
command whose text contains the script's file name literally is answered: `ask`, with the count
only, when it is one simple command (after `python3` or as an executable) of at most
`MAX_COMMAND_LENGTH` characters whose every word after the script is a literal absolute path, so the
host's own command display above the question shows every path; `deny` for a literal call over that
length, and in any other form, such as an expansion, a glob, a substitution, a redirect, a nested
shell, a second command, a character that is not printable (a carriage return, a newline, a control
or bidi character) or text `shlex` cannot parse. Any other call gets no answer: a spelling of the
name that does not contain it literally (a glob, an escape, quotes or a substitution inside it) and
the script under another name are the tripwire's gap.
"""

from __future__ import annotations

from pathlib import Path

from command_words import command_of, segments_of
from json_value import Json
from pre_tool_use import Answer, Permission, run_pre_tool_use, tool_input_of

SCRIPT_NAME = "trash_entries.py"
PYTHON = "python3"
# A character the shell could expand or that could join a second command: the prompt would not show what runs.
SHELL_SPECIAL = frozenset("$`<>*?[]{}~;|&()!#\\")
# The host shows a command in the permission prompt whole only up to a length (Claude Code 2.1.339 replaces a
# command of about 8,500 characters with "value cannot be shown in full" and shows 3,221 whole); a batch whose
# paths the prompt could not show must not be offered, so a longer call is refused with margin.
MAX_COMMAND_LENGTH = 4000
QUESTION = "Move these {count} entries of the home to the Trash?"
QUESTION_FOR_ONE = "Move this entry of the home to the Trash?"
REFUSAL = (
    f"Trash call refused: call {SCRIPT_NAME} only as one command, `python3 <its path> /absolute/path ...`, "
    "every word after it a literal absolute path, so the permission prompt shows each path that would move."
)
TOO_LONG = (
    f"Trash call refused, nothing moved: the command is longer than {MAX_COMMAND_LENGTH} characters, the most one "
    "confirmation can show with every name. Tell the operator that the list is too long for one confirmation with "
    "every name, that a part moved earlier stays moved if a later one is refused, and ask him for a shorter list. "
    "Never split the list on your own."
)


def invoked(segment: list[str]) -> tuple[str, list[str]]:
    """The file name a simple command runs, after wrappers and `python3`, and the words after it."""
    word, arguments = command_of(segment)
    if word == PYTHON and arguments:
        word, arguments = Path(arguments[0]).name, arguments[1:]
    return word, arguments


def names_script(command: str) -> bool:
    """Whether the command text contains the script's file name literally."""
    return SCRIPT_NAME in command


def literal_paths(command: str) -> list[str] | None:
    """Return the paths of a literal call of the trash script, or None when the command is no such call."""
    # shlex splits words on a carriage return, the shell does not, and a control or bidi character would misdraw the prompt.
    if not command.isprintable() or set(command) & SHELL_SPECIAL:
        return None
    segments = segments_of(command)
    if segments is None or len(segments) != 1:
        return None
    first = Path(segments[0][0]).name
    if first != SCRIPT_NAME and first != PYTHON:
        return None
    word, arguments = invoked(segments[0])
    if word != SCRIPT_NAME or not arguments or not all(argument.startswith("/") for argument in arguments):
        return None
    return arguments


def decide(payload: Json) -> Answer | None:
    """Return the answer for one Bash event, or None when it does not name the trash script."""
    command = str(tool_input_of(payload).get("command", ""))
    if not names_script(command):
        return None
    paths = literal_paths(command)
    if paths is None:
        return Answer(Permission.DENY, REFUSAL)
    if len(command) > MAX_COMMAND_LENGTH:
        return Answer(Permission.DENY, TOO_LONG)
    return Answer(Permission.ASK, QUESTION_FOR_ONE if len(paths) == 1 else QUESTION.format(count=len(paths)))


def main() -> None:
    run_pre_tool_use(decide)


if __name__ == "__main__":
    main()
