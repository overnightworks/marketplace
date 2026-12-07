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
    "a hash inside a path": "python3 {script} /home/someone/#draft# /home/someone/old-dir",
    "a hash after a word": "python3 {script} /home/someone/a#b /home/someone/old-dir",
    "no path": "python3 {script}",
    "a wrapper that adds paths": "xargs -a/tmp/list python3 {script} /home/someone/old-dir",
    "the script's name as a glob": "python3 {directory}/trash_entri?s.py /home/someone/old-dir",
    "the script's name as a star glob": "python3 {directory}/trash_entr*.py /home/someone/old-dir",
    "the script's name with a backslash": "python3 {directory}/trash_entries\\.py /home/someone/old-dir",
    "the script's name as a glob after an interpreter option": "python3 -I {directory}/trash_entri?s.py /home/someone/old-dir",
    "the script's name as a glob after an option and its value": "python3 -W ignore {directory}/trash_entri?s.py /home/someone/a",
    "the script's name as a glob after a double dash": "python3 -- {directory}/trash_entri?s.py /home/someone/old-dir",
    "the script's name as a glob run by a versioned interpreter": "python3.12 {directory}/trash_entri?s.py /home/someone/a",
    "the script's name as a glob after a hash inside an assignment": "x=a#b python3 {directory}/trash_entri?s.py /home/someone/a",
    "the script's name as a glob after a hash inside an earlier word": "echo a#b; python3 {directory}/trash_entri?s.py /home/someone/a",
    "the script's name as a glob in text shlex cannot parse": "python3 {directory}/trash_entri?s.py '/home/someone/a",
    "the script's name with an ANSI-C quoted letter": "python3 {directory}/trash_entri$'e's.py /home/someone/old-dir",
    "the script's name with a variable inside": "E=e; python3 {directory}/trash_entri${{E}}s.py /home/someone/old-dir",
    "the script's name with a brace list": "python3 {directory}/trash_entri{{e,}}s.py /home/someone/old-dir",
    "the script's name with a brace range": "python3 {directory}/trash_entrie{{s..s}}.py /home/someone/old-dir",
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


@pytest.mark.parametrize(
    "call",
    ["python3 {script}", "{script}", "python3 {directory}/trash_ent''ries.py"],
    ids=["through python3", "as an executable", "with empty quotes in the name"],
)
def test_a_literal_call_asks_once_showing_the_count_and_every_path(bash, call):
    paths = [f"/home/someone/git/tmp/a-rather-long-directory-name-left-behind-by-an-agent-run-{number:03d}" for number in range(100)]

    decision, reason = bash(" ".join([call.format(script=SCRIPT, directory=SCRIPTS), *paths]))

    assert decision == "ask"
    assert "100" in reason.splitlines()[0]
    assert reason.splitlines()[1:] == paths


@pytest.mark.parametrize("template", DENIED_FORMS.values(), ids=DENIED_FORMS.keys())
def test_any_other_form_that_names_the_script_is_denied(bash, template):
    decision, reason = bash(template.format(script=SCRIPT, directory=SCRIPTS))

    assert decision == "deny"
    assert trash_ask.SCRIPT_NAME in reason


@pytest.mark.parametrize("command", UNRELATED_COMMANDS.values(), ids=UNRELATED_COMMANDS.keys())
def test_a_bash_call_that_does_not_name_the_script_gets_no_answer(bash, command):
    assert bash(command) is None


def test_the_name_the_hook_watches_is_the_trash_scripts_file():
    assert SCRIPT.is_file()
