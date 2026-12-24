#!/usr/bin/env python3
"""Print the organisation the agent files and workflow files declare, or refuse it.

The role files and the workflow files are the organisation's source; this is its only view.
The format is scripts/organisation.schema.json.
"""
# ruff: noqa: T201 - the reader's one job is to print the graph on stdout or its refusals on stderr

from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

from agent_line import AgentFile, Refusal, read_agent_file, read_line_object
from install_marketplace import CONTRACT, InstallError, read_json_object as read_install_json_object


REPO_ROOT = Path(__file__).resolve().parents[1]
PLUGIN_DIRECTORY = Path("plugins") / "atelier"
AGENTS_DIRECTORY = PLUGIN_DIRECTORY / "agents"
WORKFLOWS_DIRECTORY = PLUGIN_DIRECTORY / "workflows"
MANIFEST = PLUGIN_DIRECTORY / ".claude-plugin" / "plugin.json"
MCP_SERVERS = PLUGIN_DIRECTORY / ".mcp.json"
SETTINGS = Path(".claude") / "settings.json"
WORKFLOW_LINE_NAME = "atelier-workflow"
WORKFLOW_LINE_PREFIX = f"// {WORKFLOW_LINE_NAME} "
WORKFLOW_LINE_KEYS = frozenset({"starter"})
FORMAT_VERSION = 1
DEFAULT_LOAD = CONTRACT.relative_to(REPO_ROOT).as_posix()
CONTRACT_DIRECTORY = CONTRACT.parent.relative_to(REPO_ROOT)
WORKFLOW_TOOL = "Workflow"
OMIT_CLAUDE_MD = "omitClaudeMd"
HOST_TOOL_NAME_UNSAFE = re.compile(r"[^A-Za-z0-9_-]")
AGENT_TYPE = re.compile(r"""\bagentType\b(?:\s*:\s*(['"])(?P<literal>[^'"\n]*)\1(?=\s*[,}]))?""")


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
    tools: tuple[str, ...] | None
    disallowed_tools: tuple[str, ...] | None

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
    agent_types: tuple[str, ...]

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
    refusals.extend(workflow_start_refusals(root, roles, workflows, names[ReferenceKind.ROLE]))
    refusals.extend(settings_refusals(root, roles))
    refusals.extend(server_tool_refusals(root, roles))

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
    return Role(
        path.stem,
        source,
        read_references(agent.line, "starter", source),
        session,
        judge,
        workflows,
        read_tool_list(agent, "tools", source),
        read_tool_list(agent, "disallowedTools", source),
    )


def read_tool_list(agent: AgentFile, key: str, source: str) -> tuple[str, ...] | None:
    names = agent.frontmatter.get(key)
    if names is None:
        return None
    if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
        raise Refusal(f"{source} `{key}` must be a list of tool names.")
    return tuple(names)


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
    script = path.read_text(encoding="utf-8")
    lines = [line for line in script.splitlines() if line.startswith(WORKFLOW_LINE_PREFIX)]
    if not lines:
        raise Refusal(f"{source} must include an `{WORKFLOW_LINE_NAME}` comment line.")
    if len(lines) > 1:
        raise Refusal(f"{source} has more than one `{WORKFLOW_LINE_NAME}` line.")
    line = read_line_object(lines[0][len(WORKFLOW_LINE_PREFIX) :], source, WORKFLOW_LINE_KEYS)
    starter = read_references(line, "starter", source)
    return Workflow(path.stem, source, starter, read_agent_types(script, source))


def read_agent_types(script: str, source: str) -> tuple[str, ...]:
    """Every `agentType` of a workflow script; each must be a string literal, or the check could not see it."""
    agent_types = []
    for match in AGENT_TYPE.finditer(script):
        literal = match["literal"]
        if literal is None:
            raise Refusal(f"{source} has an `agentType` that is no string literal.")
        agent_types.append(literal)
    return tuple(agent_types)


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


def workflow_references(names: Iterable[str]) -> tuple[Reference, ...]:
    return tuple(sorted(Reference(ReferenceKind.WORKFLOW, name) for name in names))


def workflow_refusals(roles: list[Role], workflows: list[Workflow]) -> list[str]:
    """Refuse a role whose `workflows` differ from the workflows naming it, and a starter that cannot start one."""
    refusals = []
    for role in roles:
        starting = workflow_references(
            workflow.name for workflow in workflows if Reference(ReferenceKind.ROLE, role.name) in workflow.starter
        )
        if starting != role.workflows:
            refusals.append(
                f"{role.source} `workflows` differs from the workflows that name it as starter: "
                f"it lists {list(map(str, role.workflows))}, they are {list(map(str, starting))}."
            )
        if starting and not (role.tools is None or WORKFLOW_TOOL in role.tools):
            started = ", ".join(map(str, starting))
            refusals.append(f"{role.source} lists no `{WORKFLOW_TOOL}` tool but starts {started}.")
    return refusals


def workflow_start_refusals(
    root: Path, roles: list[Role], workflows: list[Workflow], role_names: set[str]
) -> list[str]:
    """Refuse a started role without a file, and a `starter` that differs from the workflows starting the role."""
    try:
        plugin = read_plugin_name(root, "the `agentType` of a workflow cannot resolve")
    except Refusal as refusal:
        return [str(refusal)]
    prefix = f"{plugin}:"
    started = {
        workflow.name: {text.removeprefix(prefix) for text in workflow.agent_types if text.startswith(prefix)}
        for workflow in workflows
    }
    refusals = [
        f"{workflow.source} starts {prefix}{name}, which has no file."
        for workflow in workflows
        for name in sorted(started[workflow.name] - role_names)
    ]
    for role in roles:
        named = tuple(
            reference
            for reference in role.starter
            if reference.kind == ReferenceKind.WORKFLOW and reference.name in started
        )
        starting = workflow_references(name for name, names in started.items() if role.name in names)
        if named != starting:
            refusals.append(
                f"{role.source} `starter` differs from the workflows that start it: "
                f"it names {list(map(str, named))}, they are {list(map(str, starting))}."
            )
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
    plugin = read_plugin_name(root, f"`agent` in {SETTINGS.as_posix()} cannot resolve")
    session_agents = {f"{plugin}:{role.name}" for role in roles if role.session}
    if not isinstance(agent, str) or agent not in session_agents:
        raise Refusal(
            f"{SETTINGS.as_posix()} `agent` {agent!r} is no <plugin>:<role> of a session role; "
            f"use one of {sorted(session_agents)}."
        )


def read_plugin_name(root: Path, consequence: str) -> str:
    plugin = read_json_object(root, MANIFEST).get("name")
    if not (isinstance(plugin, str) and plugin):
        raise Refusal(f"{MANIFEST.as_posix()} names no plugin, so {consequence}.")
    return plugin


def server_tool_refusals(root: Path, roles: list[Role]) -> list[str]:
    """Refuse a helper naming a tool of a plugin server and a session role naming one by wildcard."""
    try:
        prefixes = server_tool_prefixes(root)
    except Refusal as refusal:
        return [str(refusal)]
    return [
        f"{role.source} `{key}` entry {name!r} names the plugin's server {prefix!r}; "
        "a helper names none of its tools, a session role names it only tool by tool."
        for role in roles
        for key, names in (("tools", role.tools), ("disallowedTools", role.disallowed_tools))
        for name in names or ()
        for prefix in prefixes
        if names_server(name, prefix, session=role.session) and (role.session or key == "tools")
    ]


def names_server(name: str, prefix: str, *, session: bool) -> bool:
    if name == prefix:
        return True
    if not name.startswith(f"{prefix}__"):
        return False
    return "*" in name if session else True


def server_tool_prefixes(root: Path) -> list[str]:
    """The host's tool-name prefix of each server `.mcp.json` registers."""
    if not (root / MCP_SERVERS).is_file():
        return []
    servers = read_json_object(root, MCP_SERVERS).get("mcpServers")
    if not isinstance(servers, dict):
        raise Refusal(f"{MCP_SERVERS.as_posix()} must hold an `mcpServers` object.")
    plugin = read_plugin_name(root, f"the tool names of the servers in {MCP_SERVERS.as_posix()} cannot resolve")
    if "mcpServers" in read_json_object(root, MANIFEST):
        raise Refusal(f"{MANIFEST.as_posix()} holds `mcpServers`; {MCP_SERVERS.as_posix()} owns them.")
    return [f"mcp__plugin_{host_name(plugin)}_{host_name(server)}" for server in servers]


def host_name(name: str) -> str:
    return HOST_TOOL_NAME_UNSAFE.sub("_", name)


def read_json_object(root: Path, relative_path: Path) -> dict[str, object]:
    try:
        return read_install_json_object(root / relative_path)
    except InstallError as error:
        raise Refusal(str(error)) from error


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
