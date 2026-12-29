from __future__ import annotations

import json
import shlex
from pathlib import Path

import pytest

from hook_fixtures import registered_hooks
from json_value import Json, JsonObject, json_collection, json_object, json_text
from script_under_test import HOOKS_DIRECTORY, REPOSITORY_ROOT

MANIFESTS = {
    "claude-marketplace": Path(".claude-plugin/marketplace.json"),
    "claude-plugin": Path("plugins/atelier/.claude-plugin/plugin.json"),
    "codex-plugin": Path("plugins/atelier/.codex-plugin/plugin.json"),
}

# What protects the operator is which event and tool start which hook, so the table stands here.
HOOK_REGISTRY = {
    ("SessionStart", None, "contract_change.py"),
    ("SessionStart", None, "oom_first.py"),
    ("UserPromptSubmit", None, "contract_change.py"),
    ("UserPromptSubmit", None, "fleet_plans.py"),
    ("PreToolUse", "SendMessage", "resume_cap.py"),
    ("PreToolUse", "Bash", "kill_scope.py"),
    ("PreToolUse", "Bash", "trash_ask.py"),
    ("PostToolBatch", None, "contract_change.py"),
}


def registered_program(command: str) -> Path:
    """The file a hook command runs, with the plugin root the host puts in."""
    _, program = shlex.split(command)
    return Path(program.replace("${CLAUDE_PLUGIN_ROOT}", str(HOOKS_DIRECTORY.parent)))


def declared_versions(manifest: JsonObject) -> list[Json]:
    entries = [manifest, *map(json_object, json_collection(manifest.get("plugins", [])))]
    return [entry["version"] for entry in entries if "version" in entry]


@pytest.mark.parametrize("path", MANIFESTS.values(), ids=MANIFESTS.keys())
def test_manifest_carries_no_version(path: Path) -> None:
    manifest: Json = json.loads((REPOSITORY_ROOT / path).read_text(encoding="utf-8"))

    assert declared_versions(json_object(manifest)) == [], (
        f"{path} pins a version, which stops its host from following new commits"
    )


def test_every_hook_program_is_registered_for_its_event_and_matcher() -> None:
    registry = {(event, matcher, registered_program(json_text(hook["command"])).name) for event, matcher, hook in registered_hooks()}
    programs = {path.name for path in HOOKS_DIRECTORY.glob("*.py") if 'if __name__ == "__main__":' in path.read_text(encoding="utf-8")}

    assert registry == HOOK_REGISTRY
    assert programs == {program for _, _, program in HOOK_REGISTRY}


def test_every_registered_hook_command_names_an_existing_file() -> None:
    commands = [json_text(hook["command"]) for _, _, hook in registered_hooks()]
    missing = [command for command in commands if not registered_program(command).is_file()]

    assert missing == []
