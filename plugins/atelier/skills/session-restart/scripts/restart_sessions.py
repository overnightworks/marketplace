#!/usr/bin/env python3
"""Replace Claude sessions with fresh head sessions, one per repository.

Each new session gets the transcripts of the sessions it replaces, so it takes
over from their last state without a handover round in the old sessions.

By default the script closes every live interactive session and reopens it.
When no session is live (an account switch, a crash, a reboot or a power-off ended
them) it reopens the sessions that were running when they stopped, found from
their transcripts. --after-reboot additionally leaves out every repository whose
session wrote after the boot.

Dry run by default; --apply closes and starts.

    restart_sessions.py --keep <pid> --order "<operator's words>" [--after-reboot] [--apply]
"""
# ruff: noqa: T201 - this script's job is printing its plan
import argparse
import json
import math
import os
import shlex
import signal
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

# The plugin lays its skills and hooks side by side; the hook owns who is a helper.
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "hooks"))
import child_process
import contract_change

# A head waiting on the operator can stay silent for hours, so a repository counts as
# running at the shutdown when its last session wrote within a day of the last write.
RUNNING_AT_SHUTDOWN_SECONDS = 24 * 3600
CLOSE_WAIT_SECONDS = 10
POLL_SECONDS = 0.5
# Field 22 of /proc/<pid>/stat is the start time, the 20th after the ") " that ends the name.
START_TIME_FIELD = 19
# What the calling session leaves in the environment of its child processes: the variables Claude
# Code adds, with which a new tab starts as a child of the caller and may write no transcript, or
# keeps tool settings (a git editor that edits nothing), and the role a repository's settings give
# its sessions, which would follow the new head into another repository. Claude variables the
# operator sets are not listed, so they reach the new session.
CALLER_SESSION_VARIABLES = frozenset({
    "ACO_ROLE",
    "AI_AGENT",
    "CLAUDECODE",
    "CLAUDE_CODE_CHILD_NOTES_DIR",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_CODE_PERSONS_COREDUMP_FILTER",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
    "CLAUDE_EFFORT",
    "CLAUDE_PID",
    "COREPACK_ENABLE_AUTO_PIN",
    "GIT_EDITOR",
    "NoDefaultCurrentDirectoryInExePath",
})


class SessionStillRunning(RuntimeError):
    pass


@dataclass(frozen=True)
class Host:
    """The machine the script acts on: where it reads, and what it does to it."""

    proc_root: Path
    sessions_dir: Path
    projects_dir: Path
    signal: Callable[[int, int], None]
    open_tab: Callable[[Path, str], None]
    open_board: Callable[[], None]
    sleep: Callable[[float], None]
    clock: Callable[[], float]
    contract_file: Callable[[], Path | None]


@dataclass(frozen=True)
class LiveSession:
    pid: int
    start: int
    name: str
    session_id: str
    cwd: Path
    transcript: Path


@dataclass(frozen=True)
class StoppedSession:
    transcript: Path
    cwd: Path
    started: float
    last_write: float


@dataclass(frozen=True)
class Repository:
    """One repository to restart: the live sessions to close and the transcripts the new head reads."""

    cwd: Path
    summary: str
    sessions: tuple[LiveSession, ...]
    transcripts: tuple[Path, ...]

    @property
    def has_directory(self) -> bool:
        return self.cwd.is_dir()


def process_start(host: Host, pid: int) -> int | None:
    """The start time of the process holding the pid, or None when none does."""
    try:
        stat = (host.proc_root / str(pid) / "stat").read_text()
    except FileNotFoundError:
        return None
    return int(stat.rsplit(") ", 1)[1].split()[START_TIME_FIELD])


def is_that_session(host: Host, record: dict) -> bool:
    """Whether the pid of the record holds the process that wrote it, in this pid namespace."""
    own_domain = (host.proc_root / "self" / "ns" / "pid").readlink().name
    same_domain = record["pidDomain"].split(":", 2)[-1] == own_domain
    return same_domain and process_start(host, record["pid"]) == int(record["procStart"])


def session_of(host: Host, record: dict) -> LiveSession:
    cwd = Path(record["cwd"])
    transcript = host.projects_dir / str(cwd).replace("/", "-") / f"{record['sessionId']}.jsonl"
    return LiveSession(
        record["pid"], int(record["procStart"]), record.get("name", "?"), record["sessionId"], cwd, transcript
    )


def live_sessions(host: Host, keep: int) -> tuple[list[LiveSession], list[str]]:
    """The interactive sessions that are running, and a line for each record whose process is not its session."""
    sessions, stale = [], []
    for record_file in host.sessions_dir.glob("*.json"):
        record = json.loads(record_file.read_text())
        if record["pid"] == keep or record.get("kind") != "interactive" or record.get("entrypoint") != "cli":
            continue
        if is_that_session(host, record):
            sessions.append(session_of(host, record))
        else:
            stale.append(f"stale record {record_file.name} ({record.get('name', '?')}, {record['cwd']}): "
                         f"pid {record['pid']} is not that session; left alone")
    return sorted(sessions, key=lambda session: str(session.cwd)), sorted(stale)


def own_session(host: Host, pid: int) -> LiveSession:
    return session_of(host, json.loads((host.sessions_dir / f"{pid}.json").read_text()))


def boot_time(host: Host) -> float:
    for line in (host.proc_root / "stat").read_text().splitlines():
        if line.startswith("btime "):
            return float(line.split()[1])
    raise RuntimeError("/proc/stat has no btime line")


def message_text(record: dict) -> str:
    content = record.get("message", {}).get("content", "")
    if isinstance(content, list):
        content = " ".join(part.get("text", "") for part in content if isinstance(part, dict))
    return content


def operator_session(transcript: Path, contract_file: Path) -> StoppedSession | None:
    """The transcript as a stopped session, unless it is a helper's or an SDK run's."""
    with transcript.open() as handle:
        for line in handle:
            record = json.loads(line)
            if record.get("type") != "user" or record.get("isMeta"):
                continue
            if record.get("entrypoint") != "cli":
                return None
            if contract_change.decide_role(message_text(record), contract_file) is contract_change.Role.HELPER:
                return None
            started = datetime.fromisoformat(record["timestamp"]).timestamp()
            return StoppedSession(
                transcript, Path(record["cwd"]), started, transcript.stat().st_mtime
            )
    return None


def stopped_sessions(
    host: Host, own_transcript: Path, contract_file: Path, cutoff: float
) -> dict[Path, list[StoppedSession]]:
    """Per repository, the sessions that were running when the heads stopped.

    That is the newest transcript written before the cutoff, plus every older one that
    was still written after it started, since two sessions may share a repository. A
    repository where another session ran after the cutoff is left alone. Only operator
    sessions count, for the window of the last writes too.
    """
    written = {path: path.stat().st_mtime for path in host.projects_dir.glob("*/*.jsonl") if path != own_transcript}
    since = -math.inf
    by_cwd: dict[Path, list[StoppedSession]] = {}
    # Newest first, so the transcripts older than the window are never opened.
    for path in sorted(written, key=written.__getitem__, reverse=True):
        if written[path] <= since:
            break
        session = operator_session(path, contract_file)
        if session is None:
            continue
        if since == -math.inf and session.last_write < cutoff:
            since = session.last_write - RUNNING_AT_SHUTDOWN_SECONDS
        by_cwd.setdefault(session.cwd, []).append(session)
    running = {}
    for cwd, sessions in by_cwd.items():
        newest = max(sessions, key=lambda session: session.last_write)
        if newest.last_write >= cutoff:
            continue
        running[cwd] = sorted(
            (session for session in sessions if session.last_write > newest.started),
            key=lambda session: session.started,
        )
    return dict(sorted(running.items(), key=lambda item: str(item[0])))


def first_message(cwd: Path, order: str, transcripts: list[Path]) -> str:
    sources = ", ".join(str(path) for path in transcripts)
    return (
        f'The operator ordered in the git session: "{order}" '
        f"You are the new head of {cwd.name}; you replace the closed session(s) whose "
        f"transcripts are {sources}. Continue that session as HEAD.md, Session start, says. "
        "Before anything else touches a lane whose run stopped, continue it as "
        "the atelier plugin's workflows/lane.md says under \"The same run again\". Then "
        "report to the operator: "
        "the state 0/10 per topic, what comes next, and what you need from him."
    )


def tab_shell(host: Host, session: LiveSession) -> int | None:
    """The `bash -c "claude …; exec bash"` that holds the tab, if the tab was opened that way."""
    stat = (host.proc_root / str(session.pid) / "stat").read_text()
    parent = int(stat.rsplit(") ", 1)[1].split()[1])
    command = (host.proc_root / str(parent) / "cmdline").read_bytes().split(b"\0")
    return parent if command[:2] == [b"bash", b"-c"] and b"claude" in command[2] else None


def close(host: Host, sessions: tuple[LiveSession, ...]) -> None:
    """Signal the sessions and wait until none is left; a session counts as closed when no
    process with its pid and start time remains."""
    for session in sessions:
        shell = tab_shell(host, session)
        if shell is not None:
            host.signal(shell, signal.SIGHUP)
        host.signal(session.pid, signal.SIGTERM)
    deadline = host.clock() + CLOSE_WAIT_SECONDS
    while True:
        running = [s for s in sessions if process_start(host, s.pid) == s.start]
        if not running:
            return
        if host.clock() >= deadline:
            raise SessionStillRunning(
                f"still running {CLOSE_WAIT_SECONDS} s after the signal: "
                + ", ".join(f"{s.name} (pid {s.pid})" for s in running)
            )
        host.sleep(POLL_SECONDS)


def open_tab(cwd: Path, message: str) -> None:
    environment = {name: value for name, value in os.environ.items() if name not in CALLER_SESSION_VARIABLES}
    command = f"claude {shlex.quote(message)}; exec bash"
    child_process.run(
        ["gnome-terminal", "--tab", f"--title={cwd.name}", f"--working-directory={cwd}", "--", "bash", "-c", command],
        capture=False,
        check=True,
        env=environment,
    )


def open_board() -> None:
    address = child_process.run(["aco", "board", "--url"])
    if address.returncode != 0:
        print(f"board not opened: {address.stderr.strip()}")
        return
    child_process.run(["xdg-open", address.stdout.strip()], capture=False)
    print("opened the aco board in the browser")


def clock_text(timestamp: float) -> str:
    return time.strftime("%d.%m. %H:%M", time.localtime(timestamp))


def plan_stopped(host: Host, keep: int, cutoff: float) -> list[Repository]:
    contract_file = host.contract_file()
    if contract_file is None:
        raise contract_change.ContractFailure("session restart: no contract link at ~/.claude/CLAUDE.md")
    keeper = own_session(host, keep)
    plan = []
    for cwd, sessions in stopped_sessions(host, keeper.transcript, contract_file, cutoff).items():
        written = ", ".join(
            f"{session.transcript.name} (last write {clock_text(session.last_write)})"
            for session in sessions
        )
        if cwd == keeper.cwd:
            print(f"{cwd.name}: stays with this session, which reads {written}")
            continue
        plan.append(Repository(cwd, f"reopens {written}", (), tuple(s.transcript for s in sessions)))
    return plan


def plan_live(host: Host, keep: int) -> list[Repository]:
    sessions, stale = live_sessions(host, keep)
    print(*stale, sep="\n", end="\n" if stale else "")
    by_cwd: dict[Path, list[LiveSession]] = {}
    for session in sessions:
        by_cwd.setdefault(session.cwd, []).append(session)
    if not by_cwd:
        print("no live session; listing the sessions that stopped")
        return plan_stopped(host, keep, math.inf)
    return [
        Repository(
            cwd,
            "replaces " + ", ".join(f"{s.name} (pid {s.pid})" for s in sessions),
            tuple(sessions),
            tuple(s.transcript for s in sessions),
        )
        for cwd, sessions in by_cwd.items()
    ]


def print_plan(repositories: list[Repository], after_reboot: bool) -> None:
    if not repositories:
        hint = "" if after_reboot else "; after a reboot, run again with --after-reboot"
        print(f"nothing to restart: the plan is empty{hint}")
    for repository in repositories:
        missing = [path for path in repository.transcripts if not path.exists()]
        notes = (f"  MISSING {missing}" if missing else "") + (
            "" if repository.has_directory else "  DIRECTORY GONE: no new tab"
        )
        print(f"{repository.cwd.name}: {repository.summary}{notes}")


def reopen_hint(repository: Repository) -> str:
    transcripts = ", ".join(str(path) for path in repository.transcripts)
    if not repository.has_directory:
        return f"the directory is gone; the old transcripts are {transcripts}"
    return f"cd {shlex.quote(str(repository.cwd))} && claude, then ask it to take over from {transcripts}"


def restart_repository(host: Host, repository: Repository, order: str) -> str | None:
    """Close the repository's sessions, then open its new head. Returns why a step failed, if one did."""
    try:
        close(host, repository.sessions)
        if repository.has_directory:
            host.open_tab(repository.cwd, first_message(repository.cwd, order, list(repository.transcripts)))
            host.sleep(POLL_SECONDS)
    except (OSError, subprocess.SubprocessError, SessionStillRunning) as failure:
        return f"{type(failure).__name__}: {failure}"
    return None


REAL_HOST = Host(
    proc_root=Path("/proc"),
    sessions_dir=Path.home() / ".claude" / "sessions",
    projects_dir=Path.home() / ".claude" / "projects",
    signal=os.kill,
    open_tab=open_tab,
    open_board=open_board,
    sleep=time.sleep,
    clock=time.monotonic,
    contract_file=contract_change.locate_contract_file,
)


def main(argv: list[str] | None = None, host: Host = REAL_HOST) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--keep", type=int, required=True, help="pid of the session that runs this")
    parser.add_argument("--order", required=True, help="the operator's words, quoted in each first message")
    parser.add_argument("--after-reboot", action="store_true",
                        help="reopen only the sessions that stopped with the last boot")
    parser.add_argument("--apply", action="store_true")
    arguments = parser.parse_args(argv)

    try:
        plan = plan_stopped(host, arguments.keep, boot_time(host)) if arguments.after_reboot else plan_live(host, arguments.keep)
    except contract_change.ContractFailure as failure:
        print(failure)
        return 1
    print_plan(plan, arguments.after_reboot)
    if not arguments.apply:
        print("dry run; add --apply to close and restart")
        return 0
    failed = []
    for repository in plan:
        reason = restart_repository(host, repository, arguments.order)
        if reason:
            print(f"FAILED {repository.cwd}: {reason}; old transcripts: "
                  + ", ".join(str(path) for path in repository.transcripts))
            failed.append(repository)
    headless = [repository for repository in plan if repository in failed or not repository.has_directory]
    print(f"restarted {len(plan) - len(headless)} of {len(plan)} repositories")
    for repository in headless:
        print(f"no new head for {repository.cwd.name}: {reopen_hint(repository)}")
    host.open_board()
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
