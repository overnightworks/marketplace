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

from agent_line import read_agent_file, read_line_object


REPO_ROOT = Path(__file__).resolve().parents[1]
AGENTS_DIRECTORY = Path("plugins") / "atelier" / "agents"
WORKFLOWS_DIRECTORY = Path("plugins") / "atelier" / "workflows"
WORKFLOW_LINE_NAME = "atelier-workflow"
WORKFLOW_LINE_PREFIX = f"// {WORKFLOW_LINE_NAME} "
WORKFLOW_LINE_KEYS = frozenset({"starter"})
FORMAT_VERSION = 1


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


@dataclass(frozen=True)
class Role(Member):
    session: bool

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
        except SystemExit as refusal:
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
        raise SystemExit(f"{source} frontmatter name {name!r} differs from its file name.")
    session = agent.line.get("session", False)
    if not isinstance(session, bool):
        raise SystemExit(f"{source} `session` must be a boolean.")
    mandate = agent.line.get("mandate")
    if agent.body and mandate is not None:
        raise SystemExit(f"{source} has a body and a `mandate`; a role has one of them.")
    if not agent.body and mandate is None:
        raise SystemExit(f"{source} has neither a body nor a `mandate`; a role has one of them.")
    if mandate is not None and not (isinstance(mandate, str) and is_file_inside(root, mandate)):
        raise SystemExit(f"{source} `mandate` {mandate!r} is no file inside the repository.")
    return Role(path.stem, source, read_starter(agent.line, source), session)


def read_workflow(path: Path, root: Path) -> Workflow:
    source = path.relative_to(root).as_posix()
    lines = [line for line in path.read_text(encoding="utf-8").splitlines() if line.startswith(WORKFLOW_LINE_PREFIX)]
    if not lines:
        raise SystemExit(f"{source} must include an `{WORKFLOW_LINE_NAME}` comment line.")
    if len(lines) > 1:
        raise SystemExit(f"{source} has more than one `{WORKFLOW_LINE_NAME}` line.")
    line = read_line_object(lines[0][len(WORKFLOW_LINE_PREFIX) :], source, WORKFLOW_LINE_KEYS)
    return Workflow(path.stem, source, read_starter(line, source))


def read_starter(line: dict[str, object], source: str) -> tuple[Reference, ...]:
    starter = line.get("starter")
    if not isinstance(starter, list) or not starter or not all(isinstance(text, str) for text in starter):
        raise SystemExit(f"{source} `starter` must be a non-empty list of references.")
    return tuple(sorted(parse_reference(text, source) for text in starter))


def parse_reference(text: str, source: str) -> Reference:
    kind, separator, name = text.partition(":")
    if kind == ReferenceKind.CUSTOMER and not separator:
        return Reference(ReferenceKind.CUSTOMER, None)
    if kind in NAMED_KINDS and name:
        return Reference(ReferenceKind(kind), name)
    raise SystemExit(f"{source} has the unknown reference {text!r}; use role:<name>, workflow:<name> or customer.")


def dangling_references(members: Iterable[Member], names: dict[ReferenceKind, set[str]]) -> list[str]:
    return [
        f"{member.source} names {reference} as its starter, which has no file."
        for member in members
        for reference in member.starter
        if reference.kind in NAMED_KINDS and reference.name not in names[reference.kind]
    ]


if __name__ == "__main__":  # pragma: no cover - process entry point, no logic of its own
    raise SystemExit(main(sys.argv[1:]))
