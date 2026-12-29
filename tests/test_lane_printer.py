"""The lane printer's behaviours that no workflow scenario drives: the workflow tests run it through the launcher for every relay step."""

from __future__ import annotations

import json
import os
import subprocess
from collections.abc import Callable
from pathlib import Path

import pytest

from json_value import Json, JsonObject, json_collection, json_number, json_object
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


def skip_sleep(_seconds: float) -> None:
    """Stands in for the printer's wait."""


def run_printer(worktree: Path, step: str, *rest: str) -> None:
    arguments = [str(worktree), step, *rest, "nonce"]
    printer.main([*arguments, printer.crc_of(arguments)])


@pytest.mark.parametrize(
    ("worktree_name", "step", "rest", "refusal"),
    [
        ("missing", "wait", (), "the worktree is not a directory"),
        (".", "no-such-step", (), "no such step"),
        (".", "recording", ("-option",), "an argument starts with a dash"),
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
    run_printer(tmp_path, "wait", "0", "60")

    assert recorded_commands.read_text() == "api -i --silent user\napi -i --silent graphql -f query={viewer{login}}\n"
    assert '"step":"wait"' in capsys.readouterr().out


@pytest.fixture
def probed_gh(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[..., Path]:
    """A `gh` that answers each probe with the given status, headers and error text and records the calls; returns the record."""
    bin_directory = tmp_path / "bin"
    bin_directory.mkdir()
    record = tmp_path / "recorded"
    monkeypatch.setenv("PATH", f"{bin_directory}{os.pathsep}{os.environ['PATH']}")

    def answering(status: str, headers: str, error: str = "", failing_probe: str = "") -> Path:
        fake = bin_directory / "gh"
        failing = f"[ \"$4\" != '{failing_probe}' ] || {{ printf 'gh: HTTP 502\\n' >&2; exit 1; }}\n"
        ending = f"printf '%s\\n' '{error}' >&2\nexit 1\n" if error else ""
        fake.write_text(f"#!/bin/sh\necho \"$4\" >> '{record}'\n{failing}printf 'HTTP/2.0 {status}\\n{headers}\\n'\n{ending}")
        fake.chmod(0o755)
        return record

    return answering


def printed_line(capsys: pytest.CaptureFixture[str]) -> JsonObject:
    printed: Json = json.loads(capsys.readouterr().out)
    return json_object(json_object(printed)["v"])


def test_a_wait_step_with_nothing_exhausted_prints_both_quotas_and_nothing_else_of_the_answers(tmp_path: Path, probed_gh: Callable[..., Path], capsys: pytest.CaptureFixture[str]) -> None:
    probed_gh("200 OK", "X-Ratelimit-Remaining: 4204\\nX-Ratelimit-Reset: 1797961355\\nX-Oauth-Scopes: repo\\n")

    run_printer(tmp_path, "wait", "0", "0")

    line = printed_line(capsys)
    assert line.pop("now")
    assert line == {"step": "wait", "nonce": "nonce", "quotas": ["core 4204", "graphql 4204"]}


def test_a_refused_probe_is_asked_once_and_leaves_its_error_text_out_of_the_line(tmp_path: Path, probed_gh: Callable[..., Path], capsys: pytest.CaptureFixture[str]) -> None:
    record = probed_gh("403 Forbidden", "Retry-After: 7200\\n", "gh: API rate limit exceeded for user ID 44832414. (HTTP 403)")

    run_printer(tmp_path, "wait", "0", "0")

    assert record.read_text() == "user\ngraphql\n"
    line = printed_line(capsys)
    assert line["exhausted"] == ["core", "graphql"]
    assert json_number(line["until"]) - json_number(line["now"]) == 7200
    assert "44832414" not in json.dumps(line)


@pytest.mark.parametrize(
    ("headers", "exhausted", "waited"),
    [("Retry-After: 7200\\n", ["core"], 7200), ("", None, None)],
    ids=["the-other-names-a-time", "the-other-names-none-and-the-wait-stops"],
)
def test_a_probe_that_fails_leaves_only_a_time_the_other_names(
    tmp_path: Path, probed_gh: Callable[..., Path], capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch, headers: str, exhausted: list[str] | None, waited: int | None
) -> None:
    monkeypatch.setattr(printer.time, "sleep", skip_sleep)
    probed_gh("403 Forbidden", headers, "gh: API rate limit exceeded for user ID 1. (HTTP 403)", failing_probe="graphql")

    run_printer(tmp_path, "wait", "0", "60")

    line = printed_line(capsys)
    assert line.get("exhausted") == exhausted
    assert (json_number(line["until"]) - json_number(line["now"]) if "until" in line else None) == waited


def test_a_named_reset_already_past_is_waited_for_as_no_named_time(tmp_path: Path, probed_gh: Callable[..., Path], capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(printer.time, "sleep", skip_sleep)
    probed_gh("403 Forbidden", "X-Ratelimit-Remaining: 0\\nX-Ratelimit-Reset: 1\\n", "gh: API rate limit exceeded for user ID 1. (HTTP 403)")

    run_printer(tmp_path, "wait", "0", "60")

    line = printed_line(capsys)
    assert "exhausted" not in line
    assert json_number(line["until"]) - json_number(line["now"]) == 60


def test_a_wait_step_that_knows_the_time_asks_github_nothing(tmp_path: Path, recorded_commands: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(printer.time, "sleep", skip_sleep)
    until = int(printer.time.time()) + 100

    run_printer(tmp_path, "wait", str(until), "0")

    assert not recorded_commands.exists()
    line = printed_line(capsys)
    assert line["until"] == until
    assert 0 < json_number(line["slept"]) <= 100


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
@pytest.mark.parametrize("named", ["home/out.log", "home", "home/", "scratch/out.log", "scratch", "scratch/", "temporary/out.log", "temporary/.cache", "temporary//out.log", "temporary/*.log", "temporary/'own dir'/out.log", 'temporary/"$USER"-run/out.log', 'temporary/"$run/out.log', 'temporary/"own dir"/out.log', "temporary/`id -u`/out.log"])
def test_a_pull_request_body_naming_home_or_the_scratch_bare_or_not_or_a_path_beneath_the_temporary_directory_is_refused_with_its_line_and_left_unposted(tmp_path: Path, body_file: Path, named: str, prefix: str) -> None:
    text = f"Ran the tests.\nThe log is {prefix}{tmp_path}/{named}\nDone."
    body_file.write_text(text)

    outcome = printer.screened_body(str(body_file), [str(tmp_path / "worktree")], str(tmp_path / "temporary"))

    assert (outcome.returncode, outcome.stderr) == (1, f"line 2: The log is {prefix}{tmp_path}/{named}")
    assert body_file.read_text() == text


@pytest.mark.parametrize(
    "template",
    ["Nothing outside {temporary} changed.", "Nothing outside {temporary}/ changed.", "It works in {temporary}.", "It works in `{temporary}/`, as before.", "See file://{temporary}", "It works in “{temporary}/”.", "Logs go to {temporary}/…", "It works in ‚{temporary}/‘.", "It works in »{temporary}/«.", "It works in ›{temporary}/‹.", "It works in ‹{temporary}/›."],
    ids=["bare", "trailing-slash", "sentence-end", "quoted", "file-url", "typographic-quote", "ellipsis", "german-single-quote", "reversed-guillemet", "reversed-single-guillemet", "single-guillemet"],
)
def test_a_pull_request_body_naming_the_bare_temporary_directory_passes_unchanged(tmp_path: Path, body_file: Path, template: str) -> None:
    text = template.format(temporary=tmp_path / "temporary")
    body_file.write_text(text)

    outcome = printer.screened_body(str(body_file), [str(tmp_path / "worktree")], str(tmp_path / "temporary"))

    assert (outcome.returncode, outcome.stderr) == (0, "")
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


def test_the_untree_step_removes_only_the_worktrees_under_the_prefix(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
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


MERGE_SHA = "5" * 40
LANDED_HEAD = "c" * 40
LONG_HINT = "hint: " + "x" * 300


@pytest.fixture
def landing_tools(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """An `aco` and a `gh` on PATH, steered by files in the returned directory.

    `aco land` logs its call, sleeps `land-sleep` seconds, prints `land-output` and exits with `land-code`; `aco item show` prints `item-json` or, for the parent, `parent-json`; `aco item edit` logs its call; `gh api` prints the head sha and the merge commit.
    """
    tools = tmp_path / "tools"
    tools.mkdir()
    aco = tools / "aco"
    aco.write_text(
        f"""#!/bin/sh
here='{tools}'
echo "$@" >> "$here/calls"
case "$1 $2" in
  "land "*) [ ! -f "$here/land-sleep" ] || sleep "$(cat "$here/land-sleep")"; cat "$here/land-output"; exit "$(cat "$here/land-code")" ;;
  "item show") case "$3" in aco-parent|*/*) cat "$here/parent-json" ;; *) cat "$here/item-json" ;; esac ;;
  "brief "*) echo '{{"claim": null}}' ;;
esac
"""
    )
    gh = tools / "gh"
    gh.write_text(f"#!/bin/sh\nprintf '%s\\n' '{LANDED_HEAD}' '{MERGE_SHA}' 'acme/child'\n")
    for fake in (aco, gh):
        fake.chmod(0o755)
    (tools / "land-output").write_text(f"freed: #7\nnext: #8\nmerged: {MERGE_SHA}\n{LONG_HINT}\n")
    (tools / "land-code").write_text("0")
    (tools / "item-json").write_text('{"state": "closed", "parent": "aco-parent"}')
    (tools / "parent-json").write_text('{"body": "", "next": "Land #7 and #9."}')
    monkeypatch.setenv("PATH", f"{tools}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(printer, "LAND_POLL_INTERVAL_SECONDS", 0.01)
    return tools


def land_tip_values(tmp_path: Path, capsys: pytest.CaptureFixture[str], run: str = "run-1") -> JsonObject:
    run_printer(tmp_path, "land", "1", LANDED_HEAD, str(tmp_path / "scratch"), "", run)
    return printed_line(capsys)


def landing_of(values: JsonObject) -> JsonObject:
    return json_object(values["landing"])


def landing_calls(tools: Path) -> list[str]:
    return [line for line in (tools / "calls").read_text().splitlines() if line.startswith("land ")]


@pytest.fixture
def scratch(tmp_path: Path) -> Path:
    (tmp_path / "scratch").mkdir()
    return tmp_path / "scratch"


def test_the_land_step_runs_aco_land_once_on_the_given_head_and_a_second_read_prints_the_kept_output(tmp_path: Path, landing_tools: Path, scratch: Path, capsys: pytest.CaptureFixture[str]) -> None:
    first = land_tip_values(tmp_path, capsys)
    second = land_tip_values(tmp_path, capsys, run="run-2")

    assert landing_calls(landing_tools) == [f"land 1 --head {LANDED_HEAD}"]
    assert second == first
    assert landing_of(first)["merged"] is True
    assert landing_of(first)["head"] == LANDED_HEAD
    assert landing_of(first)["merge"] == MERGE_SHA
    assert landing_of(first)["repository"] == "acme/child"
    assert landing_of(first)["incomplete"] == []
    assert landing_of(first)["lines"] == ["freed: #7", "next: #8", f"merged: {MERGE_SHA}", LONG_HINT]


@pytest.mark.parametrize(
    ("output", "code", "merged"),
    [
        (f"merged: {MERGE_SHA}\n", "0", True),
        (f"MERGED pull request #1 as {MERGE_SHA}; follow-up incomplete: release (held); re-run aco land 1 --head {MERGE_SHA}\n", "2", True),
        (f"ERROR: MERGED pull request #1 as {MERGE_SHA}; follow-up incomplete: release (held); re-run aco land 1 --head {MERGE_SHA}\n", "2", True),
        ("LANDED pull request #1 already; nothing left to release\n", "0", True),
        ("ERROR: the pull request has no green check\nnext: wait for CI\n", "2", False),
    ],
    ids=["merged-line", "merged-with-an-incomplete-follow-up", "merged-with-an-incomplete-follow-up-printed-as-an-error", "merged-and-released-already", "refusal-before-any-write"],
)
def test_the_land_step_reports_a_merge_by_the_line_aco_prints_for_it_and_lands_again_in_a_later_run_after_a_refusal(
    tmp_path: Path, landing_tools: Path, scratch: Path, capsys: pytest.CaptureFixture[str], output: str, code: str, merged: bool
) -> None:
    (landing_tools / "land-output").write_text(output)
    (landing_tools / "land-code").write_text(code)

    first = land_tip_values(tmp_path, capsys)
    land_tip_values(tmp_path, capsys, run="run-2")

    assert landing_of(first)["merged"] is merged
    assert len(landing_calls(landing_tools)) == (1 if merged else 2)
    assert json_object(first.get("land", {})).get("code", 0) == int(code)
    assert landing_of(first).get("merge", "") == (MERGE_SHA if merged else "")
    assert len(json_collection(landing_of(first).get("incomplete", []))) == ("MERGED" in output)


def test_a_second_read_of_a_refused_landing_in_the_same_run_prints_the_kept_refusal_without_landing_again(
    tmp_path: Path, landing_tools: Path, scratch: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (landing_tools / "land-output").write_text("ERROR: the pull request has no green check\n")
    (landing_tools / "land-code").write_text("2")

    first = land_tip_values(tmp_path, capsys)
    second = land_tip_values(tmp_path, capsys)

    assert second == first
    assert len(landing_calls(landing_tools)) == 1


def test_a_landing_run_that_read_a_finished_refusal_before_another_run_cleared_it_leaves_that_run_landing(
    tmp_path: Path, landing_tools: Path, scratch: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (landing_tools / "land-output").write_text("ERROR: the pull request has no green check\n")
    (landing_tools / "land-code").write_text("2")
    land_tip_values(tmp_path, capsys)
    landing = printer.KeptLanding.of("1", LANDED_HEAD, str(scratch))

    landing.clear()
    landing.output_file.write_text("the landing the first run began")
    landing.clear()

    assert landing.output_file.read_text() == "the landing the first run began"


def test_the_checkout_step_names_the_checkout_a_landing_kept_while_it_exists_and_nothing_before_or_after(
    tmp_path: Path, landing_tools: Path, scratch: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    checkout = tmp_path / "primary"
    checkout.mkdir()

    def kept() -> object:
        run_printer(scratch, "checkout", "1", LANDED_HEAD, str(scratch))
        return json.loads(capsys.readouterr().out)["v"]["kept"]

    before = kept()
    run_printer(checkout, "land", "1", LANDED_HEAD, str(scratch), "", "run-1")
    capsys.readouterr()
    during = kept()
    checkout.rmdir()

    assert (before, during, kept()) == (None, str(checkout.resolve()), None)


def test_the_land_step_names_a_landing_that_is_still_running_and_a_later_read_prints_what_it_finished_with(
    tmp_path: Path, landing_tools: Path, scratch: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    (landing_tools / "land-sleep").write_text("0.5")
    monkeypatch.setitem(printer.SHARED, "LAND_POLL_SECONDS", 0)

    running = land_tip_values(tmp_path, capsys)
    monkeypatch.setitem(printer.SHARED, "LAND_POLL_SECONDS", 30)
    finished = land_tip_values(tmp_path, capsys)

    assert landing_of(running)["finished"] is False
    assert landing_of(finished)["finished"] is True
    assert landing_of(finished)["merged"] is True
    assert len(landing_calls(landing_tools)) == 1


@pytest.mark.parametrize(
    ("parent", "parent_next", "appended", "still_named"),
    [
        ("aco-parent", "Land #7 and #9.", "#7 landed.", True),
        ("aco-parent", "Land acme/agents#7 and #9.", "#7 landed.", False),
        ("aco-parent", "Dispatch #6/#7.", "#7 landed.", True),
        ("aco-parent", "Land Acme/Child#7.", "#7 landed.", True),
        ("acme/program#3", "Land acme/child#7.", "acme/child#7 landed.", True),
        ("acme/program#3", "Land Acme/Child#7.", "acme/child#7 landed.", True),
        ("acme/program#3", "Land #7 and acme/child#70.", "acme/child#7 landed.", False),
    ],
    ids=["local-bare", "local-another-repository", "local-after-a-slash", "local-own-qualified", "foreign-qualified", "foreign-qualified-other-case", "foreign-own-number"],
)
def test_the_aftermath_step_appends_and_checks_the_next_by_the_name_the_parent_s_repository_reads(
    tmp_path: Path, landing_tools: Path, capsys: pytest.CaptureFixture[str], parent: str, parent_next: str, appended: str, still_named: bool
) -> None:
    (landing_tools / "item-json").write_text(json.dumps({"state": "closed", "parent": parent}))
    (landing_tools / "parent-json").write_text(json.dumps({"body": "", "next": parent_next}))

    run_printer(tmp_path, "aftermath", "7", "#7", "#7 landed.", "acme/child#7", "acme/child#7 landed.")

    values = json.loads(capsys.readouterr().out)["v"]
    calls = (landing_tools / "calls").read_text().splitlines()
    assert f"item edit {parent} --now-append {appended}" in calls
    assert (values["parent"], values["state"], values["parent_next"], values["claimed"]) == (parent, "closed", still_named, False)


def test_the_aftermath_step_of_an_item_without_a_parent_writes_nothing(tmp_path: Path, landing_tools: Path, capsys: pytest.CaptureFixture[str]) -> None:
    (landing_tools / "item-json").write_text('{"state": "closed", "parent": null}')

    run_printer(tmp_path, "aftermath", "7", "#7", "#7 landed.", "acme/child#7", "acme/child#7 landed.")

    assert json.loads(capsys.readouterr().out)["v"]["parent"] is None
    assert not [call for call in (landing_tools / "calls").read_text().splitlines() if call.startswith("item edit")]


@pytest.mark.parametrize("tip", ["abcdef0", "g" * 40, "../" + "c" * 37], ids=["abbreviated", "not-hexadecimal", "a-path"])
def test_the_land_step_refuses_a_head_that_is_not_a_full_sha_before_aco_runs(tmp_path: Path, landing_tools: Path, scratch: Path, tip: str) -> None:
    with pytest.raises(SystemExit, match="a full head sha"):
        run_printer(tmp_path, "land", "1", tip, str(scratch), "", "run-1")

    assert not (landing_tools / "calls").exists()


VERDICT_SCHEMA = {
    "type": "object",
    "required": ["verdict", "notes"],
    "properties": {"verdict": {"type": "string", "enum": ["APPROVE", "REVISE"]}, "notes": {"type": "array", "items": {"type": "string"}}},
}
CLEAN_ENVELOPE: JsonObject = {"status": "SUCCESS", "denied_actions": [], "structured_output": {"verdict": "APPROVE", "notes": ["read"]}}


def judge(tmp_path: Path, envelope: str | None, schema: str | None) -> Path:
    """Runs the judge step over the envelope and schema texts, a missing text leaving its file out, and returns the out file's path."""
    for name, text in (("envelope.json", envelope), ("schema.json", schema)):
        if text is not None:
            (tmp_path / name).write_text(text)
    run_printer(tmp_path, "judge", str(tmp_path / "envelope.json"), str(tmp_path / "out.json"), str(tmp_path / "schema.json"))
    return tmp_path / "out.json"


def test_the_judge_step_writes_the_verdict_of_a_clean_envelope(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = judge(tmp_path, json.dumps(CLEAN_ENVELOPE), json.dumps(VERDICT_SCHEMA))

    assert json.loads(out.read_text()) == CLEAN_ENVELOPE["structured_output"]
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize(
    ("envelope", "schema"),
    [
        (None, json.dumps(VERDICT_SCHEMA)),
        ("agy: something broke", json.dumps(VERDICT_SCHEMA)),
        ("[]", json.dumps(VERDICT_SCHEMA)),
        ("\ufeff" + json.dumps(CLEAN_ENVELOPE), json.dumps(VERDICT_SCHEMA)),
        (json.dumps(CLEAN_ENVELOPE), None),
        (json.dumps(CLEAN_ENVELOPE), "{"),
        (json.dumps(CLEAN_ENVELOPE), "{}"),
    ],
    ids=["missing-envelope", "envelope-not-json", "envelope-not-an-object", "envelope-behind-a-byte-order-mark", "missing-schema", "schema-not-json", "schema-without-a-type"],
)
def test_the_judge_step_ends_non_zero_and_writes_no_verdict_when_it_cannot_read_the_envelope_or_the_schema(tmp_path: Path, envelope: str | None, schema: str | None) -> None:
    with pytest.raises((OSError, ValueError, TypeError, KeyError)):
        judge(tmp_path, envelope, schema)

    assert not (tmp_path / "out.json").exists()


@pytest.mark.parametrize(
    ("change", "schema", "status", "denied"),
    [
        ({"status": "ERROR"}, json.dumps(VERDICT_SCHEMA), "ERROR", "[]"),
        ({"denied_actions": ["Bash"]}, json.dumps(VERDICT_SCHEMA), "SUCCESS", "['Bash']"),
        ({"structured_output": {"verdict": "APPROVE", "notes": [1]}}, json.dumps(VERDICT_SCHEMA), "SUCCESS", "[]"),
        ({"structured_output": {"verdict": "approved", "notes": []}}, json.dumps(VERDICT_SCHEMA), "SUCCESS", "[]"),
        ({"status": "ERROR"}, "[]", "ERROR", "[]"),
        ({"denied_actions": ["Bash"]}, "[]", "SUCCESS", "['Bash']"),
    ],
    ids=["status-not-success", "denied-action", "output-breaking-the-schema", "output-outside-the-enum",
         "status-not-success-beside-a-schema-that-is-no-object", "denied-action-beside-a-schema-that-is-no-object"],
)
def test_the_judge_step_refuses_an_envelope_that_is_no_clean_verdict_naming_its_status_and_denied_actions(tmp_path: Path, change: JsonObject, schema: str, status: str, denied: str) -> None:
    with pytest.raises(SystemExit) as refusal:
        judge(tmp_path, json.dumps(CLEAN_ENVELOPE | change), schema)

    assert refusal.value.code == f"the envelope is no clean verdict: status={status} denied_actions={denied}"
    assert not (tmp_path / "out.json").exists()


@pytest.mark.parametrize(
    ("narrowing", "value"),
    [
        pytest.param("object_of", [], id="object-refuses-an-array"),
        pytest.param("array_of", {}, id="array-refuses-an-object"),
        pytest.param("objects_of", 1, id="objects-refuse-a-number"),
        pytest.param("objects_of", ["a"], id="objects-refuse-an-entry-that-is-none"),
        pytest.param("text_of", None, id="text-refuses-null"),
        pytest.param("int_of", "1", id="integer-refuses-a-numeric-string"),
        pytest.param("scalar_of", [], id="scalar-refuses-an-array"),
        pytest.param("number_of", None, id="number-refuses-null"),
    ],
)
def test_a_narrowing_of_the_printer_refuses_a_value_of_another_shape_with_a_type_error(narrowing: str, value: object) -> None:
    with pytest.raises(TypeError):
        getattr(printer, narrowing)(value)


def test_a_membership_test_of_the_printer_refuses_a_value_that_is_no_collection_with_a_type_error() -> None:
    with pytest.raises(TypeError):
        printer.holds(1, "gate")


def answered(name: str, answer: object) -> dict[str, object]:
    return {name: printer.Outcome(subprocess.CompletedProcess([], 0, json.dumps(answer), ""))}


def test_checks_without_a_name_are_listed_as_gh_answered_them() -> None:
    failed = {"name": None, "bucket": "fail"}

    listing = printer.sorted_checks(answered("checks", [{"name": None, "bucket": "pass"}, failed, failed]))

    assert printer.open_values(listing) == {"count": 3, "open": [failed, failed]}


def test_checks_named_by_a_number_are_listed_in_the_order_of_their_numbers() -> None:
    listing = printer.sorted_checks(answered("checks", [{"name": 10, "bucket": "fail"}, {"name": 9, "bucket": "fail"}]))

    assert [check["name"] for check in printer.open_values(listing)["open"]] == [9, 10]


def test_a_required_check_without_a_name_is_printed_as_missing() -> None:
    required = {"type": "required_status_checks", "parameters": {"required_status_checks": [{"context": None}]}}

    assert json.loads(json.dumps(printer.required_values(answered("rules", [required]), []))) == {"required": {"null": "missing"}}


def test_an_approval_without_a_sha_keeps_the_stored_runs_in_view() -> None:
    earlier: JsonObject = {"run": "a", "record": {"verdicts": [{"stage": "review", "verdict": "approve", "sha": None}]}, "follows": True, "ran": [], "start_tip": "s", "end_tip": "t"}
    own = earlier | {"run": "b", "record": None}

    view = printer.stored_runs_view(json.dumps({"runs": [earlier, own]}), "b")

    assert (view["approved"], view["follows"], view["gateRan"]) == ([None], True, False)


def test_the_aftermath_step_prints_a_parent_that_is_false_as_aco_answered_it(tmp_path: Path, landing_tools: Path, capsys: pytest.CaptureFixture[str]) -> None:
    (landing_tools / "item-json").write_text('{"state": "closed", "parent": false}')

    run_printer(tmp_path, "aftermath", "7", "#7", "#7 landed.", "acme/child#7", "acme/child#7 landed.")

    assert json.loads(capsys.readouterr().out)["v"]["parent"] is False


@pytest.fixture
def answering_gh(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[[dict[str, object]], None]:
    """A `gh` that answers each read of the ci step with the given JSON, by the kind of the read."""

    def answering(answers: dict[str, object]) -> None:
        for kind, answer in answers.items():
            (tmp_path / kind).write_text(json.dumps(answer))
        fake = tmp_path / "gh"
        fake.write_text(
            "#!/bin/sh\n"
            'case "$*" in\n'
            f"  *check-runs*) kind=check-runs;; */files*) kind=files;; */rules/*) kind=rules;; *'/pulls/'*) kind=pulls;;\n"
            "  'run list'*) kind=list;; 'pr checks'*) kind=checks;; *) exit 0;;\n"
            "esac\n"
            f'/bin/cat "{tmp_path}/$kind"\n'
        )
        fake.chmod(0o755)
        monkeypatch.setenv("PATH", str(tmp_path))

    return answering


def test_the_ci_step_passes_on_names_that_gh_answered_without_a_string(tmp_path: Path, answering_gh: Callable[[dict[str, object]], None], capsys: pytest.CaptureFixture[str]) -> None:
    answering_gh(
        {
            "pulls": {"headRefOid": "h", "baseRefName": "main", "baseRepo": "o/r"},
            "files": [[{"filename": None}]],
            "list": [{"name": None, "status": "in_progress"}],
            "checks": [{"name": None, "bucket": "fail"}],
            "rules": [],
            "check-runs": [{"check_runs": [{"name": None, "status": "completed", "conclusion": "failure", "completed_at": 1, "id": "1"}]}],
        }
    )

    run_printer(tmp_path, "ci", "1", "o/r", "[]")

    printed = json.loads(capsys.readouterr().out)["v"]
    assert (printed["headruns"]["open"], printed["shared"], printed["base_failed"]) == ([None], [None], {"null": []})


def test_the_ci_step_fails_on_a_completed_base_run_without_an_id_though_it_is_the_only_one(tmp_path: Path, answering_gh: Callable[[dict[str, object]], None]) -> None:
    answering_gh(
        {
            "pulls": {"headRefOid": "h", "baseRefName": "main", "baseRepo": "o/r"},
            "files": [[]],
            "list": [],
            "checks": [],
            "rules": [],
            "check-runs": [{"check_runs": [{"name": "tests", "status": "completed", "conclusion": "failure"}]}],
        }
    )

    with pytest.raises(KeyError, match="id"):
        run_printer(tmp_path, "ci", "1", "o/r", "[]")
