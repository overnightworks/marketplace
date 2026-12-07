"""Split the command text of a `Bash` call into its simple commands and find each one's command word.

The parse is `shlex`'s: a heredoc body is dropped, a backtick and a newline separate commands like `;`,
a redirect drops its target, and `;|&()` separate commands. Wrappers like `sudo`, `env` and `xargs`
are skipped to reach the command word.
"""

from __future__ import annotations

import re
import shlex
from pathlib import Path

HEREDOC = re.compile(r"(?<!<)(<<-?\s*(['\"]?)(\w+)\2[^\n]*)\n.*?^[ \t]*\3$", re.DOTALL | re.MULTILINE)
WRAPPER_WORDS = frozenset({"sudo", "env", "nohup", "setsid", "timeout", "xargs", "exec", "command", "time"})
WRAPPER_ARGUMENT = re.compile(r"-.*|\d+[smhd]?|\w+=.*")
SEGMENT_SEPARATORS = frozenset(";|&()")


def segments_of(command: str, commenters: str = "#") -> list[list[str]] | None:
    """Split a command into the word lists of its simple commands, or None when `shlex` cannot parse it.

    `commenters` are the characters `shlex` starts a comment with, which drops the rest of the text; bash
    starts one only at the start of a word, so a caller that must see every command passes none.
    """
    unquoted = HEREDOC.sub(r"\1", command).replace("`", ";").replace("\n", ";")
    lexer = shlex.shlex(unquoted, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    lexer.commenters = commenters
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
