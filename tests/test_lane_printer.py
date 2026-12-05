"""The lane printer's behaviours that no workflow scenario drives: the workflow tests run it through the launcher for every relay step."""

from __future__ import annotations

from script_under_test import REPOSITORY_ROOT, load_script


printer = load_script("printer", REPOSITORY_ROOT / "plugins" / "atelier" / "lane")


def test_a_command_that_is_not_installed_ends_with_the_not_found_exit_code_and_names_the_command() -> None:
    outcome = printer.Commands().run("no-such-program-for-the-lane-printer")

    assert (outcome.returncode, outcome.stderr, outcome.unreachable) == (127, "not found: no-such-program-for-the-lane-printer", False)
