#!/usr/bin/env python3
"""Move entries the /pc-tidy listing names to the Trash on the operator's word, one at a time with `gio trash`.

    trash_entries.py /absolute/path ...

The script reads the listing of tidy_home.py when it runs, never the kept page, and checks the
whole batch first. It moves nothing and names every refused path with its reason when a path is
no entry the listing names; is, holds or lies under a host path platform's `mise run host:paths`
prints (each side as written and as resolved); is or holds a /pc-security key store or a browser
profile; holds a git repository with a commit no remote-tracking ref reaches or one git cannot
read; holds a directory it cannot read; lies on another filesystem than the home Trash or is or
holds a mount point. It also refuses the batch when the host paths cannot be read. Then it moves
one path at a time with `gio trash`, never deletes, and stops at the first failure.
It does not check a bare repository's commits or a key directory nested below an entry (`backup/.ssh/`).

It runs only under Claude Code, whose tool permission (the plugin's `trash_ask.py` hook) asks the
operator once per batch and shows every path.

Exit 0: every path moved. Exit 1: the batch was refused and nothing moved. Exit 2: the script
cannot run, or a move failed and the rest of the batch stayed in place.
"""
# ruff: noqa: T201 - this script's job is printing its report
import os
import re
import stat
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import tidy_home
from tidy_home import scan_home

# The plugin lays its skills and hooks side by side; the hooks own how a child process starts.
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "hooks"))
import child_process

MOUNTINFO = Path("/proc/self/mountinfo")
MOUNT_POINT_FIELD = 4
OCTAL_ESCAPE = re.compile(rb"\\([0-7]{3})")
PLATFORM = "overnightworks/platform"
ORIGIN_NAME = re.compile(r"[:/]([^/:]+/[^/:]+?)(?:\.git)?/?$")
GITDIR_PREFIX = "gitdir:"

NOT_IN_CLAUDE_CODE = "run it from Claude Code, where a tool permission asks you"
NOT_LISTED = "no entry the /pc-tidy listing names now"
TOUCHES_HOST_PATH = "is, holds or lies under the platform's host path {host_path}"
HOLDS_KEYS = "is or holds a key store or a browser profile"
UNPUSHED = "holds a commit no remote-tracking ref reaches, in {repository}"
UNREADABLE_REPOSITORY = "holds a repository git cannot read: {repository}"
UNREADABLE = "holds a directory that cannot be read: {path}"
OTHER_FILESYSTEM = "lies on another filesystem than the home Trash"
HOLDS_MOUNT = "is or holds a mount point"
NO_PLATFORM = f"no checkout of ~/git has the origin {PLATFORM}"
SEVERAL_PLATFORMS = f"several checkouts of ~/git have the origin {PLATFORM}: {{checkouts}}"
NO_MISE = "mise is not installed, so `mise run host:paths` cannot run"
HOST_PATHS_FAILED = "`mise run host:paths` exited {status}: {detail}"
HOST_PATHS_UNREADABLE = "`mise run host:paths` printed a line that is no absolute path"
RESTORE = "Find a moved entry with `gio trash --list` and restore it with `gio trash --restore <uri>` or from the file manager's Trash."
FREES_SPACE = "The disk space frees only when the Trash is emptied after 30 days."


class HostPathsUnknown(RuntimeError):
    """Platform's host paths cannot be read; the message names the cause."""


def origin_name(checkout: Path) -> str | None:
    """The `owner/name` of a checkout's origin, https or ssh, with or without `.git`; None without an origin."""
    result = child_process.run(["git", "-C", str(checkout), "remote", "get-url", "origin"])
    match = ORIGIN_NAME.search(result.stdout.strip())
    return match[1] if result.returncode == 0 and match else None


def host_paths(owners: dict[str, Path]) -> tuple[Path, ...]:
    """The host paths `mise run host:paths` prints in the one checkout of ~/git whose origin is platform."""
    matches = [checkout for _, checkout in sorted(owners.items()) if origin_name(checkout) == PLATFORM]
    if not matches:
        raise HostPathsUnknown(NO_PLATFORM)
    if len(matches) > 1:
        raise HostPathsUnknown(SEVERAL_PLATFORMS.format(checkouts=", ".join(checkout.name for checkout in matches)))
    try:
        result = child_process.run(["mise", "run", "host:paths"], cwd=matches[0])
    except FileNotFoundError:
        raise HostPathsUnknown(NO_MISE) from None
    if result.returncode:
        detail = scan_home.escaped(result.stderr.strip().splitlines()[-1]) if result.stderr.strip() else "no reason given"
        raise HostPathsUnknown(HOST_PATHS_FAILED.format(status=result.returncode, detail=detail))
    paths = tuple(Path(line) for line in result.stdout.splitlines() if line)
    if not all(path.is_absolute() for path in paths):
        raise HostPathsUnknown(HOST_PATHS_UNREADABLE)
    return paths


def mount_points(mountinfo: Path) -> frozenset[Path]:
    """Every mount point of this process's view, its octal escapes (a space is `\\040`) decoded."""
    return frozenset(
        Path(os.fsdecode(OCTAL_ESCAPE.sub(lambda escape: bytes([int(escape[1], 8)]), line.split()[MOUNT_POINT_FIELD])))
        for line in mountinfo.read_bytes().splitlines() if line.strip()
    )


def trash_device(home: Path) -> int:
    """The device of the home Trash, or of its nearest existing parent while it does not exist yet."""
    trash = Path(os.environ.get("XDG_DATA_HOME") or home / ".local" / "share") / "Trash"
    return next(path for path in (trash, *trash.parents) if path.exists()).stat().st_dev


def is_at_or_below(path: Path, other: Path) -> bool:
    return path == other or other in path.parents


def touches(entry: Path, host_path: Path) -> bool:
    """Whether the entry is, holds or lies under the host path, each side compared as written and as resolved."""
    entries = (entry, Path(os.path.realpath(entry)))
    host_paths_seen = (host_path, Path(os.path.realpath(host_path)))
    return any(is_at_or_below(a, b) or is_at_or_below(b, a) for a in entries for b in host_paths_seen)


def is_dangling_worktree(git_path: Path) -> bool:
    """Whether a `.git` file points at a git directory that no longer exists: such a worktree holds no commit."""
    if not git_path.is_file():
        return False
    pointer = git_path.read_text(errors="replace").strip()
    return pointer.startswith(GITDIR_PREFIX) and not (git_path.parent / pointer.removeprefix(GITDIR_PREFIX).strip()).exists()


def repository_refusal(git_path: Path) -> str | None:
    repository = git_path.parent
    if is_dangling_worktree(git_path):
        return None
    # --git-dir reads exactly the found `.git`; `-C` would search upward from a broken one into an enclosing repository.
    result = child_process.run(["git", "--git-dir", str(git_path), "-c", "core.fsmonitor=false", "rev-list", "--all", "--not", "--remotes"])
    if result.returncode:
        return UNREADABLE_REPOSITORY.format(repository=repository)
    return UNPUSHED.format(repository=repository) if result.stdout.strip() else None


def walk_refusal(entry: Path, home: Path) -> str | None:
    """Walk the entry, links never followed and `.git` never entered: a key store, a profile, an unreadable
    directory or a repository with a commit no remote reaches refuses it."""
    pending, repositories = [entry], []
    while pending:
        path = pending.pop()
        if tidy_home.is_key_store_or_profile(path, home):
            return HOLDS_KEYS
        if path.name == ".git":
            repositories.append(path)
            continue
        try:
            children = [Path(child.path) for child in scan_home.listing(path)] if stat.S_ISDIR(path.lstat().st_mode) else []
        except OSError:
            return UNREADABLE.format(path=path)
        pending += children
    return next((refusal for refusal in map(repository_refusal, repositories) if refusal), None)


@dataclass(frozen=True)
class Batch:
    """What every path of one batch is checked against, read once when the script runs."""

    home: Path
    listed: frozenset[Path]
    host_paths: tuple[Path, ...]
    mounts: frozenset[Path]
    trash_device: int

    def refusal(self, written: str) -> str | None:
        entry = Path(written)
        if not entry.is_absolute() or entry not in self.listed:
            return NOT_LISTED
        if touched := next((host_path for host_path in self.host_paths if touches(entry, host_path)), None):
            return TOUCHES_HOST_PATH.format(host_path=touched)
        if entry.lstat().st_dev != self.trash_device:
            return OTHER_FILESYSTEM
        resolved = Path(os.path.realpath(entry.parent)) / entry.name
        if any(is_at_or_below(mount, resolved) for mount in self.mounts):
            return HOLDS_MOUNT
        return walk_refusal(entry, self.home)


def refusals(paths: Sequence[str], home: Path, mountinfo: Path) -> list[str]:
    """Every reason the batch is refused, as report lines; empty when every path may move."""
    listing = tidy_home.listed_entries(home)
    try:
        batch_refusals, known_host_paths = [], host_paths(listing.owners)
    except HostPathsUnknown as unknown:
        batch_refusals, known_host_paths = [f"the platform's host paths: {unknown}"], ()
    batch = Batch(home, frozenset(entry.path for entry in listing.entries), known_host_paths, mount_points(mountinfo), trash_device(home))
    return batch_refusals + [f"{scan_home.escaped(path)}: {reason}" for path in paths if (reason := batch.refusal(path))]


def move(paths: Sequence[str]) -> int:
    """Move each path with `gio trash` in order, stop at the first failure and report every path."""
    status = 0
    for index, path in enumerate(paths):
        try:
            result = child_process.run(["gio", "trash", path])
            failure = (scan_home.escaped(result.stderr.strip()) or f"gio exited {result.returncode}") if result.returncode else None
        except FileNotFoundError:
            failure = "gio is not installed"
        if failure:
            print(f"stopped: {failure}")
            print(*(f"not moved: {scan_home.escaped(rest)}" for rest in paths[index:]), sep="\n")
            status = 2
            break
        print(f"moved: {scan_home.escaped(path)}")
    print(RESTORE)
    print(FREES_SPACE)
    return status


def main(argv: Sequence[str] | None = None, mountinfo: Path = MOUNTINFO) -> int:
    paths = list(sys.argv[1:] if argv is None else argv)
    if os.environ.get("CLAUDECODE") != "1":
        print(f"error: {NOT_IN_CLAUDE_CODE}")
        return 2
    try:
        refused = refusals(paths, Path.home(), mountinfo)
    except tidy_home.TidyFailed as failure:
        print(f"error: {failure}")
        return 2
    except OSError as failure:
        print(f"error: the batch could not be checked, nothing moved: {failure}")
        return 2
    if refused:
        print("Refused, nothing moved:", *(f"- {line}" for line in refused), sep="\n")
        return 1
    return move(paths)


if __name__ == "__main__":  # pragma: no cover - process entry point, no logic of its own
    sys.exit(main())
