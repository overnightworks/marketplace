#!/usr/bin/env python3
"""Find secrets lying in the files of a home directory, and print no value.

The script selects the files, quality's `secrets --files0-from -` judges them,
and a finding is one file with, per rule, the number of hits and the first three
line numbers. The page names, per top-level entry of the home, its files and hits
and at most twenty of its files; the state keeps every file, one line each. A
value is never shown. Nothing here reads a file's content: quality opens, copies
and scans each file under its own value boundary, and a row names a file by its
position in the list the script handed.

The script keeps a state directory: the mark of the last scan, the findings that
stand and the last full scan. A routine run hands quality only the files whose
modification or status-change time is past the mark; a full scan runs on the
first run, on request, after quality changed and once a month.

    scan_home.py [--home DIR] [--state DIR] [--full]

Exit 0: no finding stands. Exit 1: a finding stands. Exit 2: the scan failed; the
line says why. Exit 130: interrupted, nothing kept.

Before keeping the page and the state, quality scans both. A refusal names each
refused file with its hits by line, page section or state field and rule, or with
quality's reason it was not checked; it quotes only rule ids and fixed reason words,
reduced to names. The state is kept whenever its own check passed, so the next run
hands quality only the changed files; the page is kept only when both passed.

The page also holds the facts system_facts collects: ports, updates, disk
encryption, apps and rights, each under its own heading.
"""
# ruff: noqa: T201 - this script's job is printing its summary
import argparse
import json
import os
import pwd
import re
import shutil
import stat
import subprocess
import sys
import time
from collections import Counter
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "hooks"))
import child_process
from json_value import Json, JsonObject, Scalar, json_collection, json_number, json_object, json_scalar, json_text
from system_facts import Fact, collect

QUALITY = "quality"
HANDED_FILES = ("secrets", "--files0-from", "-")
UPGRADE = (
    "quality is missing, cannot start or has no `secrets --files0-from -`; "
    "install quality v0.30.0 or newer (platform's `mise run bootstrap:hook` installs the gate's release)"
)

DISAGREEMENT = (
    "quality's exit and rows disagree, so nothing was judged; quality may have failed to run its scanner "
    "(for example mise could not locate gitleaks): run `printf '%s\\0' FILE | quality secrets --files0-from -` by hand on a small file to see why"
)

BLOCK_BYTES = 4096
# quality's bounds (its HANDED-8 and HANDED-21): a larger file is not checked, and a batch holds at most this many bytes of
# copies, each counted in whole blocks. A killed run leaves at most one batch of copies behind.
FILE_BYTES_CAP = 64 * 1024 * 1024
BATCH_BYTES = 64 * 1024 * 1024
BATCH_TIMEOUT_SECONDS = 600  # quality bounds its own run to 540 seconds; a hung mount holds it longer
FULL_SCAN_AGE_SECONDS = 30 * 24 * 3600
# The kernel stamps files with a clock that lags time.time() by up to a few milliseconds.
MARK_SLACK_SECONDS = 2
STATE_VERSION = 2
PER_HIT_STATE_VERSION = 1  # read as no earlier scan, so a full scan rebuilds it
SHOWN_LINES = 3  # line numbers a finding keeps for each rule
SHOWN_FILES = 20  # files the page shows for each top-level entry of the home
STATE_FILE = "state.json"
PAGE_FILE = "page.md"
TIDY_PAGE_FILE = "tidy.md"  # the page /pc-tidy keeps in the same directory
# Named so that no directory of the operator's is mistaken for it: the script empties it at every start.
SCRATCH_DIRECTORY = ".pc-security-scratch"
OWN_NAMES = frozenset({STATE_FILE, PAGE_FILE, TIDY_PAGE_FILE, SCRATCH_DIRECTORY})

# Stores whose job is holding a key: listed by name, mode, owner and date, never opened. Relative to the home.
STORE_PATHS = frozenset({
    ".ssh", ".gnupg", ".pki/nssdb", ".local/share/keyrings", ".config/sops/age/keys.txt",
    ".config/gh/hosts.yml", ".docker/config.json", ".docker/.token_seed", ".kube/config",
    ".claude/.credentials.json", ".codex/auth.json",
})
# A directory holding one of these files is a browser or Electron profile, wherever it lies.
PROFILE_MARKERS = frozenset({"Local State", "Login Data", "Cookies", "key4.db", "logins.json", "cookies.sqlite"})
CACHE_OR_TOOLCHAIN = "cache or toolchain"
# Directories not opened, by name or by path relative to the home, with the reason the page gives.
PRUNED_DIRECTORIES = {
    ".git": "git history",
    "node_modules": "dependencies",
    ".venv": "dependencies",
    ".cache": CACHE_OR_TOOLCHAIN,
    ".npm": CACHE_OR_TOOLCHAIN,
    ".rustup": CACHE_OR_TOOLCHAIN,
    ".local/share/mise": CACHE_OR_TOOLCHAIN,
    ".local/share/Trash": "trash",
}

FINDING_ROW = re.compile(r" +! (\d+)(?::(\d+))? +secret +gitleaks rule ([a-z0-9-]+) · value not shown")
UNCHECKED_ROW = re.compile(r" +✗ (\d+) +not checked +(\S.*)")
FIX_ROW = re.compile(r" +fix: rotate it, then remove it from the file")
CLEAN_ROW = re.compile(r"✓ clean · (\d+) files? · \S.*")
FINDINGS_ROW = re.compile(r"! \d+ findings? in (\d+) files?(?: · (\d+) files? clean)? · \S.*")
VERSION_LINE = re.compile(r"quality (\S+)")
PAGE_HEADING = re.compile(r"## ([^(]+)(?: \(.*)?")  # the heading's words before any parenthesis
STATE_KEY = re.compile(r' *\{?"([a-z_]+)": ')  # a file's line opens its record with the key
NOT_A_NAME = re.compile(r"[^a-z0-9]+")
# What a refused keep leaves behind, by the files it kept.
KEEP_OUTCOMES: dict[tuple[str, ...], str] = {
    (): "nothing was kept, the next run repeats the scan",
    (STATE_FILE,): "the state was kept, the earlier page was not replaced",
}

Key = tuple[Scalar, Scalar]  # device and inode; a stored one holds what the state file held


class ScanFailed(RuntimeError):
    """The scan could not be judged; the message is the script's own text and quotes quality only as rule ids and fixed reason words, reduced to names."""


@dataclass(frozen=True)
class Hit:
    line: int | None
    rule: str


@dataclass(frozen=True)
class RuleHits:
    """A stored one holds what the state file held; its count is typed where it is reckoned with."""

    rule: Json
    count: Json
    lines: tuple[Json, ...]  # the first of them


@dataclass(frozen=True)
class Found:
    """One file that holds a finding."""

    path: Path
    rules: tuple[RuleHits, ...]

    @property
    def hit_count(self) -> float:
        return sum(json_number(hits.count) for hits in self.rules)


@dataclass(frozen=True)
class State:
    """What a run keeps for the next: findings by file identity, so a renamed parent keeps them."""

    scanner: Json = ""
    last_full: Json = None
    mark: Json = 0
    found: dict[Key, Found] = field(default_factory=dict[Key, Found])
    unread: frozenset[tuple[float, float]] = frozenset()


@dataclass(frozen=True)
class Candidate:
    key: tuple[int, int]
    path: Path
    size: int

    @property
    def batch_cost(self) -> int:
        return max(BLOCK_BYTES, -(-self.size // BLOCK_BYTES) * BLOCK_BYTES)


@dataclass(frozen=True)
class Store:
    path: Path
    mode: int
    owner: int
    modified: float


@dataclass(frozen=True)
class Rows:
    """What quality judged of one batch by position, counted from 1: findings, and each unchecked file's reason as a name."""

    hits: dict[int, tuple[Hit, ...]]
    unchecked: dict[int, str]


def escaped(text: str) -> str:
    """The text with every control, bidi or unprintable character and every backslash written as an escape."""
    return "".join(
        character if character.isprintable() and character != "\\" else character.encode("unicode_escape").decode()
        for character in text
    )


def listing(directory: Path) -> list[os.DirEntry[str]]:
    with os.scandir(directory) as entries:
        return list(entries)


class Survey:
    """One walk of the home: the files to hand over, the stores, and what was left unopened, by reason."""

    def __init__(self, home: Path, previous: State, full: bool, own_directory: Path):
        self.home, self.previous, self.full, self.own_directory = home, previous, full, own_directory
        self.handed: list[Candidate] = []
        self.seen: dict[Key, Path] = {}
        self.stores: list[Store] = []
        self.skipped: Counter[str] = Counter()
        self.unchanged = 0
        self.complete = True
        self.pruned: list[tuple[Path, os.stat_result]] = []

    def walk(self) -> "Survey":
        self.recognize_findings_in_place()
        self.explore([(self.home, self.home.lstat())], locating=False)
        self.explore(self.pruned, locating=True)
        return self

    def walk_entry(self, entry: Path) -> "Survey":
        """Walks one entry of the home, a file or a tree, under the rules of the whole walk: stores stay unopened."""
        pending: list[tuple[Path, os.stat_result]] = []
        for sibling in listing(entry.parent):
            if sibling.name == entry.name:
                self.visit(sibling, pending, locating=False)
        self.explore(pending, locating=False)
        return self

    def recognize_findings_in_place(self) -> None:
        """A finding whose file still lies at its recorded path is seen there, though the walk may not open that directory."""
        for key, found in self.previous.found.items():
            try:
                info = found.path.lstat()
            except OSError:
                continue
            if (info.st_dev, info.st_ino) == key:
                self.seen[key] = found.path

    def explore(self, pending: list[tuple[Path, os.stat_result]], locating: bool) -> None:
        """Opens the directories in `pending`. A locating pass goes through the directories the first pass pruned,
        and only for the standing findings whose file was not seen: a file that moved into one is there, not gone."""
        while pending and (not locating or self.missing()):
            directory, info = pending.pop()
            try:
                entries = listing(directory)
            except OSError:
                self.skipped["directories not readable"] += 1
                self.complete &= locating
                continue
            if any(entry.name in PROFILE_MARKERS for entry in entries):
                if not locating:
                    self.stores.append(Store(directory, stat.S_IMODE(info.st_mode), info.st_uid, info.st_mtime))
                continue
            for entry in entries:
                self.visit(entry, pending, locating)

    def missing(self) -> bool:
        return any(key not in self.seen for key in self.previous.found)

    def locate(self, path: Path, info: os.stat_result, pending: list[tuple[Path, os.stat_result]]) -> None:
        if stat.S_ISDIR(info.st_mode):
            pending.append((path, info))
        elif (info.st_dev, info.st_ino) in self.previous.found:
            self.seen[(info.st_dev, info.st_ino)] = path

    def visit(self, entry: os.DirEntry[str], pending: list[tuple[Path, os.stat_result]], locating: bool) -> None:
        try:
            info = entry.stat(follow_symlinks=False)
        except FileNotFoundError:
            self.skipped["gone during the walk"] += 1
            return
        except OSError:
            self.skipped["entries not readable"] += 1
            self.complete &= locating
            return
        path = Path(entry.path)
        if locating:
            self.locate(path, info, pending)
            return
        relative = path.relative_to(self.home).as_posix()
        if relative in STORE_PATHS:
            self.stores.append(Store(path, stat.S_IMODE(info.st_mode), info.st_uid, info.st_mtime))
        elif path == self.own_directory:
            self.skipped["directories not opened: this script's own state"] += 1
        elif stat.S_ISLNK(info.st_mode):
            self.skipped["links, never followed"] += 1
        elif stat.S_ISDIR(info.st_mode):
            reason = PRUNED_DIRECTORIES.get(entry.name) or PRUNED_DIRECTORIES.get(relative)
            if reason:
                self.skipped[f"directories not opened: {reason}"] += 1
                self.pruned.append((path, info))
            else:
                pending.append((path, info))
        elif stat.S_ISREG(info.st_mode):
            self.consider(path, info)
        else:
            self.skipped["not regular files"] += 1

    def consider(self, path: Path, info: os.stat_result) -> None:
        key = (info.st_dev, info.st_ino)
        if key in self.previous.found:
            self.seen[key] = path
        if info.st_size > FILE_BYTES_CAP:
            self.skipped[f"files larger than {FILE_BYTES_CAP // 2**20} MiB"] += 1
        elif self.full or key in self.previous.unread or max(info.st_mtime_ns, info.st_ctime_ns) >= json_number(self.previous.mark):
            self.handed.append(Candidate(key, path, info.st_size))
        else:
            self.unchanged += 1


def batches(candidates: Sequence[Candidate]) -> Iterator[list[Candidate]]:
    batch: list[Candidate] = []
    used = 0
    for candidate in candidates:
        if batch and used + candidate.batch_cost > BATCH_BYTES:
            yield batch
            batch, used = [], 0
        batch.append(candidate)
        used += candidate.batch_cost
    if batch:
        yield batch


def ask_quality(arguments: Sequence[str], names: bytes = b"", scratch: Path | None = None) -> subprocess.CompletedProcess[bytes]:
    """Runs quality; with a scratch directory it is the child's TMPDIR and working folder, so its copies land there."""
    # On a GitHub runner quality opens every stream with a `::stop-commands::` line that this script's parse has no row for.
    environment = {name: value for name, value in os.environ.items() if name != "GITHUB_ACTIONS"}
    if scratch is not None:
        environment["TMPDIR"] = str(scratch)
    try:
        return child_process.run_bytes(
            [QUALITY, *arguments], names, env=environment, cwd=scratch, timeout=BATCH_TIMEOUT_SECONDS
        )
    except OSError:
        raise ScanFailed(UPGRADE) from None
    except subprocess.TimeoutExpired:
        raise ScanFailed("quality did not finish a batch in time") from None


def parse_rows(lines: Sequence[str], handed: int) -> tuple[dict[int, list[Hit]], dict[int, str], int | None]:
    """Findings and unchecked files with their reasons by position, and the closing row's file count, from quality's lines."""
    hits: dict[int, list[Hit]] = {}
    unchecked: dict[int, str] = {}
    closed: int | None = None
    for line in lines:
        if row := FINDING_ROW.fullmatch(line):
            position = int(row[1])
            hits.setdefault(position, []).append(Hit(int(row[2]) if row[2] else None, row[3]))
        elif row := UNCHECKED_ROW.fullmatch(line):
            position = int(row[1])
            unchecked[position] = name_of(row[2])
        elif row := CLEAN_ROW.fullmatch(line):
            closed = int(row[1])
            continue
        elif row := FINDINGS_ROW.fullmatch(line):
            closed = int(row[1]) + int(row[2] or 0)
            continue
        elif FIX_ROW.fullmatch(line):
            continue
        else:
            raise ScanFailed("quality printed a row its contract does not name")
        if not 1 <= position <= handed:
            raise ScanFailed("quality named a file that was not handed over")
    return hits, unchecked, closed


def expected_exit(hits: dict[int, list[Hit]], unchecked: dict[int, str]) -> int:
    if unchecked:
        return 2
    return 1 if hits else 0


def read_rows(completed: subprocess.CompletedProcess[bytes], handed: int) -> Rows:
    """Quality's rows for `handed` files, or ScanFailed when its output or exit is not what its contract allows."""
    try:
        lines = completed.stdout.decode("utf-8").splitlines()
    except UnicodeDecodeError:
        raise ScanFailed("quality printed output that is not text") from None
    hits, unchecked, closed = parse_rows(lines, handed)
    expected = expected_exit(hits, unchecked)
    if completed.returncode != expected or (closed is not None) != (expected != 2):
        raise ScanFailed(DISAGREEMENT)
    if closed not in (None, handed):
        raise ScanFailed("quality's closing row counts other files than were handed over, so nothing was judged")
    return Rows({position: tuple(found) for position, found in hits.items()}, unchecked)


def probe_quality() -> str:
    """The version of an installed quality that has the handed-files command; ScanFailed names the upgrade otherwise."""
    version = VERSION_LINE.match(ask_quality(["--version"]).stdout.decode("utf-8", "replace"))
    empty = ask_quality(HANDED_FILES)
    if version is None or empty.returncode != 0 or not empty.stdout.startswith("✓ clean · 0 files".encode()):
        raise ScanFailed(UPGRADE)
    return version[1]


def scan_files(paths: Sequence[Path], scratch: Path) -> Rows:
    names = b"".join(os.fsencode(path) + b"\0" for path in paths)
    return read_rows(ask_quality(HANDED_FILES, names, scratch), len(paths))


def per_rule(hits: Sequence[Hit]) -> tuple[RuleHits, ...]:
    lines: dict[str, list[int | None]] = {}
    for hit in hits:
        lines.setdefault(hit.rule, []).append(hit.line)
    return tuple(
        RuleHits(rule, len(found), tuple(sorted({line for line in found if line})[:SHOWN_LINES])) for rule, found in sorted(lines.items())
    )


def judge(survey: Survey, scratch: Path) -> dict[Candidate, tuple[RuleHits, ...] | None]:
    """Hands the survey's files to quality in batches: hits per rule for each file, None for a file quality could not read."""
    judged: dict[Candidate, tuple[RuleHits, ...] | None] = {}
    for batch in batches(survey.handed):
        rows = scan_files([candidate.path for candidate in batch], scratch)
        for position, candidate in enumerate(batch, start=1):
            judged[candidate] = None if position in rows.unchecked else per_rule(rows.hits.get(position, ()))
    survey.skipped["files quality could not read"] += sum(rules is None for rules in judged.values())
    return judged


def scan_entry(home: Path, entry: Path, state_directory: Path, scratch: Path) -> tuple[tuple[Found, ...], Counter[str]]:
    """The findings in one entry of the home, as a full scan would judge it, and what was left unopened by reason."""
    survey = Survey(home, State(), True, state_directory).walk_entry(entry)
    judged = judge(survey, scratch)
    return tuple(Found(candidate.path, rules) for candidate, rules in judged.items() if rules), survey.skipped


def why_full(previous: State, version: str, now: float, requested: bool) -> str | float:
    """Why a full scan is due, or else the time of the earlier one that still holds."""
    if requested:
        return "requested"
    if previous.last_full is None:
        return "no earlier full scan"
    if previous.scanner != version:
        return "quality changed since the last full scan"
    earlier = json_number(previous.last_full)
    if now - earlier > FULL_SCAN_AGE_SECONDS:
        return f"the last full scan is over {FULL_SCAN_AGE_SECONDS // (24 * 3600)} days old"
    return earlier


def load_state(path: Path) -> State:
    if not path.exists():
        return State()
    try:
        record = json_object(json.loads(path.read_text()))
        if record["version"] == PER_HIT_STATE_VERSION:
            return State()
        if record["version"] != STATE_VERSION:
            raise ValueError("version")
        found = dict(read_found(json_object(entry)) for entry in json_collection(record["found"]))
        unread = frozenset(
            (device, inode)
            for device, inode in map(read_key, json_collection(record["unread"]))
            if isinstance(device, int | float) and isinstance(inode, int | float)  # no other key is a file's
        )
        return State(record["scanner"], record["last_full"], record["mark"], found, unread)
    except (ValueError, KeyError, TypeError):
        raise ScanFailed(f"the state file {path.name} is not this script's; remove it to start over") from None


def read_found(entry: JsonObject) -> tuple[Key, Found]:
    rules: list[RuleHits] = []
    for hits in json_collection(entry["rules"]):
        rule, count, lines = json_collection(hits)
        rules.append(RuleHits(rule, count, tuple(json_collection(lines))))
    key = (json_scalar(entry["device"]), json_scalar(entry["inode"]))
    return key, Found(Path(json_text(entry["path"])), tuple(rules))


def read_key(value: Json) -> Key:
    device, inode = json_collection(value)
    return json_scalar(device), json_scalar(inode)


def dump_state(state: State) -> str:
    """The state, one line per field and per file, so a line quality flags names its field; a file's line starts with its path."""
    files = ",\n".join(
        "  " + json.dumps({"path": str(found.path), "device": device, "inode": inode,
                           "rules": [[hits.rule, hits.count, hits.lines] for hits in found.rules]})
        for (device, inode), found in state.found.items()
    )
    fields = {
        "version": json.dumps(STATE_VERSION), "scanner": json.dumps(state.scanner), "last_full": json.dumps(state.last_full),
        "mark": json.dumps(state.mark), "found": f"[\n{files}\n ]", "unread": json.dumps(sorted(state.unread)),
    }
    return "{\n" + ",\n".join(f' "{key}": {value}' for key, value in fields.items()) + "\n}"


def next_found(previous: State, survey: Survey, judged: dict[Candidate, tuple[RuleHits, ...] | None]) -> dict[Key, Found]:
    """Findings leave only when their file was scanned clean or is gone; a file seen at a new path keeps its finding there."""
    found: dict[Key, Found] = {}
    for key, old in previous.found.items():
        if key in survey.seen:
            found[key] = Found(survey.seen[key], old.rules)
        elif not survey.complete:
            found[key] = old
    for candidate, rules in judged.items():
        if rules is not None:
            found.pop(candidate.key, None)
            if rules:
                found[candidate.key] = Found(candidate.path, rules)
    return found


def stamp(moment: float) -> str:
    return datetime.fromtimestamp(moment, UTC).strftime("%Y-%m-%d %H:%M UTC")


def shown(home: Path, path: Path) -> str:
    return escaped(f"~/{path.relative_to(home)}")


def counted(number: float, noun: str) -> str:
    return f"{number} {noun}{'' if number == 1 else 's'}"


def rule_text(hits: RuleHits) -> str:
    if not hits.lines:
        return f"{hits.rule} ×{hits.count}"
    further = len(hits.lines) == SHOWN_LINES and json_number(hits.count) > SHOWN_LINES  # fewer numbers kept are all the lines there are
    numbers = ", ".join(map(str, hits.lines)) + (", ..." if further else "")
    return f"{hits.rule} ×{hits.count} ({'line' if len(hits.lines) == 1 else 'lines'} {numbers})"


def finding_text(home: Path, found: Found) -> str:
    return f"{shown(home, found.path)}  {'; '.join(map(rule_text, found.rules))}"


def findings_by_place(home: Path, found: Sequence[Found]) -> list[tuple[Path, list[Found]]]:
    """The files under each top-level entry of the home, those with the most rules first and then by path."""
    places: dict[Path, list[Found]] = {}
    for file in sorted(found, key=lambda file: (-len(file.rules), str(file.path))):
        places.setdefault(home / file.path.relative_to(home).parts[0], []).append(file)
    return sorted(places.items(), key=lambda place: str(place[0]))


def place_part(home: Path, place: Path, files: Sequence[Found]) -> list[str]:
    left = len(files) - SHOWN_FILES
    verb = "stands" if left == 1 else "stand"
    more = [f"- {counted(left, 'more file')} {verb} here"] if left > 0 else []
    return ["", f"### {shown(home, place)}", "", *(f"- {finding_text(home, file)}" for file in files[:SHOWN_FILES]), *more]


def skipped_text(skipped: Mapping[str, int]) -> list[str]:
    return [f"{reason}: {count}" for reason, count in sorted(skipped.items())]


def render_page(home: Path, found: Mapping[Key, Found], survey: Survey, kind: str, last_full: float,
                owner_names: Callable[[int], str], facts: Sequence[Fact] = ()) -> str:
    places = findings_by_place(home, list(found.values()))
    totals = [
        f"- {shown(home, place)}  {counted(len(files), 'file')}, {counted(sum(file.hit_count for file in files), 'hit')}"
        for place, files in places
    ]
    parts = [line for place, files in places for line in place_part(home, place, files)]
    skipped = [f"- {text}" for text in skipped_text(survey.skipped)]
    stores = [
        f"- {shown(home, store.path)}  mode {store.mode:o}  owner {escaped(owner_names(store.owner))}  modified {stamp(store.modified)}"
        for store in sorted(survey.stores, key=lambda store: str(store.path))
    ]
    lines = [
        "# pc-security", "", "## Secrets in the home", "",
        f"- scan: {kind}",
        f"- last full scan: {stamp(last_full)}",
        f"- files handed to quality: {len(survey.handed)}; unchanged since the mark and not handed: {survey.unchanged}",
        "", "## Places with findings (files and hits per top-level entry of the home)", "",
        *(totals or ["- none"]),
        "", "## Findings (each file's rules, hits and first lines; a value is never shown)",
        *(parts or ["", "- none"]),
        "", "## Not scanned", "",
        *skipped, "- binary files and archives are not looked into",
        "", "## Stores (listed by name, mode, owner and date; never opened or scanned)", "",
        *(stores or ["- none found"]),
        *(line for fact in facts for line in ("", f"## {escaped(fact.heading)}", "", *(f"- {escaped(text)}" for text in fact.lines))),
    ]
    return "\n".join(lines) + "\n"


def owner_name(uid: int) -> str:
    try:
        return pwd.getpwuid(uid).pw_name
    except KeyError:
        return str(uid)


def write_private(path: Path, text: str) -> None:
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as handle:
        handle.write(text)


def name_of(text: str) -> str:
    """A heading, key or quality reason word as a name of lowercase letters, digits and hyphens."""
    return NOT_A_NAME.sub("-", text.lower()).strip("-")


def page_section(lines: Sequence[str], number: int) -> str:
    """The name of the page section that holds line `number`: the nearest heading above it."""
    return next(
        (name_of(heading[1]) for line in reversed(lines[:number]) if (heading := PAGE_HEADING.fullmatch(line))),
        "title",
    )


def state_field(lines: Sequence[str], number: int) -> str:
    """The name of the state field that holds line `number`: the nearest key at or above it."""
    return next((name_of(key[1]) for line in reversed(lines[:number]) if (key := STATE_KEY.match(line))), "record")


# How a refusal places a hit in each kept file.
PLACES: dict[str, tuple[str, Callable[[Sequence[str], int], str]]] = {
    PAGE_FILE: ("section", page_section),
    TIDY_PAGE_FILE: ("section", page_section),
    STATE_FILE: ("field", state_field),
}


def hit_text(name: str, lines: Sequence[str], hit: Hit) -> str:
    kind, place = PLACES[name]
    where = f"at line {hit.line} in {kind} {place(lines, hit.line)} " if hit.line else ""
    return f"hit {where}by rule {hit.rule}"


def refused_text(name: str, text: str, position: int, rows: Rows) -> str:
    """One refused file: unchecked with quality's reason, or its hits by line, place and rule; built from rows and this script's own names."""
    lines = text.splitlines()
    problems = [f"unchecked: {rows.unchecked[position]}"] if position in rows.unchecked else []
    problems += [hit_text(name, lines, hit) for hit in rows.hits.get(position, ())]
    return f"{name} ({', '.join(problems)})"


def keep(state_directory: Path, scratch: Path, files: dict[str, str]) -> None:
    """Scans the page and the state with quality; keeps the state when its check passed and the page when both did."""
    staged = [scratch / name for name in files]
    for path, text in zip(staged, files.values(), strict=True):
        write_private(path, text)
    rows = scan_files(staged, scratch)
    refused = {
        name: refused_text(name, text, position, rows)
        for position, (name, text) in enumerate(files.items(), start=1)
        if position in rows.unchecked or position in rows.hits
    }
    kept = () if STATE_FILE in refused else tuple(name for name in files if name not in refused)
    # the state before the page: a failed replace leaves the state kept and the page not
    for name in sorted(kept, key=lambda name: name != STATE_FILE):
        os.replace(scratch / name, state_directory / name)
    if refused:
        raise ScanFailed(f"the self-check refused {', '.join(refused.values())}; {KEEP_OUTCOMES[kept]}")


def default_state_directory() -> Path:
    """Where pc-security and pc-tidy keep their state and pages unless --state names another directory."""
    state_home = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state")
    return state_home / "pc-security"


def prepare(state_directory: Path) -> Path:
    """Makes the state directory private and its scratch empty; refuses a directory that holds anything not this script's."""
    if state_directory.exists() and any(entry.name not in OWN_NAMES for entry in state_directory.iterdir()):
        raise ScanFailed("the state directory holds files that are not this script's; name an empty or a new directory")
    state_directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    state_directory.chmod(0o700)
    scratch = state_directory / SCRATCH_DIRECTORY
    shutil.rmtree(scratch, ignore_errors=True)
    scratch.mkdir(mode=0o700)
    return scratch


def scan(home: Path, state_directory: Path, requested_full: bool, clock: Callable[[], float],
         collect_facts: Callable[[Path], Sequence[Fact]]) -> int:
    started = clock()
    version = probe_quality()
    scratch = prepare(state_directory)
    try:
        previous = load_state(state_directory / STATE_FILE)
        due = why_full(previous, version, started, requested_full)
        full = isinstance(due, str)
        survey = Survey(home, previous, full, state_directory).walk()
        judged = judge(survey, scratch)
        last_full = started if isinstance(due, str) else due
        state = State(
            version if full else previous.scanner,
            last_full,
            int((started - MARK_SLACK_SECONDS) * 1e9),
            next_found(previous, survey, judged),
            frozenset(candidate.key for candidate, rules in judged.items() if rules is None),
        )
        kind = f"full ({due})" if full else f"changed files since {stamp(json_number(previous.mark) / 1e9)}"
        page = render_page(home, state.found, survey, kind, last_full, owner_name, collect_facts(home))
        keep(state_directory, scratch, {PAGE_FILE: page, STATE_FILE: dump_state(state)})
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    print(f"scan: {kind}; findings standing: {len(state.found)}; "
          f"page: {state_directory / PAGE_FILE}")
    return 1 if state.found else 0


def main(argv: Sequence[str] | None = None, clock: Callable[[], float] = time.time,
         collect_facts: Callable[[Path], Sequence[Fact]] = collect) -> int:
    parser = argparse.ArgumentParser(description="Find secrets lying in a home directory and print no value.")
    parser.add_argument("--home", type=Path, default=Path.home(), help="the home directory to scan")
    parser.add_argument("--state", type=Path, default=default_state_directory(), help="where the state and the page are kept")
    parser.add_argument("--full", action="store_true", help="scan every file, not only the changed ones")
    arguments = parser.parse_args(argv)
    try:
        return scan(arguments.home.absolute(), arguments.state.absolute(), arguments.full, clock, collect_facts)
    except KeyboardInterrupt:
        print("interrupted: nothing was kept", file=sys.stderr)
        return 130
    except ScanFailed as failure:
        print(f"error: {failure}", file=sys.stderr)
        return 2
    except OSError as failure:
        print(f"error: the scan could not read the home or write the state: {failure.strerror}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
