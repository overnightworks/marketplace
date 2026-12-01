"""Read the `atelier-agent` line of an agent file: a YAML comment inside its frontmatter."""

from __future__ import annotations

import json

AGENT_LINE_PREFIX = "# atelier-agent "
BODY_LINE_PREFIX = "<!-- atelier-agent "
AGENT_LINE_KEYS = frozenset(
    {"codex", "codex_name", "codex_sandbox_mode", "codex_nickname_candidates", "codex_effort"}
)


def take_agent_line(
    frontmatter_lines: list[str], body: str, source: str
) -> tuple[dict[str, object], list[str]]:
    """Return the line's JSON object and the frontmatter lines without it; refuse any other form."""
    line_indexes = [
        index for index, line in enumerate(frontmatter_lines) if line.startswith(AGENT_LINE_PREFIX)
    ]
    in_body = any(line.startswith(BODY_LINE_PREFIX) for line in body.splitlines())
    if line_indexes and in_body:
        raise SystemExit(f"{source} has its `atelier-agent` line in the frontmatter and in the body.")
    if in_body:
        raise SystemExit(f"{source} has its `atelier-agent` line in the body; it belongs in the frontmatter.")
    if not line_indexes:
        raise SystemExit(
            f"{source} must include an `{AGENT_LINE_PREFIX.strip()}` comment line in its frontmatter."
        )
    if len(line_indexes) > 1:
        raise SystemExit(f"{source} has more than one `atelier-agent` line in its frontmatter.")

    index = line_indexes[0]
    remaining = frontmatter_lines[:index] + frontmatter_lines[index + 1 :]
    return _read_agent_line(frontmatter_lines[index][len(AGENT_LINE_PREFIX) :], source), remaining


def _read_agent_line(raw_json: str, source: str) -> dict[str, object]:
    try:
        metadata = json.loads(raw_json)
    except json.JSONDecodeError as error:
        raise SystemExit(f"{source} has invalid agent metadata JSON: {error}") from error
    if not isinstance(metadata, dict):
        raise SystemExit(f"{source} metadata must be a JSON object.")
    unknown = sorted(set(metadata) - AGENT_LINE_KEYS)
    if unknown:
        raise SystemExit(f"{source} metadata has unknown keys: {', '.join(unknown)}.")
    return metadata
