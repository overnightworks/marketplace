from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from script_under_test import REPOSITORY_ROOT, SCRIPTS_DIRECTORY, load_script


organisation = load_script("organisation_graph")

SCHEMA = SCRIPTS_DIRECTORY / "organisation.schema.json"
AGENTS = "plugins/atelier/agents"
WORKFLOWS = "plugins/atelier/workflows"
MANDATE = "docs/mandate.md"
BODY = "Purpose:\n- Do the work."
DEFAULT_LOAD = organisation.DEFAULT_LOAD
OUTSIDE_LOAD = "docs/other.md"
SECOND_CONTRACT_FILE = "docs/contract/HEAD.md"
MANIFEST = organisation.MANIFEST.as_posix()
SETTINGS = organisation.SETTINGS.as_posix()
PLUGIN = "demo"
MANIFEST_TEXT = json.dumps({"name": PLUGIN})
HELPER_STARTER = ["workflow:flow", "role:boss"]
NO_WORKFLOW_TOOL = "tools:\n  - Read\n"
MCP_SERVERS = organisation.MCP_SERVERS.as_posix()
SERVER = "aco"
SERVER_TOOL_PREFIX = f"mcp__plugin_{PLUGIN}_{SERVER}"
SERVER_TOOL = f"{SERVER_TOOL_PREFIX}__ask"
SERVER_WILDCARD = f"{SERVER_TOOL_PREFIX}__*"
OTHER_SERVER_TOOL = f"mcp__plugin_{PLUGIN}_other__ask"
OMIT_CLAUDE_MD = "omitClaudeMd: true\n"


def agent_file(line: object, *, name: str, body: str = BODY, frontmatter: str = "") -> str:
    raw_line = line if isinstance(line, str) else json.dumps(line)
    return (
        f"---\nname: {name}\ndescription: \"Demo.\"\nmodel: inherit\n{frontmatter}"
        f"# atelier-agent {raw_line}\n---\n\n{body}\n"
    )


def helper_line(**changes: object) -> dict[str, object]:
    line = {"starter": HELPER_STARTER, "judge": HELPER_STARTER, "loads": [DEFAULT_LOAD], "workflows": []}
    return {**line, **changes}


def boss_line(**changes: object) -> dict[str, object]:
    line = {
        "codex": False,
        "session": True,
        "starter": ["customer"],
        "judge": ["customer"],
        "loads": [DEFAULT_LOAD],
        "workflows": ["workflow:flow"],
        "mandate": MANDATE,
    }
    return {**line, **changes}


def without(line: dict[str, object], *keys: str) -> dict[str, object]:
    return {key: value for key, value in line.items() if key not in keys}


def start(agent_type: str) -> str:
    return f"agent('work', {{ agentType: '{agent_type}' }})"


HELPER_START = start(f"{PLUGIN}:helper")


def workflow_file(*lines: str, starts: str = HELPER_START) -> str:
    return "\n".join([*lines, "export const meta = { name: 'flow' }", starts, ""])


def helper_file(line: object = None, *, name: str = "helper", body: str = BODY, frontmatter: str = "") -> str:
    return agent_file(helper_line() if line is None else line, name=name, body=body, frontmatter=frontmatter)


def boss_file(line: object = None, *, body: str = "", frontmatter: str = "") -> str:
    return agent_file(boss_line() if line is None else line, name="boss", body=body, frontmatter=frontmatter)


FLOW_LINE = '// atelier-workflow {"starter":["role:boss"]}'


@pytest.fixture
def tree(tmp_path: Path) -> Path:
    root = tmp_path / "repository"
    files = {
        f"{AGENTS}/helper.md": helper_file(),
        f"{AGENTS}/boss.md": boss_file(),
        f"{WORKFLOWS}/flow.js": workflow_file(FLOW_LINE),
        MANDATE: "The boss's mandate.\n",
        DEFAULT_LOAD: "The contract.\n",
        OUTSIDE_LOAD: "Not in the contract directory.\n",
        SECOND_CONTRACT_FILE: "The head's part.\n",
        MANIFEST: MANIFEST_TEXT,
        MCP_SERVERS: mcp_servers_file(SERVER),
    }
    for relative_path, text in files.items():
        write(root, relative_path, text)
    return root


def write(root: Path, relative_path: str, text: str) -> None:
    path = root / relative_path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def mcp_servers_file(*servers: str) -> str:
    return json.dumps({"mcpServers": {server: {"command": server} for server in servers}})


def list_key(key: str, *names: str) -> str:
    return f"{key}:\n" + "".join(f"  - {name}\n" for name in names)


def settings_file(**settings: object) -> str:
    return json.dumps(settings)


def run_reader(root: Path, capsys: pytest.CaptureFixture[str]) -> tuple[int, str, str]:
    exit_code = organisation.main(["--root", str(root)])
    captured = capsys.readouterr()
    return exit_code, captured.out, captured.err


REFUSALS = [
    ("no_starter", f"{AGENTS}/helper.md", helper_file(without(helper_line(), "starter")), "starter"),
    ("empty_starter", f"{AGENTS}/helper.md", helper_file(helper_line(starter=[])), "starter"),
    ("malformed_json", f"{AGENTS}/helper.md", helper_file("{not json"), "invalid line JSON"),
    (
        "unknown_key",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(colour="red")),
        "unknown keys: colour",
    ),
    (
        "unknown_reference_kind",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(starter=["team:boss"])),
        "team:boss",
    ),
    (
        "unresolved_role",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(starter=["role:ghost"])),
        "role:ghost",
    ),
    (
        "unresolved_workflow",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(starter=["workflow:ghost"])),
        "workflow:ghost",
    ),
    (
        "body_and_mandate",
        f"{AGENTS}/boss.md",
        boss_file(body=BODY),
        "body and a `mandate`",
    ),
    (
        "neither_body_nor_mandate",
        f"{AGENTS}/boss.md",
        boss_file(without(boss_line(), "mandate")),
        "neither a body nor a `mandate`",
    ),
    (
        "mandate_not_a_file",
        f"{AGENTS}/boss.md",
        boss_file(boss_line(mandate="docs/missing.md")),
        "docs/missing.md",
    ),
    (
        "session_not_boolean",
        f"{AGENTS}/boss.md",
        boss_file(boss_line(session="yes")),
        "`session` must be a boolean",
    ),
    (
        "name_differs_from_stem",
        f"{AGENTS}/helper.md",
        helper_file(name="assistant"),
        "differs from its file name",
    ),
    ("workflow_without_line", f"{WORKFLOWS}/flow.js", workflow_file(), "atelier-workflow"),
    (
        "workflow_without_starter",
        f"{WORKFLOWS}/flow.js",
        workflow_file("// atelier-workflow {}"),
        "starter",
    ),
    (
        "workflow_line_twice",
        f"{WORKFLOWS}/flow.js",
        workflow_file(FLOW_LINE, FLOW_LINE),
        "more than one `atelier-workflow` line",
    ),
    ("judge_missing", f"{AGENTS}/helper.md", helper_file(without(helper_line(), "judge")), "`judge`"),
    ("judge_empty", f"{AGENTS}/helper.md", helper_file(helper_line(judge=[])), "`judge`"),
    ("judge_names_itself", f"{AGENTS}/helper.md", helper_file(helper_line(judge=["role:helper"])), "judges itself"),
    ("judge_unresolved", f"{AGENTS}/helper.md", helper_file(helper_line(judge=["role:ghost"])), "role:ghost"),
    (
        "judge_reference_kind_unknown",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(judge=["team:boss"])),
        "team:boss",
    ),
    ("loads_missing", f"{AGENTS}/helper.md", helper_file(without(helper_line(), "loads")), "`loads`"),
    ("workflows_missing", f"{AGENTS}/helper.md", helper_file(without(helper_line(), "workflows")), "`workflows`"),
    (
        "workflows_entry_is_no_workflow_reference",
        f"{AGENTS}/boss.md",
        boss_file(boss_line(workflows=["role:helper"])),
        "role:helper",
    ),
    (
        "workflows_unresolved",
        f"{AGENTS}/boss.md",
        boss_file(boss_line(workflows=["workflow:flow", "workflow:ghost"])),
        "workflow:ghost",
    ),
    (
        "workflows_differ_from_starters",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(workflows=["workflow:flow"])),
        "`workflows` differs",
    ),
    (
        "workflow_names_role_not_listing_it",
        f"{AGENTS}/boss.md",
        boss_file(boss_line(workflows=[])),
        "`workflows` differs",
    ),
    (
        "workflow_starter_lacks_workflow_tool",
        f"{AGENTS}/boss.md",
        boss_file(frontmatter=NO_WORKFLOW_TOOL),
        "lists no `Workflow` tool",
    ),
    (
        "loads_path_outside_contract_directory",
        f"{AGENTS}/boss.md",
        boss_file(boss_line(loads=[DEFAULT_LOAD, OUTSIDE_LOAD])),
        OUTSIDE_LOAD,
    ),
    (
        "loads_path_not_a_file",
        f"{AGENTS}/boss.md",
        boss_file(boss_line(loads=[DEFAULT_LOAD, f"{DEFAULT_LOAD}.missing"])),
        f"{DEFAULT_LOAD}.missing",
    ),
    (
        "helper_loads_part_beyond_default",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(loads=[DEFAULT_LOAD, SECOND_CONTRACT_FILE])),
        "is a helper",
    ),
    (
        "helper_omit_claude_md_with_loads",
        f"{AGENTS}/helper.md",
        helper_file(frontmatter=OMIT_CLAUDE_MD),
        "omitClaudeMd",
    ),
    (
        "helper_loads_empty_without_omit_claude_md",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(loads=[])),
        "omitClaudeMd",
    ),
    (
        "helper_omit_claude_md_not_true",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(loads=[]), frontmatter="omitClaudeMd: false\n"),
        "omitClaudeMd",
    ),
    ("session_role_loads_lack_default", f"{AGENTS}/boss.md", boss_file(boss_line(loads=[])), DEFAULT_LOAD),
    (
        "session_role_omit_claude_md",
        f"{AGENTS}/boss.md",
        boss_file(frontmatter=OMIT_CLAUDE_MD),
        "omitClaudeMd",
    ),
    (
        "settings_agent_names_a_helper",
        SETTINGS,
        settings_file(agent=f"{PLUGIN}:helper"),
        f"`agent` '{PLUGIN}:helper'",
    ),
    (
        "settings_agent_names_no_role_file",
        SETTINGS,
        settings_file(agent=f"{PLUGIN}:ghost"),
        f"`agent` '{PLUGIN}:ghost'",
    ),
    ("settings_agent_names_another_plugin", SETTINGS, settings_file(agent="other:boss"), "`agent` 'other:boss'"),
    ("settings_agent_is_not_a_string", SETTINGS, settings_file(agent=["boss"]), "`agent` ['boss']"),
    ("settings_agent_is_a_bare_role_name", SETTINGS, settings_file(agent="boss"), "`agent` 'boss'"),
    ("settings_are_not_json", SETTINGS, "{not json", "cannot be read as JSON"),
    ("settings_are_json_but_no_object", SETTINGS, "[]", "is not a JSON object"),
    (
        "workflow_starts_a_role_without_a_file",
        f"{WORKFLOWS}/flow.js",
        workflow_file(FLOW_LINE, starts="\n".join([HELPER_START, start(f"{PLUGIN}:ghost")])),
        f"{PLUGIN}:ghost",
    ),
    (
        "role_names_a_workflow_that_never_starts_it",
        f"{AGENTS}/boss.md",
        boss_file(boss_line(starter=["customer", "workflow:flow"])),
        "`starter` differs",
    ),
    (
        "workflow_starts_a_role_whose_starter_does_not_name_it",
        f"{AGENTS}/helper.md",
        helper_file(helper_line(starter=["role:boss"])),
        "`starter` differs",
    ),
    *(
        (
            f"workflow_agent_type_is_{case}",
            f"{WORKFLOWS}/flow.js",
            workflow_file(FLOW_LINE, starts="\n".join([HELPER_START, code])),
            "`agentType`",
        )
        for case, code in (
            ("a_variable", "agent('work', { agentType: role })"),
            ("a_shorthand", "agent('work', { agentType })"),
            ("a_concatenation", f"agent('work', {{ agentType: '{PLUGIN}:' + role }})"),
            ("a_template", f"agent('work', {{ agentType: `{PLUGIN}:${{role}}` }})"),
        )
    ),
]

HELPER = f"{AGENTS}/helper.md"
BOSS = f"{AGENTS}/boss.md"
BOSS_TOOLS = ("Workflow", SERVER_TOOL)

TOOL_REFUSALS = [
    (
        "helper_tools_name_a_tool_of_the_server",
        {HELPER: helper_file(frontmatter=list_key("tools", SERVER_TOOL))},
        HELPER,
    ),
    (
        "helper_tools_name_the_server_by_wildcard",
        {HELPER: helper_file(frontmatter=list_key("tools", SERVER_WILDCARD))},
        HELPER,
    ),
    (
        "helper_tools_name_the_bare_server",
        {HELPER: helper_file(frontmatter=list_key("tools", SERVER_TOOL_PREFIX))},
        HELPER,
    ),
    (
        "helper_names_a_tool_of_a_server_whose_key_the_host_rewrites",
        {
            MCP_SERVERS: mcp_servers_file("my.server"),
            HELPER: helper_file(frontmatter=list_key("tools", f"mcp__plugin_{PLUGIN}_my_server__ask")),
        },
        HELPER,
    ),
    (
        "session_role_tools_name_the_server_by_wildcard",
        {BOSS: boss_file(frontmatter=list_key("tools", "Workflow", SERVER_WILDCARD))},
        BOSS,
    ),
    (
        "session_role_tools_name_the_bare_server",
        {BOSS: boss_file(frontmatter=list_key("tools", "Workflow", SERVER_TOOL_PREFIX))},
        BOSS,
    ),
    (
        "session_role_disallowed_tools_name_the_server_by_wildcard",
        {BOSS: boss_file(frontmatter=list_key("disallowedTools", SERVER_WILDCARD))},
        BOSS,
    ),
    (
        "helper_tools_are_a_comma_string",
        {HELPER: helper_file(frontmatter=f"tools: Read, {SERVER_TOOL}\n")},
        HELPER,
    ),
    (
        "session_role_disallowed_tools_are_a_comma_string",
        {BOSS: boss_file(frontmatter=f"disallowedTools: {SERVER_TOOL}\n")},
        BOSS,
    ),
    ("session_role_tools_are_a_string", {BOSS: boss_file(frontmatter="tools: Workflow\n")}, BOSS),
    ("mcp_servers_are_not_json", {MCP_SERVERS: "{not json"}, MCP_SERVERS),
    ("mcp_servers_are_no_object", {MCP_SERVERS: "[]"}, MCP_SERVERS),
    ("mcp_servers_hold_no_mcp_servers_object", {MCP_SERVERS: json.dumps({"mcpServers": []})}, MCP_SERVERS),
    (
        "manifest_holds_mcp_servers",
        {MANIFEST: json.dumps({"name": PLUGIN, "mcpServers": {}})},
        MANIFEST,
    ),
    ("manifest_names_no_plugin_beside_mcp_servers", {MANIFEST: "{}"}, MANIFEST),
]


@pytest.mark.parametrize(
    ("files", "relative_path"),
    [case[1:] for case in TOOL_REFUSALS],
    ids=[case[0] for case in TOOL_REFUSALS],
)
def test_reader_refuses_a_role_tool_list_that_breaks_the_servers_form_and_prints_no_graph(
    tree: Path, capsys: pytest.CaptureFixture[str], files: dict[str, str], relative_path: str
) -> None:
    for path, text in files.items():
        write(tree, path, text)

    exit_code, stdout, stderr = run_reader(tree, capsys)

    assert (exit_code, stdout) == (1, "")
    assert relative_path in stderr


def test_reader_names_the_refused_tool_entry(tree: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write(tree, HELPER, helper_file(frontmatter=list_key("tools", SERVER_TOOL)))

    _, _, stderr = run_reader(tree, capsys)

    assert SERVER_TOOL in stderr


TOOL_PASSES = [
    (
        "helper_tools_name_a_tool_of_another_server",
        {HELPER: helper_file(frontmatter=list_key("tools", OTHER_SERVER_TOOL))},
    ),
    (
        "helper_disallowed_tools_name_the_server",
        {HELPER: helper_file(frontmatter=list_key("disallowedTools", SERVER_WILDCARD))},
    ),
    (
        "session_role_disallowed_tools_name_one_tool_of_the_server",
        {BOSS: boss_file(frontmatter=list_key("disallowedTools", SERVER_TOOL))},
    ),
    ("session_role_tools_name_one_tool_of_the_server", {BOSS: boss_file(frontmatter=list_key("tools", *BOSS_TOOLS))}),
    (
        "session_role_tools_name_a_wildcard_of_a_sibling_prefix",
        {BOSS: boss_file(frontmatter=list_key("tools", "Workflow", f"{SERVER_TOOL_PREFIX}n__*"))},
    ),
    (
        "session_role_disallowed_tools_name_a_wildcard_of_a_sibling_prefix",
        {BOSS: boss_file(frontmatter=list_key("disallowedTools", f"{SERVER_TOOL_PREFIX}n__*"))},
    ),
    (
        "no_mcp_servers_file",
        {HELPER: helper_file(frontmatter=list_key("tools", SERVER_TOOL)), MCP_SERVERS: None},
    ),
]


@pytest.mark.parametrize("files", [case[1] for case in TOOL_PASSES], ids=[case[0] for case in TOOL_PASSES])
def test_reader_passes_a_tree_whose_tool_lists_keep_the_servers_form(
    tree: Path, capsys: pytest.CaptureFixture[str], files: dict[str, str | None]
) -> None:
    for path, text in files.items():
        if text is None:
            (tree / path).unlink()
        else:
            write(tree, path, text)

    exit_code, _, stderr = run_reader(tree, capsys)

    assert (exit_code, stderr) == (0, "")


@pytest.mark.parametrize(
    ("relative_path", "text", "fragment"),
    [case[1:] for case in REFUSALS],
    ids=[case[0] for case in REFUSALS],
)
def test_reader_refuses_the_file_and_prints_no_graph(
    tree: Path, capsys: pytest.CaptureFixture[str], relative_path: str, text: str, fragment: str
) -> None:
    write(tree, relative_path, text)

    exit_code, stdout, stderr = run_reader(tree, capsys)

    assert (exit_code, stdout) == (1, "")
    assert relative_path in stderr
    assert fragment in stderr


@pytest.mark.parametrize(
    ("manifest", "fragment"),
    [(None, "cannot be read as JSON"), ("{}", "names no plugin")],
    ids=["manifest_is_missing", "manifest_names_no_plugin"],
)
def test_reader_refuses_a_settings_agent_that_no_manifest_name_resolves_and_prints_no_graph(
    tree: Path, capsys: pytest.CaptureFixture[str], manifest: str | None, fragment: str
) -> None:
    write(tree, SETTINGS, settings_file(agent=f"{PLUGIN}:boss"))
    if manifest is None:
        (tree / MANIFEST).unlink()
    else:
        write(tree, MANIFEST, manifest)

    exit_code, stdout, stderr = run_reader(tree, capsys)

    assert (exit_code, stdout) == (1, "")
    assert MANIFEST in stderr
    assert fragment in stderr


SETTINGS_PASSES = [
    ("agent_names_a_session_role", settings_file(agent=f"{PLUGIN}:boss")),
    ("no_agent_key", settings_file(env={"ACO_ROLE": "Boss"})),
    ("no_settings_file", None),
]


@pytest.mark.parametrize("settings", [case[1] for case in SETTINGS_PASSES], ids=[case[0] for case in SETTINGS_PASSES])
def test_reader_passes_a_tree_whose_settings_agent_names_a_session_role_or_is_absent(
    tree: Path, capsys: pytest.CaptureFixture[str], settings: str | None
) -> None:
    if settings is not None:
        write(tree, SETTINGS, settings)

    exit_code, _, stderr = run_reader(tree, capsys)

    assert (exit_code, stderr) == (0, "")


@pytest.mark.parametrize("as_absolute_path", [True, False], ids=["absolute", "parent_traversal"])
def test_reader_refuses_a_mandate_outside_the_root(
    tree: Path,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    as_absolute_path: bool,
) -> None:
    outside = tmp_path / "outside" / "mandate.md"
    outside.parent.mkdir()
    outside.write_text("Not part of the repository.\n", encoding="utf-8")
    mandate = str(outside) if as_absolute_path else os.path.relpath(outside, tree)
    write(tree, f"{AGENTS}/boss.md", boss_file(boss_line(mandate=mandate)))

    exit_code, stdout, stderr = run_reader(tree, capsys)

    assert (exit_code, stdout) == (1, "")
    assert mandate in stderr


def test_reader_accepts_a_helper_that_omits_the_default_file_and_loads_nothing(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(tree, f"{AGENTS}/helper.md", helper_file(helper_line(loads=[]), frontmatter=OMIT_CLAUDE_MD))

    exit_code, _, stderr = run_reader(tree, capsys)

    assert (exit_code, stderr) == (0, "")


def test_reader_refuses_a_workflow_agent_type_that_no_manifest_name_resolves_and_prints_no_graph(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(tree, MANIFEST, "{}")
    (tree / MCP_SERVERS).unlink()

    exit_code, stdout, stderr = run_reader(tree, capsys)

    assert (exit_code, stdout) == (1, "")
    assert "names no plugin" in stderr


def test_reader_passes_over_a_host_agent_that_a_workflow_starts(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    starts = "\n".join([HELPER_START, start("general-purpose")])
    write(tree, f"{WORKFLOWS}/flow.js", workflow_file(FLOW_LINE, starts=starts))

    exit_code, _, stderr = run_reader(tree, capsys)

    assert (exit_code, stderr) == (0, "")


def test_reader_reports_every_refusal_at_once(tree: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write(tree, f"{AGENTS}/helper.md", helper_file(without(helper_line(), "starter")))
    write(tree, f"{WORKFLOWS}/flow.js", workflow_file())

    exit_code, stdout, stderr = run_reader(tree, capsys)

    assert (exit_code, stdout) == (1, "")
    assert f"{AGENTS}/helper.md" in stderr
    assert f"{WORKFLOWS}/flow.js" in stderr


def test_reader_refuses_a_root_without_agent_files(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    exit_code, stdout, stderr = run_reader(tmp_path, capsys)

    assert (exit_code, stdout) == (1, "")
    assert AGENTS in stderr


def test_reader_prints_the_sorted_graph_of_a_valid_tree(tree: Path, capsys: pytest.CaptureFixture[str]) -> None:
    exit_code, stdout, stderr = run_reader(tree, capsys)

    assert (exit_code, stderr) == (0, "")
    assert json.loads(stdout) == {
        "version": 1,
        "roles": [
            {"name": "boss", "session": True, "starter": [{"kind": "customer"}]},
            {
                "name": "helper",
                "session": False,
                "starter": [{"kind": "role", "name": "boss"}, {"kind": "workflow", "name": "flow"}],
            },
        ],
        "workflows": [{"name": "flow", "starter": [{"kind": "role", "name": "boss"}]}],
    }


def validate_against_schema(instance: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "check_jsonschema", "--schemafile", str(SCHEMA), str(instance)],
        capture_output=True,
        text=True,
        check=False,
    )


def test_graph_of_a_valid_tree_validates_against_the_shipped_schema(
    tree: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _, stdout, _ = run_reader(tree, capsys)
    graph = tmp_path / "graph.json"
    graph.write_text(stdout, encoding="utf-8")

    assert validate_against_schema(graph).returncode == 0


def test_shipped_schema_refuses_a_role_reference_without_a_name(tmp_path: Path) -> None:
    graph = tmp_path / "graph.json"
    graph.write_text(
        json.dumps(
            {
                "version": 1,
                "roles": [{"name": "a", "session": False, "starter": [{"kind": "role"}]}],
                "workflows": [],
            }
        ),
        encoding="utf-8",
    )

    assert validate_against_schema(graph).returncode != 0


def test_shipped_tree_passes_and_its_graph_holds_every_agent_file_and_workflow(
    capsys: pytest.CaptureFixture[str],
) -> None:
    exit_code, stdout, stderr = run_reader(REPOSITORY_ROOT, capsys)

    graph = json.loads(stdout)
    assert (exit_code, stderr) == (0, "")
    assert [role["name"] for role in graph["roles"]] == sorted(
        path.stem for path in (REPOSITORY_ROOT / AGENTS).glob("*.md")
    )
    assert [workflow["name"] for workflow in graph["workflows"]] == sorted(
        path.stem for path in (REPOSITORY_ROOT / WORKFLOWS).glob("*.js")
    )
