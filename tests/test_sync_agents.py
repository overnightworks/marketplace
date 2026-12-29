from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from json_value import Json, JsonObject
from script_under_test import load_script


sync_agents = load_script("sync_agents")
AGENT_LINE_PREFIX = load_script("agent_line").AGENT_LINE_PREFIX


DEFAULT_FRONTMATTER_LINES = [
    "name: demo-agent",
    "",
    'description: "Demo agent for tests."',
]
DEFAULT_TOOLS = list(sync_agents.READ_TOOLS)
DEFAULT_METADATA: JsonObject = {
    "codex_name": "demo_agent",
    "codex_sandbox_mode": "read-only",
    "codex_nickname_candidates": ["Ada", "Grace"],
}
DEFAULT_INSTRUCTIONS = "Purpose:\n- Demonstrate the fixture agent."


def metadata_overrides(**overrides: Json) -> JsonObject:
    merged = dict(DEFAULT_METADATA)
    merged.update(overrides)
    return merged


def metadata_without(*keys: str) -> JsonObject:
    return {key: value for key, value in DEFAULT_METADATA.items() if key not in keys}


def agent_markdown(
    *,
    frontmatter_lines: list[str] | None = None,
    model: str | None = "haiku",
    effort: str | None = "medium",
    tools: list[str] | str | None = None,
    metadata: JsonObject | None = None,
    metadata_raw: str | None = None,
    body_metadata_raw: str | None = None,
    instructions: str | None = DEFAULT_INSTRUCTIONS,
) -> str:
    lines = ["---", *(DEFAULT_FRONTMATTER_LINES if frontmatter_lines is None else frontmatter_lines)]
    if model is not None:
        lines.append(f"model: {model}")
    if effort is not None:
        lines.append(f"effort: {effort}")
    resolved_tools = DEFAULT_TOOLS if tools is None else tools
    if isinstance(resolved_tools, list):
        lines.append("tools:")
        lines.extend(f"  - {tool}" for tool in resolved_tools)
    else:
        lines.append(f"tools: {resolved_tools}")
    if metadata_raw is None:
        resolved_metadata = DEFAULT_METADATA if metadata is None else metadata
        metadata_raw = f"{AGENT_LINE_PREFIX}{json.dumps(resolved_metadata)}"
    if metadata_raw:
        lines.append(metadata_raw)
    lines.append("---")
    lines.append("")
    if body_metadata_raw is not None:
        lines.append(body_metadata_raw)
    if instructions is not None:
        lines.append("")
        lines.append(instructions)
    return "\n".join(lines)


MALFORMED_AGENT_CASES = [
    (
        "missing_frontmatter_start",
        "No frontmatter marker here.\n",
        "must start with YAML frontmatter",
    ),
    (
        "missing_closing_marker",
        "---\nname: demo-agent\n",
        "is missing closing frontmatter marker",
    ),
    (
        "orphan_list_item",
        f'---\nname: demo-agent\n  - orphan\n{AGENT_LINE_PREFIX}{{"codex": false}}\n---\n\nbody',
        "has a list item without a key",
    ),
    (
        "line_without_colon",
        f'---\nname: demo-agent\nno colon here\n{AGENT_LINE_PREFIX}{{"codex": false}}\n---\n\nbody',
        "has unsupported frontmatter line",
    ),
    (
        "missing_name",
        agent_markdown(frontmatter_lines=['description: "Demo agent for tests."']),
        "frontmatter `name` must be a non-empty string",
    ),
    (
        "missing_description",
        agent_markdown(frontmatter_lines=["name: demo-agent"]),
        "frontmatter `description` must be a non-empty string",
    ),
    (
        "single_quoted_frontmatter_value",
        agent_markdown(frontmatter_lines=["name: demo-agent", "description: 'Demo agent for tests.'"]),
        "has an invalid frontmatter value",
    ),
    (
        "broken_json_frontmatter_value",
        agent_markdown(frontmatter_lines=["name: demo-agent", 'description: "Demo agent']),
        "has an invalid frontmatter value",
    ),
    (
        "invalid_name_case",
        agent_markdown(frontmatter_lines=["name: Bad_Name", 'description: "Demo agent for tests."']),
        "must be lower hyphen-case",
    ),
    (
        "name_starting_with_a_digit",
        agent_markdown(
            frontmatter_lines=["name: 1st-agent", 'description: "Demo agent for tests."'],
            metadata=metadata_overrides(codex_name="1st_agent"),
        ),
        "must be lower hyphen-case",
    ),
    (
        "tools_not_list",
        agent_markdown(tools="Read"),
        "field `tools` must be a list of strings",
    ),
    (
        "missing_agent_line",
        agent_markdown(metadata_raw=""),
        f"must include an `{AGENT_LINE_PREFIX.strip()}` comment line in its frontmatter",
    ),
    (
        "agent_line_left_in_body",
        agent_markdown(metadata_raw="", body_metadata_raw='<!-- atelier-agent {"codex_name": "demo_agent"} -->'),
        "has its `atelier-agent` line in the body",
    ),
    (
        "agent_line_in_frontmatter_and_body",
        agent_markdown(body_metadata_raw='<!-- atelier-agent {"codex_name": "demo_agent"} -->'),
        "in the frontmatter and in the body",
    ),
    (
        "agent_line_twice_in_frontmatter",
        agent_markdown(metadata_raw=f'{AGENT_LINE_PREFIX}{{"codex": false}}\n{AGENT_LINE_PREFIX}{{"codex": false}}'),
        "has more than one `atelier-agent` line",
    ),
    (
        "invalid_metadata_json",
        agent_markdown(metadata_raw=f"{AGENT_LINE_PREFIX}{{not json}}"),
        "has invalid line JSON",
    ),
    (
        "metadata_not_object",
        agent_markdown(metadata_raw=f'{AGENT_LINE_PREFIX}["a", "list"]'),
        "line must be a JSON object",
    ),
    (
        "unknown_metadata_key",
        agent_markdown(metadata=metadata_overrides(codex_color="red")),
        "line has unknown keys: codex_color",
    ),
    (
        "missing_instructions",
        agent_markdown(instructions=None),
        "must include agent instructions after metadata",
    ),
    (
        "missing_codex_name",
        agent_markdown(metadata=metadata_without("codex_name")),
        "metadata `codex_name` must be a non-empty string",
    ),
    (
        "missing_sandbox_mode",
        agent_markdown(metadata=metadata_without("codex_sandbox_mode")),
        "metadata `codex_sandbox_mode` must be a non-empty string",
    ),
    (
        "missing_effort",
        agent_markdown(effort=None),
        "frontmatter `effort` must be a non-empty string",
    ),
    (
        "missing_model",
        agent_markdown(model=None),
        "frontmatter `model` must be a non-empty string",
    ),
    (
        "non_string_codex_effort",
        agent_markdown(metadata=metadata_overrides(codex_effort=5)),
        "metadata `codex_effort` must be a non-empty string",
    ),
    (
        "invalid_nickname_candidates",
        agent_markdown(metadata=metadata_overrides(codex_nickname_candidates=["Ada", 5])),
        "metadata `codex_nickname_candidates` must be strings",
    ),
    (
        "name_mismatch",
        agent_markdown(metadata=metadata_overrides(codex_name="other_agent")),
        "name mismatch: frontmatter name",
    ),
    (
        "name_not_the_hyphenated_codex_name",
        agent_markdown(metadata=metadata_overrides(codex_name="demo_agent_extra")),
        "should match metadata codex_name 'demo_agent_extra' as 'demo-agent-extra'",
    ),
    (
        "tools_sandbox_mismatch",
        agent_markdown(tools=list(sync_agents.WRITE_TOOLS)),
        "do not match sandbox mode",
    ),
]


@pytest.fixture
def agent_tree(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path]:
    source_dir = tmp_path / "agents"
    target_dir = tmp_path / "codex-agents"
    source_dir.mkdir()
    monkeypatch.setattr(sync_agents, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(sync_agents, "SOURCE_DIR", source_dir)
    monkeypatch.setattr(sync_agents, "CODEX_TARGET_DIR", target_dir)
    return source_dir, target_dir


def write_source_agent(source_dir: Path, markdown_text: str, filename: str = "demo-agent.md") -> None:
    (source_dir / filename).write_text(markdown_text, encoding="utf-8")


def run_main(monkeypatch: pytest.MonkeyPatch, *args: str) -> int:
    monkeypatch.setattr(sys, "argv", ["sync_agents.py", *args])
    return sync_agents.main()


@pytest.mark.parametrize(
    ("markdown_text", "expected_fragment"),
    [(markdown_text, fragment) for _, markdown_text, fragment in MALFORMED_AGENT_CASES],
    ids=[case_id for case_id, _, _ in MALFORMED_AGENT_CASES],
)
def test_main_rejects_malformed_agent_source(
    agent_tree: tuple[Path, Path],
    monkeypatch: pytest.MonkeyPatch,
    markdown_text: str,
    expected_fragment: str,
) -> None:
    source_dir, _ = agent_tree
    write_source_agent(source_dir, markdown_text)

    with pytest.raises(SystemExit) as excinfo:
        run_main(monkeypatch)

    assert expected_fragment in str(excinfo.value)
    assert "agents/demo-agent.md" in str(excinfo.value)


def test_main_rejects_unsupported_sandbox_mode(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    source_dir, _ = agent_tree
    write_source_agent(
        source_dir, agent_markdown(metadata=metadata_overrides(codex_sandbox_mode="sandboxed"))
    )

    with pytest.raises(SystemExit) as excinfo:
        run_main(monkeypatch)

    assert "Unsupported codex_sandbox_mode" in str(excinfo.value)


def test_main_rejects_empty_source_directory(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(SystemExit) as excinfo:
        run_main(monkeypatch)

    assert "No source agents found in" in str(excinfo.value)


def test_generation_mode_writes_expected_codex_files(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(source_dir, agent_markdown())
    write_source_agent(
        source_dir,
        agent_markdown(
            frontmatter_lines=["name: demo-writer", 'description: "Demo writer agent."'],
            tools=list(sync_agents.WRITE_TOOLS),
            metadata=metadata_overrides(codex_name="demo_writer", codex_sandbox_mode="workspace-write"),
        ),
        filename="demo-writer.md",
    )

    exit_code = run_main(monkeypatch)
    output = capsys.readouterr().out

    assert exit_code == 0
    assert "Synced Codex agent translations:" in output

    read_only_toml = (target_dir / "demo-agent.toml").read_text(encoding="utf-8")
    assert sync_agents.GENERATED_MARKER in read_only_toml
    assert 'sandbox_mode = "read-only"' in read_only_toml

    write_toml = (target_dir / "demo-writer.toml").read_text(encoding="utf-8")
    assert 'sandbox_mode = "workspace-write"' in write_toml


def test_generation_mode_carries_effort_into_codex_reasoning_effort(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(
        source_dir,
        agent_markdown(effort="high"),
    )

    run_main(monkeypatch)

    assert 'model_reasoning_effort = "high"' in (target_dir / "demo-agent.toml").read_text(encoding="utf-8")


def test_generation_mode_codex_effort_key_overrides_frontmatter_effort(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(
        source_dir,
        agent_markdown(effort="high", metadata=metadata_overrides(codex_effort="medium")),
    )

    run_main(monkeypatch)

    assert 'model_reasoning_effort = "medium"' in (target_dir / "demo-agent.toml").read_text(encoding="utf-8")


def test_generation_mode_accepts_claude_model_without_writing_it_to_codex(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(source_dir, agent_markdown(model="opus"))

    exit_code = run_main(monkeypatch)
    toml_lines = (target_dir / "demo-agent.toml").read_text(encoding="utf-8").splitlines()

    assert exit_code == 0
    assert not any(line.startswith("model =") for line in toml_lines)


def test_generation_mode_second_run_reports_already_in_sync(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, _ = agent_tree
    write_source_agent(source_dir, agent_markdown())
    run_main(monkeypatch)
    capsys.readouterr()

    exit_code = run_main(monkeypatch)
    output = capsys.readouterr().out

    assert exit_code == 0
    assert output.strip() == "Generated Codex agents already in sync."


def test_check_mode_reports_in_sync_when_generated_files_current(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, _ = agent_tree
    write_source_agent(source_dir, agent_markdown())
    run_main(monkeypatch)
    capsys.readouterr()

    exit_code = run_main(monkeypatch, "--check")
    output = capsys.readouterr().out

    assert exit_code == 0
    assert output.strip() == "Generated Codex agents are in sync: 1 checked."


def test_check_mode_refuses_a_run_that_checked_no_codex_agent(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, _ = agent_tree
    write_source_agent(source_dir, agent_markdown(metadata={"codex": False}))

    exit_code = run_main(monkeypatch, "--check")

    assert exit_code == 1
    assert "0 checked" in capsys.readouterr().err


def test_claude_only_agent_has_no_codex_mirror_and_check_stays_green(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(source_dir, agent_markdown())
    write_source_agent(
        source_dir,
        agent_markdown(
            frontmatter_lines=["name: demo-relay", 'description: "Claude-only agent."'],
            tools=["Bash"],
            metadata={"codex": False},
        ),
        filename="demo-relay.md",
    )

    generation_exit_code = run_main(monkeypatch)
    check_exit_code = run_main(monkeypatch, "--check")
    capsys.readouterr()

    assert (generation_exit_code, check_exit_code) == (0, 0)
    assert sorted(path.name for path in target_dir.glob("*.toml")) == ["demo-agent.toml"]


SESSION_ROLE_LINE = {
    "codex": False,
    "session": True,
    "starter": ["customer"],
    "judge": ["customer"],
    "loads": ["docs/contract/CONTRACT.md"],
    "workflows": ["workflow:lane"],
    "mandate": "docs/contract/HEAD.md",
}


def test_session_role_without_effort_tools_or_body_loads_and_has_no_codex_mirror(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(source_dir, agent_markdown())
    write_source_agent(
        source_dir,
        "\n".join(
            [
                "---",
                "name: demo-session",
                'description: "A session role."',
                "model: inherit",
                f"{AGENT_LINE_PREFIX}{json.dumps(SESSION_ROLE_LINE)}",
                "---",
                "",
            ]
        ),
        filename="demo-session.md",
    )

    generation_exit_code = run_main(monkeypatch)
    check_exit_code = run_main(monkeypatch, "--check")
    capsys.readouterr()

    assert (generation_exit_code, check_exit_code) == (0, 0)
    assert sorted(path.name for path in target_dir.glob("*.toml")) == ["demo-agent.toml"]


def test_agent_line_accepts_the_organisation_keys(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(
        source_dir,
        agent_markdown(
            metadata=metadata_overrides(starter=["customer"], session=False, mandate="docs/contract/HEAD.md")
        ),
    )

    exit_code = run_main(monkeypatch)

    assert exit_code == 0
    assert (target_dir / "demo-agent.toml").exists()


def test_check_mode_detects_drift_without_writing(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(source_dir, agent_markdown())
    run_main(monkeypatch)
    capsys.readouterr()
    generated_path = target_dir / "demo-agent.toml"
    original_content = generated_path.read_text(encoding="utf-8")

    write_source_agent(
        source_dir,
        agent_markdown(frontmatter_lines=["name: demo-agent", "", 'description: "Updated description."']),
    )

    exit_code = run_main(monkeypatch, "--check")
    error_output = capsys.readouterr().err

    assert exit_code == 1
    assert "Generated Codex agents are out of sync." in error_output
    assert "- update required: codex-agents/demo-agent.toml" in error_output
    assert generated_path.read_text(encoding="utf-8") == original_content


def test_generation_mode_removes_stale_generated_file_and_reports_it(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(source_dir, agent_markdown())
    target_dir.mkdir(parents=True)
    stale_path = target_dir / "ghost-agent.toml"
    stale_path.write_text(
        f"{sync_agents.GENERATED_MARKER}old-source.md. Do not edit by hand.\n", encoding="utf-8"
    )

    exit_code = run_main(monkeypatch)
    output = capsys.readouterr().out

    assert exit_code == 0
    assert not stale_path.exists()
    assert "- codex-agents/ghost-agent.toml" in output


def test_check_mode_reports_stale_generated_file_without_removing(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(source_dir, agent_markdown())
    run_main(monkeypatch)
    capsys.readouterr()
    stale_path = target_dir / "ghost-agent.toml"
    stale_path.write_text(
        f"{sync_agents.GENERATED_MARKER}old-source.md. Do not edit by hand.\n", encoding="utf-8"
    )

    exit_code = run_main(monkeypatch, "--check")
    error_output = capsys.readouterr().err

    assert exit_code == 1
    assert "- stale generated file: codex-agents/ghost-agent.toml" in error_output
    assert stale_path.exists()


def test_stale_detection_ignores_hand_authored_toml_without_marker(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(source_dir, agent_markdown())
    run_main(monkeypatch)
    capsys.readouterr()
    hand_authored = target_dir / "hand-authored.toml"
    hand_authored.write_text('name = "hand-authored"\n', encoding="utf-8")

    exit_code = run_main(monkeypatch, "--check")
    output = capsys.readouterr().out

    assert exit_code == 0
    assert output.strip() == "Generated Codex agents are in sync: 1 checked."
    assert hand_authored.exists()


def test_stale_detection_skips_unreadable_entries(
    agent_tree: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir, target_dir = agent_tree
    write_source_agent(source_dir, agent_markdown())
    run_main(monkeypatch)
    capsys.readouterr()
    dangling_symlink = target_dir / "dangling.toml"
    dangling_symlink.symlink_to(target_dir / "does-not-exist.toml")

    exit_code = run_main(monkeypatch, "--check")
    output = capsys.readouterr().out

    assert exit_code == 0
    assert output.strip() == "Generated Codex agents are in sync: 1 checked."
    assert dangling_symlink.is_symlink()


@pytest.mark.parametrize(
    ("markdown_text", "expected_fragment"),
    [
        pytest.param(None, "No source agents found in", id="empty-source-dir"),
        pytest.param(
            agent_markdown(frontmatter_lines=["name: Bad_Name", 'description: "Bad."']),
            "must be lower hyphen-case",
            id="invalid-name",
        ),
        pytest.param(
            agent_markdown(metadata=metadata_overrides(codex_sandbox_mode="sandboxed")),
            "Unsupported codex_sandbox_mode",
            id="unsupported-sandbox-mode",
        ),
        pytest.param(
            agent_markdown(tools=list(sync_agents.WRITE_TOOLS)),
            "do not match sandbox mode",
            id="tools-sandbox-mismatch",
        ),
    ],
)
def test_library_functions_raise_refusal_instead_of_system_exit(
    agent_tree: tuple[Path, Path], markdown_text: str | None, expected_fragment: str
) -> None:
    source_dir, _ = agent_tree
    if markdown_text is not None:
        write_source_agent(source_dir, markdown_text)

    with pytest.raises(sync_agents.Refusal, match=expected_fragment):
        sync_agents.load_reusable_agents(source_dir=source_dir, repo_root=source_dir.parent)


@pytest.mark.parametrize(
    ("name", "codex_name", "description", "expected_description", "claude_tools", "sandbox_mode", "antigravity_tools"),
    [
        pytest.param(
            "demo-reader",
            "demo_reader",
            r'Reads \"carefully\".',
            r'"Reads \"carefully\"."',
            list(sync_agents.READ_TOOLS),
            "read-only",
            ["read_file", "run_command", "manage_task"],
            id="read-only-helper",
        ),
        pytest.param(
            "demo-writer",
            "demo_writer",
            "Writes files.",
            '"Writes files."',
            list(sync_agents.WRITE_TOOLS),
            "workspace-write",
            ["read_file", "edit_file", "write_file", "run_command", "manage_task"],
            id="workspace-write-helper",
        ),
    ],
)
def test_build_antigravity_agents_renders_helper_for_sandbox_mode(
    agent_tree: tuple[Path, Path],
    name: str,
    codex_name: str,
    description: str,
    expected_description: str,
    claude_tools: list[str],
    sandbox_mode: str,
    antigravity_tools: list[str],
) -> None:
    source_dir, _ = agent_tree
    write_source_agent(
        source_dir,
        agent_markdown(
            frontmatter_lines=[f"name: {name}", f'description: "{description}"'],
            tools=claude_tools,
            instructions="Helper instructions.",
            metadata=metadata_overrides(codex_name=codex_name, codex_sandbox_mode=sandbox_mode),
        ),
        filename=f"{name}.md",
    )
    write_source_agent(
        source_dir,
        agent_markdown(
            frontmatter_lines=["name: demo-relay", 'description: "Claude-only."'],
            tools=["Bash"],
            metadata={"codex": False},
        ),
        filename="demo-relay.md",
    )

    rendered = sync_agents.build_antigravity_agents(source_dir=source_dir, repo_root=source_dir.parent)

    assert list(rendered) == [f"{name}.md"]
    assert rendered[f"{name}.md"] == "\n".join(
        [
            "---",
            f"name: {name}",
            f"description: {expected_description}",
            "model: inherit",
            "mainAgent: false",
            "subagent: true",
            "commandExecutionPolicy: sandbox",
            "tools:",
            *(f"  - {tool}" for tool in antigravity_tools),
            "inheritMcp: false",
            "---",
            "",
            "Helper instructions.",
            "",
        ]
    )


def test_build_antigravity_agents_builds_all_shipped_helpers() -> None:
    expected = {f"{path.stem}.md" for path in sync_agents.CODEX_TARGET_DIR.glob("*.toml")}
    rendered = sync_agents.build_antigravity_agents()

    assert expected
    assert set(rendered) == expected
    assert all("inheritMcp: false" in content for content in rendered.values())
