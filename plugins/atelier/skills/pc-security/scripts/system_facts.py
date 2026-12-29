"""Collect facts about the PC beside the secrets scan: open ports, pending updates, disk encryption, apps, rights.

Every check is one row of CHECKS: a heading, an argument vector run without a shell and
without root, a timeout and the summary of its output. A tool that is missing, exits
non-zero or outlasts its timeout reads "not checked" with the reason, and the other
checks still run. No command on the list prints an environment or a process argument.
"""
import os
import subprocess
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

# The plugin lays its skills and hooks side by side; the hooks own how a child process starts.
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "hooks"))
import child_process

HOME_PLACEHOLDER = "{home}"
LINES_CAP = 200
ENCRYPTED_FILESYSTEM = "crypto_LUKS"
ENCRYPTED_TYPE = "crypt"
VOLUME_TYPES = frozenset({"part", "crypt", "lvm"})
NOT_CHECKED_NEEDS_ROOT = "Lynis and any other audit that needs root"


@dataclass(frozen=True)
class Check:
    heading: str
    argv: tuple[str, ...]
    timeout_seconds: float
    summarise: Callable[[str], list[str]]


@dataclass(frozen=True)
class Fact:
    heading: str
    lines: tuple[str, ...]


def listening_ports(output: str) -> list[str]:
    rows = (line.split() for line in output.splitlines())
    return sorted({f"{row[0]} {row[4]}" for row in rows if len(row) >= 5})


def pending_updates(output: str) -> list[str]:
    names = sorted(line.split("/")[0] for line in output.splitlines() if "/" in line)
    return [f"{len(names)} upgradable", *names]


def disk_volumes(output: str) -> list[str]:
    volumes: list[str] = []
    for row in (line.split() for line in output.splitlines()):
        name, kind, filesystem = (row + ["", ""])[:3]
        if kind in VOLUME_TYPES:
            encrypted = kind == ENCRYPTED_TYPE or filesystem == ENCRYPTED_FILESYSTEM
            volumes.append(f"{name}  {kind}  {filesystem or '-'}  {'encrypted' if encrypted else 'plain'}")
    return volumes


def package_names(output: str) -> list[str]:
    return sorted(line.split()[0] for line in output.splitlines() if line.strip())


def snap_names(output: str) -> list[str]:
    return package_names("\n".join(output.splitlines()[1:]))


def broad_rights(output: str) -> list[str]:
    return sorted(output.splitlines())


CHECKS = (
    Check("Listening ports", ("ss", "-tulnH"), 20, listening_ports),
    Check("Pending updates (apt)", ("apt", "list", "--upgradable"), 60, pending_updates),
    Check("Disk volumes and encryption", ("lsblk", "-rno", "NAME,TYPE,FSTYPE"), 20, disk_volumes),
    Check("Apps chosen by hand (apt)", ("apt-mark", "showmanual"), 20, package_names),
    Check("Apps (snap)", ("snap", "list"), 20, snap_names),
    Check("Apps (flatpak)", ("flatpak", "list", "--app", "--columns=application"), 20, package_names),
    Check(
        "Files and folders in the home that anyone may write",
        ("find", HOME_PLACEHOLDER, "-xdev", "-maxdepth", "4", "(", "-type", "f", "-o", "-type", "d", ")",
         "-perm", "/o+w", "-printf", "%m %p\n"),
        60, broad_rights,
    ),
)


def run_check(check: Check, home: Path) -> Fact:
    argv = [word.replace(HOME_PLACEHOLDER, str(home)) for word in check.argv]
    environment = {**os.environ, "LC_ALL": "C"}
    try:
        completed = child_process.run(argv, env=environment, timeout=check.timeout_seconds, stdin=subprocess.DEVNULL)
    except OSError:
        return Fact(check.heading, (f"not checked: {argv[0]} is not available",))
    except subprocess.TimeoutExpired:
        return Fact(check.heading, (f"not checked: {argv[0]} gave no answer in {check.timeout_seconds:g} seconds",))
    if completed.returncode != 0:
        return Fact(check.heading, (f"not checked: {argv[0]} exited with {completed.returncode}",))
    lines = check.summarise(completed.stdout) or ["none"]
    hidden = len(lines) - LINES_CAP
    return Fact(check.heading, tuple(lines[:LINES_CAP]) + ((f"... and {hidden} more",) if hidden > 0 else ()))


def collect(home: Path, checks: Sequence[Check] = CHECKS) -> tuple[Fact, ...]:
    return (*(run_check(check, home) for check in checks), Fact("Not checked", (NOT_CHECKED_NEEDS_ROOT,)))
