"""Arrangement the hook tests and the fake-command tests share: a contract, the delegated line, a hook driver, fake executables and the one wait for a condition."""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from json_value import Json, JsonObject, json_collection, json_object, json_text
from script_under_test import HOOKS_DIRECTORY

DELEGATED_LINE = "Fixture brief opener: do only this brief."
CONTRACT_MARKER = "secret-contract-marker"


def contract_text(rule: str = "rule one") -> str:
    return (
        "# Contract\n\n## Head or helper\n\nWho is who.\n\n"
        "> Fixture brief opener:\n> do only this brief.\n\n"
        f"## Rules\n\n{CONTRACT_MARKER} {rule}\n"
    )


class HookMachine:
    """A temporary home whose contract link points into a temporary git checkout, with a plugin data directory beside it."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
        self.root = root
        self.monkeypatch = monkeypatch
        self.capsys = capsys
        self.home = root / "home"
        self.checkout = root / "checkout"
        self.data = root / "data"
        (self.home / ".claude").mkdir(parents=True)
        (self.checkout / "docs" / "contract").mkdir(parents=True)
        monkeypatch.setenv("HOME", str(self.home))
        monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(self.data))
        monkeypatch.setenv("GIT_AUTHOR_NAME", "Fixture")
        monkeypatch.setenv("GIT_AUTHOR_EMAIL", "fixture@example.invalid")
        monkeypatch.setenv("GIT_COMMITTER_NAME", "Fixture")
        monkeypatch.setenv("GIT_COMMITTER_EMAIL", "fixture@example.invalid")
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
        self.git("init", "-q", "-b", "main")
        self.commit(
            {"CONTRACT.md": contract_text(), "HEAD.md": "head rule one\n", "OPERATORS.md": "operator bound one\n"},
            "Start the contract",
        )
        self.link_contract()

    @property
    def contract_directory(self) -> Path:
        return self.checkout / "docs" / "contract"

    @property
    def state_files(self) -> list[Path]:
        return sorted(self.data.rglob("*.json"))

    def git(self, *arguments: str) -> str:
        return subprocess.run(
            ["git", "-C", str(self.checkout), *arguments], capture_output=True, text=True, check=True
        ).stdout.strip()

    def commit(self, files: dict[str, str], subject: str) -> None:
        for name, text in files.items():
            (self.contract_directory / name).parent.mkdir(parents=True, exist_ok=True)
            (self.contract_directory / name).write_text(text)
        self.git("add", "-A")
        self.git("commit", "-q", "-m", subject)

    def link_contract(self, target: Path | None = None) -> None:
        link = self.home / ".claude" / "CLAUDE.md"
        link.unlink(missing_ok=True)
        link.symlink_to(target or self.contract_directory / "CONTRACT.md")


def registered_hooks() -> list[tuple[str, str | None, JsonObject]]:
    """Every hook the plugin registers with the host, as its event, its group's matcher and its entry."""
    plugin = HOOKS_DIRECTORY.parent
    manifest: Json = json.loads((plugin / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
    declared: Json = json.loads((plugin / json_text(json_object(manifest)["hooks"])).read_text(encoding="utf-8"))
    events = json_object(json_object(declared)["hooks"])
    registered: list[tuple[str, str | None, JsonObject]] = []
    for event, groups in events.items():
        for group in map(json_object, json_collection(groups)):
            matcher = json_text(group["matcher"]) if "matcher" in group else None
            registered.extend((event, matcher, json_object(hook)) for hook in json_collection(group["hooks"]))
    return registered


def age_past_pruning(state_file: Path) -> None:
    """Date a session's state as last written eight days ago."""
    then = time.time() - 8 * 24 * 3600
    os.utime(state_file, (then, then))


def fire_hook(
    hook: ModuleType, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], event: str, session: str, **fields: object
) -> JsonObject:
    """Run the hook once as the host does and return the whole output it printed, or an empty dict."""
    payload = {"session_id": session, "hook_event_name": event, **fields}
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(payload)))
    hook.main()
    printed = capsys.readouterr().out
    output: Json = json.loads(printed) if printed else {}
    return json_object(output)


def permission_answer(output: JsonObject) -> tuple[str, str] | None:
    """Return the permission decision and reason a `PreToolUse` hook printed, or None when it printed nothing."""
    if not output:
        return None
    specific = json_object(output["hookSpecificOutput"])
    assert specific["hookEventName"] == "PreToolUse"
    return json_text(specific["permissionDecision"]), json_text(specific["permissionDecisionReason"])


def asked(answer: tuple[str, str] | None) -> tuple[str, str]:
    """The decision and reason of a call the hook answered."""
    assert answer is not None
    return answer


def injected_context(output: JsonObject, event: str) -> str:
    """Return the `additionalContext` of a hook's output, or an empty string when it printed nothing."""
    if not output:
        return ""
    specific = json_object(output["hookSpecificOutput"])
    assert specific["hookEventName"] == event
    return json_text(specific["additionalContext"])


def install_fake(bin_directory: Path, name: str, script: str) -> None:
    fake = bin_directory / name
    fake.write_text(script)
    fake.chmod(0o755)


def is_running(pid: int) -> bool:
    """False once the process is gone or an unreaped zombie; it may vanish between opening its stat and reading it."""
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] != "Z"
    except (FileNotFoundError, ProcessLookupError):
        return False


def wait_for(condition: Callable[[], object], what: str, seconds: float = 20) -> None:
    """Return once `condition` holds; raise an `AssertionError` naming `what` when it does not within `seconds`."""
    deadline = time.monotonic() + seconds
    while not condition():
        if time.monotonic() >= deadline:
            raise AssertionError(f"waited {seconds} seconds for {what}")
        time.sleep(0.05)


def wait_until_gone(pid: int) -> None:
    wait_for(lambda: not is_running(pid), f"process {pid} to end", 10)


def hanging_tool_with_a_child(marker: Path) -> str:
    """A fake tool that starts a child, records the child's pid in `marker` before it reads any input, and hangs."""
    return (
        f"#!{sys.executable}\nimport subprocess, sys, time\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(300)'])\n"
        f"open({str(marker)!r}, 'w').write(f'{{child.pid}}\\n')\n"
        "time.sleep(300)\n"
    )


def start_returns_once_recorded(monkeypatch: pytest.MonkeyPatch, marker: Path) -> None:
    """A process counts as started only once it has ended or a pid stands in `marker`, so a time limit that begins
    with the start cannot run out before the program has recorded its child."""

    class StartedOnceRecorded(subprocess.Popen[Any]):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            try:
                wait_for(
                    lambda: self.poll() is not None or (marker.exists() and marker.read_text().endswith("\n")),
                    "the program to record its child",
                    30,
                )
            except AssertionError:
                with self:
                    self.kill()
                raise

    monkeypatch.setattr(subprocess, "Popen", StartedOnceRecorded)
