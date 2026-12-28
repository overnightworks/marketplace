"""Every program starts as its file does: the process runs, takes the entry guard and exits with the status the host reads."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
from script_under_test import HOOKS_DIRECTORY, REPOSITORY_ROOT, SCRIPTS_DIRECTORY

RESTART_SCRIPT = REPOSITORY_ROOT / "plugins" / "atelier" / "skills" / "session-restart" / "scripts" / "restart_sessions.py"
TRASH_SCRIPT = REPOSITORY_ROOT / "plugins" / "atelier" / "skills" / "pc-tidy" / "scripts" / "trash_entries.py"
SCAN_SCRIPT = REPOSITORY_ROOT / "plugins" / "atelier" / "skills" / "pc-security" / "scripts" / "scan_home.py"
TIDY_SCRIPT = REPOSITORY_ROOT / "plugins" / "atelier" / "skills" / "pc-tidy" / "scripts" / "tidy_home.py"
UNREADABLE_EVENT = "not json"

ENTRY_POINTS = [  # program, arguments, standard input, exit status, text its standard output holds
    pytest.param(SCRIPTS_DIRECTORY / "check_references.py", [], "", 0, "reference check passed", id="check-references-reads-this-checkout"),
    pytest.param(SCRIPTS_DIRECTORY / "check_skills.py", [], "", 0, "skill check passed", id="check-skills-reads-this-checkout"),
    pytest.param(SCRIPTS_DIRECTORY / "sync_agents.py", ["--check"], "", 0, "in sync", id="sync-agents-finds-no-difference"),
    pytest.param(SCRIPTS_DIRECTORY / "organisation_graph.py", ["--root", str(REPOSITORY_ROOT)], "", 0, "\"roles\"", id="organisation-graph-prints-the-graph"),
    pytest.param(SCRIPTS_DIRECTORY / "install_marketplace.py", ["--help"], "", 0, "usage:", id="install-marketplace-prints-its-usage"),
    pytest.param(RESTART_SCRIPT, ["--help"], "", 0, "usage:", id="restart-sessions-prints-its-usage"),
    pytest.param(SCAN_SCRIPT, ["--help"], "", 0, "usage:", id="scan-home-prints-its-usage"),
    pytest.param(TIDY_SCRIPT, ["--help"], "", 0, "usage:", id="tidy-home-prints-its-usage"),
    pytest.param(HOOKS_DIRECTORY / "contract_change.py", [], UNREADABLE_EVENT, 1, "", id="contract-change-fails-on-an-unreadable-event"),
    pytest.param(HOOKS_DIRECTORY / "fleet_plans.py", [], UNREADABLE_EVENT, 1, "", id="fleet-plans-fails-on-an-unreadable-event"),
    pytest.param(HOOKS_DIRECTORY / "resume_cap.py", [], UNREADABLE_EVENT, 1, "", id="resume-cap-fails-on-an-unreadable-event"),
    pytest.param(HOOKS_DIRECTORY / "kill_scope.py", [], UNREADABLE_EVENT, 1, "", id="kill-scope-fails-on-an-unreadable-event"),
    pytest.param(HOOKS_DIRECTORY / "trash_ask.py", [], UNREADABLE_EVENT, 1, "", id="trash-ask-fails-on-an-unreadable-event"),
    pytest.param(TRASH_SCRIPT, [], "", 2, "run it from Claude Code", id="trash-entries-refuses-outside-claude-code"),
    pytest.param(HOOKS_DIRECTORY / "oom_first.py", [], "", 0, "no session process found", id="oom-first-reports-a-missing-session"),
]


@pytest.mark.parametrize(("program", "arguments", "standard_input", "exit_status", "printed"), ENTRY_POINTS)
def test_program_run_as_a_file_exits_with_its_status(
    program: Path, arguments: list[str], standard_input: str, exit_status: int, printed: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("CLAUDE_PID", raising=False)
    monkeypatch.delenv("CLAUDECODE", raising=False)
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path))
    monkeypatch.setenv("HOME", str(tmp_path))
    result = subprocess.run(
        [sys.executable, str(program), *arguments], input=standard_input, capture_output=True, text=True, check=False
    )
    assert result.returncode == exit_status, result.stderr
    assert printed in result.stdout
