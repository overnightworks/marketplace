#!/usr/bin/env python3
"""List what lies in the home where the operator's README puts nothing, and propose; change nothing.

The README names the places of the home: the first column of each of its tables holds
one or more paths in backticks, relative to the home, one row per place, and a line
outside a table may open with one. The script lists

- every entry of the home and of ~/git that no row names (a row names an entry by its
  path or by a path below it) and that no git checkout or live `<repository>-worktrees`
  directory owns,
- every entry of ~/git/tmp that names no repository (a checkout of ~/git) or no item,

and every row that names a path which does not exist. Each listed entry gets its size,
its last change, creator hints and a secrets scan through /pc-security's wrapper, and
one proposal: keep, add to the README, or move to the Trash (never for a hidden
entry, one that is or holds a key store or a browser profile, or one not measured to
the end). The page is private and lies beside /pc-security's, in its state directory.

    tidy_home.py [--home DIR] [--state DIR]

Exit 0: the page is kept and no secret stands in a listed entry. Exit 1: a secret stands
in one. Exit 2: the run failed and kept nothing. Exit 130: interrupted, nothing kept.
"""
# ruff: noqa: T201 - this script's job is printing its summary
import argparse
import os
import re
import shutil
import stat
import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

# The pc-security skill owns the scan, the page writer and the state directory.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pc-security" / "scripts"))
import scan_home

README = "README.md"
GIT = "git"
KEPT_FILES = "tmp"
WORKTREES_SUFFIX = "-worktrees"
ITEM_NUMBER = re.compile(r"\d+")
SPAN = re.compile(r"`([^`]+)`")
LINE_START_SPAN = re.compile(r"^(?:[-*]\s+)?`([^`]+)`")
RETIRED_HEADING = "nicht mehr"  # the README section that lists what was removed from the home
MEASURE_SECONDS = 20
STALE_SECONDS = 90 * 24 * 3600
ACTIVITY_WINDOW_SECONDS = 10 * 60
# What platform cleans on a timer: counted in no size and proposed no more. Relative to the home.
PLATFORM_CLEANED = frozenset({".local/share/Trash", ".codex/sessions", ".cache/uv"})
# Hidden entries a tool keeps for itself: the tool is the creator and the README is what lacks the row.
TOOL_STATE = {
    ".npm": "npm", ".cargo": "cargo", ".rustup": "rustup", ".gradle": "Gradle", ".m2": "Maven",
    ".mozilla": "Firefox", ".docker": "Docker", ".claude": "Claude Code", ".codex": "Codex",
    ".cache": "a tool's cache", ".config": "a tool's settings", ".local": "a tool's data",
}
GUESS = "guess: "


class TidyFailed(RuntimeError):
    """The README cannot be used; the message is the script's own text."""


@dataclass(frozen=True)
class Extent:
    size: int
    newest: float
    complete: bool
    holds_keys: bool = False


@dataclass(frozen=True)
class Entry:
    path: Path
    reason: str
    misplaced_kept_file: bool = False


def readme_places(home: Path) -> tuple[str, ...]:
    """The paths the README names, relative to the home and without a trailing slash.

    A place is a backticked path in the first column of a table row or at the start of a
    line outside a table; the section of what no longer lies in the home names no place.
    """
    try:
        lines = (home / README).read_text().splitlines()
    except FileNotFoundError:
        raise TidyFailed(f"the home has no {README}") from None
    except UnicodeDecodeError:
        raise TidyFailed(f"the {README} is not valid UTF-8") from None
    spans: list[str] = []
    retired = False
    for line in lines:
        if line.startswith("#"):
            retired = RETIRED_HEADING in line
        elif retired:
            continue
        elif line.startswith("|"):
            spans += SPAN.findall(line.split("|")[1])
        elif start := LINE_START_SPAN.match(line):
            spans.append(start[1])
    places = tuple(span.removeprefix("~/").strip("/") for span in spans if span.strip("/"))
    if not places:
        raise TidyFailed(f"the {README} names no place")
    return places


def names_or_holds(places: Sequence[str], relative: str) -> bool:
    return any(place == relative or place.startswith(relative + "/") for place in places)


def child_names(directory: Path) -> list[Path]:
    return sorted(directory.iterdir())


def checkouts(git_directory: Path) -> dict[str, Path]:
    if not git_directory.is_dir():
        return {}
    return {path.name: path for path in child_names(git_directory) if (path / ".git").is_dir()}


def unplaced(home: Path, places: Sequence[str], owners: dict[str, Path]) -> list[Entry]:
    """The entries of the home and of ~/git that no row names and no checkout or live worktrees directory owns."""
    listed = [
        Entry(path, "no row of the README names it")
        for path in child_names(home) if path.name != README and not names_or_holds(places, path.name)
    ]
    git_directory = home / GIT
    if git_directory.is_dir():
        listed += [
            Entry(path, f"no row of the README names it and no checkout or live {WORKTREES_SUFFIX} directory of ~/{GIT} owns it")
            for path in child_names(git_directory)
            if path.name != KEPT_FILES and path.name not in owners
            and path.name.removesuffix(WORKTREES_SUFFIX) not in owners
            and not names_or_holds(places, f"{GIT}/{path.name}")
        ]
    return listed


def misplaced_kept_files(home: Path, owners: dict[str, Path]) -> list[Entry]:
    """Entries of ~/git/tmp that are not `<repository>/<item>`: a repository is a checkout of ~/git, an item has a number."""
    kept = home / GIT / KEPT_FILES
    if not kept.is_dir():
        return []
    misplaced = []
    for path in child_names(kept):
        if path.name not in owners or not path.is_dir():
            misplaced.append(Entry(path, f"in ~/{GIT}/{KEPT_FILES}, which holds `<repository>/<item>`, and names no repository", True))
            continue
        misplaced += [
            Entry(item, f"in ~/{GIT}/{KEPT_FILES}/{path.name} and names no item", True)
            for item in child_names(path) if not ITEM_NUMBER.search(item.name)
        ]
    return misplaced


@dataclass(frozen=True)
class Listing:
    places: tuple[str, ...]
    owners: dict[str, Path]
    sections: dict[str, list[Entry]]

    @property
    def entries(self) -> list[Entry]:
        return [entry for entries in self.sections.values() for entry in entries]


def listed_entries(home: Path) -> Listing:
    """The README's places, the checkouts of ~/git and the entries listed under each page heading, read now."""
    places = readme_places(home)
    owners = checkouts(home / GIT)
    return Listing(places, owners, {
        "Entries no row of the README names": unplaced(home, places, owners),
        f"Misplaced in ~/{GIT}/{KEPT_FILES}": misplaced_kept_files(home, owners),
    })


def is_key_store_or_profile(path: Path, home: Path) -> bool:
    """Whether the path is a /pc-security key store or carries a browser profile's marker name."""
    return path.relative_to(home).as_posix() in scan_home.STORE_PATHS or path.name in scan_home.PROFILE_MARKERS


def measure(root: Path, home: Path, clock: Callable[[], float]) -> Extent:
    """Size on disk, newest change and whether a key store or browser profile lies in a tree, links never followed,
    bounded in time; platform-cleaned paths do not count."""
    deadline = clock() + MEASURE_SECONDS
    size, newest, complete, holds_keys = 0, 0.0, True, False
    pending = [root]
    while pending:
        if clock() > deadline:
            return Extent(size, newest, False, holds_keys)
        path = pending.pop()
        relative = path.relative_to(home).as_posix()
        if relative in PLATFORM_CLEANED:
            continue
        holds_keys |= is_key_store_or_profile(path, home)
        try:
            info = path.lstat()
            children = [Path(child.path) for child in scan_home.listing(path)] if stat.S_ISDIR(info.st_mode) else []
        except OSError:
            complete = False
            continue
        size += info.st_blocks * 512
        newest = max(newest, info.st_mtime)
        pending.extend(children)
    return Extent(size, newest, complete, holds_keys)


def activity(checkout: Path) -> float:
    """The last time a commit or checkout touched the repository."""
    return max((path.stat().st_mtime for path in ((checkout / ".git" / "index"), (checkout / ".git" / "HEAD")) if path.exists()), default=0.0)


def creator_hints(entry: Path, extent: Extent, owners: dict[str, Path]) -> list[str]:
    hints = []
    if entry.name in TOOL_STATE:
        hints.append(f"{TOOL_STATE[entry.name]} keeps this itself")
    for repository, checkout in owners.items():
        if entry.name.startswith(repository):
            hints.append(f"the name starts with the repository {scan_home.escaped(repository)}")
        elif abs(activity(checkout) - extent.newest) <= ACTIVITY_WINDOW_SECONDS:
            hints.append(f"its last change lies within 10 minutes of work in the repository {scan_home.escaped(repository)}")
    return [GUESS + hint for hint in hints] or [GUESS + "no hint in its name or date"]


def propose(entry: Entry, extent: Extent, now: float) -> str:
    if extent.holds_keys:
        return "keep: it is or holds a key store or a browser profile"
    if not extent.complete:
        return "keep: not measured to the end"
    if entry.path.name.startswith("."):
        return "add to the README: a tool keeps it, the README lacks its row"
    if entry.misplaced_kept_file:
        return "move to the Trash: kept files belong in `<repository>/<item>`"
    if now - extent.newest > STALE_SECONDS:
        return "move to the Trash: nothing in it changed for 90 days"
    return "keep: it changed within 90 days"


def readable_size(size: int) -> str:
    value = float(size)
    for unit in ("B", "KiB", "MiB"):
        if value < 1024:
            return f"{value:.0f} {unit}"
        value /= 1024
    return f"{value:.1f} GiB"


def describe(home: Path, entry: Entry, owners: dict[str, Path], state_directory: Path, scratch: Path,
             clock: Callable[[], float]) -> tuple[list[str], int]:
    """The page lines of one listed entry and the number of secrets standing in it."""
    extent = measure(entry.path, home, clock)
    found, skipped = scan_home.scan_entry(home, entry.path, state_directory, scratch)
    secrets = [scan_home.finding_text(home, file, hit) for file in found for hit in file.hits]
    not_scanned = scan_home.skipped_text(skipped)
    lines = [
        f"### {scan_home.shown(home, entry.path)}", "",
        f"- listed because: {entry.reason}",
        f"- size: {readable_size(extent.size)}{'' if extent.complete else ' or more (not measured to the end)'}; "
        f"last change: {scan_home.stamp(extent.newest)}",
        *(f"- creator ({hint})" for hint in creator_hints(entry.path, extent, owners)),
        f"- secrets (file, line and rule; a value is never shown): {len(secrets) or 'none'}",
        *(f"  - {line}" for line in secrets),
        *(f"- not scanned, {line}" for line in not_scanned),
        f"- proposal: {propose(entry, extent, clock())}"
        + ("; a secret stands in it: rotate the key first" if secrets else ""),
        "",
    ]
    return lines, len(secrets)


def tidy(home: Path, state_directory: Path, clock: Callable[[], float]) -> int:
    scan_home.probe_quality()
    scratch = scan_home.prepare(state_directory)
    try:
        listing = listed_entries(home)
        standing = 0
        lines = ["# pc-tidy", "", "Nothing was moved, deleted or changed; the proposals wait for your word.", ""]
        for heading, entries in listing.sections.items():
            lines += [f"## {heading}", "", *([] if entries else ["- none", ""])]
            for entry in entries:
                described, secrets = describe(home, entry, listing.owners, state_directory, scratch, clock)
                lines += described
                standing += secrets
        stale = [place for place in listing.places if not os.path.lexists(home / place)]
        lines += ["## Rows that name nothing that exists", ""]
        lines += [f"- {scan_home.escaped(place)}: remove the row or correct its path" for place in stale] or ["- none"]
        scan_home.keep(state_directory, scratch, {scan_home.TIDY_PAGE_FILE: "\n".join(lines) + "\n"})
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    print(f"tidy: {len(listing.entries)} entries listed, {len(stale)} stale rows; secrets standing: {standing}; page: {state_directory / scan_home.TIDY_PAGE_FILE}")
    return 1 if standing else 0


def main(argv: Sequence[str] | None = None, clock: Callable[[], float] = time.time) -> int:
    state_home = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state")
    parser = argparse.ArgumentParser(description="List what the README of the home does not place and propose; change nothing.")
    parser.add_argument("--home", type=Path, default=Path.home(), help="the home directory to tidy")
    parser.add_argument("--state", type=Path, default=state_home / "pc-security", help="where the page is kept")
    arguments = parser.parse_args(argv)
    try:
        return tidy(arguments.home.absolute(), arguments.state.absolute(), clock)
    except KeyboardInterrupt:
        print("interrupted: nothing was kept", file=sys.stderr)
        return 130
    except (TidyFailed, scan_home.ScanFailed) as failure:
        print(f"error: {failure}", file=sys.stderr)
        return 2
    except OSError as failure:
        print(f"error: the home could not be read or the page written: {failure.strerror}", file=sys.stderr)
        return 2


if __name__ == "__main__":  # pragma: no cover - process entry point, no logic of its own
    sys.exit(main())
