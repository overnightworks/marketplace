"""Run a `PreToolUse` hook that can refuse a tool call or ask the operator: read the event, print the answer `decide` gives."""

from __future__ import annotations

import json
import sys
from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum


class Permission(StrEnum):
    ASK = "ask"
    DENY = "deny"


@dataclass(frozen=True)
class Answer:
    permission: Permission
    reason: str


def run_pre_tool_use(decide: Callable[[dict[str, object]], str | Answer | None]) -> None:
    """Read one event as JSON from stdin and print the host's answer `decide` returns, if any; a bare reason is a deny."""
    decided = decide(json.load(sys.stdin))
    if not decided:
        return
    answer = decided if isinstance(decided, Answer) else Answer(Permission.DENY, decided)
    output = {"hookEventName": "PreToolUse", "permissionDecision": answer.permission, "permissionDecisionReason": answer.reason}
    sys.stdout.write(json.dumps({"hookSpecificOutput": output}))
    sys.stdout.flush()
