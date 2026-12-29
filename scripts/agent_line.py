"""Read an agent file: its frontmatter, its `atelier-agent` line (a YAML comment inside the frontmatter) and its body."""

from __future__ import annotations

import json
import sys
from dataclasses import dataclass
from pathlib import Path

# The plugin's hooks directory owns the type of parsed JSON.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "atelier" / "hooks"))
from json_value import Json, JsonObject

type Frontmatter = dict[str, str | list[str]]

AGENT_LINE_PREFIX = "# atelier-agent "
BODY_LINE_PREFIX = "<!-- atelier-agent "
AGENT_LINE_KEYS = frozenset(
    {
        "codex",
        "codex_name",
        "codex_sandbox_mode",
        "codex_nickname_candidates",
        "codex_effort",
        "starter",
        "session",
        "mandate",
        "judge",
        "loads",
        "workflows",
    }
)


class Refusal(Exception):
    """An agent file that cannot be read; the message names the file and the fault."""


@dataclass(frozen=True)
class AgentFile:
    frontmatter: Frontmatter
    line: JsonObject
    body: str


def read_agent_file(path: Path, source: str) -> AgentFile:
    """Return the file's frontmatter, line and body; `source` names the file in every refusal."""
    lines = path.read_text(encoding="utf-8").splitlines()
    if not lines or lines[0] != "---":
        raise Refusal(f"{source} must start with YAML frontmatter.")

    try:
        end = lines.index("---", 1)
    except ValueError:
        raise Refusal(f"{source} is missing closing frontmatter marker.")

    body = "\n".join(lines[end + 1 :]).strip()
    line, frontmatter_lines = take_agent_line(lines[1:end], body, source)
    return AgentFile(parse_simple_yaml(frontmatter_lines, source), line, body)


def parse_simple_yaml(lines: list[str], source: str) -> Frontmatter:
    payload: Frontmatter = {}
    index = 0
    while index < len(lines):
        line = lines[index]
        if not line.strip():
            index += 1
            continue
        if line.startswith("  - "):
            raise Refusal(f"{source} has a list item without a key: {line}")
        if ":" not in line:
            raise Refusal(f"{source} has unsupported frontmatter line: {line}")
        key, raw_value = line.split(":", 1)
        key = key.strip()
        raw_value = raw_value.strip()
        if raw_value:
            payload[key] = parse_scalar(raw_value, source)
            index += 1
            continue
        values: list[str] = []
        index += 1
        while index < len(lines) and lines[index].startswith("  - "):
            values.append(parse_scalar(lines[index][4:].strip(), source))
            index += 1
        payload[key] = values
    return payload


def parse_scalar(value: str, source: str) -> str:
    # A value starting with `"` is a JSON string literal; a leading `'` is not JSON.
    # A value that does not parse refuses instead of raising, so a reader lists every file's refusal.
    if value and value[0] in {'"', "'"}:
        try:
            return json.loads(value)
        except json.JSONDecodeError as error:
            raise Refusal(f"{source} has an invalid frontmatter value {value}: {error}") from error
    return value


def take_agent_line(
    frontmatter_lines: list[str], body: str, source: str
) -> tuple[JsonObject, list[str]]:
    """Return the line's JSON object and the frontmatter lines without it; refuse any other form."""
    line_indexes = [
        index for index, line in enumerate(frontmatter_lines) if line.startswith(AGENT_LINE_PREFIX)
    ]
    in_body = any(line.startswith(BODY_LINE_PREFIX) for line in body.splitlines())
    if line_indexes and in_body:
        raise Refusal(f"{source} has its `atelier-agent` line in the frontmatter and in the body.")
    if in_body:
        raise Refusal(f"{source} has its `atelier-agent` line in the body; it belongs in the frontmatter.")
    if not line_indexes:
        raise Refusal(
            f"{source} must include an `{AGENT_LINE_PREFIX.strip()}` comment line in its frontmatter."
        )
    if len(line_indexes) > 1:
        raise Refusal(f"{source} has more than one `atelier-agent` line in its frontmatter.")

    index = line_indexes[0]
    remaining = frontmatter_lines[:index] + frontmatter_lines[index + 1 :]
    return read_line_object(frontmatter_lines[index][len(AGENT_LINE_PREFIX) :], source, AGENT_LINE_KEYS), remaining


def read_line_object(raw_json: str, source: str, keys: frozenset[str]) -> JsonObject:
    """Return the JSON object of a line; refuse anything else, and any key outside `keys`."""
    try:
        metadata: Json = json.loads(raw_json)
    except json.JSONDecodeError as error:
        raise Refusal(f"{source} has invalid line JSON: {error}") from error
    if not isinstance(metadata, dict):
        raise Refusal(f"{source} line must be a JSON object.")
    unknown = sorted(set(metadata) - keys)
    if unknown:
        raise Refusal(f"{source} line has unknown keys: {', '.join(unknown)}.")
    return metadata
