from __future__ import annotations

import json
import os
import re
import shlex
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

from install_fixtures import (
    CLAUDE_ABSENT,
    CLAUDE_PRESENT,
    CODEX_ABSENT,
    CODEX_FROM_GITHUB,
    CODEX_FROM_LOCAL,
    CodexJobs,
    Machine,
    bind_codex_jobs,
    bind_machine,
    install,
)
from json_value import JsonObject

if TYPE_CHECKING:
    from install_marketplace import CodexJob


GITHUB = install.GITHUB_URL
CHECKOUT = str(install.REPO_ROOT)


@pytest.fixture
def codex_jobs(monkeypatch: pytest.MonkeyPatch) -> CodexJobs:
    return bind_codex_jobs(monkeypatch)


@pytest.fixture
def machine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, codex_jobs: CodexJobs) -> Machine:
    return bind_machine(tmp_path, monkeypatch, codex_jobs)


@pytest.mark.parametrize(
    ("provider", "state", "arguments", "expected"),
    [
        pytest.param(
            "codex", CODEX_ABSENT, [],
            [
                "codex plugin marketplace list --json",
                f"codex plugin marketplace add {GITHUB} --ref main",
                "codex plugin add atelier@atelier",
            ],
            id="codex-fresh-install-from-github",
        ),
        pytest.param(
            "codex", CODEX_ABSENT, ["--from-checkout"],
            [
                "codex plugin marketplace list --json",
                f"codex plugin marketplace add {CHECKOUT}",
                "codex plugin add atelier@atelier",
            ],
            id="codex-fresh-install-from-checkout",
        ),
        pytest.param(
            "codex", CODEX_FROM_GITHUB, [],
            [
                "codex plugin marketplace list --json",
                "codex plugin marketplace upgrade atelier",
                "codex plugin add atelier@atelier",
            ],
            id="codex-update-git-marketplace",
        ),
        pytest.param(
            "codex", CODEX_FROM_LOCAL, [],
            ["codex plugin marketplace list --json", "codex plugin add atelier@atelier"],
            id="codex-update-local-marketplace",
        ),
        pytest.param(
            "claude", CLAUDE_ABSENT, [],
            [
                "claude plugin marketplace list --json",
                f"claude plugin marketplace add {GITHUB}",
                "claude plugin list --json",
                "claude plugin install atelier@atelier",
            ],
            id="claude-fresh-install-from-github",
        ),
        pytest.param(
            "claude", CLAUDE_ABSENT, ["--from-checkout"],
            [
                "claude plugin marketplace list --json",
                f"claude plugin marketplace add {CHECKOUT}",
                "claude plugin list --json",
                "claude plugin install atelier@atelier",
            ],
            id="claude-fresh-install-from-checkout",
        ),
        pytest.param(
            "claude", CLAUDE_PRESENT, [],
            [
                "claude plugin marketplace list --json",
                "claude plugin marketplace update atelier",
                "claude plugin list --json",
                "claude plugin update atelier@atelier",
            ],
            id="claude-update",
        ),
    ],
)
def test_runs_the_provider_commands_the_situation_needs(
    machine: Machine, capsys: pytest.CaptureFixture[str], provider: str, state: JsonObject, arguments: list[str], expected: list[str]
):
    machine.install_provider(provider, state)

    assert install.main(arguments) == 0

    assert machine.commands() == expected
    assert "/reload-plugins" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("provider", "state", "expected"),
    [
        pytest.param(
            "codex", {"plugin marketplace list --json": {"marketplaces": [{"name": ["atelier"]}]}},
            ["codex plugin marketplace list --json"],
            id="codex-marketplace-name",
        ),
        pytest.param(
            "claude", {**CLAUDE_ABSENT, "plugin marketplace list --json": [{"name": {"a": 1}}]},
            ["claude plugin marketplace list --json"],
            id="claude-marketplace-name",
        ),
        pytest.param(
            "claude", {**CLAUDE_PRESENT, "plugin list --json": [{"id": ["atelier@atelier"]}]},
            [
                "claude plugin marketplace list --json",
                "claude plugin marketplace update atelier",
                "claude plugin list --json",
            ],
            id="claude-plugin-id",
        ),
    ],
)
def test_stops_before_acting_on_a_listed_name_or_id_that_is_no_scalar(machine: Machine, provider: str, state: JsonObject, expected: list[str]):
    machine.install_provider(provider, state)

    with pytest.raises(TypeError):
        install.main([])

    assert machine.commands() == expected


def test_skips_a_provider_that_is_not_on_path(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.install_provider("claude", CLAUDE_PRESENT)

    assert install.main([]) == 0

    assert not any(command.startswith("codex") for command in machine.commands())
    assert "codex: not on PATH" in capsys.readouterr().out


def test_stops_with_the_provider_exit_status_when_a_provider_command_fails(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.install_provider("codex", CODEX_ABSENT)
    machine.install_provider("claude", CLAUDE_PRESENT)
    machine.install_provider("codex", {"fail_on": "plugin add atelier@atelier"})

    assert install.main([]) == 7

    assert "claude plugin update atelier@atelier" in machine.commands()
    assert "exited with status 7" in capsys.readouterr().err


def test_links_the_contract_where_it_is_missing(machine: Machine):
    assert install.main([]) == 0

    for relative in (".claude/CLAUDE.md", ".codex/AGENTS.md"):
        link = machine.contract_link(relative)
        assert link.is_symlink()
        assert link.resolve() == install.CONTRACT.resolve()


def test_leaves_a_link_that_already_points_to_the_contract(machine: Machine):
    link = machine.contract_link(".claude/CLAUDE.md")
    link.parent.mkdir()
    link.symlink_to(install.CONTRACT)

    assert install.main([]) == 0

    assert link.resolve() == install.CONTRACT.resolve()
    assert machine.contract_link(".codex/AGENTS.md").is_symlink()


def test_links_probe_run_onto_the_path_and_keeps_an_existing_link(machine: Machine):
    link = machine.contract_link(".local/bin/probe-run")

    assert install.main([]) == 0
    assert install.main([]) == 0

    assert link.is_symlink()
    assert link.resolve() == install.PROBE_RUN.resolve()
    assert os.access(link, os.X_OK)


def test_warns_when_the_local_bin_directory_is_not_on_path(machine: Machine, capsys: pytest.CaptureFixture[str]):
    assert install.main([]) == 0

    assert f"{machine.home / '.local' / 'bin'} is not on PATH" in capsys.readouterr().err


def test_stays_quiet_when_the_local_bin_directory_is_on_path(machine: Machine, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]):
    monkeypatch.setenv("PATH", f"{machine.bin}{os.pathsep}{machine.home / '.local' / 'bin'}")

    assert install.main([]) == 0

    assert "not on PATH" not in capsys.readouterr().err


@pytest.mark.parametrize("existing", ["regular-file", "directory", "link-elsewhere", "dangling-link"])
def test_stops_and_changes_nothing_when_a_contract_path_holds_something_else(
    machine: Machine, capsys: pytest.CaptureFixture[str], tmp_path: Path, existing: str
):
    machine.install_provider("claude", CLAUDE_PRESENT)
    path = machine.contract_link(".codex/AGENTS.md")
    path.parent.mkdir()
    elsewhere = tmp_path / "elsewhere.md"
    if existing == "regular-file":
        path.write_text("mine")
    elif existing == "directory":
        path.mkdir()
    elif existing == "link-elsewhere":
        elsewhere.write_text("mine")
        path.symlink_to(elsewhere)
    else:
        path.symlink_to(elsewhere)

    assert install.main([]) == 1

    assert str(path) in capsys.readouterr().err
    assert machine.commands() == []
    assert not machine.contract_link(".claude/CLAUDE.md").exists()
    if existing == "regular-file":
        assert path.read_text() == "mine"
    elif existing == "directory":
        assert path.is_dir()
        assert not path.is_symlink()
    else:
        assert path.readlink() == elsewhere


@pytest.mark.parametrize("relative", [".claude/CLAUDE.md", ".codex/AGENTS.md"])
@pytest.mark.parametrize("stored", ["dangling-old-contract-path", "other-file-in-checkout", "relative-path-into-checkout"])
def test_repoints_a_contract_link_that_points_into_this_checkout(machine: Machine, relative: str, stored: str):
    link = machine.contract_link(relative)
    link.parent.mkdir()
    old_contract = install.REPO_ROOT / "instructions" / "AGENTS.md"
    other_file = install.REPO_ROOT / "README.md"
    link.symlink_to(
        {
            "dangling-old-contract-path": old_contract,
            "other-file-in-checkout": other_file,
            "relative-path-into-checkout": Path(os.path.relpath(other_file, link.parent)),
        }[stored]
    )

    assert install.main([]) == 0
    assert install.main([]) == 0

    assert link.readlink() == install.CONTRACT
    assert link.resolve() == install.CONTRACT.resolve()
    assert sorted(path.name for path in link.parent.iterdir()) == [link.name]


def test_refuses_a_probe_run_link_that_points_into_this_checkout(machine: Machine, capsys: pytest.CaptureFixture[str]):
    link = machine.contract_link(".local/bin/probe-run")
    link.parent.mkdir(parents=True)
    other_file = install.REPO_ROOT / "README.md"
    link.symlink_to(other_file)

    assert install.main([]) == 1

    assert str(link) in capsys.readouterr().err
    assert link.readlink() == other_file
    assert not machine.contract_link(".claude/CLAUDE.md").exists()


def test_leaves_the_old_link_in_place_and_no_temporary_link_when_the_atomic_replace_fails(machine: Machine, monkeypatch: pytest.MonkeyPatch):
    link = machine.contract_link(".claude/CLAUDE.md")
    link.parent.mkdir()
    link.symlink_to(install.REPO_ROOT / "README.md")

    def refuse(self: Path, target: Path) -> None:
        raise OSError("replace refused")

    monkeypatch.setattr(Path, "replace", refuse)
    with pytest.raises(OSError, match="replace refused"):
        install.main([])

    assert link.readlink() == install.REPO_ROOT / "README.md"
    assert [path.name for path in link.parent.iterdir()] == [link.name]


def test_waits_for_a_gap_between_codex_jobs_before_updating_codex(machine: Machine, codex_jobs: CodexJobs, capsys: pytest.CaptureFixture[str]):
    machine.install_provider("codex", CODEX_FROM_LOCAL)
    codex_jobs.polls = [jobs_named("1", "2", "3"), jobs_named("4"), []]

    assert install.main([]) == 0

    assert codex_jobs.pauses == [install.CODEX_POLL_SECONDS] * 2
    output = capsys.readouterr().out
    assert output.count("codex: waiting for a gap before updating: 1 (?, ?), 2 (?, ?), 3 (?, ?)") == 1
    assert output.count("codex: waiting for a gap before updating: 4 (?, ?)") == 1
    assert "codex plugin add atelier@atelier" in machine.commands()


def test_does_not_wait_for_codex_when_no_job_runs(machine: Machine, codex_jobs: CodexJobs, capsys: pytest.CaptureFixture[str]):
    machine.install_provider("codex", CODEX_FROM_LOCAL)

    assert install.main([]) == 0

    assert codex_jobs.pauses == []
    assert "waiting" not in capsys.readouterr().out


def test_does_not_wait_for_codex_jobs_when_only_claude_is_updated(machine: Machine, codex_jobs: CodexJobs):
    machine.install_provider("claude", CLAUDE_PRESENT)
    codex_jobs.polls = [jobs_named("1")]

    assert install.main([]) == 0

    assert codex_jobs.pauses == []


FIND_CODEX_JOBS = install.find_codex_jobs  # the codex_jobs fixture replaces the module attribute


def jobs_named(*pids: str) -> list[CodexJob]:
    return [install.CodexJob(pid=pid, age_seconds=None, directory=None) for pid in pids]


def pids(jobs: list[CodexJob]) -> set[str]:
    return {job.pid for job in jobs}


def test_counts_only_processes_named_codex(tmp_path: Path):
    for pid, name in {"11": "codex\n", "12": "python3\n", "13": "codex\n"}.items():
        (tmp_path / pid).mkdir()
        (tmp_path / pid / "comm").write_text(name)
    (tmp_path / "14").mkdir()
    (tmp_path / "14" / "comm").mkdir()  # reading fails like a process that just ended

    assert pids(install.find_codex_jobs(tmp_path)) == {"11", "13"}


def write_process(process_root: Path, pid: str, name: str, *arguments: str) -> None:
    (process_root / pid).mkdir()
    (process_root / pid / "comm").write_text(f"{name}\n")
    (process_root / pid / "cmdline").write_bytes(b"".join(f"{part}\0".encode() for part in (name, *arguments)))


def test_does_not_count_the_codex_app_server_daemon_as_a_job(tmp_path: Path):
    write_process(tmp_path, "21", "codex", "app-server", "--listen", "stdio://")
    write_process(tmp_path, "22", "codex", "app-server", "daemon", "pid-update-loop")
    write_process(tmp_path, "23", "codex", "exec", "task")

    assert pids(install.find_codex_jobs(tmp_path)) == {"23"}


def test_finds_no_job_when_only_the_app_server_daemon_runs(tmp_path: Path):
    write_process(tmp_path, "21", "codex", "app-server", "--listen", "stdio://")

    assert install.find_codex_jobs(tmp_path) == []


def test_counts_a_codex_process_whose_command_line_cannot_be_read(tmp_path: Path):
    write_process(tmp_path, "21", "codex", "app-server")
    (tmp_path / "21" / "cmdline").unlink()
    (tmp_path / "21" / "cmdline").mkdir()

    assert pids(install.find_codex_jobs(tmp_path)) == {"21"}


def test_names_a_waited_for_job_with_its_pid_age_and_directory(tmp_path: Path, machine: Machine, codex_jobs: CodexJobs, capsys: pytest.CaptureFixture[str]):
    ticks = os.sysconf("SC_CLK_TCK")
    write_process(tmp_path, "31", "codex", "exec", "task")
    (tmp_path / "31" / "stat").write_text(f"31 (codex) S {' '.join(['0'] * 18)} {1000 * ticks} 0 0\n")
    (tmp_path / "uptime").write_text(f"{1000 + 3 * 3600 + 18 * 60}.50 99.00\n")
    (tmp_path / "31" / "cwd").symlink_to("/work/hopin-worktrees/issue-253")
    jobs = FIND_CODEX_JOBS(tmp_path)
    machine.install_provider("codex", CODEX_FROM_LOCAL)
    codex_jobs.polls = [jobs, []]

    assert install.main([]) == 0

    assert "codex: waiting for a gap before updating: 31 (3h18m, /work/hopin-worktrees/issue-253)" in capsys.readouterr().out


def test_shows_a_question_mark_for_a_job_value_that_cannot_be_read(tmp_path: Path):
    write_process(tmp_path, "41", "codex", "exec", "task")
    (tmp_path / "41" / "stat").mkdir()

    [job] = install.find_codex_jobs(tmp_path)

    assert install.describe_job(job) == "41 (?, ?)"


def test_updates_claude_before_waiting_for_a_gap_between_codex_jobs(machine: Machine, codex_jobs: CodexJobs):
    machine.install_provider("codex", CODEX_FROM_LOCAL)
    machine.install_provider("claude", CLAUDE_PRESENT)
    codex_jobs.polls = [jobs_named("1", "2"), []]

    assert install.main([]) == 0

    assert codex_jobs.commands_at_pause[0][-1] == "claude plugin update atelier@atelier"
    assert not any(command.startswith("codex") for command in codex_jobs.commands_at_pause[0])


def test_pause_sleeps_for_the_given_seconds(monkeypatch: pytest.MonkeyPatch):
    slept: list[float] = []
    monkeypatch.setattr(install.time, "sleep", slept.append)

    install.pause(30)

    assert slept == [30]


@pytest.fixture
def shipped(machine: Machine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A stand-in for the shipped settings file, which a test fills with the case under test."""
    file = tmp_path / "claude-managed.json"
    monkeypatch.setattr(install, "SHIPPED_SETTINGS", file)
    return file


def test_copies_the_shipped_settings_and_prints_the_one_time_sudo_step(machine: Machine, capsys: pytest.CaptureFixture[str]):
    assert install.main([]) == 0

    assert machine.managed_copy.read_bytes() == install.SHIPPED_SETTINGS.read_bytes()
    output = capsys.readouterr().out
    assert f"sudo ln -sfn {machine.managed_copy} {machine.drop_in}" in output
    assert f"sudo rm {machine.drop_in}" in output


def test_refreshes_the_copy_and_stays_quiet_when_the_drop_in_links_the_copy(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.managed_copy.parent.mkdir(parents=True)
    machine.managed_copy.write_text("{}")
    machine.drop_in.parent.mkdir()
    machine.drop_in.symlink_to(machine.managed_copy)

    assert install.main([]) == 0

    assert machine.managed_copy.read_bytes() == install.SHIPPED_SETTINGS.read_bytes()
    assert "sudo" not in capsys.readouterr().out


def test_prints_the_sudo_step_again_when_the_drop_in_links_elsewhere(machine: Machine, tmp_path: Path, capsys: pytest.CaptureFixture[str]):
    machine.drop_in.parent.mkdir()
    machine.drop_in.symlink_to(tmp_path / "elsewhere.json")

    assert install.main([]) == 0

    assert f"sudo ln -sfn {machine.managed_copy} {machine.drop_in}" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("content", "problem"),
    [
        pytest.param("{not json", "cannot be read as JSON", id="malformed-json"),
        pytest.param(None, "cannot be read as JSON", id="file-missing"),
        pytest.param("[]", "is not a JSON object", id="not-an-object"),
        pytest.param('{"enabledPlugins": {}}', "enabledPlugins", id="unshipped-top-level-key"),
        pytest.param('{"env": {"HOME": "/tmp"}}', "env.HOME", id="unshipped-nested-key"),
        pytest.param('{"autoMode": ["allow"]}', "autoMode", id="owned-container-not-an-object"),
        pytest.param('{"autoCompactEnabled": "yes"}', "autoCompactEnabled must be a boolean", id="flag-not-a-boolean"),
        pytest.param('{"autoCompactWindow": true}', "autoCompactWindow must be an integer", id="window-not-an-integer"),
        pytest.param('{"env": {"PYTEST_XDIST_AUTO_NUM_WORKERS": 4}}', "PYTEST_XDIST_AUTO_NUM_WORKERS must be a string", id="env-value-not-a-string"),
        pytest.param('{"autoMode": {"allow": "$defaults"}}', "autoMode.allow must be a list of strings", id="allow-not-a-list"),
        pytest.param('{"autoMode": {"allow": ["fine", 1]}}', "autoMode.allow must be a list of strings", id="allow-item-not-a-string"),
    ],
)
def test_fails_loud_and_keeps_the_previous_copy_when_the_shipped_settings_are_invalid(
    machine: Machine, shipped: Path, capsys: pytest.CaptureFixture[str], content: str | None, problem: str
):
    machine.managed_copy.parent.mkdir(parents=True)
    machine.managed_copy.write_text("previous")
    user_text = '{"autoMode": {"allow": ["mine"]}}'
    machine.write_user_settings(user_text)
    if content is not None:
        shipped.write_text(content)

    assert install.main([]) == 1

    assert problem in capsys.readouterr().err
    assert machine.managed_copy.read_text() == "previous"
    assert machine.user_settings.read_text() == user_text
    assert machine.commands() == []


def test_removes_only_the_shipped_settings_from_the_user_file(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.link_drop_in()
    machine.write_user_settings(
        json.dumps(
            {
                "theme": "dark",
                "env": {"PYTEST_XDIST_AUTO_NUM_WORKERS": "2", "OTHER": "kept"},
                "autoMode": {"allow": ["mine"], "environment": ["private"]},
                "autoCompactEnabled": False,
                "autoCompactWindow": 200000,
                "modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 500000}},
                "hooks": {},
            }
        )
    )

    assert install.main([]) == 0

    assert json.loads(machine.user_settings.read_text()) == {
        "theme": "dark",
        "env": {"OTHER": "kept"},
        "autoMode": {"environment": ["private"]},
        "modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 500000}},
        "hooks": {},
    }
    assert "autoMode.allow" in capsys.readouterr().out


def test_writes_the_user_file_with_two_space_indentation_and_drops_a_container_it_emptied(machine: Machine):
    machine.link_drop_in()
    machine.write_user_settings('{"env": {"PYTEST_XDIST_AUTO_NUM_WORKERS": "2"}, "theme": "ünï"}')

    assert install.main([]) == 0

    assert machine.user_settings.read_text() == '{\n  "theme": "ünï"\n}\n'


def test_follows_a_user_file_link_and_keeps_its_mode(machine: Machine, tmp_path: Path):
    machine.link_drop_in()
    real = tmp_path / "dotfiles-settings.json"
    real.write_text('{"autoCompactEnabled": true, "theme": "dark"}')
    real.chmod(0o600)
    machine.user_settings.parent.mkdir()
    machine.user_settings.symlink_to(real)

    assert install.main([]) == 0

    assert machine.user_settings.is_symlink()
    assert json.loads(real.read_text()) == {"theme": "dark"}
    assert real.stat().st_mode & 0o777 == 0o600
    assert sorted(path.name for path in tmp_path.iterdir() if path.name.startswith("dotfiles")) == ["dotfiles-settings.json"]


@pytest.mark.parametrize(
    "text",
    ['{"theme":"dark","env":{"OTHER":"x"}}', '{"env": "not an object", "autoMode": []}', "{}"],
    ids=["no-owned-key", "owned-containers-not-objects", "empty-object"],
)
def test_leaves_a_user_file_byte_for_byte_when_it_holds_no_shipped_setting(machine: Machine, text: str):
    machine.write_user_settings(text)

    assert install.main([]) == 0

    assert machine.user_settings.read_text() == text


@pytest.mark.parametrize("drop_in", ["missing", "links-elsewhere"])
def test_leaves_the_owned_user_settings_untouched_until_the_drop_in_links_the_copy(machine: Machine, tmp_path: Path, capsys: pytest.CaptureFixture[str], drop_in: str):
    user_text = '{"env": {"PYTEST_XDIST_AUTO_NUM_WORKERS": "2"}, "autoCompactEnabled": false}'
    machine.write_user_settings(user_text)
    if drop_in == "links-elsewhere":
        machine.drop_in.parent.mkdir()
        machine.drop_in.symlink_to(tmp_path / "elsewhere.json")

    assert install.main([]) == 0

    assert machine.user_settings.read_text() == user_text
    output = capsys.readouterr().out
    assert "until the drop-in links the copy" in output
    assert "env.PYTEST_XDIST_AUTO_NUM_WORKERS" in output


def test_strips_the_owned_user_settings_on_the_install_after_the_link_exists(machine: Machine):
    machine.write_user_settings('{"autoCompactEnabled": false, "theme": "dark"}')
    assert install.main([]) == 0
    machine.link_drop_in()

    assert install.main([]) == 0

    assert json.loads(machine.user_settings.read_text()) == {"theme": "dark"}


def test_fails_loud_before_copying_or_printing_a_sudo_step_when_the_user_file_is_malformed(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.write_user_settings("{broken")

    assert install.main([]) == 1

    captured = capsys.readouterr()
    assert "settings.json cannot be read as JSON" in captured.err
    assert "sudo" not in captured.out
    assert machine.user_settings.read_text() == "{broken"
    assert not machine.managed_copy.exists()
    assert machine.commands() == []


def test_creates_no_user_file_when_there_is_none(machine: Machine):
    assert install.main([]) == 0

    assert not machine.user_settings.exists()


def test_prints_a_sudo_step_that_survives_a_home_with_spaces(machine: Machine, tmp_path: Path, capsys: pytest.CaptureFixture[str]):
    spaced_home = tmp_path / "home with spaces"

    install.install_managed_settings(spaced_home)

    ln_line = next(line for line in capsys.readouterr().out.splitlines() if "sudo ln" in line)
    operands = shlex.split(ln_line.split("&&", 1)[1])
    assert operands[-2:] == [str(spaced_home / install.MANAGED_SETTINGS_COPY), str(machine.drop_in)]


def test_leaves_a_file_beside_the_user_file_alone_whatever_its_name(machine: Machine, tmp_path: Path):
    machine.link_drop_in()
    victim = tmp_path / "victim.txt"
    victim.write_text("keep")
    real = tmp_path / "dotfiles-settings.json"
    real.write_text('{"autoCompactEnabled": true}')
    machine.user_settings.parent.mkdir()
    machine.user_settings.symlink_to(real)
    (tmp_path / "dotfiles-settings.json.tmp").symlink_to(victim)

    assert install.main([]) == 0

    assert victim.read_text() == "keep"
    assert json.loads(real.read_text()) == {}


def test_leaves_no_temporary_file_and_keeps_the_target_when_the_replace_fails(tmp_path: Path):
    target = tmp_path / "settings.json"
    target.mkdir()
    (target / "kept.txt").write_text("before")

    with pytest.raises(OSError):
        install.write_atomically(target, "after")

    assert (target / "kept.txt").read_text() == "before"
    assert [path.name for path in tmp_path.iterdir()] == ["settings.json"]


def test_shipped_settings_hold_no_machine_specific_path():
    shipped = install.SHIPPED_SETTINGS.read_text(encoding="utf-8")

    assert not re.search(r"/home/|/Users/|/tmp/claude-\d+", shipped)
