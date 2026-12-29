from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import TypedDict

import pytest

from install_fixtures import (
    CLAUDE_PRESENT,
    CODEX_FROM_LOCAL,
    Machine,
    bind_codex_jobs,
    bind_machine,
    install,
)
from json_value import Json, JsonObject


VALID_AGENT = """---
name: sample-helper
description: "Sample helper agent."
model: haiku
effort: medium
tools:
  - Read
  - Grep
  - Glob
  - Bash
  - Skill
# atelier-agent {"codex_name": "sample_helper", "codex_sandbox_mode": "read-only"}
---

Purpose:
- Help in tests.
"""

VALID_MANIFEST: JsonObject = {
    "name": "atelier",
    "displayName": "Atelier",
    "description": "Test plugin.",
    "author": {"name": "Operator"},
}
VALID_MCP: JsonObject = {"mcpServers": {"aco": {"type": "stdio", "command": "aco", "args": ["mcp"]}}}
TWO_SECTION_CONTRACT = "# First\nBody one.\n\n# Second\nBody two.\n"


class FakePluginParts(TypedDict, total=False):
    """The parts of `build_fake_plugin` a malformed case replaces."""

    manifest: Json
    manifest_raw: str
    mcp: Json
    mcp_raw: str
    agent_text: str


@pytest.fixture
def machine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Machine:
    return bind_machine(tmp_path, monkeypatch)


def build_fake_plugin(
    root: Path,
    *,
    manifest: Json = VALID_MANIFEST,
    manifest_raw: str | None = None,
    mcp: Json = VALID_MCP,
    mcp_raw: str | None = None,
    agent_text: str = VALID_AGENT,
) -> Path:
    plugin = root / "plugin"
    (plugin / ".claude-plugin").mkdir(parents=True)
    if manifest_raw is not None:
        (plugin / ".claude-plugin" / "plugin.json").write_text(manifest_raw, encoding="utf-8")
    elif manifest is not None:
        (plugin / ".claude-plugin" / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
    if mcp_raw is not None:
        (plugin / ".mcp.json").write_text(mcp_raw, encoding="utf-8")
    elif mcp is not None:
        (plugin / ".mcp.json").write_text(json.dumps(mcp), encoding="utf-8")
    (plugin / "skills" / "demo").mkdir(parents=True)
    (plugin / "skills" / "demo" / "SKILL.md").write_text("# Demo\n", encoding="utf-8")
    (plugin / "hooks").mkdir()
    for module in ("contract_change.py", "child_process.py", "json_value.py"):
        (plugin / "hooks" / module).write_text("", encoding="utf-8")
    (plugin / "agents").mkdir()
    (plugin / "agents" / "sample-helper.md").write_text(agent_text, encoding="utf-8")
    return plugin


def test_installs_staged_antigravity_plugin_when_agy_is_on_path(
    machine: Machine, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    captured = tmp_path / "captured"
    machine.install_provider("agy", {"capture_to": str(captured)})

    assert install.main([]) == 0

    output = capsys.readouterr().out
    assert "agy: atelier installed or updated" in output
    assert "Antigravity" in output
    [command] = machine.commands()
    assert command.startswith("agy plugin install ")
    staged_path = Path(command.removeprefix("agy plugin install "))
    assert not staged_path.exists()

    manifest = json.loads((captured / "plugin.json").read_text(encoding="utf-8"))
    assert set(manifest) == {"name", "displayName", "description", "author"}
    assert "version" not in manifest

    source_mcp = json.loads((install.ATELIER_PLUGIN / ".mcp.json").read_text(encoding="utf-8"))
    mcp = json.loads((captured / "mcp_config.json").read_text(encoding="utf-8"))
    assert set(mcp["mcpServers"]) == set(source_mcp["mcpServers"])
    assert all(cfg.get("type") != "stdio" for cfg in mcp["mcpServers"].values())

    expected_skills = sorted(p.name for p in (install.ATELIER_PLUGIN / "skills").iterdir() if p.is_dir())
    assert sorted(p.name for p in (captured / "skills").iterdir() if p.is_dir()) == expected_skills
    assert list(captured.rglob("__pycache__")) == []
    assert list(captured.rglob("*.pyc")) == []

    expected_agents = {f"{p.stem}.md" for p in (install.ATELIER_PLUGIN / ".codex" / "agents").glob("*.toml")}
    agent_paths = list((captured / "agents").glob("*.md"))
    assert expected_agents
    assert {p.name for p in agent_paths} == expected_agents
    for agent_path in agent_paths:
        content = agent_path.read_text(encoding="utf-8")
        assert "inheritMcp: false" in content
        assert "model: inherit" in content


@pytest.mark.parametrize(
    "script",
    sorted(
        path.relative_to(install.ATELIER_PLUGIN)
        for path in install.ATELIER_PLUGIN.glob("skills/*/scripts/*.py")
    ),
    ids=Path.as_posix,
)
def test_staged_skill_script_resolves_its_imports(machine: Machine, tmp_path: Path, script: Path) -> None:
    captured = tmp_path / "captured"
    machine.install_provider("agy", {"capture_to": str(captured)})

    assert install.main([]) == 0

    # -I leaves out the script's own directory, which running the script itself puts first.
    load = (
        "import os, runpy, sys; "
        "sys.path.insert(0, os.path.dirname(sys.argv[1])); "
        "runpy.run_path(sys.argv[1])"
    )
    loaded = subprocess.run(
        [sys.executable, "-I", "-c", load, str(captured / script)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert loaded.returncode == 0, loaded.stderr


def test_skips_agy_when_not_on_path_and_still_syncs_antigravity_contract(
    machine: Machine, capsys: pytest.CaptureFixture[str]
) -> None:
    assert install.main([]) == 0

    assert "agy: not on PATH, skipped" in capsys.readouterr().out
    assert machine.commands() == []
    assert list(machine.antigravity_rules.glob("atelier-contract-*.md"))


def test_stages_from_repo_root_with_from_checkout(machine: Machine, tmp_path: Path) -> None:
    captured = tmp_path / "captured"
    machine.install_provider("agy", {"capture_to": str(captured)})

    assert install.main(["--from-checkout"]) == 0

    assert len(machine.commands()) == 1
    assert (captured / "plugin.json").exists()


def test_runs_antigravity_after_claude_and_before_waiting_for_codex_jobs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    codex_jobs = bind_codex_jobs(monkeypatch)
    machine = bind_machine(tmp_path, monkeypatch, codex_jobs)
    machine.install_provider("claude", CLAUDE_PRESENT)
    machine.install_provider("agy", {})
    machine.install_provider("codex", CODEX_FROM_LOCAL)
    codex_jobs.polls = [[install.CodexJob(pid="1", age_seconds=None, directory=None)], []]

    assert install.main([]) == 0

    before_wait = codex_jobs.commands_at_pause[0]
    assert "claude plugin update atelier@atelier" in before_wait
    assert before_wait[-1].startswith("agy plugin install ")
    assert not any(cmd.startswith("codex") for cmd in before_wait)


def test_stops_with_agy_exit_status_when_agy_install_fails(
    machine: Machine, capsys: pytest.CaptureFixture[str]
) -> None:
    machine.install_provider("agy", {"fail_on": "plugin install"})

    assert install.main([]) == 7

    assert "exited with status 7" in capsys.readouterr().err


def test_staging_excludes_pycache_and_preserves_non_stdio_mcp_and_string_author(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    plugin = build_fake_plugin(
        tmp_path,
        manifest={**VALID_MANIFEST, "author": "Solo Author", "hooks": "./hooks/claude-hooks.json"},
        mcp={
            "mcpServers": {
                "aco": {"type": "stdio", "command": "aco", "args": ["mcp"]},
                "remote": {"type": "http", "url": "https://example.invalid/mcp"},
                "plain": {"command": "tool"},
            }
        },
    )
    pycache = plugin / "skills" / "demo" / "__pycache__"
    pycache.mkdir()
    (pycache / "mod.cpython-314.pyc").write_bytes(b"bytecode")
    (plugin / "skills" / "demo" / "stray.pyc").write_bytes(b"bytecode")
    monkeypatch.setattr(install, "ATELIER_PLUGIN", plugin)

    staged = tmp_path / "staged"
    install.stage_antigravity_plugin(staged)

    assert json.loads((staged / "plugin.json").read_text(encoding="utf-8")) == {
        "name": "atelier",
        "displayName": "Atelier",
        "description": "Test plugin.",
        "author": "Solo Author",
    }
    assert json.loads((staged / "mcp_config.json").read_text(encoding="utf-8")) == {
        "mcpServers": {
            "aco": {"command": "aco", "args": ["mcp"]},
            "remote": {"type": "http", "url": "https://example.invalid/mcp"},
            "plain": {"command": "tool"},
        }
    }
    assert (staged / "skills" / "demo" / "SKILL.md").exists()
    assert not (staged / "skills" / "demo" / "__pycache__").exists()
    assert not (staged / "skills" / "demo" / "stray.pyc").exists()


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        pytest.param({"manifest": None}, "cannot be read as JSON", id="missing-manifest"),
        pytest.param({"manifest_raw": "{bad"}, "cannot be read as JSON", id="invalid-manifest-json"),
        pytest.param({"manifest_raw": "[]"}, "is not a JSON object", id="manifest-not-an-object"),
        pytest.param({"manifest": {**VALID_MANIFEST, "version": "1.0.0"}}, "version", id="manifest-declares-version"),
        pytest.param({"manifest": {**VALID_MANIFEST, "name": ""}}, "`name`", id="manifest-empty-name"),
        pytest.param({"manifest": {**VALID_MANIFEST, "displayName": 5}}, "`displayName`", id="manifest-non-string-display-name"),
        pytest.param({"manifest": {**VALID_MANIFEST, "description": "  "}}, "`description`", id="manifest-blank-description"),
        pytest.param({"manifest": {**VALID_MANIFEST, "author": ""}}, "`author`", id="manifest-empty-string-author"),
        pytest.param({"manifest": {**VALID_MANIFEST, "author": {}}}, "`author`", id="manifest-empty-dict-author"),
        pytest.param({"manifest": {**VALID_MANIFEST, "author": 42}}, "`author`", id="manifest-invalid-author-type"),
        pytest.param({"mcp_raw": "{bad"}, "cannot be read as JSON", id="invalid-mcp-json"),
        pytest.param({"mcp": {}}, "`mcpServers`", id="missing-mcp-servers"),
        pytest.param({"mcp": {"mcpServers": []}}, "`mcpServers`", id="mcp-servers-not-dict"),
        pytest.param({"mcp": {"mcpServers": {"aco": "bad"}}}, "`mcpServers`", id="server-entry-not-dict"),
        pytest.param({"agent_text": "no frontmatter\n"}, "must start with YAML frontmatter", id="agent-refusal"),
    ],
)
def test_staging_rejects_malformed_plugin_source(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kwargs: FakePluginParts, expected: str
) -> None:
    plugin = build_fake_plugin(tmp_path, **kwargs)
    monkeypatch.setattr(install, "ATELIER_PLUGIN", plugin)

    with pytest.raises(install.InstallError, match=expected):
        install.stage_antigravity_plugin(tmp_path / "staged")

    assert not (tmp_path / "staged").exists()


def test_syncs_shipped_contract_into_antigravity_rules_within_byte_limit(machine: Machine) -> None:
    assert install.main([]) == 0

    rule_paths = sorted(
        machine.antigravity_rules.glob("atelier-contract-*.md"),
        key=lambda path: int(path.stem.removeprefix("atelier-contract-")),
    )
    assert rule_paths

    bodies: list[str] = []
    for path in rule_paths:
        text = path.read_text(encoding="utf-8")
        assert text.startswith("---\ntrigger: always_on\n")
        assert text.endswith("\n")
        assert len(text.encode("utf-8")) <= install.ANTIGRAVITY_RULE_BYTE_LIMIT
        _frontmatter, separator, body = text.partition("\n---\n\n")
        assert separator == "\n---\n\n"
        bodies.append(body.strip())
    assert "\n\n".join(bodies) == install.CONTRACT.read_text(encoding="utf-8").strip()


@pytest.mark.parametrize(
    ("contract_text", "expected_descriptions", "expected_snippets"),
    [
        pytest.param(
            "Preamble rule.\n\n# First\nBody one.\n",
            ['"Atelier global contract"', '"Atelier global contract (First)"'],
            ["Preamble rule.\n", "# First\nBody one.\n"],
            id="non-empty-preamble-before-first-heading",
        ),
        pytest.param(
            "Only body without headings.\nSecond line.\n",
            ['"Atelier global contract"'],
            ["Only body without headings.\nSecond line.\n"],
            id="zero-headings",
        ),
        pytest.param(
            "\n\n# Only\nBody.\n",
            ['"Atelier global contract (Only)"'],
            ["# Only\nBody.\n"],
            id="leading-blank-lines-ignored",
        ),
    ],
)
def test_splits_contract_with_preamble_or_no_headings(
    machine: Machine,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    contract_text: str,
    expected_descriptions: list[str],
    expected_snippets: list[str],
) -> None:
    contract = tmp_path / "CONTRACT.md"
    contract.write_text(contract_text, encoding="utf-8")
    monkeypatch.setattr(install, "CONTRACT", contract)

    install.sync_antigravity_contract(machine.home)

    files = sorted(machine.antigravity_rules.glob("atelier-contract-*.md"))
    assert [f.name for f in files] == [f"atelier-contract-{i}.md" for i in range(1, len(expected_descriptions) + 1)]
    for path, description, snippet in zip(files, expected_descriptions, expected_snippets, strict=True):
        content = path.read_text(encoding="utf-8")
        assert content == f"---\ntrigger: always_on\ndescription: {description}\n---\n\n{snippet}"


def test_removes_stale_contract_rules_and_preserves_user_rules(
    machine: Machine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    contract = tmp_path / "CONTRACT.md"
    contract.write_text(TWO_SECTION_CONTRACT, encoding="utf-8")
    monkeypatch.setattr(install, "CONTRACT", contract)

    machine.antigravity_rules.mkdir(parents=True)
    (machine.antigravity_rules / "atelier-contract-1.md").write_text("old 1", encoding="utf-8")
    (machine.antigravity_rules / "atelier-contract-3.md").write_text("stale 3", encoding="utf-8")
    user_rule = machine.antigravity_rules / "personal-notes.md"
    user_rule.write_text("keep me\n", encoding="utf-8")

    install.sync_antigravity_contract(machine.home)

    assert sorted(p.name for p in machine.antigravity_rules.iterdir()) == [
        "atelier-contract-1.md",
        "atelier-contract-2.md",
        "personal-notes.md",
    ]
    assert user_rule.read_text(encoding="utf-8") == "keep me\n"


@pytest.mark.parametrize("content", ["", "   \n\t\n"])
def test_refuses_empty_contract_without_deleting_existing_rules(
    machine: Machine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, content: str
) -> None:
    machine.antigravity_rules.mkdir(parents=True)
    existing = machine.antigravity_rules / "atelier-contract-1.md"
    existing.write_text("previous", encoding="utf-8")
    contract = tmp_path / "CONTRACT.md"
    contract.write_text(content, encoding="utf-8")
    monkeypatch.setattr(install, "CONTRACT", contract)

    with pytest.raises(install.InstallError, match="contract source is empty"):
        install.sync_antigravity_contract(machine.home)

    assert existing.read_text(encoding="utf-8") == "previous"
    assert sorted(p.name for p in machine.antigravity_rules.iterdir()) == ["atelier-contract-1.md"]


def test_refuses_contract_chunk_exceeding_byte_limit_before_writing(
    machine: Machine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    machine.antigravity_rules.mkdir(parents=True)
    existing = machine.antigravity_rules / "atelier-contract-1.md"
    existing.write_text("previous", encoding="utf-8")
    contract = tmp_path / "CONTRACT.md"
    # Multi-byte UTF-8 characters push full rendered UTF-8 bytes over 24,000 while char count stays below 24,000.
    contract.write_text("# Huge\n" + ("ä" * 12_000) + "\n", encoding="utf-8")
    monkeypatch.setattr(install, "CONTRACT", contract)

    with pytest.raises(install.InstallError, match="24000-byte limit"):
        install.sync_antigravity_contract(machine.home)

    assert existing.read_text(encoding="utf-8") == "previous"
    assert sorted(p.name for p in machine.antigravity_rules.iterdir()) == ["atelier-contract-1.md"]


@pytest.mark.parametrize("kind", ["symlink-to-dir", "dangling-symlink", "regular-file"])
def test_refuses_invalid_rules_dir_without_modifying_it(
    machine: Machine, tmp_path: Path, capsys: pytest.CaptureFixture[str], kind: str
) -> None:
    machine.install_provider("agy", {})
    rules = machine.antigravity_rules
    rules.parent.mkdir(parents=True)
    if kind == "regular-file":
        rules.write_text("mine", encoding="utf-8")
    elif kind == "symlink-to-dir":
        target = tmp_path / "real-rules"
        target.mkdir()
        rules.symlink_to(target)
    else:
        rules.symlink_to(tmp_path / "missing-rules")

    assert install.main([]) == 1

    assert str(rules) in capsys.readouterr().err
    assert machine.commands() == []
    if kind == "regular-file":
        assert rules.read_text(encoding="utf-8") == "mine"
    else:
        assert rules.is_symlink()


@pytest.mark.parametrize(
    ("filename", "kind"),
    [
        pytest.param("atelier-contract-2.md", "symlink", id="target-symlink"),
        pytest.param("atelier-contract-2.md", "dangling-symlink", id="target-dangling-symlink"),
        pytest.param("atelier-contract-2.md", "directory", id="target-directory"),
        pytest.param("atelier-contract-3.md", "symlink", id="stale-symlink"),
        pytest.param("atelier-contract-3.md", "directory", id="stale-directory"),
    ],
)
def test_refuses_symlink_or_directory_at_contract_rule_path_before_writing_or_unlinking(
    machine: Machine,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    filename: str,
    kind: str,
) -> None:
    contract = tmp_path / "CONTRACT.md"
    contract.write_text(TWO_SECTION_CONTRACT, encoding="utf-8")
    monkeypatch.setattr(install, "CONTRACT", contract)

    machine.install_provider("agy", {})
    machine.antigravity_rules.mkdir(parents=True)
    kept = machine.antigravity_rules / "atelier-contract-1.md"
    kept.write_text("previous", encoding="utf-8")
    bad = machine.antigravity_rules / filename
    if kind == "directory":
        bad.mkdir()
    elif kind == "symlink":
        target = tmp_path / "elsewhere.md"
        target.write_text("elsewhere", encoding="utf-8")
        bad.symlink_to(target)
    else:
        bad.symlink_to(tmp_path / "missing.md")

    assert install.main([]) == 1

    assert str(bad) in capsys.readouterr().err
    assert kept.read_text(encoding="utf-8") == "previous"
    assert machine.commands() == []
    assert bad.is_dir() if kind == "directory" else bad.is_symlink()
