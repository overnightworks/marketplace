"""Run a `PreToolUse` hook that can refuse a tool call: read the event, print a deny when `decide` gives a reason."""

from __future__ import annotations

import json
import sys
from collections.abc import Callable


def run_pre_tool_use(decide: Callable[[dict[str, object]], str | None]) -> None:
    """Read one event as JSON from stdin and print the host's deny with the reason `decide` returns, if any."""
    reason = decide(json.load(sys.stdin))
    if reason:
        output = {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}
        sys.stdout.write(json.dumps({"hookSpecificOutput": output}))
        sys.stdout.flush()
