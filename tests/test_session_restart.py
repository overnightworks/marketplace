from __future__ import annotations

import argparse
import json
import os
import re
import signal
import subprocess
import time
from collections.abc import Callable, Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import TypedDict, Unpack

import pytest

from json_value import Json, JsonObject, json_object

from hook_fixtures import DELEGATED_LINE, contract_text
from script_under_test import REPOSITORY_ROOT, load_script


restart = load_script("restart_sessions", REPOSITORY_ROOT / "plugins" / "atelier" / "skills" / "session-restart" / "scripts")

OWN_NAMESPACE = "pid:[4026531836]"
OTHER_NAMESPACE = "pid:[4026539999]"
BOOT = 2_000_000
HOUR = 3600
TODAY = BOOT + 7 * 24 * HOUR
KEEPER_PID = 10


class SessionFields(TypedDict, total=False):
    """The fields of a session record a test makes stale."""

    record_start: int
    namespace: str


class TranscriptFields(TypedDict, total=False):
    """What a test chooses about a transcript."""

    written: int
    user: JsonObject
    content: Json


class Machine:
    """A fake host: a /proc tree, session records, transcripts and recorded side effects."""

    def __init__(self, root: Path):
        self.root = root
        self.proc = root / "proc"
        self.sessions = root / "sessions"
        self.projects = root / "projects"
        self.checkouts = root / "checkouts"
        self.scratch = root / "git" / "tmp"
        self.signals: list[tuple[int, int]] = []
        self.tabs: list[tuple[Path, str]] = []
        self.boards = 0
        self.now = 0.0
        self.exit_delay: dict[int, float | None] = {}
        self.failing_signal: set[int] = set()
        self.failing_tab: set[str] = set()
        self.deaths: dict[int, float] = {}
        self.contract: Path | None = root / "CONTRACT.md"
        self.contract.write_text(contract_text())
        (self.proc / "self" / "ns").mkdir(parents=True)
        (self.proc / "self" / "ns" / "pid").symlink_to(OWN_NAMESPACE)
        (self.proc / "stat").write_text(f"cpu 1 2 3\nbtime {BOOT}\n")
        self.sessions.mkdir()
        self.projects.mkdir()
        self.checkouts.mkdir()

    def host(self):
        return restart.Host(self.proc, self.sessions, self.projects, self.signal, self.open_tab,
                            self.open_board, self.sleep, lambda: self.now, lambda: self.contract,
                            lambda: TODAY, self.scratch)

    def signal(self, pid: int, number: int) -> None:
        if pid in self.failing_signal:
            raise PermissionError(f"no right to signal {pid}")
        self.signals.append((pid, number))
        delay = self.exit_delay.get(pid, 0.0)
        if number == signal.SIGTERM and delay is not None:
            self.deaths[pid] = self.now + delay
            self.sleep(0)

    def open_tab(self, cwd: Path, message: str) -> None:
        if cwd.name in self.failing_tab:
            raise subprocess.CalledProcessError(1, ["gnome-terminal"])
        self.tabs.append((cwd, message))

    def open_board(self) -> None:
        self.boards += 1

    def sleep(self, seconds: float) -> None:
        self.now += seconds
        for pid, due in list(self.deaths.items()):
            if due <= self.now:
                (self.proc / str(pid) / "stat").unlink(missing_ok=True)
                del self.deaths[pid]

    def process(self, pid: int, start: int, parent: int = 1, tab_command: str = "zsh") -> None:
        directory = self.proc / str(pid)
        directory.mkdir(exist_ok=True)
        fillers = " ".join(["0"] * 17)
        (directory / "stat").write_text(f"{pid} (claude code) S {parent} {fillers} {start} 0\n")
        if parent != 1:
            self.process(parent, 1)
            (self.proc / str(parent) / "cmdline").write_bytes(b"bash\0-c\0" + tab_command.encode() + b"\0")

    def checkout(self, name: str) -> Path:
        path = self.checkouts / name
        path.mkdir(exist_ok=True)
        return path

    def session(self, pid: int, name: str, cwd: Path, *, start: int | None = None, record_start: int | None = None,
                namespace: str = OWN_NAMESPACE, kind: str = "interactive", entrypoint: str = "cli", tab_command: str = "zsh") -> Path:
        start = pid * 100 if start is None else start
        self.process(pid, start, parent=pid + 5000, tab_command=tab_command)
        record = {"pid": pid, "name": name, "sessionId": f"id{pid}", "cwd": str(cwd), "kind": kind,
                  "entrypoint": entrypoint, "procStart": str(start if record_start is None else record_start),
                  "pidDomain": f"linux:machine:{namespace}"}
        (self.sessions / f"{pid}.json").write_text(json.dumps(record))
        return self.transcript(cwd, f"id{pid}")

    def damage_the_pid(self, pid: int, stored: JsonObject) -> Path:
        """Replace the record's pid field by what `stored` holds, which may be nothing; returns the record file."""
        record_file = self.sessions / f"{pid}.json"
        loaded: Json = json.loads(record_file.read_text())
        record = {name: value for name, value in json_object(loaded).items() if name != "pid"}
        record_file.write_text(json.dumps(record | stored))
        return record_file

    def transcript(self, cwd: Path, session_id: str, *, written: int = BOOT - 100, user: JsonObject | None = None,
                   content: Json = "hello") -> Path:
        directory = self.projects / str(cwd).replace("/", "-")
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / f"{session_id}.jsonl"
        first = {"type": "user", "entrypoint": "cli", "cwd": str(cwd), "message": {"content": content},
                 "timestamp": datetime.fromtimestamp(written - 50, timezone.utc).isoformat()} | (user or {})
        path.write_text(json.dumps({"type": "system"}) + "\n" + json.dumps(first) + "\n")
        os.utime(path, (written, written))
        return path

    def run(self, *arguments: str, capsys: pytest.CaptureFixture[str]) -> tuple[int, str]:
        status = restart.main(["--keep", str(KEEPER_PID), "--order", "restart all", *arguments], self.host())
        return status, capsys.readouterr().out


@pytest.fixture
def machine(tmp_path: Path) -> Machine:
    return Machine(tmp_path)


def tabbed(machine: Machine) -> set[str]:
    return {cwd.name for cwd, _ in machine.tabs}


def test_a_dry_run_lists_the_live_sessions_and_signals_nothing(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(20, "alpha-1", machine.checkout("alpha"))
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    machine.session(30, "helper", machine.checkout("helper"), kind="bg")
    machine.session(31, "sdk-run", machine.checkout("sdk"), entrypoint="sdk-cli")

    status, printed = machine.run(capsys=capsys)

    assert status == 0
    assert "alpha: replaces alpha-1 (pid 20)" in printed
    assert "keeper" not in printed
    assert "helper" not in printed
    assert "sdk" not in printed
    assert machine.signals == []
    assert machine.tabs == []
    assert machine.boards == 0


@pytest.mark.parametrize(
    "stale",
    [
        pytest.param({"record_start": 897}, id="another-start-time-on-the-pid"),
        pytest.param({"namespace": OTHER_NAMESPACE}, id="another-pid-namespace"),
    ],
)
def test_a_record_whose_process_is_not_that_session_is_named_stale_and_never_signalled(
    machine: Machine, capsys: pytest.CaptureFixture[str], stale: SessionFields,
):
    machine.session(20, "alpha-1", machine.checkout("alpha"))
    machine.session(412, "leftover", machine.checkout("zeta"), **stale)

    status, printed = machine.run("--apply", capsys=capsys)

    assert status == 0
    assert "stale record 412.json (leftover" in printed
    assert "zeta: replaces" not in printed
    assert [pid for pid, _ in machine.signals] == [20]
    assert tabbed(machine) == {"alpha"}


def test_a_record_without_a_process_is_stale(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    machine.session(412, "gone", machine.checkout("zeta"))
    (machine.proc / "412" / "stat").unlink()

    _, printed = machine.run(capsys=capsys)

    assert "stale record 412.json" in printed


@pytest.mark.parametrize("wrong", ["text", "a-fraction", "a-boolean", "none"])
@pytest.mark.parametrize("arguments", [(), ("--apply",), ("--after-reboot", "--apply")], ids=["dry-run", "apply", "after-reboot"])
@pytest.mark.parametrize("damaged", [KEEPER_PID, 20], ids=["kept-session", "another-session"])
def test_a_record_without_an_integer_pid_ends_the_run_naming_the_file_before_any_signal_or_tab(
    machine: Machine, capsys: pytest.CaptureFixture[str], damaged: int, arguments: tuple[str, ...], wrong: str,
):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    machine.session(20, "alpha-1", machine.checkout("alpha"))
    stored: dict[str, JsonObject] = {
        "text": {"pid": str(damaged)}, "a-fraction": {"pid": float(damaged)}, "a-boolean": {"pid": True}, "none": {},
    }
    record_file = machine.damage_the_pid(damaged, stored[wrong])

    status, printed = machine.run(*arguments, capsys=capsys)

    assert status == 1
    assert str(record_file) in printed
    assert (machine.signals, machine.tabs, machine.boards) == ([], [], 0)


def test_apply_closes_a_tab_shell_and_the_session_then_opens_one_head_per_repository(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(20, "alpha-1", machine.checkout("alpha"), tab_command="claude 'x'; exec bash")
    machine.session(21, "alpha-2", machine.checkout("alpha"), tab_command="other command")
    machine.session(22, "beta-1", machine.checkout("beta"))

    status, printed = machine.run("--apply", capsys=capsys)

    assert status == 0
    assert (5020, signal.SIGHUP) in machine.signals
    assert (5021, signal.SIGHUP) not in machine.signals
    assert {pid for pid, number in machine.signals if number == signal.SIGTERM} == {20, 21, 22}
    assert tabbed(machine) == {"alpha", "beta"}
    alpha_message = next(message for cwd, message in machine.tabs if cwd.name == "alpha")
    assert "restart all" in alpha_message
    assert "id20.jsonl" in alpha_message
    assert "id21.jsonl" in alpha_message
    assert "restarted 2 of 2 repositories" in printed
    assert machine.boards == 1


def test_a_session_that_needs_a_moment_to_exit_is_waited_for(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(20, "alpha-1", machine.checkout("alpha"))
    machine.exit_delay[20] = 2.0

    status, _ = machine.run("--apply", capsys=capsys)

    assert status == 0
    assert tabbed(machine) == {"alpha"}


def test_a_transcript_that_does_not_exist_is_marked_missing(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(20, "alpha-1", machine.checkout("alpha")).unlink()

    _, printed = machine.run(capsys=capsys)

    assert "MISSING" in printed
    assert "id20.jsonl" in printed


def test_a_live_session_without_a_directory_is_marked_closed_and_gets_no_tab(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(20, "alpha-1", machine.checkouts / "deleted")
    machine.session(21, "beta-1", machine.checkout("beta"))

    _, dry = machine.run(capsys=capsys)
    status, applied = machine.run("--apply", capsys=capsys)

    assert "deleted: replaces alpha-1 (pid 20)  DIRECTORY GONE: no new tab" in dry
    assert {pid for pid, _ in machine.signals} == {20, 21}
    assert tabbed(machine) == {"beta"}
    assert status == 0
    assert "restarted 1 of 2 repositories" in applied
    assert "FAILED" not in applied
    assert "no new head for deleted: the directory is gone; the old transcripts are" in applied


def fail_the_signal(machine: Machine) -> None:
    machine.failing_signal.add(20)


def keep_the_session_running(machine: Machine) -> None:
    machine.exit_delay[20] = None


def remove_the_tab_shells_command(machine: Machine) -> None:
    (machine.proc / "5020" / "cmdline").unlink()


def fail_the_tab(machine: Machine) -> None:
    machine.failing_tab.add("alpha")


FAILURES = [
    pytest.param(fail_the_signal, "PermissionError", id="failed-signal"),
    pytest.param(keep_the_session_running, "SessionStillRunning", id="session-does-not-exit"),
    pytest.param(remove_the_tab_shells_command, "FileNotFoundError", id="tab-shell-unreadable"),
    pytest.param(fail_the_tab, "CalledProcessError", id="failed-open"),
]


@pytest.mark.parametrize(("break_it", "named"), FAILURES)
def test_a_failure_in_one_repository_leaves_the_others_restarted_and_names_how_to_reopen_it(
    machine: Machine, capsys: pytest.CaptureFixture[str], break_it: Callable[[Machine], None], named: str,
):
    machine.session(20, "alpha-1", machine.checkout("alpha"), tab_command="claude 'x'; exec bash")
    transcript = machine.session(21, "beta-1", machine.checkout("beta"))
    machine.session(22, "gamma-1", machine.checkout("gamma"))
    break_it(machine)

    status, printed = machine.run("--apply", capsys=capsys)

    assert status == 1
    assert tabbed(machine) == {"beta", "gamma"}
    assert f"FAILED {machine.checkouts / 'alpha'}: {named}" in printed
    assert "id20.jsonl" in printed.split("FAILED")[1]
    assert "restarted 2 of 3 repositories" in printed
    assert f"no new head for alpha: cd {machine.checkouts / 'alpha'} && claude" in printed
    assert machine.boards == 1
    assert transcript.name not in printed.split("restarted 2 of 3")[1]


def stopped(machine: Machine, name: str, session_id: str, **options: Unpack[TranscriptFields]) -> Path:
    return machine.transcript(machine.checkout(name), session_id, **options)


def arrange_stopped_repositories(machine: Machine) -> None:
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    stopped(machine, "keeper", "own")
    stopped(machine, "alpha", "alpha-old", written=BOOT - 120)
    stopped(machine, "alpha", "alpha-new", written=BOOT - 100, content=[{"text": "hi"}, "plain"])
    stopped(machine, "long-ago", "ancient-1", written=BOOT - 3 * 24 * 3600)
    stopped(machine, "running-again", "after-1", written=BOOT + 50)
    stopped(machine, "helper", "delegated", content=f"{DELEGATED_LINE} x")
    stopped(machine, "sdk", "sdk", user={"entrypoint": "sdk-cli"})
    stopped(machine, "deleted", "deleted-1")
    (machine.checkouts / "deleted").rmdir()
    (machine.projects / "empty").mkdir()
    no_user = machine.projects / "empty" / "no-user.jsonl"
    no_user.write_text(json.dumps({"type": "system"}) + "\n")
    os.utime(no_user, (BOOT - 100, BOOT - 100))


@pytest.mark.parametrize(
    ("arguments", "after_the_boot"),
    [
        pytest.param(("--after-reboot",), False, id="after-reboot-leaves-out-a-repository-written-after-the-boot"),
        pytest.param((), True, id="no-live-session-lists-a-repository-written-after-the-boot"),
    ],
)
def test_stopped_sessions_are_reopened_per_repository_the_sessions_that_ran_within_a_day_of_the_last_write(
    machine: Machine, capsys: pytest.CaptureFixture[str], arguments: tuple[str, ...], after_the_boot: bool
):
    arrange_stopped_repositories(machine)

    status, printed = machine.run(*arguments, "--apply", capsys=capsys)

    assert status == 0
    assert tabbed(machine) == {"alpha"} | ({"running-again"} if after_the_boot else set())
    assert "keeper: stays with this session, which reads own.jsonl" in printed
    assert "alpha: reopens alpha-old.jsonl" in printed
    assert "alpha-new.jsonl" in printed
    assert "deleted: reopens deleted-1.jsonl" in printed
    assert "DIRECTORY GONE" in printed
    assert machine.signals == []
    assert "long-ago" not in printed
    assert ("running-again: reopens" in printed) is after_the_boot
    assert "helper" not in printed
    assert "sdk" not in printed


def test_a_live_session_is_replaced_and_the_stopped_selection_does_not_run(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    machine.session(20, "alpha-1", machine.checkout("alpha"))
    stopped(machine, "beta", "beta-old")

    _, printed = machine.run(capsys=capsys)

    assert "alpha: replaces alpha-1 (pid 20)" in printed
    assert "beta" not in printed


@pytest.mark.parametrize(
    ("first_message", "reopened"),
    [
        pytest.param(f"{DELEGATED_LINE} fix it", False, id="opening-with-the-delegated-line-is-a-helper"),
        pytest.param(f"> {DELEGATED_LINE}\n> fix it", False, id="a-blockquoted-delegated-line-is-a-helper"),
        pytest.param(f"My words first. {DELEGATED_LINE} fix it", True, id="quoting-the-delegated-line-later-is-a-head"),
    ],
)
def test_the_role_of_a_stopped_session_is_decided_by_the_contracts_delegated_line(
    machine: Machine, capsys: pytest.CaptureFixture[str], first_message: str, reopened: bool
):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    stopped(machine, "alpha", "alpha-1", content=first_message)

    _, printed = machine.run(capsys=capsys)

    assert ("alpha: reopens" in printed) is reopened


def remove_the_contract_link(machine: Machine) -> None:
    machine.contract = None


def drop_the_delegated_section(machine: Machine) -> None:
    assert machine.contract is not None
    machine.contract.write_text("# Contract\n")


@pytest.mark.parametrize(
    "break_contract",
    [
        pytest.param(remove_the_contract_link, id="no-contract-link"),
        pytest.param(drop_the_delegated_section, id="no-delegated-section"),
    ],
)
def test_a_machine_without_a_readable_contract_refuses_before_reopening_anything(
    machine: Machine, capsys: pytest.CaptureFixture[str], break_contract: Callable[[Machine], None],
):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    stopped(machine, "alpha", "alpha-1")
    break_contract(machine)

    status, printed = machine.run("--apply", capsys=capsys)

    assert status == 1
    assert "contract" in printed.lower()
    assert machine.tabs == []
    assert machine.boards == 0


def test_after_reboot_finds_nothing_when_no_transcript_predates_the_boot(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    stopped(machine, "alpha", "after-1", written=BOOT + 50)

    status, printed = machine.run("--after-reboot", capsys=capsys)

    assert status == 0
    assert "alpha" not in printed


def test_after_reboot_takes_the_window_from_before_the_boot_not_from_a_later_session(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    stopped(machine, "alpha", "alpha-1", written=BOOT - 100)
    stopped(machine, "later", "after-1", written=BOOT + 25 * 3600)

    _, printed = machine.run("--after-reboot", capsys=capsys)

    assert "alpha: reopens alpha-1.jsonl" in printed


def test_a_proc_without_boot_time_fails_loud(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    (machine.proc / "stat").write_text("cpu 1 2 3\n")

    with pytest.raises(RuntimeError, match="btime"):
        machine.run("--after-reboot", capsys=capsys)


@pytest.mark.parametrize(
    "newest",
    [
        pytest.param(None, id="without-a-user-message"),
        pytest.param({"content": f"{DELEGATED_LINE} x"}, id="of-a-helper"),
        pytest.param({"user": {"entrypoint": "sdk-cli"}}, id="of-an-sdk-run"),
        pytest.param({"user": {"isMeta": True}, "content": "## Context Usage"},
                     id="with-only-a-harness-written-user-record"),
    ],
)
def test_a_newer_transcript_that_is_no_operator_session_does_not_move_the_window(
    machine: Machine, capsys: pytest.CaptureFixture[str], newest: TranscriptFields | None,
):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    stopped(machine, "alpha", "alpha-1", written=BOOT - 5 * 24 * 3600)
    later = stopped(machine, "other", "later", **(newest or {}))
    if newest is None:
        later.write_text(json.dumps({"type": "system", "subtype": "local_command"}) + "\n")
        os.utime(later, (BOOT - 100, BOOT - 100))

    _, printed = machine.run(capsys=capsys)

    assert "alpha: reopens alpha-1.jsonl" in printed
    assert "other: reopens" not in printed


def test_a_typed_message_after_a_harness_written_user_record_makes_an_operator_session(
    machine: Machine, capsys: pytest.CaptureFixture[str],
):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    transcript = stopped(machine, "alpha", "alpha-1", user={"isMeta": True})
    typed = json.loads(transcript.read_text().splitlines()[-1]) | {"isMeta": False}
    with transcript.open("a") as handle:
        handle.write(json.dumps(typed) + "\n")
    os.utime(transcript, (BOOT - 100, BOOT - 100))

    _, printed = machine.run(capsys=capsys)

    assert "alpha: reopens alpha-1.jsonl" in printed


@pytest.mark.parametrize(
    ("arguments", "hinted"),
    [
        pytest.param((), True, id="plain-call-names-after-reboot"),
        pytest.param(("--after-reboot",), False, id="after-reboot-call-has-no-hint"),
    ],
)
def test_an_empty_plan_says_that_it_is_empty(
    machine: Machine, capsys: pytest.CaptureFixture[str], arguments: tuple[str, ...], hinted: bool,
):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))

    status, printed = machine.run(*arguments, capsys=capsys)

    assert status == 0
    assert "nothing to restart" in printed
    assert ("--after-reboot" in printed) is hinted


def moment(timestamp: float) -> str:
    """The time as --stopped-at takes it."""
    return datetime.fromtimestamp(timestamp).strftime("%Y-%m-%d %H:%M")


COMMON_STOP = BOOT - 45 * HOUR


def arrange_an_earlier_common_stop(machine: Machine) -> None:
    """Two heads stopped together, and a later session ran on for almost two days."""
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    stopped(machine, "alpha", "alpha-1", written=COMMON_STOP - 100)
    stopped(machine, "beta", "beta-1", written=COMMON_STOP)
    stopped(machine, "ran-on", "ran-on-1", written=BOOT - 100)


def test_stopped_at_plans_the_heads_of_an_earlier_common_stop_while_a_later_session_ran_on(
    machine: Machine, capsys: pytest.CaptureFixture[str],
):
    arrange_an_earlier_common_stop(machine)

    status, printed = machine.run("--stopped-at", moment(COMMON_STOP), "--apply", capsys=capsys)

    assert status == 0
    assert tabbed(machine) == {"alpha", "beta"}
    assert "ran-on" not in printed
    assert "--after-reboot" not in printed


@pytest.mark.parametrize(
    "arguments",
    [
        pytest.param((), id="no-live-session"),
        pytest.param(("--after-reboot",), id="after-reboot"),
    ],
)
def test_a_plan_that_leaves_out_older_stops_names_the_moment_that_plans_them(
    machine: Machine, capsys: pytest.CaptureFixture[str], arguments: tuple[str, ...],
):
    arrange_an_earlier_common_stop(machine)
    _, first = machine.run(*arguments, capsys=capsys)
    [hinted] = re.findall(r'--stopped-at "([^"]+)"', first)

    _, second = machine.run("--stopped-at", hinted, capsys=capsys)

    assert hinted == moment(COMMON_STOP)
    assert "alpha: reopens" not in first
    assert "alpha: reopens alpha-1.jsonl" in second
    assert "beta: reopens beta-1.jsonl" in second


@pytest.fixture
def berlin_time(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("TZ", "Europe/Berlin")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


def test_a_moment_of_the_repeated_autumn_hour_covers_both_passes(berlin_time: None):
    second_pass = datetime(2026, 10, 25, 1, 30, tzinfo=timezone.utc).timestamp()

    cutoff = restart.stop_cutoff(moment(second_pass), second_pass)

    assert cutoff > second_pass


def test_a_minute_the_spring_clock_skips_is_refused(berlin_time: None):
    clock_reads_01_45 = datetime(2026, 3, 29, 0, 45, tzinfo=timezone.utc).timestamp()

    with pytest.raises(argparse.ArgumentTypeError):
        restart.stop_cutoff("2026-03-29 02:30", clock_reads_01_45)


@pytest.mark.parametrize(
    "older",
    [
        pytest.param(None, id="nothing-older"),
        pytest.param(("ran-on", TranscriptFields()), id="only-a-predecessor-in-a-listed-repository"),
        pytest.param(("alpha", {"content": f"{DELEGATED_LINE} x"}), id="only-a-helper"),
        pytest.param(("keeper", TranscriptFields()), id="only-in-the-keepers-repository"),
    ],
)
def test_a_plan_that_leaves_out_no_older_head_names_no_moment(
    machine: Machine, capsys: pytest.CaptureFixture[str], older: tuple[str, TranscriptFields] | None,
):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    stopped(machine, "ran-on", "ran-on-2", written=BOOT - 100)
    if older:
        name, fields = older
        stopped(machine, name, "older", **(TranscriptFields(written=COMMON_STOP) | fields))

    _, printed = machine.run(capsys=capsys)

    assert "--stopped-at" not in printed


@pytest.mark.parametrize(
    "arguments",
    [
        pytest.param(("--stopped-at", moment(BOOT - 100)), id="stopped-at"),
        pytest.param(("--after-reboot",), id="after-reboot"),
    ],
)
def test_a_repository_with_an_idle_live_head_is_left_alone(
    machine: Machine, capsys: pytest.CaptureFixture[str], arguments: tuple[str, ...],
):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    machine.session(20, "alpha-1", machine.checkout("alpha"))
    stopped(machine, "alpha", "alpha-old", written=BOOT - 200)
    stopped(machine, "beta", "beta-1", written=BOOT - 300)

    status, printed = machine.run(*arguments, "--apply", capsys=capsys)

    assert status == 0
    assert "alpha: left alone, alpha-1 (pid 20) is live there" in printed
    assert machine.signals == []
    assert tabbed(machine) == {"beta"}


def test_a_second_live_head_in_the_keepers_repository_is_not_named_as_left_alone(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    machine.session(20, "keeper-2", machine.checkout("keeper"))
    stopped(machine, "keeper", "keeper-old", written=COMMON_STOP)

    _, printed = machine.run("--stopped-at", moment(COMMON_STOP), capsys=capsys)

    assert "keeper: stays with this session" in printed
    assert "left alone" not in printed


def test_the_transcript_of_a_live_head_does_not_move_the_window(machine: Machine, capsys: pytest.CaptureFixture[str]):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    machine.session(20, "alpha-1", machine.checkout("alpha"))
    stopped(machine, "beta", "beta-1", written=COMMON_STOP)

    _, printed = machine.run("--stopped-at", moment(BOOT), capsys=capsys)

    assert "beta: reopens beta-1.jsonl" in printed


@pytest.mark.parametrize(
    "arguments",
    [
        pytest.param((), id="live-plan"),
        pytest.param(("--after-reboot",), id="stopped-plan"),
    ],
)
def test_a_directory_under_the_scratch_directory_is_no_repository(
    machine: Machine, capsys: pytest.CaptureFixture[str], arguments: tuple[str, ...],
):
    machine.session(KEEPER_PID, "keeper", machine.checkout("keeper"))
    scratch = machine.scratch / "kept-files"
    scratch.mkdir(parents=True)
    machine.session(20, "scratch-1", scratch)
    if arguments:
        (machine.proc / "20" / "stat").unlink()
    else:
        machine.session(21, "alpha-1", machine.checkout("alpha"))
    stopped(machine, "beta", "beta-1", written=COMMON_STOP)

    status, printed = machine.run(*arguments, "--apply", capsys=capsys)

    assert status == 0
    assert "kept-files" not in printed
    assert 20 not in [pid for pid, _ in machine.signals]
    assert tabbed(machine) == ({"beta"} if arguments else {"alpha"})


@pytest.mark.parametrize(
    "arguments",
    [
        pytest.param(("--stopped-at", "yesterday"), id="no-time"),
        pytest.param(("--stopped-at", "1970-01-22"), id="a-date-without-a-time"),
        pytest.param(("--stopped-at", "1970-13-01 10:00"), id="no-such-date"),
        pytest.param(("--stopped-at", moment(TODAY + HOUR)), id="in-the-future"),
        pytest.param(("--stopped-at", "0001-01-01 00:00"), id="the-first-minute-of-the-calendar"),
        pytest.param(("--stopped-at", "9999-12-31 23:59"), id="the-last-minute-of-the-calendar"),
        pytest.param(("--stopped-at", moment(BOOT), "--after-reboot"), id="together-with-after-reboot"),
    ],
)
def test_the_parser_refuses_a_stop_moment_it_cannot_plan(machine: Machine, capsys: pytest.CaptureFixture[str], arguments: tuple[str, ...]):
    with pytest.raises(SystemExit) as refusal:
        machine.run(*arguments, "--apply", capsys=capsys)

    assert refusal.value.code == 2
    error = capsys.readouterr().err
    assert "argument --stopped-at" in error
    assert "<lambda>" not in error
    assert machine.tabs == []


def fake_commands(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, **scripts: str) -> Path:
    """Put executables on PATH that record their arguments, one per line, in `<name>.arguments`."""
    bin_directory = tmp_path / "bin"
    bin_directory.mkdir()
    for name, body in scripts.items():
        fake = bin_directory / name
        fake.write_text(f'#!/bin/sh\nprintf \'%s\\n\' "$@" > "{bin_directory}/{name}.arguments"\n{body}\n')
        fake.chmod(0o755)
    monkeypatch.setenv("PATH", str(bin_directory))
    return bin_directory


def recorded(bin_directory: Path, name: str) -> list[str] | None:
    path = bin_directory / f"{name}.arguments"
    return path.read_text().splitlines() if path.exists() else None


@pytest.mark.parametrize(
    ("aco", "printed", "opened"),
    [
        pytest.param("echo http://board", "opened the aco board in the browser", ["http://board"], id="board-opened"),
        pytest.param("echo 'no aco' >&2; exit 1", "board not opened: no aco", None, id="board-unavailable"),
    ],
)
def test_the_board_opens_in_the_browser_when_aco_names_its_address(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], aco: str, printed: str, opened: list[str] | None
):
    bin_directory = fake_commands(tmp_path, monkeypatch, aco=aco, **{"xdg-open": "true"})

    restart.open_board()

    assert printed in capsys.readouterr().out
    assert recorded(bin_directory, "xdg-open") == opened


def test_a_tab_opens_in_the_directory_with_the_message_quoted(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    bin_directory = fake_commands(tmp_path, monkeypatch, **{"gnome-terminal": "true"})

    restart.open_tab(Path("/work/alpha"), "it's the order")

    arguments = recorded(bin_directory, "gnome-terminal")
    assert arguments is not None
    assert "--working-directory=/work/alpha" in arguments
    assert arguments[-1] == "claude 'it'\"'\"'s the order'; exec bash"


@pytest.mark.parametrize("variable", [
    "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDECODE", "CLAUDE_PID", "ACO_ROLE",
    "GIT_EDITOR", "COREPACK_ENABLE_AUTO_PIN", "NoDefaultCurrentDirectoryInExePath",
])
def test_a_new_tab_does_not_inherit_the_session_variables_of_its_opener(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, variable: str):
    environment = tmp_path / "environment"
    fake_commands(tmp_path, monkeypatch, **{"gnome-terminal": f'/usr/bin/env > "{environment}"'})
    monkeypatch.setenv(variable, "the-opener")
    monkeypatch.setenv("CLAUDE_CODE_FORCE_SESSION_PERSISTENCE", "the-operators")

    restart.open_tab(Path("/work/alpha"), "order")

    inherited = dict(line.split("=", 1) for line in environment.read_text().splitlines() if "=" in line)
    assert variable not in inherited
    assert inherited["CLAUDE_CODE_FORCE_SESSION_PERSISTENCE"] == "the-operators"


def test_the_first_message_points_at_the_documents_that_own_the_takeover():
    message = restart.first_message(Path("/work/alpha"), "restart", [Path("/old/alpha-1.jsonl")])

    assert "HEAD.md, Session start" in message
    assert 'lane.md says under "The same run again"' in message
    assert "/old/alpha-1.jsonl" in message
