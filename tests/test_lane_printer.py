"""The lane printer's behaviours that no workflow scenario drives: the workflow tests run it through the launcher for every relay step."""

from __future__ import annotations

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
