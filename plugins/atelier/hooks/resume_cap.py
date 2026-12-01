"""Refuse a resume of a finished subagent whose context is past the cap of HEAD.md, Steps.

The host runs this once per PreToolUse event of `SendMessage` and passes the event as JSON on
stdin. When the recipient is provably a finished subagent of this session and its last context is
over the cap, was compacted or cannot be read, the hook prints a deny with the reason; every other
message passes with no output. The transcript and `meta.json` of a subagent are internal formats of
Claude Code, read defensively: a field the hook cannot read counts as over.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

CONTEXT_LIMIT_TOKENS = 200_000
CONTEXT_USAGE_FIELDS = ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens")
COMPACT_SUBTYPE = "compact_boundary"
AGENT_ID_PATTERN = re.compile(r"[0-9a-f]{8,}")
TURN_CAP_PHRASE = "commit what is green and report"
REFUSAL = (
    "Resume refused: agent {agent} {cause}. The contract allows a resume only within the context limit "
    "(HEAD.md, Steps ('never past a reported lifetime context of 200k tokens (unreported or compacted counts as over)')). "
    "Start a fresh agent with a brief that names the body, the lane tip, the files touched, the findings verbatim "
    "and the commands that proved the step. A turn-cap stop is resumed with a message that opens with "
    f"'{TURN_CAP_PHRASE}'."
)


def last_context_tokens(transcript: Path) -> int | None:
    """Return the size of the last assistant turn's context, or None when it was compacted or cannot be read."""
    context = None
    try:
        for line in transcript.read_text().splitlines():
            entry = json.loads(line)
            if entry.get("subtype") == COMPACT_SUBTYPE:
                return None
            if entry.get("type") == "assistant":
                usage = entry["message"]["usage"]
                context = sum(usage[field] for field in CONTEXT_USAGE_FIELDS)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None
    return context


def is_finished(meta_file: Path) -> bool:
    try:
        return json.loads(meta_file.read_text()).get("finished") is True
    except (OSError, ValueError, AttributeError):
        return False


def refusal_cause(subagents: Path, agent: str) -> str | None:
    """Return why a resume of the finished subagent is refused, or None when it is allowed."""
    context = last_context_tokens(subagents / f"agent-{agent}.jsonl")
    if context is None:
        return "was compacted or reports no readable context size"
    if context > CONTEXT_LIMIT_TOKENS:
        return f"reports a context of {context} tokens"
    return None


def decide(payload: dict[str, object]) -> str | None:
    """Return the refusal for one SendMessage event, or None when it passes."""
    tool_input = payload["tool_input"]
    recipient = str(tool_input.get("to"))
    message = str(tool_input.get("message"))
    if not AGENT_ID_PATTERN.fullmatch(recipient) or message.strip().lower().startswith(TURN_CAP_PHRASE):
        return None
    subagents = Path(payload["transcript_path"]).parent / payload["session_id"] / "subagents"
    if not is_finished(subagents / f"agent-{recipient}.meta.json"):
        return None
    cause = refusal_cause(subagents, recipient)
    return None if cause is None else REFUSAL.format(agent=recipient, cause=cause)


def main() -> None:
    reason = decide(json.load(sys.stdin))
    if reason:
        output = {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}
        sys.stdout.write(json.dumps({"hookSpecificOutput": output}))
        sys.stdout.flush()


if __name__ == "__main__":  # pragma: no cover - process entry point, no logic of its own
    main()
