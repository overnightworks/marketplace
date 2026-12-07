"""Make the operator confirm each batch /pc-tidy's trash script would move, showing every path.

The host runs this once per PreToolUse event of `Bash` and passes the event as JSON on stdin. A
command that names the script's file, literally or as a glob, brace or expansion form of it, is
answered: `ask`, with the count and every path one per line, when it is one simple command (after
`python3` or as an executable) whose every word after the script is a literal absolute path; `deny`
in any other form, such as an expansion, a glob, a substitution, a redirect, a nested shell, a second
command or text `shlex` cannot parse. Any other call gets no answer.
"""

from __future__ import annotations

import re
from fnmatch import fnmatchcase
from pathlib import Path

from command_words import command_of, segments_of
from pre_tool_use import Answer, Permission, run_pre_tool_use

SCRIPT_NAME = "trash_entries.py"
PYTHON = re.compile(r"python[\d.]*")
ASSIGNMENT = re.compile(r"\w+=.*")
# Python options that take their value as the next word.
VALUE_OPTIONS = frozenset({"-W", "-X"})
# What the shell may expand inside a word, taken as any characters: `${...}`, `$name`, `$'...'` and `{a,b}`.
EXPANSION = re.compile(r"\$\{[^}]*\}|\$[\w\\]*|\{[^{}]*\}")
# A character the shell could expand or that could join a second command: the prompt would not show what runs.
SHELL_SPECIAL = frozenset("$`<>*?[]{}~;|&()!#\\\n")
QUESTION = "Move these {count} entries of the home to the Trash?"
REFUSAL = (
    f"Trash call refused: call {SCRIPT_NAME} only as one command, `python3 <its path> /absolute/path ...`, "
    "every word after it a literal absolute path, so the permission prompt shows each path that would move."
)


def invoked(segment: list[str]) -> tuple[str, list[str]]:
    """The file name a simple command runs, after wrappers and `python3`, and the words after it."""
    word, arguments = command_of(segment)
    if PYTHON.fullmatch(word) and arguments:
        word, arguments = Path(arguments[0]).name, arguments[1:]
    return word, arguments


def script_file_of(arguments: list[str]) -> str | None:
    """The word `python` runs as its script: the first one that is no option, after `--` whatever follows."""
    words = iter(arguments)
    for word in words:
        if word == "--":
            return next(words, None)
        if word in VALUE_OPTIONS:
            next(words, None)
        elif not word.startswith("-"):
            return word
    return None


def spells_script(word: str) -> bool:
    """Whether the shell could expand this word to the script's file: a glob, a brace or an expansion in its name."""
    pattern = EXPANSION.sub("*", Path(word).name)
    return bool(pattern.strip("*?")) and fnmatchcase(SCRIPT_NAME, pattern)


def runs_script(segment: list[str]) -> bool:
    """Whether a simple command could run the script, as its command word or as the file `python` runs."""
    while segment and ASSIGNMENT.fullmatch(segment[0]):
        segment = segment[1:]
    if not segment:
        return False
    word, arguments = command_of(segment)
    file = script_file_of(arguments) if PYTHON.fullmatch(word) else word
    return file is not None and spells_script(file)


def names_script(command: str) -> bool:
    """Whether the command text names the script: literally, or in a form the shell expands to its file."""
    segments = segments_of(command, commenters="") or [command.split()]
    return SCRIPT_NAME in command or any(runs_script(segment) for segment in segments)


def literal_paths(command: str) -> list[str] | None:
    """Return the paths of a literal call of the trash script, or None when the command is no such call."""
    if set(command) & SHELL_SPECIAL:
        return None
    segments = segments_of(command)
    if segments is None or len(segments) != 1:
        return None
    first = Path(segments[0][0]).name
    if first != SCRIPT_NAME and not PYTHON.fullmatch(first):
        return None
    word, arguments = invoked(segments[0])
    if word != SCRIPT_NAME or not arguments or not all(argument.startswith("/") for argument in arguments):
        return None
    return arguments


def decide(payload: dict[str, object]) -> Answer | None:
    """Return the answer for one Bash event, or None when it does not name the trash script."""
    command = str(payload["tool_input"].get("command", ""))
    if not names_script(command):
        return None
    paths = literal_paths(command)
    if paths is None:
        return Answer(Permission.DENY, REFUSAL)
    return Answer(Permission.ASK, "\n".join([QUESTION.format(count=len(paths)), *paths]))


def main() -> None:
    run_pre_tool_use(decide)


if __name__ == "__main__":
    main()
