from __future__ import annotations

import json
import shlex
import subprocess
from collections.abc import Callable

import pytest

from hook_fixtures import CONTRACT_MARKER, DELEGATED_LINE, HookMachine, age_past_pruning, contract_text, fire_hook, injected_context
from json_value import Json, JsonObject, json_object
from script_under_test import HOOKS_DIRECTORY, load_script


contract_change = load_script("contract_change", HOOKS_DIRECTORY)


class Machine(HookMachine):
    def fire(self, event: str, session: str = "head-session", **fields: object) -> str:
        """Run the hook once as the host does and return the context it injected, or an empty string."""
        return injected_context(fire_hook(contract_change, self.monkeypatch, self.capsys, event, session, **fields), event)

    def start(self, session: str = "head-session", source: str = "startup") -> str:
        return self.fire("SessionStart", session, source=source)

    def prompt(self, text: str = "Work on the board.", session: str = "head-session", **fields: object) -> str:
        return self.fire("UserPromptSubmit", session, prompt=text, **fields)

    def batch(self, session: str = "head-session", **fields: object) -> str:
        return self.fire("PostToolBatch", session, **fields)

    def running_head(self, session: str = "head-session") -> None:
        self.start(session)
        assert self.prompt(session=session) == ""


def read_events(machine: Machine) -> dict[str, Callable[[], str]]:
    return {"prompt": machine.prompt, "batch": machine.batch}


@pytest.mark.parametrize("event", ["prompt", "batch"])
@pytest.mark.parametrize("file_name", ["CONTRACT.md", "HEAD.md", "OPERATORS.md"])
def test_running_head_gets_the_diff_and_the_subject_of_a_changed_contract_file(
    machine: Machine, event: str, file_name: str
) -> None:
    machine.running_head()
    machine.commit({file_name: "a changed line\n"}, "Tighten the changed rule")

    hint = read_events(machine)[event]()

    assert f"diff --git a/docs/contract/{file_name} b/docs/contract/{file_name}" in hint
    assert "+a changed line" in hint
    assert "Tighten the changed rule" in hint


def test_a_markdown_file_added_to_the_contract_directory_is_told_when_it_changes(machine: Machine) -> None:
    machine.running_head()
    machine.commit({"CODE.md": "code rule\n"}, "Add the code policy")
    assert "+code rule" in machine.batch()

    machine.commit({"CODE.md": "code rule two\n"}, "Tighten the code policy")

    assert "+code rule two" in machine.batch()


@pytest.mark.parametrize("file_name", ["Prüfung.md", "with space.md"])
def test_a_markdown_file_with_an_unusual_name_is_told_when_it_changes(machine: Machine, file_name: str) -> None:
    machine.commit({file_name: "first\n"}, "Add the file")
    machine.running_head()
    machine.commit({file_name: "second\n"}, "Change the file")

    assert "+second" in machine.batch()


def test_a_change_inside_a_directory_named_like_a_markdown_file_is_not_told(machine: Machine) -> None:
    machine.commit({"folder.md/inner.txt": "x\n"}, "Add the directory")
    machine.running_head()
    machine.commit({"folder.md/inner.txt": "y\n"}, "Change inside the directory")

    assert machine.batch() == ""


def test_a_contract_file_removed_from_the_directory_is_told(machine: Machine) -> None:
    machine.running_head()
    machine.git("rm", "-q", "docs/contract/HEAD.md")
    machine.git("commit", "-q", "-m", "Remove the head file")

    assert "-head rule one" in machine.batch()


@pytest.mark.parametrize("event", ["prompt", "batch"])
def test_hook_prints_nothing_while_the_contract_is_unchanged(machine: Machine, event: str) -> None:
    machine.running_head()

    assert read_events(machine)[event]() == ""


def test_a_commit_that_leaves_the_contract_files_alone_prints_nothing(machine: Machine) -> None:
    machine.running_head()
    (machine.checkout / "README.md").write_text("elsewhere\n")
    machine.git("add", "-A")
    machine.git("commit", "-q", "-m", "Change something else")

    assert machine.batch() == ""


def subagent_batch(machine: Machine) -> str:
    return machine.batch("shared-session", agent_id="agent-1")


def subagent_prompt(machine: Machine) -> str:
    return machine.prompt(session="shared-session", agent_id="agent-1")


@pytest.mark.parametrize(
    "helper_event",
    [subagent_batch, subagent_prompt],
    ids=["subagent batch", "subagent prompt"],
)
def test_a_subagent_gets_nothing_and_leaves_the_head_baseline_alone(machine: Machine, helper_event: Callable[[Machine], str]) -> None:
    machine.running_head("shared-session")
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")

    assert helper_event(machine) == ""
    assert "+" + CONTRACT_MARKER + " rule two" in machine.batch("shared-session")


@pytest.mark.parametrize(
    "first_prompt",
    [
        DELEGATED_LINE + " Build item 1.",
        "Fixture brief opener:\n   do  only this\tbrief.\nBuild item 1.",
        "> " + DELEGATED_LINE + " Build item 1.",
        "> Fixture brief opener:\n> do only this brief.\nBuild item 1.",
    ],
    ids=["exact", "whitespace differs", "quoted unwrapped", "quoted and wrapped"],
)
def test_a_session_whose_first_prompt_opens_with_the_delegated_line_gets_nothing(
    machine: Machine, first_prompt: str
) -> None:
    machine.start("helper-session")
    assert machine.prompt(first_prompt, "helper-session") == ""
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")

    assert machine.batch("helper-session") == ""
    assert machine.prompt("More work.", "helper-session") == ""


def test_a_resumed_head_keeps_its_role_and_only_moves_the_baseline(machine: Machine) -> None:
    machine.running_head()
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change while away")

    assert machine.start(source="resume") == ""
    assert machine.batch() == ""
    machine.commit({"CONTRACT.md": contract_text("rule three")}, "Change after resume")
    hint = machine.batch()

    assert "Change after resume" in hint
    assert "Change while away" not in hint


def test_a_resumed_helper_stays_a_helper(machine: Machine) -> None:
    machine.start("helper-session")
    machine.prompt(DELEGATED_LINE, "helper-session")
    machine.start("helper-session", source="resume")
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")

    assert machine.prompt("Continue.", "helper-session") == ""


def test_a_session_with_no_role_hears_nothing_until_its_first_prompt_decides(machine: Machine) -> None:
    machine.start()
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")

    assert machine.batch() == ""
    assert "Change the rule" in machine.prompt()


def test_a_session_with_no_state_file_takes_a_new_baseline_silently(machine: Machine) -> None:
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change before the hook saw the session")

    assert machine.prompt() == ""
    machine.commit({"CONTRACT.md": contract_text("rule three")}, "Change after the baseline")
    assert "Change after the baseline" in machine.batch()


def test_an_unreadable_state_file_means_a_new_baseline_silently(machine: Machine) -> None:
    machine.running_head()
    machine.state_files[0].write_text("{not json")
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")

    assert machine.batch() == ""
    assert json.loads(machine.state_files[0].read_text())["role"] is None


def test_a_stored_commit_that_is_no_text_ends_the_hook_loudly_and_leaves_the_state_alone(machine: Machine) -> None:
    machine.running_head()
    state_file = machine.state_files[0]
    damaged = json.dumps(json.loads(state_file.read_text()) | {"seen": {"commit": 5, "blobs": {}}})
    state_file.write_text(damaged)

    with pytest.raises(TypeError):
        machine.batch()

    assert state_file.read_text() == damaged


def as_an_empty_array(_blobs: JsonObject) -> Json:
    return []


def as_a_list_of_pairs(blobs: JsonObject) -> Json:
    return [[name, blob] for name, blob in blobs.items()]


@pytest.mark.parametrize(
    "stored_as",
    [as_an_empty_array, as_a_list_of_pairs],
    ids=["an empty array", "a list of pairs"],
)
def test_a_stored_baseline_whose_blobs_are_pairs_is_still_compared(machine: Machine, stored_as: Callable[[JsonObject], Json]) -> None:
    machine.running_head()
    state_file = machine.state_files[0]
    loaded: Json = json.loads(state_file.read_text())
    state = json_object(loaded)
    seen = json_object(state["seen"])
    seen["blobs"] = stored_as(json_object(seen["blobs"]))
    state_file.write_text(json.dumps(state))
    machine.commit({"HEAD.md": "a changed head rule\n"}, "Change the head file")

    assert "Change the head file" in machine.batch()


def test_a_stored_baseline_gone_from_history_is_said_once_and_taken_again(machine: Machine) -> None:
    machine.running_head()
    state_file = machine.state_files[0]
    state = json.loads(state_file.read_text())
    state["seen"] = {"commit": "deadbeef", "blobs": {"CONTRACT.md": "aaaa", "HEAD.md": "bbbb", "OPERATORS.md": "cccc"}}
    state_file.write_text(json.dumps(state))
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")

    told = machine.batch()

    assert "is gone from" in told
    assert str(machine.contract_directory) in told
    assert "history was rewritten" in told
    assert "baseline is taken again" in told
    assert "\n" not in told
    assert machine.batch() == ""
    assert json.loads(state_file.read_text())["seen"]["commit"] == machine.git("rev-parse", "HEAD")


def test_a_state_write_that_fails_leaves_no_temporary_file(machine: Machine) -> None:
    (machine.data / "contract-change" / "head-session.json").mkdir(parents=True)

    with pytest.raises(OSError):
        machine.start()

    assert list(machine.data.rglob("*.tmp")) == []


def test_a_session_start_tolerates_a_state_file_that_vanishes_before_pruning(machine: Machine) -> None:
    machine.running_head()
    state_directory = machine.data / "contract-change"
    (state_directory / "vanished.json").symlink_to(machine.root / "no-such-state")

    machine.start("new-session")

    assert "new-session" in {file.stem for file in machine.state_files}


def unprompted_session(machine: Machine) -> None:
    machine.start()


def session_without_state(machine: Machine) -> None:
    pass


@pytest.mark.parametrize(
    "arrange_session",
    [Machine.running_head, unprompted_session, session_without_state],
    ids=["decided head", "no role yet", "no state"],
)
def test_a_compacted_head_is_ordered_to_read_the_whole_head_file(machine: Machine, arrange_session: Callable[[Machine], None]) -> None:
    arrange_session(machine)

    hint = machine.start(source="compact")

    assert f"Read the whole file {machine.contract_directory / 'HEAD.md'}" in hint
    assert "with the Read tool before your next step" in hint


@pytest.mark.parametrize(
    "fields",
    [{"session": "helper-session"}, {"agent_id": "agent-1"}],
    ids=["helper session", "subagent"],
)
def test_a_compacted_helper_or_subagent_gets_nothing(machine: Machine, fields: dict[str, str]) -> None:
    machine.running_head()
    machine.start("helper-session")
    machine.prompt(DELEGATED_LINE, "helper-session")

    assert machine.fire("SessionStart", source="compact", **fields) == ""


@pytest.mark.parametrize("event", ["prompt", "batch"])
def test_a_change_not_seen_before_a_compaction_is_still_told_after_it(machine: Machine, event: str) -> None:
    machine.running_head()
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")

    machine.start(source="compact")

    assert "Change the rule" in read_events(machine)[event]()


def test_a_change_is_told_once_and_the_next_change_only_by_its_own_lines(machine: Machine) -> None:
    machine.running_head()
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "First change")
    assert "First change" in machine.batch()
    assert machine.batch() == ""

    machine.commit({"CONTRACT.md": contract_text("rule three")}, "Second change")
    hint = machine.batch()

    assert "Second change" in hint
    assert "First change" not in hint


def test_a_hint_over_the_host_limit_gives_the_subjects_and_the_command_that_shows_the_diff(
    machine: Machine,
) -> None:
    machine.running_head()
    machine.commit({"CONTRACT.md": contract_text("long\n" * 4000)}, "Rewrite the whole contract")

    hint = machine.batch()

    assert len(hint) <= 10_000
    assert "Rewrite the whole contract" in hint
    assert "+long" not in hint
    command = next(line for line in hint.splitlines() if line.startswith("git -C "))
    shown = subprocess.run(shlex.split(command), capture_output=True, text=True, check=True).stdout
    assert "diff --git a/docs/contract/CONTRACT.md b/docs/contract/CONTRACT.md" in shown


def test_uncommitted_edits_are_never_told(machine: Machine) -> None:
    machine.running_head()
    (machine.contract_directory / "CONTRACT.md").write_text(contract_text("edited but not committed"))

    assert machine.batch() == ""


def test_an_unfinished_merge_is_never_told(machine: Machine) -> None:
    machine.running_head()
    machine.git("checkout", "-q", "-b", "side")
    machine.commit({"CONTRACT.md": contract_text("side rule")}, "Side change")
    machine.git("checkout", "-q", "main")
    machine.commit({"CONTRACT.md": contract_text("main rule")}, "Main change")
    machine.start(source="resume")
    subprocess.run(["git", "-C", str(machine.checkout), "merge", "side"], capture_output=True, check=False)

    assert (machine.checkout / ".git" / "MERGE_HEAD").exists()
    assert machine.batch() == ""


def test_a_checkout_moved_to_a_commit_without_the_old_one_says_so_and_gives_the_blob_diff(
    machine: Machine,
) -> None:
    machine.running_head()
    machine.git("checkout", "-q", "--orphan", "unrelated")
    machine.commit({"CONTRACT.md": contract_text("unrelated rule")}, "Unrelated history")

    hint = machine.batch()

    assert "without" in hint
    assert "+" + CONTRACT_MARKER + " unrelated rule" in hint
    assert "Unrelated history" not in hint


def test_a_missing_or_regular_contract_file_keeps_the_hook_silent(machine: Machine) -> None:
    machine.running_head()
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")
    link = machine.home / ".claude" / "CLAUDE.md"
    link.unlink()
    assert machine.batch() == ""

    link.write_text("a regular file\n")
    assert machine.batch() == ""
    assert machine.start(source="compact") == ""
    assert machine.state_files[0].exists()


def break_the_link(machine: Machine) -> None:
    machine.link_contract(machine.root / "missing" / "CONTRACT.md")


def link_another_file_name(machine: Machine) -> None:
    machine.link_contract(machine.contract_directory / "HEAD.md")


def link_outside_a_work_tree(machine: Machine) -> None:
    plain = machine.root / "plain"
    plain.mkdir()
    (plain / "CONTRACT.md").write_text(contract_text())
    machine.link_contract(plain / "CONTRACT.md")


def drop_the_delegated_line(machine: Machine) -> None:
    (machine.contract_directory / "CONTRACT.md").write_text("# Contract without the section\n")


def unborn_the_contract_branch(machine: Machine) -> None:
    machine.git("checkout", "-q", "--orphan", "unborn")


@pytest.mark.parametrize(
    "break_contract",
    [
        unborn_the_contract_branch,
        break_the_link,
        link_another_file_name,
        link_outside_a_work_tree,
        drop_the_delegated_line,
    ],
)
def test_a_failed_contract_read_gives_one_line_once_per_session(machine: Machine, break_contract: Callable[[Machine], None]) -> None:
    machine.start()
    break_contract(machine)

    first = machine.prompt()
    second = machine.batch()

    assert first != ""
    assert "\n" not in first
    assert second == ""


@pytest.mark.parametrize("break_contract", [break_the_link, link_another_file_name, link_outside_a_work_tree])
def test_a_contract_that_cannot_be_located_is_told_once_at_a_compaction(machine: Machine, break_contract: Callable[[Machine], None]) -> None:
    machine.running_head()
    break_contract(machine)

    first = machine.start(source="compact")

    assert first.startswith("Contract hook:")
    assert "\n" not in first
    assert machine.batch() == ""


def test_a_second_distinct_failure_is_told_again(machine: Machine) -> None:
    machine.running_head()
    break_the_link(machine)
    broken = machine.batch()
    link_another_file_name(machine)

    assert broken != ""
    assert machine.batch() not in {"", broken}


def test_a_recovered_contract_takes_a_new_baseline_after_a_failure(machine: Machine) -> None:
    machine.running_head()
    break_the_link(machine)
    assert machine.batch() != ""
    machine.link_contract()
    assert machine.batch() == ""
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")

    assert "Change the rule" in machine.batch()


def test_state_holds_one_file_per_session_with_no_contract_text(machine: Machine) -> None:
    machine.running_head("first-session")
    machine.running_head("second-session")
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")
    machine.batch("first-session")

    files = machine.state_files
    assert sorted(file.stem for file in files) == ["first-session", "second-session"]
    assert all(CONTRACT_MARKER not in file.read_text() for file in files)
    assert all("Change the rule" not in file.read_text() for file in files)
    assert sorted(path.name for path in machine.data.rglob("*") if path.is_file()) == [
        "first-session.json",
        "second-session.json",
    ]


@pytest.mark.parametrize("session", ["../escape", "nested/session", ".."])
def test_a_session_id_that_is_not_a_plain_name_is_refused_and_writes_nothing(
    machine: Machine, session: str
) -> None:
    with pytest.raises(ValueError):
        machine.start(session)

    assert machine.state_files == []


def test_a_session_start_prunes_only_state_untouched_for_seven_days(machine: Machine) -> None:
    machine.running_head("old-session")
    machine.running_head("recent-session")
    age_past_pruning(next(file for file in machine.state_files if file.stem == "old-session"))

    machine.start("new-session")

    assert sorted(file.stem for file in machine.state_files) == ["new-session", "recent-session"]


def test_a_head_that_stays_active_for_over_a_week_still_hears_a_change(machine: Machine) -> None:
    machine.running_head()
    age_past_pruning(machine.state_files[0])
    machine.batch()
    machine.start("another-session")
    machine.commit({"CONTRACT.md": contract_text("rule two")}, "Change the rule")

    assert "Change the rule" in machine.batch()
