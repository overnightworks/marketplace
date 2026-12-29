"""Shared fake-machine and provider fixtures for installer tests."""

from __future__ import annotations

import json
import sys
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

from hook_fixtures import install_fake
from json_value import JsonObject
from script_under_test import load_script

if TYPE_CHECKING:
    from install_marketplace import CodexJob


install = load_script("install_marketplace")

FAKE_PROVIDER = f"""#!{sys.executable}
import json, os, shutil, sys
from pathlib import Path

provider = sys.argv[0].rsplit("/", 1)[-1]
state = json.loads(Path(os.environ["FAKE_PROVIDER_STATE"]).read_text())[provider]
command = " ".join(sys.argv[1:])
with Path(os.environ["FAKE_PROVIDER_LOG"]).open("a") as log:
    log.write(provider + " " + command + "\\n")
capture_to = state.get("capture_to")
if capture_to and sys.argv[1:3] == ["plugin", "install"] and len(sys.argv) == 4:
    dest = Path(capture_to)
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(sys.argv[3], dest)
fail_on = state.get("fail_on")
if fail_on and (command == fail_on or command.startswith(fail_on + " ")):
    sys.exit(7)
if command.endswith("list --json"):
    print(json.dumps(state[command]))
"""

CODEX_ABSENT: JsonObject = {"plugin marketplace list --json": {"marketplaces": []}}
CODEX_FROM_GITHUB: JsonObject = {
    "plugin marketplace list --json": {
        "marketplaces": [{"name": "atelier", "marketplaceSource": {"sourceType": "git"}}]
    }
}
CODEX_FROM_LOCAL: JsonObject = {
    "plugin marketplace list --json": {
        "marketplaces": [{"name": "atelier", "marketplaceSource": {"sourceType": "local"}}]
    }
}
CLAUDE_ABSENT: JsonObject = {"plugin marketplace list --json": [], "plugin list --json": []}
CLAUDE_PRESENT: JsonObject = {
    "plugin marketplace list --json": [{"name": "atelier"}],
    "plugin list --json": [{"id": "atelier@atelier"}],
}


class Machine:
    """A temporary home and PATH holding fake provider CLIs that record their argv."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.home = root / "home"
        self.home.mkdir()
        self.bin = root / "bin"
        self.bin.mkdir()
        self.log = root / "log"
        self.drop_in = root / "etc" / "50-marketplace.json"
        monkeypatch.setattr(install, "MANAGED_DROP_IN", self.drop_in)
        self.state_file = root / "state.json"
        self.state: dict[str, JsonObject] = {}
        monkeypatch.setenv("HOME", str(self.home))
        monkeypatch.setenv("PATH", str(self.bin))
        monkeypatch.setenv("FAKE_PROVIDER_STATE", str(self.state_file))
        monkeypatch.setenv("FAKE_PROVIDER_LOG", str(self.log))

    def install_provider(self, name: str, state: JsonObject) -> None:
        install_fake(self.bin, name, FAKE_PROVIDER)
        self.state.setdefault(name, {}).update(state)
        self.state_file.write_text(json.dumps(self.state))

    def commands(self) -> list[str]:
        return self.log.read_text().splitlines() if self.log.exists() else []

    def contract_link(self, relative: str) -> Path:
        return self.home / relative

    @property
    def antigravity_rules(self) -> Path:
        return self.home / ".gemini" / "config" / "rules"

    @property
    def managed_copy(self) -> Path:
        return self.home / ".local" / "share" / "marketplace" / "claude-managed.json"

    @property
    def user_settings(self) -> Path:
        return self.home / ".claude" / "settings.json"

    def link_drop_in(self) -> None:
        self.drop_in.parent.mkdir(parents=True, exist_ok=True)
        self.drop_in.symlink_to(self.managed_copy)

    def write_user_settings(self, text: str) -> Path:
        self.user_settings.parent.mkdir(parents=True, exist_ok=True)
        self.user_settings.write_text(text)
        return self.user_settings


class CodexJobs:
    """Running jobs the script sees in turn (the last list repeats); sleeps are recorded, not slept."""

    def __init__(self) -> None:
        self.polls: list[list[CodexJob]] = [[]]
        self.pauses: list[float] = []
        self.commands_at_pause: list[list[str]] = []
        self.read_commands: Callable[[], list[str]] = list

    def pause(self, seconds: float) -> None:
        self.pauses.append(seconds)
        self.commands_at_pause.append(self.read_commands())

    def find(self) -> list[CodexJob]:
        return self.polls.pop(0) if len(self.polls) > 1 else self.polls[0]


def bind_codex_jobs(monkeypatch: pytest.MonkeyPatch) -> CodexJobs:
    jobs = CodexJobs()
    monkeypatch.setattr(install, "find_codex_jobs", jobs.find)
    monkeypatch.setattr(install, "pause", jobs.pause)
    return jobs


def bind_machine(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, codex_jobs: CodexJobs | None = None
) -> Machine:
    jobs = bind_codex_jobs(monkeypatch) if codex_jobs is None else codex_jobs
    environment = Machine(tmp_path, monkeypatch)
    jobs.read_commands = environment.commands
    return environment
