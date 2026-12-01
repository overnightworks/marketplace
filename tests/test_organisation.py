from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from script_under_test import REPOSITORY_ROOT, SCRIPTS_DIRECTORY, load_script


organisation = load_script("organisation")

SCHEMA = SCRIPTS_DIRECTORY / "organisation.schema.json"
AGENTS = "plugins/atelier/agents"
WORKFLOWS = "plugins/atelier/workflows"
MANDATE = "docs/mandate.md"
BODY = "Purpose:\n- Do the work."


def agent_file(line: object, *, name: str, body: str = BODY) -> str:
    raw_line = line if isinstance(line, str) else json.dumps(line)
    return f"---\nname: {name}\ndescription: \"Demo.\"\nmodel: inherit\n# atelier-agent {raw_line}\n---\n\n{body}\n"


def workflow_file(*lines: str) -> str:
    return "\n".join([*lines, "export const meta = { name: 'flow' }", ""])


def helper_file(line: object = None, *, name: str = "helper", body: str = BODY) -> str:
    starter = ["workflow:flow", "role:boss"]
    return agent_file({"starter": starter} if line is None else line, name=name, body=body)


def boss_file(line: object = None, *, body: str = "") -> str:
    session_role = {"codex": False, "session": True, "starter": ["customer"], "mandate": MANDATE}
    return agent_file(session_role if line is None else line, name="boss", body=body)


FLOW_LINE = '// atelier-workflow {"starter":["role:boss"]}'


@pytest.fixture
def tree(tmp_path: Path) -> Path:
    files = {
        f"{AGENTS}/helper.md": helper_file(),
        f"{AGENTS}/boss.md": boss_file(),
        f"{WORKFLOWS}/flow.js": workflow_file(FLOW_LINE),
        MANDATE: "The boss's mandate.\n",
    }
    for relative_path, text in files.items():
        write(tmp_path, relative_path, text)
    return tmp_path


def write(root: Path, relative_path: str, text: str) -> None:
    path = root / relative_path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def run_reader(root: Path, capsys: pytest.CaptureFixture[str]) -> tuple[int, str, str]:
    exit_code = organisation.main(["--root", str(root)])
    captured = capsys.readouterr()
    return exit_code, captured.out, captured.err


REFUSALS = [
    ("no_starter", f"{AGENTS}/helper.md", helper_file({}), "starter"),
    ("empty_starter", f"{AGENTS}/helper.md", helper_file({"starter": []}), "starter"),
    ("malformed_json", f"{AGENTS}/helper.md", helper_file("{not json"), "invalid line JSON"),
    (
        "unknown_key",
        f"{AGENTS}/helper.md",
        helper_file({"starter": ["customer"], "colour": "red"}),
        "unknown keys: colour",
    ),
    (
        "unknown_reference_kind",
        f"{AGENTS}/helper.md",
        helper_file({"starter": ["team:boss"]}),
        "team:boss",
    ),
    (
        "unresolved_role",
        f"{AGENTS}/helper.md",
        helper_file({"starter": ["role:ghost"]}),
        "role:ghost",
    ),
    (
        "unresolved_workflow",
        f"{AGENTS}/helper.md",
        helper_file({"starter": ["workflow:ghost"]}),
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
        boss_file({"codex": False, "session": True, "starter": ["customer"]}),
        "neither a body nor a `mandate`",
    ),
    (
        "mandate_not_a_file",
        f"{AGENTS}/boss.md",
        boss_file({"codex": False, "session": True, "starter": ["customer"], "mandate": "docs/missing.md"}),
        "docs/missing.md",
    ),
    (
        "session_not_boolean",
        f"{AGENTS}/boss.md",
        boss_file({"codex": False, "session": "yes", "starter": ["customer"], "mandate": MANDATE}),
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
]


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


@pytest.mark.parametrize("as_absolute_path", [True, False], ids=["absolute", "parent_traversal"])
def test_reader_refuses_a_mandate_outside_the_root(
    tree: Path,
    tmp_path_factory: pytest.TempPathFactory,
    capsys: pytest.CaptureFixture[str],
    as_absolute_path: bool,
) -> None:
    outside = tmp_path_factory.mktemp("outside") / "mandate.md"
    outside.write_text("Not part of the repository.\n", encoding="utf-8")
    mandate = str(outside) if as_absolute_path else os.path.relpath(outside, tree)
    write(tree, f"{AGENTS}/boss.md", boss_file({"codex": False, "session": True, "starter": ["customer"], "mandate": mandate}))

    exit_code, stdout, stderr = run_reader(tree, capsys)

    assert (exit_code, stdout) == (1, "")
    assert mandate in stderr


def test_reader_reports_every_refusal_at_once(tree: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write(tree, f"{AGENTS}/helper.md", helper_file({}))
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
    tree: Path, tmp_path_factory: pytest.TempPathFactory, capsys: pytest.CaptureFixture[str]
) -> None:
    _, stdout, _ = run_reader(tree, capsys)
    graph = tmp_path_factory.mktemp("graph") / "graph.json"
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
