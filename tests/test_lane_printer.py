"""The lane printer's behaviours that no workflow scenario drives: the workflow tests run it through the launcher for every relay step."""

from __future__ import annotations

import json
import os
import subprocess
import time
from pathlib import Path

import pytest

from script_under_test import REPOSITORY_ROOT, load_script


printer = load_script("printer", REPOSITORY_ROOT / "plugins" / "atelier" / "lane")


def test_a_command_that_is_not_installed_ends_with_the_not_found_exit_code_and_names_the_command() -> None:
    outcome = printer.Commands(".").run("no-such-program-for-the-lane-printer")

    assert (outcome.returncode, outcome.stderr, outcome.unreachable) == (127, "not found: no-such-program-for-the-lane-printer", False)


@pytest.fixture
def recorded_commands(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A `gh` and an `aco` on PATH that record every call they receive; the file they fill stays absent while no command runs."""
    bin_directory = tmp_path / "bin"
    bin_directory.mkdir()
    record = tmp_path / "recorded"
    for program in ("gh", "aco"):
        fake = bin_directory / program
        fake.write_text(f"#!/bin/sh\necho \"$@\" >> '{record}'\necho '{{}}'\n")
        fake.chmod(0o755)
    monkeypatch.setenv("PATH", str(bin_directory))
    return record


def run_printer(worktree: Path, step: str, *rest: str) -> None:
    arguments = [str(worktree), step, *rest, "nonce"]
    printer.main([*arguments, printer.crc_of(arguments)])


@pytest.mark.parametrize(
    ("worktree_name", "step", "rest", "refusal"),
    [
        ("missing", "wait", (), "the worktree is not a directory"),
        (".", "no-such-step", (), "no such step"),
        (".", "record", ("-option",), "an argument starts with a dash"),
    ],
    ids=["missing-worktree", "unknown-step", "argument-starting-with-a-dash"],
)
def test_a_worktree_step_or_argument_the_printer_cannot_use_ends_it_before_a_command_runs(
    tmp_path: Path, recorded_commands: Path, worktree_name: str, step: str, rest: tuple[str, ...], refusal: str
) -> None:
    with pytest.raises(SystemExit, match=refusal):
        run_printer(tmp_path / worktree_name, step, *rest)

    assert not recorded_commands.exists()


def test_an_existing_worktree_lets_the_printer_run_the_step_s_commands_and_print_their_line(tmp_path: Path, recorded_commands: Path, capsys: pytest.CaptureFixture[str]) -> None:
    run_printer(tmp_path, "wait")

    assert recorded_commands.read_text() == "api rate_limit\n"
    assert '"step":"wait"' in capsys.readouterr().out


@pytest.fixture
def body_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A pull request body file in a scratch directory beside a worktree, with HOME and the temporary directory apart from both."""
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (tmp_path / "scratch").mkdir()
    return tmp_path / "scratch" / "body.md"


@pytest.mark.parametrize(
    ("template", "posted"),
    [
        ("Ran {worktree}/plugins/atelier/lane/main.js (in {worktree}).", "Ran plugins/atelier/lane/main.js (in .)."),
        ("The worktree {worktree}/ and {worktree}/ end a sentence.", "The worktree . and . end a sentence."),
        ("See file://{worktree}/x.py.", "See x.py."),
        ("A sibling {worktree}-two is not the worktree, and https://example.org//x stays.", None),
    ],
    ids=["worktree-path-becomes-repository-relative", "a-trailing-slash-keeps-the-dot", "a-file-url-loses-its-scheme", "a-name-that-only-starts-like-the-worktree-stays"],
)
def test_a_pull_request_body_names_the_worktree_only_repository_relative(tmp_path: Path, body_file: Path, template: str, posted: str | None) -> None:
    worktree = str(tmp_path / "worktree")
    body_file.write_text(template.format(worktree=worktree))

    outcome = printer.screened_body(str(body_file), [worktree], str(tmp_path / "temporary"))

    assert (outcome.returncode, outcome.stderr) == (0, "")
    assert body_file.read_text() == (posted if posted is not None else template.format(worktree=worktree))


def test_a_pull_request_body_naming_the_worktree_by_the_symlinked_name_it_was_started_from_becomes_repository_relative_even_under_home(tmp_path: Path, body_file: Path) -> None:
    real = str(tmp_path / "worktree")
    linked = str(tmp_path / "home" / "link")
    body_file.write_text(f"Ran {linked}/plugins/x.py and {real}/y.py.")
    commands = printer.Commands(real, linked)

    outcome = printer.screened_body(str(body_file), commands.worktree_names, str(tmp_path / "temporary"))

    assert (outcome.returncode, outcome.stderr) == (0, "")
    assert body_file.read_text() == "Ran plugins/x.py and y.py."


@pytest.mark.parametrize("prefix", ["", "file://"], ids=["path", "file-url"])
@pytest.mark.parametrize("directory", ["home", "scratch", "temporary"])
def test_a_pull_request_body_naming_a_path_under_home_the_scratch_or_the_temporary_directory_is_refused_with_its_line_and_left_unposted(tmp_path: Path, body_file: Path, directory: str, prefix: str) -> None:
    text = f"Ran the tests.\nThe log is {prefix}{tmp_path / directory}/out.log\nDone."
    body_file.write_text(text)

    outcome = printer.screened_body(str(body_file), [str(tmp_path / "worktree")], str(tmp_path / "temporary"))

    assert (outcome.returncode, outcome.stderr) == (1, f"line 2: The log is {prefix}{tmp_path / directory}/out.log")
    assert body_file.read_text() == text


@pytest.mark.parametrize(
    ("stdout", "reason"),
    [
        ('{"ok": false, "reason": "entry_conflict", "message": "m"}', "entry_conflict"),
        ('{"ok": true, "reason": "begun"}', "begun"),
        ("BEGAN run r of #1", None),
        ('{"ok": true}', None),
        ('{"reason": 7}', None),
        ("[1]", None),
        ("", None),
    ],
    ids=["refusal", "success", "human-line", "no-reason", "reason-not-text", "not-an-object", "no-output"],
)
def test_the_reason_reader_returns_the_json_reason_token_and_nothing_else(stdout: str, reason: str | None) -> None:
    assert printer.reason_of(stdout) == reason


def test_the_untree_step_removes_only_the_worktrees_under_the_prefix(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    repository = tmp_path / "repo"
    repository.mkdir()
    git = ["git", "-C", str(repository), "-c", "user.name=t", "-c", "user.email=t@example.org"]
    for command in (["init", "-q"], ["commit", "-q", "--allow-empty", "-m", "first"]):
        subprocess.run([*git, *command], check=True)
    for name in ("repo-e2e-0-one", "repo-e2e-0-two", "repo-e2e-1-other"):
        subprocess.run([*git, "worktree", "add", "-q", "--detach", str(tmp_path / name)], check=True)

    run_printer(repository, "untree", str(tmp_path / "repo-e2e-0-"))

    assert sorted(path.name for path in tmp_path.iterdir()) == ["repo", "repo-e2e-1-other"]
    assert capsys.readouterr().out.count('"remove"') == 0  # a removal that succeeds prints only its defaults


def test_verifying_a_brief_file_that_is_missing_ends_with_the_mismatch_refusal(tmp_path: Path) -> None:
    with pytest.raises(SystemExit) as refusal:
        printer.verify_brief(str(tmp_path / "missing" / "brief.md"), "deadbeef")

    assert refusal.value.code == printer.SHARED["BRIEF_MISMATCH"]


TOKEN = "tag-reviewer-0badc0de"
BRIEF_TEXT = "Review the diff.\nGive every finding its file:line."


def write_transcript(home: Path, name: str, lines: list[str], age_seconds: float = 0) -> Path:
    """A workflow agent's transcript under the home directory, as old as asked."""
    transcript = home / ".claude" / "projects" / "project" / "session" / "subagents" / "workflows" / "run" / f"agent-{name}.jsonl"
    transcript.parent.mkdir(parents=True, exist_ok=True)
    transcript.write_text("\n".join(lines) + "\n")
    modified = time.time() - age_seconds
    os.utime(transcript, (modified, modified))
    return transcript


def prompt_record(brief: str) -> str:
    prompt = f"BRIEF-START {TOKEN}\n{brief}\nBRIEF-END {TOKEN}"
    indented = "\n".join(f"  {line}" for line in prompt.splitlines())
    return json.dumps({"message": {"content": indented}})


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    return tmp_path / "home"


def test_a_brief_cut_from_the_couriers_transcript_is_written_dedented_when_its_checksum_is_the_scripts(tmp_path: Path, home: Path) -> None:
    write_transcript(home, "one", ["an unrelated record", "not json but mentions " + f"BRIEF-START {TOKEN}", prompt_record(BRIEF_TEXT)])
    brief_file = tmp_path / "scratch" / "brief.md"

    printer.cut_brief(TOKEN, str(brief_file), printer.brief_checksum(BRIEF_TEXT.encode()))

    assert brief_file.read_text() == BRIEF_TEXT + "\n"


def test_cutting_a_brief_ends_with_the_no_record_refusal_when_no_recent_transcript_holds_it(tmp_path: Path, home: Path) -> None:
    write_transcript(home, "old", [prompt_record(BRIEF_TEXT)], age_seconds=printer.TRANSCRIPT_MAX_AGE_SECONDS + 60)

    with pytest.raises(SystemExit) as refusal:
        printer.cut_brief(TOKEN, str(tmp_path / "brief.md"), "deadbeef")

    assert refusal.value.code == printer.SHARED["NO_BRIEF_RECORD"]


def test_a_cut_brief_whose_checksum_is_not_the_scripts_ends_with_the_mismatch_refusal(tmp_path: Path, home: Path) -> None:
    write_transcript(home, "one", [prompt_record(BRIEF_TEXT)])

    with pytest.raises(SystemExit) as refusal:
        printer.cut_brief(TOKEN, str(tmp_path / "brief.md"), "deadbeef")

    assert refusal.value.code == printer.SHARED["BRIEF_MISMATCH"]


def test_a_brief_file_whose_words_match_the_checksum_passes_the_verification_whatever_its_spacing(tmp_path: Path) -> None:
    brief_file = tmp_path / "brief.md"
    brief_file.write_text("  Review the diff.\n\n\nGive every   finding its file:line.\n")

    printer.verify_brief(str(brief_file), printer.brief_checksum(BRIEF_TEXT.encode()))


def test_the_main_entry_runs_a_brief_step_under_the_crc_and_prints_no_line(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    brief_file = tmp_path / "brief.md"
    brief_file.write_text(BRIEF_TEXT)

    run_printer(tmp_path, "verify", str(brief_file), printer.brief_checksum(BRIEF_TEXT.encode()))

    assert capsys.readouterr().out == ""
