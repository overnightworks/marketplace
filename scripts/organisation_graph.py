#!/usr/bin/env python3
"""Print the organisation the agent files and workflow files declare, or refuse it.

The role files and the workflow files are the organisation's source; this is its only view.
The format is scripts/organisation.schema.json.
"""
# ruff: noqa: T201 - the reader's one job is to print the graph on stdout or its refusals on stderr

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

from agent_line import AgentFile, Refusal, read_agent_file, read_line_object
from install_marketplace import CONTRACT


REPO_ROOT = Path(__file__).resolve().parents[1]
PLUGIN_DIRECTORY = Path("plugins") / "atelier"
AGENTS_DIRECTORY = PLUGIN_DIRECTORY / "agents"
WORKFLOWS_DIRECTORY = PLUGIN_DIRECTORY / "workflows"
MANIFEST = PLUGIN_DIRECTORY / ".claude-plugin" / "plugin.json"
SETTINGS = Path(".claude") / "settings.json"
WORKFLOW_LINE_NAME = "atelier-workflow"
WORKFLOW_LINE_PREFIX = f"// {WORKFLOW_LINE_NAME} "
WORKFLOW_LINE_KEYS = frozenset({"starter"})
FORMAT_VERSION = 1
DEFAULT_LOAD = CONTRACT.relative_to(REPO_ROOT).as_posix()
CONTRACT_DIRECTORY = CONTRACT.parent.relative_to(REPO_ROOT)
WORKFLOW_TOOL = "Workflow"
OMIT_CLAUDE_MD = "omitClaudeMd"


class ReferenceKind(StrEnum):
    ROLE = "role"
    WORKFLOW = "workflow"
    CUSTOMER = "customer"


NAMED_KINDS = frozenset({ReferenceKind.ROLE, ReferenceKind.WORKFLOW})


@dataclass(frozen=True, order=True)
class Reference:
    kind: ReferenceKind
    name: str | None

    def __str__(self) -> str:
        return self.kind.value if self.name is None else f"{self.kind.value}:{self.name}"

    def as_json(self) -> dict[str, str]:
        return {"kind": self.kind.value} if self.name is None else {"kind": self.kind.value, "name": self.name}


@dataclass(frozen=True)
class Member:
    """A role or a workflow: what starts it, and the file that says so."""

    name: str
    source: str
    starter: tuple[Reference, ...]

    def named_references(self) -> dict[str, tuple[Reference, ...]]:
        return {"starter": self.starter}


@dataclass(frozen=True)
class Role(Member):
    session: bool
    judge: tuple[Reference, ...]
    workflows: tuple[Reference, ...]
    holds_workflow_tool: bool

    def named_references(self) -> dict[str, tuple[Reference, ...]]:
        return {**super().named_references(), "judge": self.judge, "workflows": self.workflows}

    def as_json(self) -> dict[str, object]:
        return {
            "name": self.name,
            "session": self.session,
            "starter": [reference.as_json() for reference in self.starter],
        }


@dataclass(frozen=True)
class Workflow(Member):
    def as_json(self) -> dict[str, object]:
        return {"name": self.name, "starter": [reference.as_json() for reference in self.starter]}


def main(argv: list[str]) -> int:
    root = parse_args(argv).root
    role_paths = sorted((root / AGENTS_DIRECTORY).glob("*.md"))
    workflow_paths = sorted((root / WORKFLOWS_DIRECTORY).glob("*.js"))
    refusals = [] if role_paths else [f"{AGENTS_DIRECTORY.as_posix()} holds no agent file."]
    roles = read_files(role_paths, read_role, root, refusals)
    workflows = read_files(workflow_paths, read_workflow, root, refusals)
    names = {
        ReferenceKind.ROLE: {path.stem for path in role_paths},
        ReferenceKind.WORKFLOW: {path.stem for path in workflow_paths},
    }
    refusals.extend(dangling_references([*roles, *workflows], names))
    refusals.extend(workflow_refusals(roles, workflows))
    refusals.extend(settings_refusals(root, roles))

    if refusals:
        for refusal in refusals:
            print(refusal, file=sys.stderr)
        return 1
    graph = {
        "version": FORMAT_VERSION,
        "roles": [role.as_json() for role in roles],
        "workflows": [workflow.as_json() for workflow in workflows],
    }
    print(json.dumps(graph, indent=2))
    return 0


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", type=Path, default=REPO_ROOT, help="The repository to read; defaults to this one.")
    return parser.parse_args(argv)


def read_files[Item](
    paths: Iterable[Path], read: Callable[[Path, Path], Item], root: Path, refusals: list[str]
) -> list[Item]:
    items = []
    for path in paths:
        try:
            items.append(read(path, root))
        except Refusal as refusal:
            refusals.append(str(refusal))
    return items


def is_file_inside(root: Path, relative_path: str) -> bool:
    path = (root / relative_path).resolve()
    return path.is_file() and path.is_relative_to(root.resolve())


def read_role(path: Path, root: Path) -> Role:
    source = path.relative_to(root).as_posix()
    agent = read_agent_file(path, source)
    name = agent.frontmatter.get("name")
    if name != path.stem:
        raise Refusal(f"{source} frontmatter name {name!r} differs from its file name.")
    session = agent.line.get("session", False)
    if not isinstance(session, bool):
        raise Refusal(f"{source} `session` must be a boolean.")
    mandate = agent.line.get("mandate")
    if agent.body and mandate is not None:
        raise Refusal(f"{source} has a body and a `mandate`; a role has one of them.")
    if not agent.body and mandate is None:
        raise Refusal(f"{source} has neither a body nor a `mandate`; a role has one of them.")
    if mandate is not None and not (isinstance(mandate, str) and is_file_inside(root, mandate)):
        raise Refusal(f"{source} `mandate` {mandate!r} is no file inside the repository.")
    judge = read_references(agent.line, "judge", source)
    if Reference(ReferenceKind.ROLE, path.stem) in judge:
        raise Refusal(f"{source} judges itself; its `judge` must name another reference.")
    workflows = read_references(agent.line, "workflows", source, allow_empty=True)
    for reference in workflows:
        if reference.kind != ReferenceKind.WORKFLOW:
            raise Refusal(f"{source} `workflows` entry {reference} is no workflow:<name> reference.")
    read_loads(agent, session, root, source)
    tools = agent.frontmatter.get("tools")
    holds_workflow_tool = tools is None or WORKFLOW_TOOL in tools
    return Role(
        path.stem,
        source,
        read_references(agent.line, "starter", source),
        session,
        judge,
        workflows,
        holds_workflow_tool,
    )


def read_loads(agent: AgentFile, session: bool, root: Path, source: str) -> None:
    """Refuse a `loads` list that is no file under the contract directory or disagrees with the role's kind."""
    loads = agent.line.get("loads")
    if not isinstance(loads, list) or not all(isinstance(text, str) for text in loads):
        raise Refusal(f"{source} `loads` must be a list of paths.")
    for text in loads:
        if not (root / text).resolve().is_relative_to((root / CONTRACT_DIRECTORY).resolve()):
            raise Refusal(f"{source} `loads` entry {text!r} is outside {CONTRACT_DIRECTORY.as_posix()}/.")
        if not is_file_inside(root, text):
            raise Refusal(f"{source} `loads` entry {text!r} is no file inside the repository.")
    omit = agent.frontmatter.get(OMIT_CLAUDE_MD)
    if session and (omit is not None or DEFAULT_LOAD not in loads):
        raise Refusal(f"{source} is a session role: no {OMIT_CLAUDE_MD}, and its `loads` holds {DEFAULT_LOAD}.")
    if not session and (omit not in (None, "true") or set(loads) - {DEFAULT_LOAD} or bool(loads) == (omit == "true")):
        raise Refusal(
            f"{source} is a helper: its `loads` is {DEFAULT_LOAD} alone, "
            f"or empty exactly when it sets {OMIT_CLAUDE_MD}: true."
        )


def read_workflow(path: Path, root: Path) -> Workflow:
    source = path.relative_to(root).as_posix()
    lines = [line for line in path.read_text(encoding="utf-8").splitlines() if line.startswith(WORKFLOW_LINE_PREFIX)]
    if not lines:
        raise Refusal(f"{source} must include an `{WORKFLOW_LINE_NAME}` comment line.")
    if len(lines) > 1:
        raise Refusal(f"{source} has more than one `{WORKFLOW_LINE_NAME}` line.")
    line = read_line_object(lines[0][len(WORKFLOW_LINE_PREFIX) :], source, WORKFLOW_LINE_KEYS)
    return Workflow(path.stem, source, read_references(line, "starter", source))


def read_references(
    line: dict[str, object], key: str, source: str, *, allow_empty: bool = False
) -> tuple[Reference, ...]:
    texts = line.get(key)
    if not isinstance(texts, list) or not (texts or allow_empty) or not all(isinstance(text, str) for text in texts):
        raise Refusal(f"{source} `{key}` must be a {'' if allow_empty else 'non-empty '}list of references.")
    return tuple(sorted(parse_reference(text, source) for text in texts))


def parse_reference(text: str, source: str) -> Reference:
    kind, separator, name = text.partition(":")
    if kind == ReferenceKind.CUSTOMER and not separator:
        return Reference(ReferenceKind.CUSTOMER, None)
    if kind in NAMED_KINDS and name:
        return Reference(ReferenceKind(kind), name)
    raise Refusal(f"{source} has the unknown reference {text!r}; use role:<name>, workflow:<name> or customer.")


def dangling_references(members: Iterable[Member], names: dict[ReferenceKind, set[str]]) -> list[str]:
    return [
        f"{member.source} names {reference} as its {label}, which has no file."
        for member in members
        for label, references in member.named_references().items()
        for reference in references
        if reference.kind in NAMED_KINDS and reference.name not in names[reference.kind]
    ]


def workflow_refusals(roles: list[Role], workflows: list[Workflow]) -> list[str]:
    """Refuse a role whose `workflows` differ from the workflows naming it, and a starter that cannot start one."""
    refusals = []
    for role in roles:
        starting = tuple(
            sorted(
                Reference(ReferenceKind.WORKFLOW, workflow.name)
                for workflow in workflows
                if Reference(ReferenceKind.ROLE, role.name) in workflow.starter
            )
        )
        if starting != role.workflows:
            refusals.append(
                f"{role.source} `workflows` differs from the workflows that name it as starter: "
                f"it lists {list(map(str, role.workflows))}, they are {list(map(str, starting))}."
            )
        if starting and not role.holds_workflow_tool:
            started = ", ".join(map(str, starting))
            refusals.append(f"{role.source} lists no `{WORKFLOW_TOOL}` tool but starts {started}.")
    return refusals


def settings_refusals(root: Path, roles: list[Role]) -> list[str]:
    """Refuse an `agent` in the project settings that names no session role of this tree's plugin."""
    try:
        check_settings_agent(root, roles)
    except Refusal as refusal:
        return [str(refusal)]
    return []


def check_settings_agent(root: Path, roles: list[Role]) -> None:
    if not (root / SETTINGS).is_file():
        return
    agent = read_json_object(root, SETTINGS).get("agent")
    if agent is None:
        return
    plugin = read_json_object(root, MANIFEST).get("name")
    if not (isinstance(plugin, str) and plugin):
        raise Refusal(f"{MANIFEST.as_posix()} names no plugin, so `agent` in {SETTINGS.as_posix()} cannot resolve.")
    session_agents = {f"{plugin}:{role.name}" for role in roles if role.session}
    if not isinstance(agent, str) or agent not in session_agents:
        raise Refusal(
            f"{SETTINGS.as_posix()} `agent` {agent!r} is no <plugin>:<role> of a session role; "
            f"use one of {sorted(session_agents)}."
        )


def read_json_object(root: Path, relative_path: Path) -> dict[str, object]:
    source = relative_path.as_posix()
    try:
        value = json.loads((root / relative_path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise Refusal(f"{source} cannot be read as JSON: {error}.") from error
    if not isinstance(value, dict):
        raise Refusal(f"{source} must hold a JSON object.")
    return value


if __name__ == "__main__":  # pragma: no cover - process entry point, no logic of its own
    raise SystemExit(main(sys.argv[1:]))
