from __future__ import annotations

from collections.abc import Callable

import pytest

from hook_fixtures import fire_hook, permission_answer
from script_under_test import HOOKS_DIRECTORY, REPOSITORY_ROOT, load_script

trash_ask = load_script("trash_ask", HOOKS_DIRECTORY)

SCRIPTS = REPOSITORY_ROOT / "plugins" / "atelier" / "skills" / "pc-tidy" / "scripts"
SCRIPT = SCRIPTS / trash_ask.SCRIPT_NAME
SESSION = "session-one"

DENIED_FORMS = {
    "a glob among the paths": "python3 {script} /home/someone/old-*",
    "a variable among the paths": "python3 {script} $HOME/old-dir",
    "a command substitution among the paths": "python3 {script} $(cat /tmp/list)",
    "a backtick among the paths": "python3 {script} `cat /tmp/list`",
    "a redirect after the call": "python3 {script} /home/someone/old-dir > /tmp/out",
    "a list read from standard input": "python3 {script} < /tmp/list",
    "a nested shell": "bash -c 'python3 {script} /home/someone/old-dir'",
    "a second command after the call": "python3 {script} /home/someone/old-dir; ls",
    "a relative path": "python3 {script} old-dir",
    "an option": "python3 {script} --help",
    "a tilde path": "python3 {script} ~/old-dir",
    "text shlex cannot parse": "python3 {script} '/home/someone/old-dir",
    "the script's name inside a variable": "SCRIPT={script}; python3 $SCRIPT /home/someone/old-dir",
    "a carriage return inside a path": "python3 {script} /home/someone/a\r/home/someone/b",
    "a carriage return after a path": "python3 {script} /home/someone/old-dir\r",
    "a control character inside a quoted path": "python3 {script} '/home/someone/old\x1bdir'",
    "a newline after a path": "python3 {script} /home/someone/old-dir\n",
    "a bidi character inside a path": "python3 {script} /home/someone/old\u202edir",
    "a hash inside a path": "python3 {script} /home/someone/#draft# /home/someone/old-dir",
    "a hash after a word": "python3 {script} /home/someone/a#b /home/someone/old-dir",
    "no path": "python3 {script}",
    "a wrapper that adds paths": "xargs -a/tmp/list python3 {script} /home/someone/old-dir",
    "an interpreter option": "python3 -I {script} /home/someone/old-dir",
    "another interpreter": "python3.12 {script} /home/someone/old-dir",
}
SPELLINGS_WITHOUT_THE_NAME = {
    "a glob with a question mark": "python3 {directory}/trash_entri?s.py /home/someone/old-dir",
    "a glob with a star": "python3 {directory}/trash_entr*.py /home/someone/old-dir",
    "a backslash": "python3 {directory}/trash_entries\\.py /home/someone/old-dir",
    "empty quotes": "python3 {directory}/trash_ent''ries.py /home/someone/old-dir",
    "an ANSI-C quoted letter": "python3 {directory}/trash_entri$'e's.py /home/someone/old-dir",
    "a variable": "E=e; python3 {directory}/trash_entri${{E}}s.py /home/someone/old-dir",
    "a brace list": "python3 {directory}/trash_entri{{e,}}s.py /home/someone/old-dir",
}
UNRELATED_COMMANDS = {
    "a listing": "ls -la /home/someone",
    "the listing script of the same skill": f"python3 {SCRIPTS / 'tidy_home.py'}",
    "a glob and a substitution without the script": "rm -f $(ls /tmp/*.log)",
    "a listing of a glob matching the script's name": f"ls {SCRIPTS}/*.py",
    "an interpreter given only options": "python3 -u",
    "an interpreter given a glob only as an argument of another script": f"python3 {SCRIPTS / 'tidy_home.py'} {SCRIPTS}/*.py",
    "a command word held wholly by a variable": "$EDITOR /tmp/notes",
    "an assignment alone": "x=a#b",
}


@pytest.fixture
def bash(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> Callable[[str], tuple[str, str] | None]:
    def run(command: str) -> tuple[str, str] | None:
        output = fire_hook(
            trash_ask, monkeypatch, capsys, "PreToolUse", SESSION, tool_name="Bash", tool_input={"command": command}
        )
        return permission_answer(output)

    return run


def asked(answer: tuple[str, str] | None) -> tuple[str, str]:
    """The decision and reason of a call the hook answered."""
    assert answer is not None
    return answer


@pytest.mark.parametrize(
    "call",
    ["python3 {script}", "{script}"],
    ids=["through python3", "as an executable"],
)
def test_a_literal_call_asks_once_with_the_count_only(bash: Callable[[str], tuple[str, str] | None], call: str):
    paths = [f"/home/someone/old-dir-{number:03d}" for number in range(100)]

    decision, reason = asked(bash(" ".join([call.format(script=SCRIPT), *paths])))

    assert decision == "ask"
    assert reason == trash_ask.QUESTION.format(count=100)


def test_a_call_with_one_path_asks_about_that_one_entry(bash: Callable[[str], tuple[str, str] | None]):
    decision, reason = asked(bash(f"python3 {SCRIPT} /home/someone/old-dir"))

    assert decision == "ask"
    assert reason == trash_ask.QUESTION_FOR_ONE


def call_of_length(length: int, path_count: int) -> str:
    """A literal call of `path_count` paths and exactly `length` characters, its last path padded to fit."""
    command = " ".join([f"python3 {SCRIPT}", *(f"/home/someone/a-{number}" for number in range(path_count))])
    return command + "x" * (length - len(command))


def test_a_literal_call_of_exactly_the_limit_asks_with_the_count(bash: Callable[[str], tuple[str, str] | None]):
    command = call_of_length(trash_ask.MAX_COMMAND_LENGTH, path_count=3)
    assert len(command) == trash_ask.MAX_COMMAND_LENGTH

    decision, reason = asked(bash(command))

    assert decision == "ask"
    assert reason == trash_ask.QUESTION.format(count=3)


def test_a_literal_call_one_character_over_the_limit_is_denied_naming_the_limit(bash: Callable[[str], tuple[str, str] | None]):
    decision, reason = asked(bash(call_of_length(trash_ask.MAX_COMMAND_LENGTH + 1, path_count=1)))

    assert decision == "deny"
    assert str(trash_ask.MAX_COMMAND_LENGTH) in reason
    assert "shorter list" in reason
    assert "stays moved" in reason


@pytest.mark.parametrize("template", DENIED_FORMS.values(), ids=DENIED_FORMS.keys())
def test_any_other_form_that_names_the_script_is_denied(bash: Callable[[str], tuple[str, str] | None], template: str):
    decision, reason = asked(bash(template.format(script=SCRIPT, directory=SCRIPTS)))

    assert decision == "deny"
    assert trash_ask.SCRIPT_NAME in reason


@pytest.mark.parametrize("template", SPELLINGS_WITHOUT_THE_NAME.values(), ids=SPELLINGS_WITHOUT_THE_NAME.keys())
def test_a_spelling_of_the_script_without_its_literal_name_gets_no_answer(bash: Callable[[str], tuple[str, str] | None], template: str):
    assert bash(template.format(directory=SCRIPTS)) is None


@pytest.mark.parametrize("command", UNRELATED_COMMANDS.values(), ids=UNRELATED_COMMANDS.keys())
def test_a_bash_call_that_does_not_name_the_script_gets_no_answer(bash: Callable[[str], tuple[str, str] | None], command: str):
    assert bash(command) is None


def test_the_name_the_hook_watches_is_the_trash_scripts_file():
    assert SCRIPT.is_file()
